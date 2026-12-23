// Made by tools/sync-ai-ask.mjs from altv's ai-ask.js: do not edit here.
// betaU: window.__betaUAsk(task) answers with 'betaU:ai-answer' / 'betaU:ai-error' / 'betaU:ai-note'.
/**
 * Romva Apply — the Resume maker's hands, inside an AI site's tab (ChatGPT,
 * DeepSeek, Claude, Gemini or Grok). Injected by maker.js into a new chat for one
 * task from romva.space's make engine:
 *
 *   window.__betaUAsk(task) → types task.message, sends it, waits for the
 *   whole answer and reports it to the background (`maker-answer`), or why it
 *   could not (`maker-error`; `unavailable` when the site itself is the
 *   problem: signed out, a "verify you are human" check, its usage limit).
 *
 * The same rules as the desktop Resume agent (resume_agent/src/chat.js,
 * sites.js), which this replaces: an answer is taken when the site shows it
 * finished (the Copy / Read aloud / Redo buttons under the reply), not when the
 * page stops changing — a thinking model thinks for long stretches with
 * nothing changing. Only the reply is read, never the question. Waits use a
 * MutationObserver, so a tab in the background is not slowed down by Chrome's
 * timer throttling.
 */
(() => {
  if (window.__betaUAsk) return;

  const SEND = [
    'button[data-testid="send-button"]',
    '#composer-submit-button',
    'button[aria-label="Send message"]',
    'button[aria-label="Send Message"]',
    'button[aria-label="Send prompt"]',
    'button[aria-label="Send"]',
  ].join(', ');

  const signInButton = () =>
    Array.from(document.querySelectorAll('button, a')).some((el) =>
      /^(log in|sign in)$/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()),
    );

  /** A "verify you are human" page (Cloudflare's, or the site's own) where the chat should be. */
  const humanCheck = () =>
    Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form, #challenge-running, input[name="cf-turnstile-response"]')) ||
    /^just a moment/i.test(document.title) ||
    /verify you are (a )?human|checking (if the site connection is secure|your browser)/i.test((document.body?.innerText || '').slice(0, 3000));

  const SITES = {
    chatgpt: {
      name: 'ChatGPT',
      composer: '#prompt-textarea, textarea[name="prompt"], #mobile-composer-prompt, [contenteditable="true"][role="textbox"]',
      send: SEND,
      toolPill: '[data-system-hint-type]',
      searchPill: '[data-system-hint-type="search"]',
      modelPicker: 'button[aria-label="Select ChatGPT model"]',
      modeGroup: '[role="group"][aria-label="Composer mode"]',
      signInPages: /^https:\/\/(auth\.openai\.com|auth0\.openai\.com|accounts\.google\.com|appleid\.apple\.com|login\.live\.com|login\.microsoftonline\.com)\//,
      async session() {
        try {
          const response = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
          if (!response.ok) return 'unknown';
          const session = await response.json();
          if (!session || typeof session !== 'object') return 'unknown';
          if (session.user || session.accessToken) return 'in';
          return Object.keys(session).length === 0 ? 'out' : 'unknown';
        } catch {
          return 'unknown';
        }
      },
      freshChat: () =>
        !/^\/u?c\//.test(location.pathname) &&
        document.querySelectorAll('pre').length === 0 &&
        !document.querySelector('[data-message-role]') &&
        !/(You said:|ChatGPT said:)/.test(document.body.innerText || ''),
      // ChatGPT's lightweight page (seen 2026-12-21: #web-mobile-root, chats at /uc/…, a plain
      // textarea #mobile-composer-prompt) has no [data-message-author-role] and its "ChatGPT said:"
      // is only an aria-label: its answers are li[data-message-role="assistant"] (the text in
      // [data-assistant-markdown-root]), marked data-message-complete when done. The usual page
      // has none of these and is read by its "ChatGPT said:" heading.
      replySelector: '[data-message-role="assistant"], [data-message-role="assistant"] [data-assistant-markdown-root]',
      replyHeading: /^\s*ChatGPT said:?\s*$/i,
    },
    claude: {
      name: 'Claude',
      composer: 'div[contenteditable="true"].ProseMirror, [contenteditable="true"][aria-label*="prompt" i], div[contenteditable="true"][role="textbox"]',
      send: SEND,
      signInPages: /^https:\/\/(claude\.ai\/login|accounts\.google\.com|appleid\.apple\.com)/,
      async session() {
        if (location.pathname.startsWith('/login')) return 'out';
        try {
          const response = await fetch('/api/organizations', { credentials: 'include', cache: 'no-store' });
          if (response.status === 401 || response.status === 403) return 'out';
          if (!response.ok) return 'unknown';
          const organizations = await response.json();
          return Array.isArray(organizations) && organizations.length ? 'in' : 'unknown';
        } catch {
          return 'unknown';
        }
      },
      freshChat: () => !document.querySelector('[data-is-streaming], .font-claude-response, .font-claude-message, [data-testid="user-message"]'),
      replySelector: '[data-is-streaming], .font-claude-response',
      streamingSelector: '[data-is-streaming="true"]',
    },
    gemini: {
      name: 'Gemini',
      composer: 'rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"], [contenteditable="true"][role="textbox"]',
      send: SEND,
      // Gemini's box shows typed text whole, then cuts it back to its first line (tested on
      // gemini.google.com 2026-12-01): only a paste, which Gemini takes in itself, is kept.
      typeWith: ['set', 'insert'],
      signInPages: /^https:\/\/accounts\.google\.com\//,
      async session() {
        if (document.querySelector('a[aria-label*="Google Account"], [aria-label^="Google Account:"]')) return 'in';
        return signInButton() ? 'out' : 'unknown';
      },
      freshChat: () => !document.querySelector('model-response, user-query'),
      replySelector: 'model-response',
    },
    deepseek: {
      name: 'DeepSeek',
      composer: 'textarea#chat-input, textarea[placeholder*="DeepSeek" i], textarea[name="search"], textarea',
      send: null,
      toggles: { deepThink: 'DeepThink', search: 'Search' },
      signInPages: /^https:\/\/(chat\.deepseek\.com\/sign_(in|up)|accounts\.google\.com)/,
      async session() {
        return location.pathname.startsWith('/sign_') ? 'out' : 'unknown';
      },
      freshChat: () => !document.querySelector('.ds-markdown'),
      replySelector: '.ds-markdown',
      jsonDoneMs: 15_000,
      refusal: /server is busy|servers are busy|usage (has )?(reached|hit).{0,20}limit|reached.{0,30}limit|try again later/i,
    },
    // grok.com, looked at signed out on 2026-12-03: the box is a TipTap editor ("Message Grok") that
    // takes typed text whole; signed out, it takes the message but shows a "Sign up" card instead of
    // an answer, so a signed-out page is caught before sending. The reply's names come from grok.com's
    // own code (assistant-message, composer-stop, the "Copy response" / "Good response" buttons).
    grok: {
      name: 'Grok',
      composer: 'div.ProseMirror[contenteditable="true"], [contenteditable="true"][aria-label*="Grok" i], [contenteditable="true"][role="textbox"]',
      send: 'button[data-testid="chat-submit"], button[type="submit"][aria-label="Send"]',
      signInPages: /^https:\/\/(grok\.com\/sign-(in|up)|accounts\.x\.ai|accounts\.google\.com|appleid\.apple\.com|x\.com\/i\/oauth|api\.x\.com\/oauth)/,
      async session() {
        if (/^\/sign-(in|up)/.test(location.pathname)) return 'out';
        // Only a signed-out page has these: its own Settings button, the "Sign in" link, the "Sign up" card.
        if (document.querySelector('[data-testid="anon-settings-button"], [data-testid="anon-paywall-sign-up-card"], a[href^="/sign-in"]')) return 'out';
        return document.querySelector('[aria-label^="Account menu"]') ? 'in' : 'unknown';
      },
      freshChat: () => !document.querySelector('[data-testid="user-message"], [data-testid="assistant-message"]'),
      replySelector: '[data-testid="assistant-message"]',
      streamingSelector: 'button[data-testid="composer-stop"]',
      refusal: /usage limit|chat limit|hit your .{0,20}limit|heavy usage|temporarily unavailable|too many requests|try again later/i,
    },
  };

  /** Not this application's fault: the site cannot be used now. */
  class Unavailable extends Error {
    constructor(message) {
      super(message);
      this.unavailable = true;
    }
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * A message to Romva Apply's background. After the extension is reloaded or
   * updated, a tab still running the old copy of this script is cut off from it
   * ("Extension context invalidated"), and Chrome would list each send as an
   * error: such a send is dropped instead.
   */
  function tell(message) {
    try {
      const sent = chrome.runtime.sendMessage(message);
      if (sent && typeof sent.catch === 'function') sent.catch(() => {});
    } catch {
      // Cut off from the extension: there is no one to tell.
    }
  }

  /** Resolves on the next change to the page, or after `ms` — not slowed down in a background tab. */
  function nextChange(ms) {
    return new Promise((resolve) => {
      let timer;
      const observer = new MutationObserver(() => {
        observer.disconnect();
        clearTimeout(timer);
        resolve();
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
      timer = setTimeout(() => {
        observer.disconnect();
        resolve();
      }, ms);
    });
  }

  async function until(check, ms, step = 500) {
    const end = Date.now() + ms;
    for (;;) {
      const value = await check();
      if (value || Date.now() > end) return value;
      await nextChange(step);
    }
  }

  const visible = (el) => Boolean(el && (el.offsetParent !== null || el.getClientRects().length));

  // ------------------------------------------------------------------ the message box
  function fill(site, text, how) {
    const editor = document.querySelector(site.composer);
    if (!editor) return '';
    const isField = editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT';
    editor.focus();
    // A tool pill (ChatGPT's Web search) stays: only what follows it is replaced.
    const pill = isField || !site.toolPill ? null : editor.querySelector(site.toolPill);
    if (isField) {
      editor.select();
      document.execCommand('delete');
    } else if (pill) {
      const after = document.createRange();
      after.setStartAfter(pill);
      after.setEnd(editor, editor.childNodes.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(after);
      if (after.toString().trim()) document.execCommand('delete');
      else selection.collapseToEnd();
    } else {
      document.execCommand('selectAll');
      document.execCommand('delete');
    }
    if (how === 'insert') {
      document.execCommand('insertText', false, text);
    } else if (isField) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value').set;
      setter.call(editor, text);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }
    return isField ? editor.value : editor.innerText;
  }

  /** What the message box holds now. */
  function boxText(site) {
    const editor = document.querySelector(site.composer);
    if (!editor) return '';
    return editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT' ? editor.value : editor.innerText;
  }

  /**
   * The box's text once it has stopped changing. Not the text just after typing: Gemini's box
   * takes a paste a moment later, and cuts typed text back to its first line a moment later.
   */
  async function settledText(site, quietMs = 1200, maxMs = 6000) {
    const end = Date.now() + maxMs;
    let last = boxText(site);
    let since = Date.now();
    while (Date.now() < end) {
      await nextChange(250);
      const now = boxText(site);
      if (now !== last) {
        last = now;
        since = Date.now();
      } else if (Date.now() - since >= quietMs) {
        break;
      }
    }
    return boxText(site);
  }

  async function typeIn(site, text) {
    const length = (value) => value.replace(/\s+/g, '').length;
    let kept = 0;
    for (const how of site.typeWith ?? ['insert', 'set']) {
      fill(site, text, how);
      kept = length(String(await settledText(site)));
      if (kept >= length(text) * 0.95) return;
    }
    throw new Error(
      `Could not type the whole prompt into ${site.name} (its box kept ${kept} of ${length(text)} characters): its page may have changed.`,
    );
  }

  function pressEnter(el) {
    el.focus();
    for (const type of ['keydown', 'keypress', 'keyup']) {
      el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
  }

  async function send(site) {
    const editor = document.querySelector(site.composer);
    if (!site.send) {
      // No send button to name (DeepSeek): Enter in the message box.
      await sleep(500);
      pressEnter(editor);
      return;
    }
    const clicked = await until(() => {
      const button = Array.from(document.querySelectorAll(site.send)).find(
        (b) => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true',
      );
      if (!button) return false;
      button.click();
      return true;
    }, 15_000);
    if (!clicked && editor) pressEnter(editor);
  }

  // ------------------------------------------------------------------ the site's switches
  const press = (el) => {
    const o = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o));
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.click();
  };
  const key = (el, k) => {
    el.focus();
    for (const type of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(type, { key: k, code: k, bubbles: true, cancelable: true }));
  };
  const text = (el) => ((el && el.innerText) || '').trim();

  /** DeepSeek's DeepThink / Search: 'done', 'clicked' or 'unknown' (left alone rather than turned the wrong way). */
  function toggle(label, on) {
    const wanted = label.toLowerCase();
    const button = Array.from(document.querySelectorAll('button, [role="button"], .ds-toggle-button')).find(
      (el) => el.offsetParent !== null && (el.innerText || '').trim().toLowerCase() === wanted,
    );
    if (!button) return 'unknown';
    const pressed = button.getAttribute('aria-pressed');
    const name = String(button.className || '');
    const isOn = pressed === 'true' || name.includes('--selected');
    if (!isOn && pressed !== 'false' && !name.includes('toggle-button')) return 'unknown';
    if (isOn === on) return 'done';
    button.click();
    return 'clicked';
  }

  /**
   * ChatGPT's mode (Chat / Work), model and thinking effort, chosen in its
   * message box in every new chat (chatgpt.com puts a new chat back on its
   * default). What cannot be chosen is left as it is: { problems }.
   */
  async function pickModel(site, { mode = '', model = '', effort = '' }) {
    const wanted = { mode: String(mode).trim().toLowerCase(), model: String(model).trim().toLowerCase(), effort: String(effort).trim().toLowerCase() };
    const problems = [];
    const trigger = () => document.querySelector(site.modelPicker);
    const modes = () => Array.from(document.querySelectorAll(`${site.modeGroup} button`));
    const modeOn = () => text(modes().find((b) => b.getAttribute('aria-pressed') === 'true')) || 'Chat';
    if (wanted.mode && modeOn().toLowerCase() !== wanted.mode) {
      if (!modes().some((b) => text(b).toLowerCase() === wanted.mode)) {
        problems.push(`there is no ${mode} mode${modes().length ? '' : ' in this chat (a temporary chat has none)'}`);
      } else {
        for (let i = 0; i < 4 && modeOn().toLowerCase() !== wanted.mode; i += 1) {
          const button = modes().find((b) => text(b).toLowerCase() === wanted.mode);
          if (button) press(button);
          await until(() => modeOn().toLowerCase() === wanted.mode, 1500, 100);
        }
        if (modeOn().toLowerCase() === wanted.mode) await sleep(800);
        else problems.push(`it did not switch to ${mode} mode`);
      }
    }
    if (!wanted.model && !wanted.effort) return { problems };
    if (!(await until(trigger, 10_000, 200))) return { problems: [...problems, 'its model menu was not found'] };
    const found = () => {
      const button = trigger();
      return button && button.id
        ? document.querySelector(`[role="menu"][data-state="open"][aria-labelledby="${CSS.escape(button.id)}"]`)
        : null;
    };
    const open = async () => {
      for (let i = 0; i < 6 && !found(); i += 1) {
        if (trigger()) press(trigger());
        if (await until(found, 1500, 100)) break;
      }
      return found();
    };
    const name = (radio) => text(radio.querySelector('span') || radio).split('\n')[0].trim();
    const radios = () => Array.from(found()?.querySelectorAll('[role="menuitemradio"]') ?? []);
    // Chat mode's menu calls "GPT-6.2 Sol" plain "GPT-6.2" (2026-12-23): taken when the full name is not there.
    const radio = () => {
      const called = (n) => radios().find((r) => name(r).toLowerCase() === n);
      return called(wanted.model) || (wanted.model.endsWith(' sol') ? called(wanted.model.slice(0, -4)) : undefined);
    };
    const power = () => found()?.querySelector('[aria-label="Power"]');
    const level = () => {
      const p = power();
      const status = p && document.getElementById((p.getAttribute('aria-describedby') || '').split(' ')[0]);
      return text(status || found()?.querySelector('[role="status"]')).split(',')[0].trim();
    };
    const close = async () => {
      const menu = found();
      if (!menu) return;
      key(menu.contains(document.activeElement) ? document.activeElement : menu, 'Escape');
      await until(() => !found(), 2000, 100);
    };
    if (!(await open())) return { problems: [...problems, 'its model menu did not open'] };
    try {
      if (wanted.model) {
        const target = radio();
        if (!target) {
          problems.push(`it has no model ${model} in ${modeOn()} mode (it has: ${radios().map(name).join(', ')})`);
        } else if (target.getAttribute('aria-checked') !== 'true') {
          if (target.closest('[inert]')) {
            const viewToggle = found().querySelector('[data-model-picker-view-toggle]');
            if (viewToggle) press(viewToggle);
            await until(() => !radio()?.closest('[inert]'), 2000, 100);
          }
          press(radio() ?? target);
          const picked = await until(() => radio()?.getAttribute('aria-checked') === 'true' || !found(), 3000, 100);
          if (!picked || !((await open()) && radio()?.getAttribute('aria-checked') === 'true')) {
            problems.push(`it did not take ${model}`);
          }
        }
      }
      if (wanted.effort) {
        const ALIASES = { instant: 'none', light: 'low', 'extra high': 'xhigh' };
        const FALLBACK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
        const order = () => {
          const keys = Array.from(trigger()?.querySelectorAll('[data-reasoning-effort]') ?? []).map((el) => el.getAttribute('data-reasoning-effort'));
          return keys.length ? keys : FALLBACK;
        };
        const keyOf = (label) => ALIASES[label.toLowerCase()] ?? label.toLowerCase();
        const now = () => trigger()?.getAttribute('data-selected-reasoning-effort') || keyOf(level());
        const rank = (k) => order().indexOf(k);
        const want = rank(keyOf(wanted.effort));
        if (!(await open()) || !power()) {
          problems.push('it has no thinking effort to choose');
        } else if (want >= 0) {
          const step = async (k) => {
            const before = `${now()}|${level()}`;
            key(power(), k);
            return until(() => `${now()}|${level()}` !== before, 1500, 100);
          };
          for (let i = 0; i < 10 && rank(now()) < want && (await step('ArrowRight')); i += 1);
          for (let i = 0; i < 10 && rank(now()) > want && (await step('ArrowLeft')); i += 1);
        }
      }
      return { problems };
    } finally {
      await close();
    }
  }

  /**
   * Claude's model (Opus, Sonnet, Haiku…) and Extended thinking, chosen in its
   * message box in every new chat. Found by the names claude.ai shows, not its
   * inner names (which change); what cannot be chosen is left as it is.
   */
  async function pickClaude({ model = '', thinking }) {
    const problems = [];
    const wanted = String(model).trim().toLowerCase();
    // "opus 5.5" → "opus": a newer version of the same family is taken when the exact one is gone.
    const family = wanted.split(/\s+/)[0] || '';
    const MODEL_WORDS = /\b(opus|sonnet|haiku|fable)\b/i;
    const trigger = () =>
      document.querySelector('[data-testid="model-selector-dropdown"]') ||
      Array.from(document.querySelectorAll('button[aria-haspopup="menu"], button[aria-haspopup="listbox"]')).find(
        (b) => visible(b) && MODEL_WORDS.test(text(b)) && text(b).length < 60,
      ) ||
      null;
    const menus = () => Array.from(document.querySelectorAll('[role="menu"], [role="listbox"]')).filter(visible);
    const items = () =>
      menus().flatMap((m) => Array.from(m.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]'))).filter(visible);
    const first = (el) => text(el).split('\n')[0].trim();
    const current = () => text(trigger()).toLowerCase();
    const open = async (button) => {
      for (let i = 0; i < 4 && !menus().length; i += 1) {
        if (button()) press(button());
        if (await until(() => menus().length, 1500, 100)) break;
      }
      return menus().length > 0;
    };
    const close = async () => {
      for (let i = 0; i < 3 && menus().length; i += 1) {
        const menu = menus()[menus().length - 1];
        key(menu.contains(document.activeElement) ? document.activeElement : menu, 'Escape');
        await until(() => !menus().includes(menu), 1500, 100);
      }
    };

    if (wanted) {
      if (!(await until(trigger, 10_000, 200))) problems.push('its model menu was not found');
      else if (!current().includes(wanted)) {
        if (!(await open(trigger))) problems.push('its model menu did not open');
        else {
          const find = (words) => items().find((el) => text(el).toLowerCase().includes(words));
          let item = find(wanted);
          if (!item) {
            // The other models may be behind "More models".
            const more = items().find((el) => /more models/i.test(text(el)));
            if (more) {
              press(more);
              item = await until(() => find(wanted), 2000, 100);
            }
          }
          if (!item && family) item = find(family);
          if (!item) {
            problems.push(`it has no model ${model} (it has: ${items().map(first).filter(Boolean).join(', ') || 'nothing'})`);
          } else {
            press(item);
            await until(() => !menus().length || current().includes(family), 3000, 100);
          }
          await close();
          if (item && !current().includes(family)) problems.push(`it did not take ${model}`);
        }
      }
    }

    if (typeof thinking === 'boolean') {
      const label = /extended thinking/i;
      const named = (el) => label.test(`${el.getAttribute('aria-label') || ''} ${text(el)}`);
      const isOn = (el) => {
        const control = el.matches('[role="switch"], input[type="checkbox"]') ? el : el.querySelector('[role="switch"], input[type="checkbox"]');
        const state = control?.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked') ?? control?.getAttribute('data-state');
        if (control && control.type === 'checkbox') return control.checked;
        if (state === 'true' || state === 'checked' || state === 'on') return true;
        if (state === 'false' || state === 'unchecked' || state === 'off') return false;
        return null;
      };
      const flip = async (el) => {
        const before = isOn(el);
        if (before === null) return 'unknown';
        if (before === thinking) return 'done';
        press(el);
        return (await until(() => isOn(el) === thinking, 2000, 100)) ? 'done' : 'failed';
      };
      // A switch in the message box itself, else in the model menu, else in the tools menu.
      let result = 'missing';
      const direct = Array.from(document.querySelectorAll('button[aria-pressed], [role="switch"]')).find((el) => visible(el) && named(el));
      if (direct) result = await flip(direct);
      const tools = () =>
        document.querySelector('[data-testid="input-menu-tools"]') ||
        Array.from(document.querySelectorAll('button[aria-haspopup="menu"]')).find(
          (b) => visible(b) && /tools|search and tools/i.test(b.getAttribute('aria-label') || ''),
        ) ||
        null;
      for (const button of [trigger, tools]) {
        if (result !== 'missing' || !button()) continue;
        if (await open(button)) {
          const item = items().find(named);
          if (item) result = await flip(item);
          await close();
        }
      }
      if (result === 'missing') problems.push('its Extended thinking switch was not found');
      else if (result !== 'done') problems.push(`it did not turn Extended thinking ${thinking ? 'on' : 'off'}`);
    }
    return { problems };
  }

  // ------------------------------------------------------------------ the answer
  function readAnswer(site, marker) {
    let anchor = null;
    let headingText = '';
    if (site.replySelector) {
      const replies = document.querySelectorAll(site.replySelector);
      anchor = replies[replies.length - 1] || null;
    }
    if (!anchor && site.replyHeading) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (site.replyHeading.test(node.nodeValue || '')) anchor = node;
      }
      headingText = anchor ? (anchor.nodeValue || '').trim() : '';
    }
    const inReply = (el) =>
      !anchor || anchor === el || (anchor.contains && anchor.contains(el)) || Boolean(anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    const pres = Array.from(document.querySelectorAll('pre')).filter(inReply).map((p) => p.innerText || '');
    let tail = '';
    if (anchor && anchor.nodeType === Node.ELEMENT_NODE) {
      tail = anchor.innerText || '';
    } else {
      const body = document.body.innerText || '';
      const mark = headingText || marker;
      const at = body.lastIndexOf(mark);
      tail = at >= 0 ? body.slice(at + mark.length) : '';
    }
    const buttons = Array.from(document.querySelectorAll('button'));
    const label = (b) => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''}`.trim();
    // ChatGPT's lightweight page: Send and Stop are one button (data-stop-label), and only its stop
    // icon tells which it is now, so that button is read by the icon, never by its label.
    const stopIcon = (b) => b.querySelector('[data-composer-stop-icon]');
    const streaming =
      buttons.some((b) =>
        stopIcon(b)
          ? !stopIcon(b).hidden
          : b.hasAttribute('data-stop-label')
            ? b.getAttribute('aria-label') === b.getAttribute('data-stop-label')
            : /\bstop\b|stop[-_ ]?(generating|streaming|response|button)/i.test(label(b)),
      ) ||
      Boolean(site.streamingSelector && document.querySelector(site.streamingSelector));
    const lightReply = anchor && anchor.closest ? anchor.closest('[data-message-role="assistant"]') : null;
    const finished =
      Boolean(lightReply && lightReply.hasAttribute('data-message-complete')) ||
      buttons
        .filter(inReply)
        .some(
          (b) =>
            /^(copy|read aloud|more actions|redo|retry|show more options|good response|bad response|give (positive|negative) feedback)\b/i.test(label(b)) &&
            !/^copy (message|code|prompt)\b/i.test(label(b)),
        );
    return { pres, tail, streaming, finished, reply: Boolean(anchor) };
  }

  /** The answer's JSON-looking part: the last code block holding `{…}`, else the reply's text. */
  const answerText = (answer) => ([...answer.pres].reverse().find((t) => t.includes('{') && t.includes('}')) ?? answer.tail).trim();

  // The page's own words around an answer, a whole line each: headings, the thinking line, the composer's buttons.
  const PAGE_WORDS =
    /^(latest response|chatgpt said:?|you said:?|(chatgpt|claude|gemini|grok|deepseek)( is ai and)? can make mistakes.*|thinking\W*|(thought|reasoned|worked) for .{1,40}|auto|instant|minimal|light|low|medium|standard|high|extra high|xhigh|max|ultra|extended|pro|chat|work|gpt-[\w. -]{1,20}|ask anything|search|web search|temporary chat|share|copy|retry|sources)$/i;
  /** What is left of a reply without them ('' = the page shows no answer yet). */
  const withoutPageWords = (value) =>
    value
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !PAGE_WORDS.test(line))
      .join('\n');

  /**
   * Is this an answer at all? 2026-12-23: a signed-in ChatGPT page with no reply element this file knows was read
   * from its text, and "Latest response / High" (a heading and the thinking button) went to romva as the proposal,
   * before the answer was there: any Copy button on such a page counted as the answer's end.
   *   - a question that asks for an ===END=== line: the answer has it (or a reply seen as one, still for 10 s without it);
   *   - no reply element found: only whole JSON, or a text that has held still for 10 s.
   */
  function isAnswer(answer, reply, still, wantsEnd) {
    if (!withoutPageWords(reply)) return false;
    if (wantsEnd) return /===END===/.test(reply) || (answer.reply && still >= FINISHED_HOLD_MS);
    return answer.reply || wholeJson(reply) || still >= FINISHED_HOLD_MS;
  }

  function wholeJson(value) {
    for (const candidate of [value, value.slice(value.indexOf('{'), value.lastIndexOf('}') + 1)]) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return true;
      } catch {
        // Next.
      }
    }
    return false;
  }

  // ChatGPT on High effort can take 10–15 minutes for a whole Resume: one that slow still finishes.
  const ANSWER_TIMEOUT_MS = 20 * 60_000;
  const NO_SIGN_MS = 120_000;
  const FINISHED_HOLD_MS = 10_000;

  async function ask(task) {
    const site = SITES[task.site];
    if (!site) throw new Error(`Unknown AI site: ${task.site}`);
    const choice = task.options?.choice ?? {};

    // The message box, else the site cannot be used.
    if (!(await until(() => visible(document.querySelector(site.composer)), 30_000))) {
      if (site.signInPages.test(location.href) || signInButton()) throw new Unavailable(`${site.name} is not signed in. Sign in in this Chrome window.`);
      // romva.space's Telegram alert tells these apart: "verify human chatgpt" / "not working chatgpt · did not load".
      if (humanCheck()) throw new Unavailable(`${site.name} wants a "verify you are human" check. Do it in its tab.`);
      throw new Unavailable(`${site.name} did not load. Look at its tab (sign in, or a "verify you are human" check).`);
    }
    let state = await site.session();
    if (state === 'unknown' && signInButton()) state = 'out';
    if (state === 'out') {
      // ChatGPT says "signed out" for a moment while it renews its session: asked once more.
      await sleep(5000);
      if ((await site.session()) === 'out') throw new Unavailable(`${site.name} is not signed in. Sign in in this Chrome window.`);
    }
    if (!(await until(() => site.freshChat(), 20_000))) throw new Unavailable(`${site.name} did not open a new, empty chat.`);

    if (site.modelPicker && (choice.mode || choice.model || choice.effort)) {
      const result = await Promise.race([pickModel(site, choice), sleep(45_000).then(() => ({ problems: ['choosing the model took too long'] }))]);
      if (result.problems?.length) tell({ type: 'betaU:ai-note', text: `${site.name}: ${result.problems.join('; ')} — asking with what is chosen` });
    }
    if (task.site === 'claude' && (choice.model || typeof choice.thinking === 'boolean')) {
      const result = await Promise.race([pickClaude(choice), sleep(45_000).then(() => ({ problems: ['choosing the model took too long'] }))]);
      if (result.problems?.length) tell({ type: 'betaU:ai-note', text: `${site.name}: ${result.problems.join('; ')} — asking with what is chosen` });
    }
    if (task.options?.webSearch && site.searchPill) await until(() => document.querySelector(site.searchPill), 5000);
    for (const [name, label] of Object.entries(site.toggles ?? {})) {
      const on = typeof choice[name] === 'boolean' ? choice[name] : task.options?.webSearch ? true : null;
      if (on !== null) toggle(label, on);
    }

    const marker = `Request ${crypto.randomUUID()}`;
    const wantsEnd = /===END===/.test(String(task.message || ''));
    await typeIn(site, `${task.message}\n\n${marker}`);
    await send(site);

    const deadline = Date.now() + ANSWER_TIMEOUT_MS;
    let sawStreaming = false;
    let last = '';
    let stableSince = Date.now();
    let finishedSince = 0;
    while (Date.now() < deadline) {
      await nextChange(1000);
      const answer = readAnswer(site, marker);
      sawStreaming ||= answer.streaming;
      finishedSince = answer.finished && !answer.streaming ? finishedSince || Date.now() : 0;
      const seen = JSON.stringify([answer.pres, answer.tail, answer.finished]);
      if (seen !== last) {
        last = seen;
        stableSince = Date.now();
        // The end buttons are up but the page text keeps changing (2026-12-21: a long ChatGPT
        // answer in a scrolling code block never held still): taken once the buttons held 10 s.
        const reply = answerText(answer);
        if (finishedSince && Date.now() - finishedSince >= FINISHED_HOLD_MS && isAnswer(answer, reply, 0, wantsEnd)) {
          tell({ type: 'betaU:ai-note', text: `${site.name}: the answer was finished but its text kept changing on the page; taken after ${FINISHED_HOLD_MS / 1000} s (${reply.length} characters).` });
          return reply;
        }
        continue;
      }
      if (answer.streaming) continue;
      const reply = answerText(answer);
      const still = Date.now() - stableSince;
      if (answer.finished && still >= 2000 && isAnswer(answer, reply, still, wantsEnd)) return reply;
      if (site.jsonDoneMs && answer.reply && still >= site.jsonDoneMs && wholeJson(reply)) return reply;
      if (site.refusal && still >= 15_000 && reply.length < 400 && !wholeJson(reply) && site.refusal.test(reply)) {
        throw new Unavailable(`${site.name} did not answer: ${reply.slice(0, 200)}`);
      }
      if (!/\{[\s\S]*\}/.test(reply)) continue;
      if (answer.reply && sawStreaming && still >= 2000 && wholeJson(reply)) return reply;
      if (still >= NO_SIGN_MS && (answer.reply || answer.pres.length > 0)) return reply;
    }
    throw new Error(`${site.name} had not finished answering after ${ANSWER_TIMEOUT_MS / 60_000} minutes.`);
  }

  window.__betaUAsk = async (task) => {
    try {
      const answer = await ask(task);
      tell({ type: 'betaU:ai-answer', taskId: task.id, answer });
    } catch (error) {
      tell({
        type: 'betaU:ai-error',
        taskId: task.id,
        reason: error?.message || String(error),
        unavailable: Boolean(error?.unavailable),
      });
    }
  };
})();
