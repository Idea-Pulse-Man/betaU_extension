/*
 * betaU on upwork.com: the "Save to romva" button on a job, the job's visible
 * details for the background, and the job links of a search or Find Work page
 * (for "Watch this page").
 */
(function () {
  'use strict';
  if (window.__betaULoaded) return;
  window.__betaULoaded = true;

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
    const visible = P.fromText(text(root));
    // The client's reviews can be drawn outside the job's own part of a full page.
    if (!visible.clientName && !v.panel) visible.clientName = P.nameFromHistory(text(document.body));
    return { upworkId: v.id, panel: v.panel, dom: readDom(root, v.panel), text: visible };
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
    button.textContent = 'Save to romva';
    button.title = 'betaU: save this Upwork job to romva (Alt+Shift+S)';
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = 'Saving…';
      try {
        await chrome.runtime.sendMessage({ type: 'betaU:save' });
      } finally {
        if (button) {
          button.disabled = false;
          button.textContent = 'Save to romva';
        }
      }
    });
    document.body.appendChild(button);
  }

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
    const started = Date.now();
    let drawnAt = 0;
    const href = location.href;
    const tick = () => {
      if (location.href !== href) return;
      const root = jobRoot(false);
      const body = text(root);
      const hasTitle = Boolean(firstText(root, ['h1', 'h4', '[data-test="job-title"]']));
      if (!drawnAt && hasTitle && /About the client|Activity on this job|Summary/i.test(body)) drawnAt = Date.now();
      // The client's reviews (where their name is) are drawn after the rest: up to 4 seconds for them.
      const reviewsDrawn = /recent history/i.test(text(document.body));
      if ((drawnAt && (reviewsDrawn || Date.now() - drawnAt > 4000)) || Date.now() - started > 25_000) {
        readySent = href;
        chrome.runtime.sendMessage({ type: 'betaU:job-ready' }).catch(() => undefined);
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
      chrome.runtime.sendMessage({ type: 'betaU:cards-changed', cards: cards() }).catch(() => undefined);
    }, 2000);
  });

  function onPage() {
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
  setInterval(onPage, 1000);
  observer.observe(document.body, { childList: true, subtree: true });
})();
