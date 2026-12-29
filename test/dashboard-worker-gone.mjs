// The dashboard while Chrome stops and starts betaU's worker (3.1.5): nothing uncaught, the screen stays.
//
//   node test/dashboard-worker-gone.mjs [another popup.js]
//
// Needs puppeteer-core (PUPPETEER_CORE, or ../backend/node_modules) and Chrome (CHROME).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const puppeteer = require(process.env.PUPPETEER_CORE || path.resolve(root, '../backend/node_modules/puppeteer-core'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer((req, res) => {
  const name = decodeURIComponent(req.url.split('?')[0]).slice(1);
  try {
    const file = name === 'popup.js' && process.argv[2] ? process.argv[2] : path.join(root, name);
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, userDataDir: mkdtempSync(path.join(tmpdir(), 'betau-dash-')), args: ['--no-first-run'] });
const tab = await browser.newPage();
const uncaught = [];
const alerts = [];
tab.on('pageerror', (e) => uncaught.push(e.message));
tab.on('dialog', (d) => (alerts.push(d.message()), d.accept()));
await tab.evaluateOnNewDocument(() => {
  const NONE = 'Could not establish connection. Receiving end does not exist.';
  const CLOSED = 'A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received';
  window.gone = NONE;
  window.asked = [];
  window.CLOSED = CLOSED;
  const on = { addListener() {} };
  const status = {
    user: { email: 'someone@example.com' }, token: { label: 'x', expiresAt: '2099-01-01' }, settings: { server: 'https://romva.space', maxTabs: 1, reloadMinutes: 10, openGapSeconds: 4, apiReloadMinutes: 5, apiOpenGapSeconds: 30, refreshMethod: 'page', openIn: 'preview', keepWatching: true },
    filters: [], watches: [], restoring: [], signIn: { noted: false }, maxWatches: 6, waiting: [], today: 3, lastJob: null, log: [], board: [],
  };
  window.chrome = {
    runtime: {
      sendMessage: async ({ type }) => {
        window.asked.push(type);
        if (window.gone) throw new Error(window.gone);
        return type === 'betaU:status' ? structuredClone(status) : { ok: true };
      },
      getManifest: () => ({ version: '0' }), getURL: (p) => p,
    },
    tabs: { query: async () => [], onActivated: on, onRemoved: on, onUpdated: on },
    windows: { update: async () => {} },
    storage: { local: { get: async (d) => (typeof d === 'object' ? d : {}), set: async () => {} }, onChanged: on },
  };
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const see = () => tab.evaluate(() => ({ main: !document.getElementById('main').hidden, signin: !document.getElementById('signin').hidden, today: document.getElementById('today').textContent }));
const checks = [];
const check = (name, ok, got) => checks.push(ok) && console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : JSON.stringify(got));

await tab.goto(`http://127.0.0.1:${server.address().port}/popup.html`);
await wait(1800);
await tab.evaluate(() => (window.gone = null));
await wait(3500);
let s = await see();
check('opened while the worker is gone: drawn once it is back', s.main && !s.signin && s.today === '3 saved today', s);
await tab.evaluate(() => (window.gone = window.CLOSED));
await wait(9500);
s = await see();
check('worker stopped before it answers: the screen stays, and says so', s.main && !s.signin && /starting again/.test(s.today), s);
await tab.evaluate(() => ((window.asked = []), document.getElementById('signout').click()));
await wait(500);
const asked = await tab.evaluate(() => window.asked.filter((t) => t === 'betaU:sign-out').length);
check('a button is not sent twice, and its failure is said', asked === 1 && alerts.length === 1, { asked, alerts });
await tab.evaluate(() => (window.gone = null));
await wait(4500);
s = await see();
check('back to normal by itself', s.main && s.today === '3 saved today', s);
check('nothing uncaught', !uncaught.length, [...new Set(uncaught)]);
await browser.close();
server.close();
process.exit(checks.every(Boolean) ? 0 : 1);
