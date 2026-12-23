import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../logs.js', import.meta.url), 'utf8');

/** logs.js with a made-up Chrome storage and romva. */
function betaU(store, api) {
  const local = {
    get: async (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])),
    set: async (values) => void Object.assign(store, structuredClone(values)),
  };
  const chrome = { alarms: { get: async () => ({}), create: async () => {}, onAlarm: { addListener() {} } } };
  return new Function('local', 'chrome', 'api', 'signedIn', 'LOG_MAX', `${src}; return { log, sendLogs };`)(local, chrome, api, async () => store.auth || null, 400);
}
const refuse = (status) => async () => {
  throw Object.assign(new Error('no'), { status });
};

test('every log line goes to romva once, the older ones first, each with its own user', async () => {
  const store = { auth: { user: { id: 'u1' } }, log: [{ at: 2, kind: 'info', text: 'old 2' }, { at: 1, kind: 'info', text: 'old 1' }] };
  const sent = [];
  const b = betaU(store, async (path, { body }) => void sent.push(body));
  // Written at the same moment: all are kept.
  await Promise.all(Array.from({ length: 350 }, (_, i) => b.log('info', `line ${i}`, { url: 'https://x' })));
  await b.sendLogs();
  const lines = sent.flatMap((s) => s.entries);
  assert.equal(sent.length, 2);
  assert.equal(lines.length, 352);
  assert.deepEqual(lines.slice(0, 3).map((l) => l.text), ['old 1', 'old 2', 'line 0']);
  assert.equal(new Set(lines.map((l) => l.n)).size, 352);
  assert.ok(!('u' in lines[5]));
  assert.equal(sent[0].install, sent[1].install);
  assert.equal(store.logOut.length, 0);
  assert.equal(store.log.length, 352);
  // Another user signs in: the first one's waiting line stays for them.
  await b.log('info', 'of u1');
  store.auth = { user: { id: 'u2' } };
  await b.log('info', 'of u2');
  await b.sendLogs();
  assert.deepEqual(sent.at(-1).entries.map((l) => l.text), ['of u2']);
  assert.deepEqual(store.logOut.map((l) => l.text), ['of u1']);
});

test('lines wait while romva is away or older; refused ones do not block the rest', async () => {
  const store = { auth: { user: { id: 'u1' } } };
  await betaU(store, refuse(undefined)).log('info', 'a');
  await betaU(store, refuse(undefined)).sendLogs();
  assert.equal(store.logOut.length, 1);
  assert.ok(!store.logRetryAt);
  await betaU(store, refuse(403)).sendLogs();
  assert.equal(store.logOut.length, 1);
  assert.ok(store.logRetryAt > Date.now());
  store.logRetryAt = 0;
  await betaU(store, refuse(400)).sendLogs();
  assert.equal(store.logOut.length, 0);
});
