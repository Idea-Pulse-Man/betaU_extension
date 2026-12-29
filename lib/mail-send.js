/*
 * betaU 2.5.0, in Gmail's or Outlook's compose page (mail.js puts it there): one email from the mail signed in in
 * this Chrome (romva's Apply, PLAN.md §1 phase 3).
 *
 *   1. Waits for the compose page; Gmail: the account in the page's title must be the mailbox romva names.
 *   2. To and Subject come in the page's address; the Subject is set again when the page lost it.
 *   3. The letter goes in as HTML: as a paste (the editor's own way, so it keeps the look), else as inserted HTML,
 *      else written into the box; each only when the one before put nothing in (never twice).
 *   4. Presses Send (its button, else Ctrl+Enter) and waits until the page shows the email went (the compose page
 *      closes, or Gmail's "Message sent"), or says why not (its error box).
 *   5. Waits while the site can still take it back ("Undo"), so closing the window cannot stop it.
 *
 * Says how it went with runtime messages ('betaU:mail-progress', 'betaU:mail-result'); window.__betaUSend(task)
 * also returns it (test/mail-send-page.mjs runs it on stand-in pages).
 */
(function () {
  'use strict';
  if (window.__betaUSend) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const flat = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const area = (el) => {
    const box = el.getBoundingClientRect();
    return box.width * box.height;
  };

  async function waitFor(find, ms, step = 250) {
    const end = Date.now() + ms;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }

  function tell(message) {
    try {
      const sent = chrome.runtime.sendMessage(message);
      if (sent && typeof sent.catch === 'function') sent.catch(() => {});
    } catch {
      // A stand-in page (the test): no extension to tell.
    }
  }

  /** The message box: Gmail's editable body, else the biggest editable box on the page (Outlook's body). */
  function bodyBox() {
    const gmail = Array.from(document.querySelectorAll('[g_editable="true"][contenteditable="true"], div[aria-label="Message Body"][contenteditable="true"]')).find(visible);
    if (gmail) return gmail;
    const boxes = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(visible);
    return boxes.sort((a, b) => area(b) - area(a))[0] || null;
  }

  /** The letter's HTML for the box: what is inside its <body>, in a block with the body's own style. */
  function letterHtml(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    doc.querySelectorAll('script, style, title, meta, link, base').forEach((node) => node.remove());
    const inner = doc.body.innerHTML.trim();
    const style = doc.body.getAttribute('style');
    return style ? `<div style="${style.replace(/"/g, '&quot;')}">${inner}</div>` : inner;
  }

  /** The address is in the To field: Gmail's chip, a field's value, a label, or the page's text. */
  function hasRecipient(to) {
    const lower = String(to || '').toLowerCase();
    if (!lower) return false;
    const quoted = CSS.escape(lower);
    if (document.querySelector(`[email="${quoted}"], [data-hovercard-id="${quoted}"]`)) return true;
    if (Array.from(document.querySelectorAll('input, textarea')).some((el) => String(el.value || '').toLowerCase().includes(lower))) return true;
    if (Array.from(document.querySelectorAll('[aria-label], [title]')).some((el) => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase().includes(lower))) return true;
    return flat(document.body.innerText).toLowerCase().includes(lower);
  }

  /** The Subject field: Gmail's, one already holding the subject, or one named so. */
  function subjectField(subject) {
    const gmail = document.querySelector('input[name="subjectbox"]');
    if (gmail) return gmail;
    const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
    return (
      inputs.find((el) => el.value === subject) ||
      inputs.find((el) => /subject/i.test(`${el.name} ${el.id} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''}`)) ||
      null
    );
  }

  /** A field's value as if typed (the page's own code hears it). */
  function setValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** The caret at the top of the box (before a signature the site put in). */
  function caretAtTop(box) {
    box.focus();
    const range = document.createRange();
    range.setStart(box, 0);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  /** Puts the letter in once: a paste, else inserted HTML, else written into the box. Null: it would not go in. */
  async function putLetter(box, task) {
    const html = letterHtml(task.html);
    const before = flat(box.innerText).length;
    const wanted = Math.max(1, Math.min(200, Math.floor(flat(task.text).length / 2)));
    const isIn = () => flat(box.innerText).length - before >= wanted;
    caretAtTop(box);
    try {
      const data = new DataTransfer();
      data.setData('text/html', html);
      data.setData('text/plain', String(task.text || ''));
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    } catch {
      // No paste in this page: the next way.
    }
    if (await waitFor(isIn, 1500, 150)) return 'pasted';
    caretAtTop(box);
    try {
      document.execCommand('insertHTML', false, html);
    } catch {
      // The next way.
    }
    if (await waitFor(isIn, 1000, 150)) return 'inserted';
    box.insertAdjacentHTML('afterbegin', html);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    if (await waitFor(isIn, 1000, 150)) return 'written';
    return null;
  }

  /** The Send button: the one whose tip names Ctrl+Enter (Gmail, Outlook, in any language), else one called Send. */
  function sendButton() {
    const buttons = Array.from(document.querySelectorAll('[role="button"], button')).filter(visible);
    const tip = (el) => `${el.getAttribute('data-tooltip') || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
    return (
      buttons.find((el) => /(ctrl|strg|⌘)\s*[-+]?\s*enter/i.test(tip(el))) ||
      buttons.find((el) => /^\s*send\b/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-tooltip') || el.textContent || '')) ||
      null
    );
  }

  /** A click as a person makes it (the page listens for the mouse going down and up). */
  function press(el) {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      const Kind = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
    }
  }

  function ctrlEnter(box) {
    for (const type of ['keydown', 'keyup']) {
      box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true, cancelable: true }));
    }
  }

  const DIALOGS = '[role="alertdialog"], [role="dialog"][aria-modal="true"]';

  /** A box the page opened after Send (no recipient, an address it does not know…): its words. `known`: there before. */
  function errorBox(known) {
    const box = Array.from(document.querySelectorAll(DIALOGS)).find((el) => !known.has(el) && visible(el) && flat(el.innerText));
    return box ? flat(box.innerText).slice(0, 300) : null;
  }

  /**
   * Until the email went, or the page said why not. Gmail: its "Message sent" note (Undo · View message), or the
   * compose page gone for 10 seconds with no error; Outlook: its compose page gone.
   */
  function wentOut(box, gmail, known) {
    let goneAt = 0;
    return waitFor(
      () => {
        const error = errorBox(known);
        if (error) return { error };
        if (gmail && document.querySelector('#link_vsm, #link_undo')) return { sent: true };
        if (visible(box)) return null;
        if (!gmail) return { sent: true };
        goneAt = goneAt || Date.now();
        return Date.now() - goneAt > 10_000 ? { sent: true } : null;
      },
      45_000,
      300,
    );
  }

  async function run(task) {
    const gmail = location.hostname === 'mail.google.com' || Boolean(document.querySelector('[g_editable="true"]'));
    const site = gmail ? 'Gmail' : 'Outlook';
    const progress = (text, pressed = false) => tell({ type: 'betaU:mail-progress', taskId: task.id, text, pressed });

    const box = await waitFor(bodyBox, 45_000, 300);
    if (!box) return { ok: false, error: `${site}'s compose page did not open. Is ${task.from} signed in in this Chrome?`, signIn: true };
    if (gmail) {
      const signed = (document.title.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [])[0];
      if (signed && task.from && signed.toLowerCase() !== String(task.from).toLowerCase()) {
        return { ok: false, error: `Gmail in this Chrome is signed in as ${signed}, not ${task.from}. Sign in as ${task.from} in this window, then press Apply again.`, signIn: true };
      }
    }
    if (!(await waitFor(() => hasRecipient(task.to), 5000))) progress(`${task.to} is not seen in the To field; ${site} will refuse to send if it is empty.`);
    const subject = subjectField(task.subject);
    if (subject && subject.value !== task.subject) setValue(subject, task.subject);

    const how = await putLetter(box, task);
    if (!how) return { ok: false, error: `The letter could not be put in ${site}'s message box.` };
    progress(`The letter is in (${how}).`);
    await sleep(800);

    const button = sendButton();
    const known = new Set(document.querySelectorAll(DIALOGS));
    progress(button ? 'Pressing Send.' : 'No Send button seen: pressing Ctrl+Enter.', true);
    if (button) press(button);
    else ctrlEnter(box);
    const outcome = await wentOut(box, gmail, known);
    if (!outcome) return { ok: false, error: `Send was pressed, but ${site} did not show the email going out. Look in the Sent folder before sending again.`, pressed: true };
    if (outcome.error) return { ok: false, error: `${site} said: ${outcome.error}`, pressed: true };
    // The site can take an email back for a few seconds ("Undo"): the window stays until that is over.
    if (gmail) await waitFor(() => !visible(document.querySelector('#link_undo')), 35_000, 500);
    else await sleep(Number.isFinite(task.undoWaitMs) ? task.undoWaitMs : 11_000);
    return { ok: true, how };
  }

  window.__betaUSend = async function (task) {
    let result;
    try {
      result = await run(task);
    } catch (error) {
      result = { ok: false, error: `betaU's work in the page failed: ${error && error.message ? error.message : String(error)}` };
    }
    tell({ type: 'betaU:mail-result', taskId: task.id, ...result });
    return result;
  };
})();
