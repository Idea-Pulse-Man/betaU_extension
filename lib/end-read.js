/**
 * betaU 3.0.4: a proposal answer's ===BEGIN=== … ===END=== block, read in an AI window by every
 * way there is. Injected (all frames) by ai.js: window.__betaUEndRead() → { text, how, stop, complete, diag }.
 *
 * Why (user, 2026-12-21, "again I see this"): ChatGPT's step-3 window showed the whole answer and
 * ===END===, but betaU's page check counted "0 question(s) sent, 0 answer(s)" on that signed-in
 * /c/ page: ChatGPT drew it with names none of betaU's selectors knew (the signed-out
 * lightweight /uc/ page has li[data-message-role]; the signed-in one was not seen). So:
 *   1. the last answer element by the names known (old page, lightweight page, other AIs);
 *   2. else the page's own text: the last "===BEGIN===<newline> … <newline>===END===" block after
 *      betaU's "Request <id>" line that ends every question (anywhere when that line is hidden).
 *      The question's own "between a line ===BEGIN=== and a line ===END===" is on one line, never a block.
 * `diag` says how the page is built where its ===END=== is, so the log shows ChatGPT's new names.
 */
(() => {
  if (window.__betaUEndRead) return;

  const REPLY =
    '[data-message-author-role="assistant"], [data-message-role="assistant"], [data-message-role="assistant"] [data-assistant-markdown-root], model-response, [data-testid="assistant-message"], .font-claude-response, .ds-markdown';
  const MARK = /Request [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  const BLOCK = /(^|\n)[ \t]*===BEGIN===[ \t]*\n([\s\S]*?)\n[ \t]*===END===/g;

  const label = (b) => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''}`.trim();
  /** A Stop button now: ChatGPT's one Send/Stop button by its stop icon (or its stop label), others by name. */
  const isStop = (b) => {
    const icon = b.querySelector('[data-composer-stop-icon]');
    if (icon) return !icon.hidden;
    if (b.hasAttribute('data-stop-label')) return b.getAttribute('aria-label') === b.getAttribute('data-stop-label');
    return /\bstop\b/i.test(label(b));
  };

  function lastBlock(text) {
    let found = null;
    for (const m of text.matchAll(BLOCK)) found = m;
    return found ? `===BEGIN===\n${found[2].trim()}\n===END===` : '';
  }

  /** The way the page is built around its last ===END=== (tags, data-/role/aria names, no classes). */
  function diag() {
    const describe = (el) => {
      const names = Array.from(el.attributes || [])
        .filter((a) => a.name !== 'class' && a.name !== 'style' && a.name !== 'id')
        .map((a) => (/^(role|data-message-role|data-message-author-role|data-testid|aria-label)$/.test(a.name) ? `${a.name}=${a.value.slice(0, 30)}` : a.name))
        .slice(0, 6);
      return `${el.tagName.toLowerCase()}${names.length ? `[${names.join(' ')}]` : ''}`;
    };
    let node = null;
    let shadows = 0;
    const walk = (root) => {
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let n = tw.currentNode; n; n = tw.nextNode()) {
        if (n.nodeType === Node.TEXT_NODE && /===END===/.test(n.nodeValue || '')) node = n;
        if (n.shadowRoot) {
          shadows += 1;
          walk(n.shadowRoot);
        }
      }
    };
    walk(document.body || document.documentElement);
    const chain = [];
    for (let el = node && node.parentElement; el && el !== document.body && chain.length < 10; el = el.parentElement) chain.push(describe(el));
    const count = (sel) => document.querySelectorAll(sel).length;
    const stops = Array.from(document.querySelectorAll('button')).filter(isStop).map(describe).slice(0, 2);
    return [
      `${window === window.top ? 'top' : 'frame'} ${location.pathname}`,
      `author-role ${count('[data-message-author-role]')}, message-role ${count('[data-message-role]')}, turns ${count('[data-testid^="conversation-turn"]')}, articles ${count('article')}, frames ${count('iframe')}, shadow roots ${shadows}`,
      node ? `===END=== in ${chain.join(' < ') || 'body'}` : 'no ===END=== in this frame’s elements',
      stops.length ? `stop ${stops.join('; ')}` : 'no stop',
    ].join(' · ');
  }

  window.__betaUEndRead = (withDiag = false) => {
    const replies = document.querySelectorAll(REPLY);
    const last = replies[replies.length - 1];
    const lightReply = last && last.closest ? last.closest('[data-message-role="assistant"]') : null;
    const complete = Boolean(lightReply && lightReply.hasAttribute('data-message-complete'));
    const stop = !complete && Array.from(document.querySelectorAll('button')).some(isStop);
    let text = last ? last.innerText || '' : '';
    let how = 'answer element';
    if (!/===END===/.test(text)) {
      const body = (document.body && document.body.innerText) || '';
      const marks = [...body.matchAll(MARK)];
      const after = marks.length ? body.slice(marks[marks.length - 1].index) : body;
      text = lastBlock(after);
      how = text ? (marks.length ? 'page text after the question' : 'page text (no question line seen)') : '';
      // No ===BEGIN=== line (the AI left it out): after the question line, up to the last ===END=== line.
      const end = after.search(/\n[ \t]*===END===[ \t]*(\n|$)(?![\s\S]*\n[ \t]*===END===)/);
      if (!text && marks.length && end >= 0) {
        text = `${after.slice(marks[marks.length - 1][0].length, end).replace(/^\s*(ChatGPT said:?\s*|Latest response\s*\n\s*|Thought for [^\n]*\s*|Reasoned for [^\n]*\s*)*/i, '').trim()}\n===END===`;
        how = 'page text after the question (no ===BEGIN===)';
      }
    }
    return { text, how, stop, complete, diag: withDiag || (text && how !== 'answer element') ? diag() : '' };
  };
})();
