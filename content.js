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
    if (/^just a moment/i.test(document.title)) return true;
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

  /** The element that holds the job: the details panel on a list page, else the page. */
  function jobRoot(panel) {
    if (panel) {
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

  function read() {
    const v = view();
    if (v.kind !== 'job') return { upworkId: null };
    const root = jobRoot(v.panel);
    const own = text(root);
    const visible = P.fromText(own);
    // The client's reviews can be drawn outside the job's own part of a full page.
    const body = v.panel ? '' : text(document.body);
    if (!visible.clientName && !v.panel) {
      const names = P.namesFromHistory(body);
      visible.clientName = names[0] || null;
      if (names.length) visible.clientNames = names;
    }
    // For the quick find's question only (never kept): the client's box and their reviews, as shown.
    const context = {
      about: P.aboutClient(own) || P.aboutClient(body),
      reviews: P.clientHistory(own) || P.clientHistory(body),
    };
    // For betaU's filters only (never sent): qualifications, screening questions, attachments, featured.
    return { upworkId: v.id, panel: v.panel, dom: readDom(root, v.panel), text: visible, context, extras: P.extras(own) };
  }

  /** Opens every review of the client ("View more"), so the next read has them all. */
  async function openReviews() {
    const v = view();
    if (v.kind !== 'job') return { pressed: 0, left: false };
    return globalThis.BetaUReviews.openAll(v.panel ? jobRoot(true) : document.body);
  }

  // ---------------------------------------------------------------- a list of jobs

  function cards() {
    const out = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!/\/jobs\/|\/details\//.test(href)) continue;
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

  async function save() {
    if (!button || button.disabled) return;
    if (!alive()) {
      toast('betaU was updated. Refresh this page (F5) to save the job.', true);
      retire();
      return;
    }
    button.disabled = true;
    button.classList.add('betaU-saving');
    try {
      await talk({ type: 'betaU:save' });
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
      save();
    });
  }

  function showButton(show) {
    if (!show) {
      button?.remove();
      button = null;
      return;
    }
    if (button && document.body.contains(button)) return;
    button = document.createElement('button');
    button.id = 'betaU-save';
    button.type = 'button';
    button.title = 'Save this job to romva (Alt+Shift+S) · drag to move';
    button.setAttribute('aria-label', 'Save this job to romva');
    const icon = document.createElement('img');
    try {
      icon.src = chrome.runtime.getURL('icons/romva.png');
    } catch {
      return retire();
    }
    icon.alt = '';
    icon.draggable = false;
    button.appendChild(icon);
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
        void talk({ type: 'betaU:job-ready' });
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
      void talk({ type: 'betaU:cards-changed', cards: cards() });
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

  /** This copy of betaU stops: its button, timers and observer go (the new betaU puts its own). */
  let pageTimer = 0;
  function retire() {
    clearInterval(pageTimer);
    clearTimeout(cardsTimer);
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
    showButton(v.kind === 'job');
    if (v.kind === 'job') reportReady();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'betaU:read') {
      sendResponse(read());
      return false;
    }
    if (message?.type === 'betaU:reviews') {
      openReviews().then(sendResponse, () => sendResponse(null));
      return true;
    }
    if (message?.type === 'betaU:cards') {
      sendResponse(cards());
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
  observer.observe(document.body, { childList: true, subtree: true });
})();
