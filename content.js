/*
 * betaU on upwork.com: the "Save to romva" button on a job, the job's visible
 * details for the background, and the job links of a search or Find Work page
 * (for "Watch this page").
 */
(function () {
  'use strict';
  // Loaded once per page. A copy left from before betaU was reloaded or updated is cut off from
  // betaU (its calls fail with "Extension context invalidated"): the new betaU puts itself in
  // again (background.js), and the old copy steps aside (retire()).
  if (window.__betaULive && window.__betaULive()) return;
  // This copy's own link to betaU, kept now: after a reload the page's `chrome` may be the new
  // betaU's, and this copy must still see that its own link is gone.
  const runtime = chrome.runtime;
  const alive = () => {
    try {
      return Boolean(runtime && runtime.id);
    } catch {
      return false;
    }
  };
  window.__betaULive = alive;

  const P = globalThis.BetaUParse;
  const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/ /g, ' ').trim() : '');

  // ---------------------------------------------------------------- which page

  const LIST_PATH = /\/nx\/find-work|\/nx\/search\/jobs|\/ab\/jobs\/search|\/nx\/jobs\/search|\/search\/jobs/;

  function view() {
    const id = P.jobIdFrom(location.pathname + location.search);
    const listPath = LIST_PATH.test(location.pathname);
    if (id) return { kind: 'job', id, panel: listPath || /\/details\//.test(location.pathname) };
    if (listPath) return { kind: 'list' };
    return { kind: 'other' };
  }

  // ---------------------------------------------------------------- Cloudflare's check

  /** Cloudflare's "Just a moment…" / "Verify you are human" page in place of Upwork's. */
  function cloudflare() {
    if (/^(just a moment|challenge - upwork)/i.test(document.title)) return true;
    if (document.querySelector('#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running')) return true;
    const head = (document.body?.innerText || '').slice(0, 1500);
    return (
      /verify you are (a )?human|checking (if the site connection is secure|your browser)|performing security verification|needs to review the security of your connection/i.test(head) &&
      !document.querySelector('[data-test="job-title"], [data-test="JobTile"], [data-test="job-tile-list"]')
    );
  }

  // It usually passes by itself in a few seconds. betaU waits for it: after 15 s the tab comes to
  // the front (click its box), and once it passes the watch goes on to the next step by itself.
  const CLOUDFLARE_STUCK_MS = 15_000;
  let cloudflareAt = 0;
  let cloudflareStuck = false;

  function followCloudflare() {
    const kind = view().kind;
    if (cloudflare()) {
      if (!cloudflareAt) {
        cloudflareAt = Date.now();
        talk({ type: 'betaU:cloudflare', kind }).catch(() => undefined);
      } else if (!cloudflareStuck && Date.now() - cloudflareAt > CLOUDFLARE_STUCK_MS) {
        cloudflareStuck = true;
        talk({ type: 'betaU:cloudflare', kind, stuck: true }).catch(() => undefined);
      }
      return;
    }
    if (!cloudflareAt) return;
    // Passed without a new page load: the page is read again as if it had just opened.
    cloudflareAt = 0;
    cloudflareStuck = false;
    talk({ type: 'betaU:cloudflare', kind, passed: true }).catch(() => undefined);
    lastHref = '';
    readySent = '';
  }

  // ---------------------------------------------------------------- one job

  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const PANEL_SELECTOR = '[data-test="job-details-viewer"], [data-test="JobDetailsSlider"], .air3-slider-content, [role="dialog"], aside';
  // A card of the list (not an <article>: a preview may draw its job in one).
  const LIST_CARD = '[data-test="JobTile"], [data-test="job-tile-list"], [data-test="JobTileFeed"]';

  /**
   * The open preview of a job on a search or Find Work page (1.7.0): the panel that has "About the
   * client", the one with this title when there is a title. Upwork may keep the panel it is closing
   * a moment longer (or, in a hidden tab, until the tab is shown), so the title picks the right one.
   * Its known boxes first, else the box around the title that holds "About the client" but no card
   * of the list. null: no preview is open.
   */
  function panelRoot(title) {
    const want = norm(title).slice(0, 60);
    const matches = (el) => !want || norm(text(el)).includes(want);
    const known = [...document.querySelectorAll(PANEL_SELECTOR)].filter((el) => /About the client/i.test(text(el)) && !el.querySelector(LIST_CARD));
    const hit = known.filter(matches);
    if (hit.length) return hit[hit.length - 1];
    if (!want) return known.length ? known[known.length - 1] : null;
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, [data-test="job-title"]')) {
      if (norm(text(heading)).slice(0, 60) !== want || heading.closest(LIST_CARD)) continue;
      for (let box = heading.parentElement, i = 0; box && box !== document.body && i < 15; box = box.parentElement, i += 1) {
        if (box.querySelector(LIST_CARD)) break;
        if (/About the client/i.test(text(box))) return box;
      }
    }
    return null;
  }

  /** The job id a preview shows: its address, else its own link ("Open job in a new window"). */
  function idIn(root) {
    const own = P.jobIdFrom(location.pathname + location.search);
    if (own) return own;
    for (const a of root.querySelectorAll('a[href]')) {
      if (!/new window|open job/i.test(`${text(a)} ${a.getAttribute('aria-label') || ''} ${a.title || ''}`)) continue;
      const id = P.jobIdFrom(a.getAttribute('href'));
      if (id) return id;
    }
    return null;
  }

  /** The element that holds the job: the details panel on a list page, else the page. */
  function jobRoot(panel, title) {
    if (panel) {
      const found = panelRoot(title);
      if (found) return found;
      const candidates = [
        ...document.querySelectorAll('[data-test="job-details-viewer"], [data-test="JobDetailsSlider"], .air3-slider-content, [role="dialog"], aside'),
      ].filter((el) => /About the client|Activity on this job|Proposals/i.test(text(el)));
      if (candidates.length) return candidates[candidates.length - 1];
    }
    return document.querySelector('main') || document.body;
  }

  const firstText = (root, selectors) => {
    for (const selector of selectors) {
      const value = text(root.querySelector(selector));
      if (value) return value;
    }
    return '';
  };

  function readDom(root, panel) {
    let title = firstText(root, ['[data-test="job-title"]', '[data-test="JobTitle"]', 'h1', 'h4', 'h3']);
    if (!title && !panel) title = document.title.replace(/\s*[-|]\s*(Upwork|Freelance Job).*$/i, '').trim();

    let description = firstText(root, [
      '[data-test="Description"]',
      '[data-test="job-description-text"]',
      '[data-test="description"]',
      '.job-description',
      '[data-test="Description"] p',
    ]);
    if (!description) {
      // The text under a "Summary" heading.
      const heading = [...root.querySelectorAll('h2, h3, h4, h5, strong')].find((h) => /^summary$/i.test(text(h)));
      const block = heading?.parentElement?.nextElementSibling || heading?.nextElementSibling;
      description = text(block);
    }

    const skills = [
      ...new Set(
        [...root.querySelectorAll('[data-test="Skill"], [data-test="token"], .air3-token, .skills-list a, [data-test="attr-item"]')]
          .map(text)
          .filter((s) => s && s.length <= 60 && !/^\+\d+$/.test(s)),
      ),
    ];

    const location = root.querySelector('[data-qa="client-location"]');
    const clientCountry = text(location?.querySelector('strong')) || firstText(root, ['[data-test="client-country"]', '[data-test="location"] strong']);
    const clientCity = location ? text(location.querySelector('span')) : '';
    const category = firstText(root, ['[data-test="job-category"]', 'a[href*="/cat/"]', '[data-test="category"]']);

    return {
      title: title || null,
      description: description || null,
      skills,
      clientCountry: clientCountry || null,
      clientCity: clientCity && clientCity !== clientCountry ? clientCity : null,
      category: category || null,
    };
  }

  /**
   * The job on this tab. `hint` ({ id, title }, a watch's preview, 1.7.0): the preview with that
   * title, also when Upwork did not put the job in the address.
   */
  function jobView(hint = {}) {
    const v = view();
    if (v.kind === 'list' && hint.title) {
      const root = panelRoot(hint.title);
      if (root) return { kind: 'job', id: idIn(root) || hint.id || null, panel: true, root };
    }
    return v;
  }

  function read(hint = {}) {
    const v = jobView(hint);
    if (v.kind !== 'job') return { upworkId: null };
    const root = v.root || jobRoot(v.panel, hint.title);
    const own = text(root);
    const visible = P.fromText(own);
    // 1.8.5: the screening questions, for romva's proposal step 2 ([] : the job asks none).
    visible.screeningQuestions = P.screeningQuestions(own);
    // The client's reviews can be drawn outside the job's own part of a full page.
    const body = v.panel ? '' : text(document.body);
    // The client's box and their reviews, as shown: for the quick find's question, "Copy reviews" and (2.6.0)
    // romva's rules, which read who the client is from `history` (with the freelancers' parts).
    const context = {
      about: P.aboutClient(own) || P.aboutClient(body),
      reviews: P.clientHistory(own) || P.clientHistory(body),
      // 2.3.1: the freelancers' reviews of the client, kept for romva's "Copy reviews".
      freelancerReviews: P.freelancerReviewsText(P.freelancerReviews(own).length ? P.freelancerReviews(own) : P.freelancerReviews(body)),
      history: P.rawHistory(own) || P.rawHistory(body),
      // 3.1.3: each past job with both reviews (freelancer → client, client → freelancer), for romva to keep.
      pastJobs: P.pastJobsForRomva(P.pastJobs(own)) || P.pastJobsForRomva(P.pastJobs(body)),
    };
    // For betaU's filters only (never sent): qualifications, screening questions, attachments, featured.
    return { upworkId: v.id, panel: v.panel, dom: readDom(root, v.panel), text: visible, context, extras: P.extras(own) };
  }

  /** Opens every review of the client ("View more"), so the next read has them all. */
  async function openReviews(hint = {}) {
    const v = jobView(hint);
    if (v.kind !== 'job') return { pressed: 0, left: false };
    const scope = v.root || (v.panel ? jobRoot(true, hint.title) : document.body);
    return globalThis.BetaUReviews.openAll(scope, { sleep: pause });
  }

  /**
   * Waits. In a hidden tab (the watched page is usually behind other tabs) Chrome slows the
   * page's own timers down to about once a minute after a while, so betaU's background keeps the
   * time there.
   */
  function pause(ms) {
    if (!document.hidden) return new Promise((done) => setTimeout(done, ms));
    return talk({ type: 'betaU:pause', ms }).then(
      () => undefined,
      () => new Promise((done) => setTimeout(done, ms)),
    );
  }

  // ---------------------------------------------------------------- a watch's preview (1.7.0)

  /** Clicks the job's card on the watched page, as a person would: Upwork opens its preview. */
  function openPreview(id) {
    if (view().kind !== 'list') return { ok: false, why: 'the watched tab is not on its search page' };
    const links = [...document.querySelectorAll('a[href]')].filter((a) => !inPanel(a) && P.jobIdFrom(a.getAttribute('href')) === id);
    if (!links.length) return { ok: false, why: 'its card is not on the watched page any more' };
    const link = links.find((a) => text(a)) || links[0];
    link.click();
    return { ok: true };
  }

  /** What the background waits for: is this job's preview (or, when the click opened it, its own page) drawn? */
  function previewState(id, title) {
    const v = view();
    const fullPage = v.kind === 'job' && !v.panel;
    const root = fullPage ? jobRoot(false) : panelRoot(title);
    const body = root ? text(root) : '';
    const titleOk = !title || norm(body).includes(norm(title).slice(0, 60));
    const hasTitle = !fullPage || Boolean(firstText(root, ['h1', 'h4', '[data-test="job-title"]']));
    const drawn = Boolean(root) && hasTitle && titleOk && /About the client/i.test(body);
    return {
      kind: v.kind,
      urlId: v.id || null,
      fullPage,
      drawn,
      // The client's reviews (where their name is) are drawn after the rest.
      reviews: /recent history/i.test(fullPage ? text(document.body) : body),
      anyPanel: Boolean(panelRoot('')),
      cloudflare: cloudflare(),
    };
  }

  /**
   * Closes the open preview: its own back/close button, else Escape. `how`: 'button' or 'escape',
   * so the background can try the other when the first did nothing.
   */
  function closePreview(how) {
    const root = panelRoot('');
    if (how !== 'escape' && root) {
      const scope = root.closest('[role="dialog"], .air3-slider, [data-test="JobDetailsSlider"]') || root.parentElement || root;
      const button = [...scope.querySelectorAll('button, [role="button"], a')].find((el) => {
        const href = el.tagName === 'A' ? el.getAttribute('href') || '' : '';
        if (href && !href.startsWith('#')) return false;
        const says = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-test') || ''} ${el.getAttribute('data-ev-label') || ''} ${el.title || ''}`;
        return /\b(close|back|go[ -]?back)\b/i.test(says);
      });
      if (button) {
        button.click();
        return { pressed: 'button' };
      }
    }
    const key = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : root || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', key));
    document.dispatchEvent(new KeyboardEvent('keydown', key));
    target.dispatchEvent(new KeyboardEvent('keyup', key));
    return { pressed: 'escape' };
  }

  const inPanel = (el) => Boolean(el.closest(PANEL_SELECTOR) && !el.closest(LIST_CARD));

  // ---------------------------------------------------------------- a list of jobs

  function cards() {
    const out = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!/\/jobs\/|\/details\//.test(href)) continue;
      // An open preview's own links (the client's other jobs) are not the watched list.
      if (inPanel(a)) continue;
      const id = P.jobIdFrom(href);
      if (!id || out.has(id)) continue;
      const title = text(a).split('\n')[0].slice(0, 200);
      out.set(id, { id, title, ...P.fromCard(text(cardOf(a, id))) });
    }
    return [...out.values()];
  }

  /** The whole card a job link is in: the widest box around it with no other job's link. */
  function cardOf(link, id) {
    let card = link;
    for (let box = link.parentElement, i = 0; box && box !== document.body && i < 12; box = box.parentElement, i += 1) {
      const others = [...box.querySelectorAll('a[href]')].some((a) => {
        const href = a.getAttribute('href') || '';
        const other = /\/jobs\/|\/details\//.test(href) && P.jobIdFrom(href);
        return other && other !== id;
      });
      if (others) break;
      card = box;
    }
    return card;
  }

  // ---------------------------------------------------------------- the button and the toast

  let button = null;
  const POSITION_KEY = 'betaUButtonPosition';
  const SIZE = 48;

  /** Keeps the button inside the window. */
  function place(left, top) {
    const maxLeft = Math.max(0, window.innerWidth - SIZE);
    const maxTop = Math.max(0, window.innerHeight - SIZE);
    button.style.left = `${Math.min(Math.max(0, left), maxLeft)}px`;
    button.style.top = `${Math.min(Math.max(0, top), maxTop)}px`;
    button.style.right = 'auto';
    button.style.bottom = 'auto';
  }

  /** The button's job: save this job, watch this search page, or (a watched page) stop watching it (1.8.0). */
  let watched = false;
  const buttonMode = (v = view()) => (watched ? 'watching' : v.kind === 'job' ? 'save' : v.kind === 'list' ? 'watch' : null);
  const BUTTON_SAYS = {
    save: 'Save this job to romva (Alt+Shift+S) · drag to move',
    watch: 'Watch this page with betaU: new jobs that match your filters are saved to romva (Alt+W) · drag to move',
    watching: 'betaU is watching this page · click to stop · drag to move',
  };

  async function press() {
    if (!button || button.disabled) return;
    if (!alive()) {
      toast('betaU was updated. Refresh this page (F5) first.', true);
      retire();
      return;
    }
    const mode = button.dataset.mode;
    if (mode === 'save') return save();
    if (mode === 'watching' && !confirm('Stop watching this page with betaU?')) return;
    button.disabled = true;
    try {
      const result = await talk({ type: 'betaU:watch-toggle' });
      if (result && typeof result.watching === 'boolean') setWatched(result.watching);
    } catch {
      toast('Chrome restarted betaU. Try again.', true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function setWatched(on) {
    watched = Boolean(on);
    showButton(buttonMode());
  }

  async function save() {
    if (!button || button.disabled) return;
    button.disabled = true;
    button.classList.add('betaU-saving');
    try {
      await talk({ type: 'betaU:save' });
    } catch {
      toast('Chrome restarted betaU before it answered. Try again if the job is not on romva.', true);
    } finally {
      if (button) {
        button.disabled = false;
        button.classList.remove('betaU-saving');
      }
    }
  }

  /** Drag to move (the place is remembered); a click without moving saves the job. */
  function makeDraggable() {
    let start = null;
    let moved = false;
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const box = button.getBoundingClientRect();
      start = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
      moved = false;
      button.setPointerCapture(event.pointerId);
    });
    button.addEventListener('pointermove', (event) => {
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true;
      button.classList.add('betaU-dragging');
      place(start.left + dx, start.top + dy);
    });
    const end = () => {
      if (!start) return;
      start = null;
      button.classList.remove('betaU-dragging');
      if (moved) {
        const box = button.getBoundingClientRect();
        if (alive()) chrome.storage.local.set({ [POSITION_KEY]: { left: box.left, top: box.top } }).catch(() => undefined);
      }
    };
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
    button.addEventListener('click', (event) => {
      if (moved) {
        moved = false;
        event.preventDefault();
        return;
      }
      press();
    });
  }

  function showButton(mode) {
    if (!mode) {
      button?.remove();
      button = null;
      return;
    }
    if (button && document.body.contains(button)) {
      dress(mode);
      return;
    }
    button = document.createElement('button');
    button.id = 'betaU-save';
    button.type = 'button';
    const icon = document.createElement('img');
    try {
      icon.src = chrome.runtime.getURL('icons/romva.png');
    } catch {
      return retire();
    }
    icon.alt = '';
    icon.draggable = false;
    button.appendChild(icon);
    // The watched page's mark: a small eye on the button.
    const mark = document.createElement('span');
    mark.className = 'betaU-mark';
    mark.textContent = '●';
    button.appendChild(mark);
    dress(mode);
    makeDraggable();
    document.body.appendChild(button);
    try {
      chrome.storage.local
        .get(POSITION_KEY)
        .then((stored) => {
          const at = stored?.[POSITION_KEY];
          if (button && at && Number.isFinite(at.left) && Number.isFinite(at.top)) place(at.left, at.top);
        })
        .catch(() => undefined);
    } catch {
      // betaU was reloaded: the button stays where it is.
    }
  }

  function dress(mode) {
    button.dataset.mode = mode;
    button.title = BUTTON_SAYS[mode];
    button.setAttribute('aria-label', BUTTON_SAYS[mode].split(' (')[0].split(' · ')[0]);
    button.classList.toggle('betaU-watch', mode === 'watch');
    button.classList.toggle('betaU-watching', mode === 'watching');
  }

  // A smaller window must not hide a moved button.
  window.addEventListener('resize', () => {
    if (!button || !button.style.left) return;
    const box = button.getBoundingClientRect();
    place(box.left, box.top);
  });

  function toast(message, error) {
    const el = document.createElement('div');
    el.className = `betaU-toast${error ? ' betaU-toast-error' : ''}`;
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('betaU-toast-out'), 4200);
    setTimeout(() => el.remove(), 4800);
  }

  // ---------------------------------------------------------------- following the page

  let lastHref = '';
  let readySent = '';

  /** A full job page that has drawn its title and details: tell the background (a watch may be waiting). */
  function reportReady() {
    const v = view();
    if (v.kind !== 'job' || v.panel || readySent === location.href) return;
    let started = Date.now();
    let drawnAt = 0;
    const href = location.href;
    const tick = () => {
      if (location.href !== href) return;
      // Cloudflare's check first: no reading (nor "not loaded") until it has passed.
      if (cloudflare()) {
        started = Date.now();
        drawnAt = 0;
        setTimeout(tick, 1000);
        return;
      }
      const root = jobRoot(false);
      const body = text(root);
      const hasTitle = Boolean(firstText(root, ['h1', 'h4', '[data-test="job-title"]']));
      if (!drawnAt && hasTitle && /About the client|Activity on this job|Summary/i.test(body)) drawnAt = Date.now();
      // The client's reviews (where their name is) are drawn after the rest: up to 4 seconds for them.
      const reviewsDrawn = /recent history/i.test(text(document.body));
      if ((drawnAt && (reviewsDrawn || Date.now() - drawnAt > 4000)) || Date.now() - started > 25_000) {
        readySent = href;
        talk({ type: 'betaU:job-ready' }).catch(() => undefined);
        return;
      }
      setTimeout(tick, 500);
    };
    tick();
  }

  let cardsTimer = 0;
  const observer = new MutationObserver(() => {
    if (view().kind !== 'list') return;
    clearTimeout(cardsTimer);
    cardsTimer = setTimeout(() => {
      talk({ type: 'betaU:cards-changed', cards: cards() }).catch(() => undefined);
    }, 2000);
  });

  /** A message to betaU. Cut off from betaU (reloaded, updated): this copy steps aside, nothing thrown. */
  async function talk(message) {
    if (!alive()) return retire();
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      if (!alive()) return retire();
      throw error;
    }
  }

  // ---------------------------------------------------------------- Upwork's own API requests (1.9.0)

  /** A request to Upwork's API the page made (gql-hook.js, in the page's world): passed to betaU. */
  function onGql(event) {
    if (event.source !== window || event.origin !== location.origin || !event.data || event.data.betaUGql !== 1) return;
    const { rec, json } = event.data;
    if (!rec || typeof rec.alias !== 'string' || typeof rec.url !== 'string') return;
    talk({ type: 'betaU:gql', rec, json: json || null }).catch(() => undefined);
  }

  /** This copy of betaU stops: its button, timers and observer go (the new betaU puts its own). */
  let pageTimer = 0;
  function retire() {
    clearInterval(pageTimer);
    clearTimeout(cardsTimer);
    window.removeEventListener('message', onGql);
    observer.disconnect();
    button?.remove();
    button = null;
    return null;
  }

  function onPage() {
    if (!alive()) return retire();
    followCloudflare();
    if (location.href === lastHref) return;
    lastHref = location.href;
    const v = view();
    showButton(buttonMode(v));
    if (v.kind === 'job') reportReady();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'betaU:read') {
      sendResponse(read(message.hint || {}));
      return false;
    }
    if (message?.type === 'betaU:reviews') {
      openReviews(message.hint || {}).then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (message?.type === 'betaU:cards') {
      // Only a list: a job page's "similar jobs" are not the watched list.
      sendResponse(view().kind === 'list' ? cards() : []);
      return false;
    }
    if (message?.type === 'betaU:preview-open') {
      sendResponse(openPreview(String(message.id || '')));
      return false;
    }
    if (message?.type === 'betaU:preview-state') {
      sendResponse(previewState(String(message.id || ''), String(message.title || '')));
      return false;
    }
    if (message?.type === 'betaU:preview-close') {
      sendResponse(closePreview(message.how));
      return false;
    }
    if (message?.type === 'betaU:watching') {
      setWatched(message.on);
      return false;
    }
    if (message?.type === 'betaU:toast') {
      toast(message.text, message.error);
      return false;
    }
    if (message?.type === 'betaU:view') {
      sendResponse(view());
      return false;
    }
    return false;
  });

  onPage();
  pageTimer = setInterval(onPage, 1000);
  // Is this page watched already (betaU reloaded, the page refreshed by the watch)?
  talk({ type: 'betaU:watch-status' }).then((r) => r && r.watching && setWatched(true), () => undefined);
  observer.observe(document.body, { childList: true, subtree: true });
  // The requests the page made before this script started are sent again by gql-hook.js.
  window.addEventListener('message', onGql);
  window.postMessage({ betaUGqlHello: 1 }, location.origin);
})();
