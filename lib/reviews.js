/*
 * Opens every review in "Client's recent history": presses its "View more"
 * until no more come, and the "more" of reviews that are cut short. The
 * client's name is often only in an older one. Nothing outside that part of
 * the page is pressed, and no link that leads to another page.
 */
(function (root) {
  'use strict';

  const HEADING = /^Client.{0,2}s recent history\b/i;
  const OTHER_PART = /^(?:other open jobs|similar jobs|explore|about the client|how it works|activity on this job|people also)/i;
  const VIEW_MORE = /^(?:view|show|load|see) more(?: (?:reviews?|jobs?|history|feedback))?\s*(?:\(\s*\d+\s*\))?$/i;
  const CUT_SHORT = /^(?:…|\.\.\.)?\s*(?:more|read more)$/i;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const label = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const shown = (el) => el.getClientRects().length > 0;
  const off = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true';
  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  // A title that is not a real heading: only a known other part ends its own.
  const level = (el) => (/^H[1-6]$/.test(el.tagName) ? Number(el.tagName[1]) : 0);

  /** The title, and where its part of the page ends (null: the page's end). */
  function section(scope) {
    const headings = [...scope.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown);
    const heading =
      headings.find((h) => HEADING.test(label(h))) ||
      [...scope.querySelectorAll('div, span, strong, p')].find((el) => !el.children.length && shown(el) && HEADING.test(label(el)));
    if (!heading) return null;
    const end = headings.find((h) => h !== heading && follows(heading, h) && (level(h) <= level(heading) || OTHER_PART.test(label(h)))) || null;
    return { heading, end };
  }

  function buttons(scope, pattern) {
    const part = section(scope);
    if (!part) return [];
    return [...scope.querySelectorAll('button, [role="button"], a')].filter((el) => {
      if (!follows(part.heading, el) || (part.end && !follows(el, part.end))) return false;
      if (!shown(el) || off(el) || !pattern.test(label(el))) return false;
      const href = el.tagName === 'A' ? el.getAttribute('href') : null;
      return !href || href.startsWith('#') || /^javascript:/i.test(href);
    });
  }

  /**
   * Presses a button or link. Upwork's "View more" and "more" are often
   * `<a href="javascript:…">`: its own click handler does the work, but the
   * link's javascript: address, followed from betaU's script, is checked against
   * betaU's Content Security Policy and blocked with an error (chrome://extensions
   * → Errors). So only that address is cancelled: a listener added last on the
   * link runs after Upwork's own, and stops just the browser's default action.
   * The button may also sit inside such a link: then the link is the one.
   */
  function press(el) {
    const link = el.closest('a');
    const href = link ? link.getAttribute('href') || '' : '';
    if (/^\s*javascript:/i.test(href)) {
      link.addEventListener('click', (event) => event.preventDefault(), { once: true });
    }
    el.click();
  }

  /** The text's length: it grows when a press brought more. */
  const size = (scope) => (scope.innerText || scope.textContent || '').length;

  async function grown(scope, before, ms, wait) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await wait(200);
      if (size(scope) > before) return true;
    }
    return false;
  }

  /**
   * Returns { pressed, left }: how often "View more" was pressed, and whether
   * reviews are still hidden (the time ran out, or a press brought nothing).
   * `sleep`: how to wait (1.7.0: a hidden tab's own timers are slowed down by Chrome, so
   * content.js waits through betaU's background there).
   */
  async function openAll(scope, { maxMs = 20_000, maxPresses = 40, waitMs = 5000, gapMs = 400, sleep: wait = sleep } = {}) {
    const end = Date.now() + maxMs;
    let pressed = 0;
    while (pressed < maxPresses && Date.now() < end) {
      const [more] = buttons(scope, VIEW_MORE);
      if (!more) break;
      const before = size(scope);
      press(more);
      pressed += 1;
      if (!(await grown(scope, before, Math.min(waitMs, Math.max(0, end - Date.now())), wait))) break;
      await wait(gapMs);
    }
    const cut = buttons(scope, CUT_SHORT);
    for (const el of cut) press(el);
    if (cut.length) await wait(300);
    return { pressed, left: buttons(scope, VIEW_MORE).length > 0 };
  }

  root.BetaUReviews = { openAll };
})(globalThis);
