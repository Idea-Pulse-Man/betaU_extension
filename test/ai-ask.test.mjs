// node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

test('the AI-tab code is altv’s, with betaU’s own message names', () => {
  const ours = read('../lib/ai-ask.js');
  assert.match(ours, /^\/\/ Made by tools\/sync-ai-ask\.mjs/);
  for (const name of ['__romvaMakerAsk', "'maker-answer'", "'maker-error'", "'maker-note'"]) assert.ok(!ours.includes(name), name);
  for (const name of ['window.__betaUAsk', "'betaU:ai-answer'", "'betaU:ai-error'", "'betaU:ai-note'"]) assert.ok(ours.includes(name), name);
  const altv = fileURLToPath(new URL('../../altv/ai-ask.js', import.meta.url));
  if (existsSync(altv)) {
    // Not changed by hand: the same as altv's but for the names (run tools/sync-ai-ask.mjs after altv changes).
    const theirs = readFileSync(altv, 'utf8').replace(/\r\n/g, '\n');
    const back = ours
      .split('\n')
      .slice(2)
      .join('\n')
      .split('window.__betaUAsk').join('window.__romvaMakerAsk')
      .split("type: 'betaU:ai-answer'").join("type: 'maker-answer'")
      .split("type: 'betaU:ai-error'").join("type: 'maker-error'")
      .split("type: 'betaU:ai-note'").join("type: 'maker-note'");
    assert.equal(back, theirs);
  }
});

test('the romva page can hand betaU a search’s id only', () => {
  const bridge = read('../romva-bridge.js');
  assert.match(bridge, /TASK_ID = \/\^\[0-9a-f-\]\{36\}\$\/i/);
  assert.ok(!/event\.data\.(question|message|site)/.test(bridge), 'the page never hands betaU a question');
  const manifest = JSON.parse(read('../manifest.json'));
  const scripts = manifest.content_scripts.find((c) => c.js.includes('romva-bridge.js'));
  assert.deepEqual(scripts.matches.filter((m) => m.startsWith('https://')), ['https://romva.space/*', 'https://www.romva.space/*']);
});
