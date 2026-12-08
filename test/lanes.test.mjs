// node --test test/*.test.mjs
// 2.1.0: the quick find's two lanes (its own AI's window, and the backup) and the line's order (ai.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../ai.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
// From laneSite to the end of inLine.
const body = source.match(/\nconst laneSite = [\s\S]*?\nfunction inLine\(list, item\) \{\n[\s\S]*?\n\}\n/);
assert.ok(body, 'the lanes are in ai.js');
const NAMES = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', grok: 'Grok' };
const { laneSite, laneName, lanesOf, laneUsable, inLine } = new Function(
  'aiName',
  `${body[0]}; return { laneSite, laneName, lanesOf, laneUsable, inLine };`,
)((site) => NAMES[site] || site);

const job = (id, source = 'watch', extra = {}) => ({ job: { upworkId: id, title: id }, source, ask: { site: 'gemini' }, ...extra });
const windowBackup = { site: 'chatgpt', via: 'window', choice: {} };
const keyBackup = { site: 'chatgpt', via: 'key' };

test('a job without a backup has one lane: its own AI', () => {
  assert.deepEqual(lanesOf(job('a')), ['main']);
  assert.equal(laneSite(job('a'), 'main'), 'gemini');
});

test('with a backup, two lanes; a lane that could not answer is not tried again', () => {
  const item = job('a', 'watch', { backup: windowBackup });
  assert.deepEqual(lanesOf(item), ['main', 'backup']);
  assert.equal(laneSite(item, 'backup'), 'chatgpt');
  assert.deepEqual(lanesOf({ ...item, tried: ['main'] }), ['backup']);
  assert.deepEqual(lanesOf({ ...item, tried: ['main', 'backup'] }), []);
});

test('a paused AI (signed out, a check) cannot take a job; a key always can', () => {
  const item = job('a', 'watch', { backup: windowBackup });
  assert.equal(laneUsable(item, 'main', ['gemini']), false);
  assert.equal(laneUsable(item, 'backup', ['gemini']), true);
  assert.equal(laneUsable(item, 'backup', ['chatgpt']), false);
  assert.equal(laneUsable(job('b', 'watch', { backup: keyBackup }), 'backup', ['chatgpt', 'gemini']), true);
});

test('the backup is named as such in the log and the Waiting jobs card', () => {
  assert.equal(laneName(job('a', 'watch', { backup: windowBackup }), 'backup'), 'ChatGPT (backup)');
  assert.equal(laneName(job('a', 'watch', { backup: keyBackup }), 'backup'), 'ChatGPT (backup, your API key)');
  assert.equal(laneName(job('a', 'watch', { backup: keyBackup }), 'main'), 'Gemini');
});

test('a job saved by hand goes ahead of the watch’s jobs, after the other ones saved by hand', () => {
  const ids = (list) => list.map((w) => w.job.upworkId);
  let list = [job('w1'), job('w2')];
  list = inLine(list, job('h1', 'page'));
  assert.deepEqual(ids(list), ['h1', 'w1', 'w2']);
  list = inLine(list, job('h2', 'page'));
  assert.deepEqual(ids(list), ['h1', 'h2', 'w1', 'w2']);
  list = inLine(list, job('w3'));
  assert.deepEqual(ids(list), ['h1', 'h2', 'w1', 'w2', 'w3']);
  assert.deepEqual(ids(inLine([], job('h3', 'page'))), ['h3']);
  assert.deepEqual(ids(inLine([job('h0', 'page')], job('h4', 'page'))), ['h0', 'h4']);
});
