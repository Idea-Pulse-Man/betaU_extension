// An AI's chat page in a hidden window: does its answer get drawn? (2.4.0, lib/ai-render-shim.js)
//
//   node test/hidden-ai-window.mjs
//
// A stand-in chat page draws its answer word by word in animation frames, as Gemini does.
// A copy of betaU runs the shim on it (its matches + http://127.0.0.1/*). Checks:
//   1. hidden tab, not betaU's    → the answer stops (Chrome draws no frames: the stall, reproduced)
//   2. hidden tab, marked betaU's → the whole answer is drawn, and the page says it is shown
// Needs puppeteer-core (PUPPETEER_CORE, or ../backend/node_modules) and Chrome (CHROME).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const puppeteer = require(process.env.PUPPETEER_CORE || path.resolve(here, '../../backend/node_modules/puppeteer-core'));
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

// The extension, with the shim also on the local page.
const extension = mkdtempSync(path.join(tmpdir(), 'betau-shim-'));
cpSync(path.resolve(here, '..'), extension, { recursive: true, filter: (p) => !/[\\/](test|\.git)([\\/]|$)/.test(p.slice(path.resolve(here, '..').length)) });
const manifest = JSON.parse(readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
manifest.content_scripts.find((c) => c.js.includes('lib/ai-render-shim.js')).matches.push('http://127.0.0.1/*');
writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest, null, 2));

const ANSWER = '{"people": [{"name": "Abby Harris", "role": "poster"}]}';
const page = `<!doctype html><title>chat</title><model-response></model-response><script>
  const words = ${JSON.stringify(ANSWER)}.split(' ');
  window.start = () => {
    let i = 0;
    const step = () => {
      document.querySelector('model-response').textContent = words.slice(0, ++i).join(' ');
      if (i < words.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
</script>`;
const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(page);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/app`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  pipe: true,
  enableExtensions: [extension],
  userDataDir: mkdtempSync(path.join(tmpdir(), 'betau-hidden-')),
  args: ['--no-first-run'],
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (name, ok, state) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(state)}`);
};

try {
  const front = (await browser.pages())[0] || (await browser.newPage());
  await front.goto('about:blank');
  for (const marked of [false, true]) {
    const tab = await browser.newPage();
    await front.bringToFront();
    await tab.goto(url);
    await tab.evaluate((mark) => {
      if (mark) document.documentElement.setAttribute('data-betau-ask', '');
      window.start();
    }, marked);
    await sleep(4000);
    const state = await tab.evaluate(() => ({
      text: document.querySelector('model-response').textContent,
      saysHidden: document.hidden,
      shim: Boolean(window.__betaURenderShim),
    }));
    if (!marked) check('hidden, not betaU’s: the answer stops (the stall)', state.shim && state.text !== ANSWER, state);
    else check('hidden, betaU’s: the whole answer is drawn and the page says it is shown', state.text === ANSWER && state.saysHidden === false, state);
    await tab.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
