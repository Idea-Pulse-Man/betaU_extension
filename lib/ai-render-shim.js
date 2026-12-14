// Runs inside the AI site's own page (world "MAIN"), before the site's code.
//
// Why (2.4.0, user 2026-12-14: "almost failed message I see"): betaU asks the AI in a
// window that does not take the focus. Covered by other windows, Chrome calls that
// page hidden and stops drawing it: no animation frames and no ResizeObserver
// calls. Gemini then stopped mid-answer ("Gemini said { "answer_format":" and
// nothing more, no end buttons) or never sent the question (the box still held
// it), and after 5 minutes the search failed. The same in HiringCafe's dashboard
// on 12-12 was fixed by this pump (HiringCafe Scraper/extension/page-render-shim.js).
//
// What: only in a page betaU asks in (ai.js marks <html data-betau-ask>) and only
// while it is hidden, this runs the waiting animation frames and tells each
// ResizeObserver about sizes that changed, and the page is told it is shown.
// The user's own tabs of the same site are never marked: there nothing changes.
(() => {
  if (window.__betaURenderShim) return;
  window.__betaURenderShim = true;

  const MARK = 'data-betau-ask';
  const PUMP_EVENT = 'betau-render-pump';
  const QUICK_PUMPS = 30;

  const hiddenGetter = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get;
  const stateGetter = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')?.get;
  const reallyHidden = () => (hiddenGetter ? hiddenGetter.call(document) : false);
  const marked = () => Boolean(document.documentElement?.hasAttribute(MARK));
  const active = () => reallyHidden() && marked();

  // ---- the page is told it is shown (marked pages only) ----
  if (hiddenGetter && stateGetter) {
    Object.defineProperty(Document.prototype, 'hidden', {
      configurable: true,
      enumerable: true,
      get() {
        return this === document && marked() ? false : hiddenGetter.call(this);
      },
    });
    Object.defineProperty(Document.prototype, 'visibilityState', {
      configurable: true,
      enumerable: true,
      get() {
        return this === document && marked() ? 'visible' : stateGetter.call(this);
      },
    });
    // A "hidden now" event would make the site pause: not passed on in a marked page.
    window.addEventListener(
      'visibilitychange',
      (event) => {
        if (marked()) event.stopImmediatePropagation();
      },
      true,
    );
  }

  const report = (error) => {
    try {
      window.reportError(error);
    } catch {
      setTimeout(() => {
        throw error;
      }, 0);
    }
  };

  // ---- animation frames: run from the pump while hidden ----
  const nativeRaf = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame.bind(window) : null;
  const nativeCaf = typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame.bind(window) : null;
  const pendingFrames = new Map();
  let frameTimer = null;
  if (nativeRaf && nativeCaf) {
    window.requestAnimationFrame = function requestAnimationFrame(callback) {
      if (typeof callback !== 'function') return nativeRaf(callback);
      const id = nativeRaf((time) => {
        if (pendingFrames.delete(id)) callback(time);
      });
      pendingFrames.set(id, callback);
      if (active() && frameTimer == null) {
        frameTimer = setTimeout(() => {
          frameTimer = null;
          pump(false);
        }, 16);
      }
      return id;
    };
    window.cancelAnimationFrame = function cancelAnimationFrame(id) {
      pendingFrames.delete(id);
      return nativeCaf(id);
    };
  }

  function flushFrames() {
    if (!pendingFrames.size) return false;
    const now = performance.now();
    const batch = [...pendingFrames];
    pendingFrames.clear();
    for (const [id, callback] of batch) {
      nativeCaf(id);
      try {
        callback(now);
      } catch (error) {
        report(error);
      }
    }
    return true;
  }

  // ---- ResizeObserver: changed sizes reported from the pump while hidden ----
  const NativeResizeObserver = window.ResizeObserver;
  const observerState = new WeakMap();
  const liveObservers = new Set();
  const px = (value) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : 0;
  };
  function measure(el) {
    if (!el?.isConnected) return { bw: 0, bh: 0, cw: 0, ch: 0, left: 0, top: 0 };
    const style = getComputedStyle(el);
    if (style.display === 'none') return { bw: 0, bh: 0, cw: 0, ch: 0, left: 0, top: 0 };
    if (!(el instanceof HTMLElement)) {
      const rect = el.getBoundingClientRect();
      return { bw: rect.width, bh: rect.height, cw: rect.width, ch: rect.height, left: 0, top: 0 };
    }
    const padL = px(style.paddingLeft);
    const padT = px(style.paddingTop);
    return {
      bw: el.offsetWidth,
      bh: el.offsetHeight,
      cw: Math.max(0, el.clientWidth - padL - px(style.paddingRight)),
      ch: Math.max(0, el.clientHeight - padT - px(style.paddingBottom)),
      left: padL,
      top: padT,
    };
  }
  const sizeKey = (m, box) => (box === 'border-box' ? `${m.bw}x${m.bh}` : `${m.cw}x${m.ch}`);
  function makeEntry(target, m) {
    const dpr = window.devicePixelRatio || 1;
    return {
      target,
      contentRect: new DOMRectReadOnly(m.left, m.top, m.cw, m.ch),
      borderBoxSize: Object.freeze([Object.freeze({ inlineSize: m.bw, blockSize: m.bh })]),
      contentBoxSize: Object.freeze([Object.freeze({ inlineSize: m.cw, blockSize: m.ch })]),
      devicePixelContentBoxSize: Object.freeze([Object.freeze({ inlineSize: Math.round(m.cw * dpr), blockSize: Math.round(m.ch * dpr) })]),
    };
  }
  if (typeof NativeResizeObserver === 'function') {
    class ResizeObserver extends NativeResizeObserver {
      constructor(callback) {
        if (typeof callback !== 'function') {
          super(callback);
          return;
        }
        const holder = { self: null };
        super(function onResize(entries, observer) {
          const state = holder.self && observerState.get(holder.self);
          if (state) {
            for (const entry of entries) {
              const target = state.targets.get(entry.target);
              if (target) target.last = sizeKey(measure(entry.target), target.box);
            }
          }
          return callback.call(this, entries, observer);
        });
        holder.self = this;
        observerState.set(this, { callback, targets: new Map() });
      }
      observe(target, options) {
        super.observe(target, options);
        const state = observerState.get(this);
        if (!state) return;
        const box = options?.box || 'content-box';
        const known = state.targets.get(target);
        state.targets.set(target, { box, last: known && known.box === box ? known.last : null });
        liveObservers.add(this);
        if (active()) soon();
      }
      unobserve(target) {
        super.unobserve(target);
        const state = observerState.get(this);
        if (state) {
          state.targets.delete(target);
          if (!state.targets.size) liveObservers.delete(this);
        }
      }
      disconnect() {
        super.disconnect();
        observerState.get(this)?.targets.clear();
        liveObservers.delete(this);
      }
    }
    Object.defineProperty(ResizeObserver, 'name', { value: 'ResizeObserver' });
    window.ResizeObserver = ResizeObserver;
  }

  function flushResizes() {
    let fired = false;
    for (const observer of [...liveObservers]) {
      const state = observerState.get(observer);
      if (!state) continue;
      const entries = [];
      for (const [el, target] of state.targets) {
        const m = measure(el);
        const key = sizeKey(m, target.box);
        if (key !== (target.last ?? '0x0')) {
          target.last = key;
          entries.push(makeEntry(el, m));
        }
      }
      if (entries.length) {
        fired = true;
        try {
          state.callback.call(observer, entries, observer);
        } catch (error) {
          report(error);
        }
      }
    }
    return fired;
  }

  // ---- the pump ----
  let pumping = false;
  let quickLeft = QUICK_PUMPS;
  let quickQueued = false;
  /** Again shortly after a pump that changed something: a posted message is not slowed down in a hidden page. */
  function soon() {
    if (quickQueued || quickLeft <= 0) return;
    quickQueued = true;
    quickLeft -= 1;
    const channel = new MessageChannel();
    let hops = 3;
    channel.port1.onmessage = () => {
      hops -= 1;
      if (hops > 0) {
        channel.port2.postMessage(null);
        return;
      }
      channel.port1.close();
      quickQueued = false;
      pump(false);
    };
    channel.port2.postMessage(null);
  }
  function pump(fromOutside) {
    if (pumping || !active()) return;
    if (fromOutside) quickLeft = QUICK_PUMPS;
    pumping = true;
    let changed = false;
    try {
      changed = flushFrames();
      changed = flushResizes() || changed;
    } finally {
      pumping = false;
    }
    if (changed) soon();
  }

  // ai.js asks every minute; the answer's own words arriving change the page, and a
  // page change is not slowed down in a hidden page the way a timer is.
  document.addEventListener(PUMP_EVENT, () => pump(true));
  const start = () => {
    // Only queued (at most QUICK_PUMPS until the next second's pump): a frame that changes the page
    // must not call the pump again at once, round and round.
    new MutationObserver(() => {
      if (active()) soon();
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  };
  if (document.documentElement) start();
  else document.addEventListener('readystatechange', start, { once: true });
  setInterval(() => pump(true), 1000);
})();
