// lib/mail-send.js on stand-in compose pages (2.5.0): does the letter go in once, is Send pressed, is the outcome right?
//
//   node test/mail-send-page.mjs
//
// The pages are made up (no real Gmail or Outlook here): a Gmail-like one (g_editable body, subjectbox, a Send button
// whose tip names Ctrl-Enter, "Message sent" with #link_undo / #link_vsm after it), an Outlook-like one (an editor that
// takes pastes itself, a Send button by its label, the compose page closing), and one that refuses with an error box.
// Needs puppeteer-core (PUPPETEER_CORE, or ../backend/node_modules) and Chrome (CHROME).
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const puppeteer = require(process.env.PUPPETEER_CORE || path.resolve(here, '../../backend/node_modules/puppeteer-core'));
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const script = readFileSync(path.resolve(here, '../lib/mail-send.js'), 'utf8');

const LETTER = 'Hi Justin, I can build your sales dashboard in two weeks. Best Regards, Alex Smith';
const HTML =
  '<!doctype html><html><head><title>t</title><style>p{color:red}</style></head><body style="margin:0;">' +
  '<p>Hi Justin,</p><p>I can build your sales dashboard in two weeks.</p><p>Best Regards,<br>Alex Smith</p>' +
  '<div data-romva-footer="1">Alex Smith, Poland<br>12 Main St</div></body></html>';
const task = (extra = {}) => ({ id: '00000000-0000-4000-8000-000000000001', from: 'alex@gmail.com', to: 'justin@acme.com', subject: 'Your sales dashboard', html: HTML, text: LETTER, undoWaitMs: 200, ...extra });

const GMAIL = `<!doctype html><title>Compose Mail - alex@gmail.com - Gmail</title>
<div><span email="justin@acme.com">Justin</span></div>
<input name="subjectbox" value="Your sales dashboard">
<div g_editable="true" contenteditable="true" style="width:600px;height:300px"><div class="gmail_signature">-- my signature</div></div>
<div role="button" id="send" data-tooltip="Send \u202a(Ctrl-Enter)\u202c" style="width:80px;height:30px">Send</div>
<script>
  let down = false;
  const send = document.getElementById('send');
  send.addEventListener('mousedown', () => { down = true; });
  send.addEventListener('mouseup', () => {
    if (!down) return;
    window.sentBody = document.querySelector('[g_editable]').innerText;
    document.querySelector('[g_editable]').remove();
    setTimeout(() => { document.body.insertAdjacentHTML('beforeend', '<span id="link_undo" style="display:inline-block;width:40px;height:20px">Undo</span><span id="link_vsm">View message</span>'); }, 300);
    setTimeout(() => document.getElementById('link_undo').remove(), 1200);
  });
</script>`;

const OUTLOOK = `<!doctype html><title>Mail - Alex Smith - Outlook</title>
<div title="justin@acme.com">Justin</div>
<input aria-label="Add a subject" value="Your sales dashboard">
<div id="body" contenteditable="true" role="textbox" style="width:600px;height:300px"></div>
<button aria-label="Send" title="Send (Ctrl+Enter)">Send</button>
<script>
  const body = document.getElementById('body');
  body.addEventListener('paste', (event) => {
    event.preventDefault();
    const html = event.clipboardData.getData('text/html');
    setTimeout(() => body.insertAdjacentHTML('afterbegin', html), 100);
  });
  document.querySelector('button').addEventListener('click', () => {
    window.sentBody = body.innerText;
    document.getElementById('body').parentNode.removeChild(body);
  });
</script>`;

const REFUSES = `<!doctype html><title>Compose Mail - alex@gmail.com - Gmail</title>
<input name="subjectbox" value="">
<div g_editable="true" contenteditable="true" style="width:600px;height:300px"></div>
<div role="button" data-tooltip="Send (Ctrl-Enter)" style="width:80px;height:30px">Send</div>
<script>
  document.querySelector('[role=button]').addEventListener('click', () => {
    document.body.insertAdjacentHTML('beforeend', '<div role="alertdialog" style="width:300px;height:80px">Error: Please specify at least one recipient.</div>');
  });
</script>`;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, userDataDir: mkdtempSync(path.join(tmpdir(), 'betau-mail-')), args: ['--no-first-run'] });
let failed = 0;
const check = (name, ok, state) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(state)}`);
};
const count = (text, part) => String(text || '').split(part).length - 1;

async function runOn(html, t) {
  const page = await browser.newPage();
  await page.setContent(html);
  await page.addScriptTag({ content: script });
  const result = await page.evaluate((one) => window.__betaUSend(one), t);
  const state = await page.evaluate(() => ({ sent: window.sentBody ?? null, subject: document.querySelector('input')?.value ?? null }));
  await page.close();
  return { result, ...state };
}

try {
  const gmail = await runOn(GMAIL, task());
  check('Gmail-like: the letter goes in once, above the signature; Send pressed; sent after the Undo time', gmail.result.ok === true && count(gmail.sent, 'sales dashboard in two weeks') === 1 && gmail.sent.indexOf('Hi Justin') < gmail.sent.indexOf('my signature') && gmail.sent.includes('12 Main St'), gmail);

  const wrong = await runOn(GMAIL, task({ from: 'other@gmail.com' }));
  check('Gmail signed in as another account: not sent, sign-in asked', wrong.result.ok === false && wrong.result.signIn === true && /signed in as alex@gmail.com/.test(wrong.result.error) && wrong.sent === null, wrong.result);

  const outlook = await runOn(OUTLOOK, task({ from: 'alex@outlook.com' }));
  check('Outlook-like: its own paste puts the letter in once; Send by its label; sent when the compose page closes', outlook.result.ok === true && outlook.result.how === 'pasted' && count(outlook.sent, 'sales dashboard in two weeks') === 1, outlook);

  const refused = await runOn(REFUSES, task());
  check('the page refuses (its error box): not sent, its words told, Send was pressed', refused.result.ok === false && refused.result.pressed === true && /at least one recipient/.test(refused.result.error) && refused.subject === 'Your sales dashboard', refused.result);
} finally {
  await browser.close();
}
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
