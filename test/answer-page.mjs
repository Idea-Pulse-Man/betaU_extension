// ChatGPT's signed-in page with no reply element betaU knows (real case, 2026-12-23): is the answer taken, and only it?
//
//   node test/answer-page.mjs [another ai-ask.js]
//
// The stand-in page shows "Latest response" and the composer's "High" button at once, its Copy button too, and the
// answer 5 s later. Before 3.1.1 "Latest response\n\nHigh" went to romva as the proposal.
// Needs puppeteer-core (PUPPETEER_CORE, or ../backend/node_modules) and Chrome (CHROME).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const puppeteer = require(process.env.PUPPETEER_CORE || path.resolve(here, '../../backend/node_modules/puppeteer-core'));
const script = readFileSync(process.argv[2] || path.resolve(here, '../lib/ai-ask.js'), 'utf8');

const PROPOSAL = 'Answer between a line ===BEGIN=== and a line ===END===.';
const TEXT = '===BEGIN===\nHi Justin,\nHigh quality work.\n===END===';
const CASES = [
  { name: 'proposal, unknown page', message: PROPOSAL, answer: TEXT, element: false, want: /Hi Justin[\s\S]*===END===/ },
  { name: 'proposal, known page', message: PROPOSAL, answer: TEXT, element: true, want: /^===BEGIN===[\s\S]*===END===$/ },
  { name: 'known page, no ===END=== line written', message: PROPOSAL, answer: 'Hi Justin,\nHigh quality work.', element: true, want: /^Hi Justin,\s+High quality work\.$/ },
  { name: 'JSON search, unknown page', message: 'Answer as JSON.', answer: '{"people": [{"name": "Abby"}]}', element: false, want: /\{"people"[\s\S]*\}/ },
];
const page = `<!doctype html><title>ChatGPT</title><main><h4 class="sr">Your question</h4><div id="q" style="white-space:pre-wrap"></div><div id="a"></div></main>
<textarea name="prompt" style="width:300px;height:60px"></textarea><button aria-label="Send message">Send</button><button>High</button>
<script>
  const { answer, element } = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const box = document.querySelector('textarea');
  document.querySelector('[aria-label="Send message"]').onclick = () => {
    if (!box.value) return;
    q.textContent = box.value; box.value = '';
    a.innerHTML = '<h4>Latest response</h4><div id="r" style="white-space:pre-wrap"' + (element ? ' data-message-role="assistant"' : '') + '></div><button aria-label="Copy response"></button>';
    setTimeout(() => { document.getElementById('r').textContent = answer; }, 5000);
  };
</script>`;
const server = createServer((req, res) => {
  res.writeHead(req.url.startsWith('/api/') ? 404 : 200, { 'content-type': 'text/html' });
  res.end(req.url.startsWith('/api/') ? '' : page);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, userDataDir: mkdtempSync(path.join(tmpdir(), 'betau-answer-')), args: ['--no-first-run'] });

const results = await Promise.all(
  CASES.map(async ({ name, message, answer, element, want }) => {
    const context = await browser.createBrowserContext();
    const tab = await context.newPage();
    await tab.goto(`http://127.0.0.1:${server.address().port}/#${encodeURIComponent(JSON.stringify({ answer, element }))}`);
    const got = await tab.evaluate(
      async (code, text) => {
        const said = new Promise((resolve) => {
          window.chrome = { runtime: { sendMessage: (m) => void (/answer$|error$/.test(m.type) && resolve(m.answer ?? `error: ${m.reason}`)) } };
        });
        (0, eval)(code);
        void window.__betaUAsk({ id: 't', site: 'chatgpt', message: text });
        return Promise.race([said, new Promise((resolve) => setTimeout(() => resolve('nothing in 40 s'), 40_000))]);
      },
      script,
      message,
    );
    const ok = want.test(got);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(got)}`);
    return ok;
  }),
);
await browser.close();
server.close();
process.exit(results.every(Boolean) ? 0 : 1);
