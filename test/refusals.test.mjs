// 3.1.2: what a watch does when Upwork refuses, from the log of 2026-12-23. watch.js and gql.js run
// with a made-up Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../lib/upwork-parse.js';
import '../lib/upwork-api.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const URL1 = 'https://www.upwork.com/nx/search/jobs?q=x';

/** The worker, watching tab 1. `found`: what the search gives; `page`: { signedOut, landsOn, gone }. */
function worker(found, page = {}) {
  const store = { watches: { 1: { tabId: 1, url: URL1, mode: 'api', queue: [], open: {}, saved: 0, failed: 0, ...page.watch } } };
  const did = { reloads: 0, alarms: [], log: [], opened: [], stopped: [] };
  const on = { addListener() {} };
  let at = URL1;
  const chrome = {
    alarms: { create: async (name) => void did.alarms.push(name), clear: async () => {}, get: async () => null, onAlarm: on },
    runtime: { onMessage: on, onStartup: on, onInstalled: on },
    commands: { onCommand: on },
    scripting: {
      executeScript: async ({ world }) => {
        if (page.throws) throw new Error(page.throws);
        return [{ result: world === 'MAIN' ? 'page' : Boolean(page.signedOut) }];
      },
    },
    tabs: {
      onUpdated: on, onRemoved: on, onActivated: on,
      get: async () => (page.gone ? Promise.reject(new Error('No tab')) : { id: 1, url: at, status: 'complete' }),
      reload: async () => void (did.reloads += 1),
      update: async (_id, { url }) => void (url && (did.opened.push(url), (at = page.landsOn || url))),
      sendMessage: async () => null,
    },
  };
  const names = {
    chrome,
    session: { get: async () => structuredClone(store), set: async (v) => void Object.assign(store, structuredClone(v)) },
    log: async (kind, text) => void did.log.push(text),
    apiSearch: async () => found,
    noteExpired: async () => {},
    tabLoaded: async () => {},
    searchKey: (u) => u,
    keepUrl: async () => {},
    setTimeout: (f) => void queueMicrotask(f),
    importScripts: () => {},
    P: globalThis.BetaUParse,
  };
  const w = new Function(...Object.keys(names), `${read('watch.js')}
    pageLabel = () => 'Search'; stopOneWatch = async (id, why) => { did.push(why); };
    return { apiRefresh, refreshPage };`.replace('did.push', 'globalThis.__stopped.push'));
  globalThis.__stopped = did.stopped;
  return { ...w(...Object.values(names)), did, store };
}

test('refusals: three quick tries, then only at the watch’s own checks, and no line for each', async () => {
  const b = worker({ ok: false, expired: true, why: 'refused' });
  for (let i = 0; i < 11; i += 1) await b.apiRefresh(1);
  assert.equal(b.did.alarms.length, 3);
  assert.equal(b.did.log.length, 3);
  assert.match(b.did.log[2], /only at each check/);
});

test('Cloudflare’s check on the page is left alone to be clicked', async () => {
  const b = worker({ ok: false, expired: true, why: 'refused' }, { watch: { cloudflareAt: Date.now() - 60_000 } });
  await b.apiRefresh(1);
  assert.deepEqual([b.did.reloads, b.did.alarms.length], [0, 0]);
});

test('signed out: the sign-in page once; still there, the watch waits as signed out; signed in, back to the search', async () => {
  const out = worker({ ok: false, expired: true, why: 'refused' }, { signedOut: true, watch: { authFails: 1 }, landsOn: 'https://www.upwork.com/ab/account-security/login' });
  await out.apiRefresh(1);
  assert.match(out.did.opened[0], /login\?redir=%2Fnx%2Fsearch%2Fjobs%3Fq%3Dx$/);
  assert.deepEqual(out.did.stopped, ['signed out of Upwork']);
  const back = worker({ ok: false, expired: true, why: 'refused' }, { signedOut: true, watch: { authFails: 1 }, landsOn: 'https://www.upwork.com/nx/find-work/' });
  await back.apiRefresh(1);
  assert.equal(back.did.opened[1], URL1);
  assert.deepEqual(back.did.stopped, []);
  assert.equal(back.store.watches[1].signingInAt, undefined);
  // Refused again right after: reloaded, not sent to the sign-in page again.
  await back.apiRefresh(1);
  assert.deepEqual([back.did.opened.length, back.did.reloads], [2, 1]);
});

test('an error page is not a tab that is gone', async () => {
  const b = worker(null, { throws: 'Frame with ID 0 is showing error page' });
  await b.refreshPage(1, 'soft');
  assert.deepEqual([b.did.reloads, b.did.stopped], [1, []]);
  const gone = worker(null, { throws: 'No tab with id: 1', gone: true });
  await gone.refreshPage(1, 'soft');
  assert.deepEqual(gone.did.stopped, ['the watched tab is gone']);
});

test('a private job is skipped, never saved as “Access denied”', () => {
  assert.match(globalThis.BetaUParse.problem({ upworkId: '~02', title: 'Access denied' }), /private or gone/);
  assert.equal(globalThis.BetaUParse.problem({ upworkId: '~02', title: 'Fix access denied errors' }), null);
  const refused = new Function(`${read('gql.js').match(/^function refused[\s\S]*?^}/m)[0]}; return refused;`)();
  const r = refused({ tries: [{ status: 200, errors: 'This job is private. Only freelancers invited by client can view this job.' }, { status: 401 }] });
  assert.ok(r.isPrivate && !r.expired);
  assert.ok(refused({ tries: [], error: 'x', errorPage: true }).errorPage);
});
