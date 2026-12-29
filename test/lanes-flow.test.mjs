// node --test test/*.test.mjs
// 2.1.0: the quick find's backup, end to end in betaU's own worker (background.js + ai.js) with a
// stand-in Chrome and romva: the backup takes a job while the quick find's AI asks another, a job
// that AI could not answer in 5 minutes goes to the backup, a job saved by hand goes ahead of the
// watch's, and a backup with a key is asked through romva.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const DIR = fileURLToPath(new URL('..', import.meta.url));
const settle = async () => {
  for (let i = 0; i < 60; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** chrome.storage's get: keys as an object of defaults, a string, a list, or null. */
function area() {
  const data = {};
  return {
    data,
    get: async (keys) => {
      if (keys == null) return structuredClone(data);
      if (typeof keys === 'string') keys = [keys];
      const out = {};
      if (Array.isArray(keys)) for (const k of keys) out[k] = data[k] === undefined ? undefined : structuredClone(data[k]);
      else for (const [k, d] of Object.entries(keys)) out[k] = data[k] === undefined ? d : structuredClone(data[k]);
      return out;
    },
    set: async (values) => {
      Object.assign(data, structuredClone(values));
    },
    remove: async (keys) => {
      for (const k of [].concat(keys)) delete data[k];
    },
  };
}

function worker({ backup, answerFails = 0, sentTo = null }) {
  const listeners = {};
  const calls = [];
  const windows = [];
  const asked = [];
  const saved = [];
  const runs = [];
  /** Any Chrome call not stood in for: does nothing (an event's addListener is kept). */
  const any = (path) =>
    new Proxy(
      (...args) => {
        if (path.endsWith('.addListener')) (listeners[path.slice(0, -'.addListener'.length)] ??= []).push(args[0]);
        calls.push(path);
        return Promise.resolve(undefined);
      },
      { get: (t, k) => (k === 'then' || typeof k === 'symbol' ? undefined : any(`${path}.${String(k)}`)) },
    );
  const local = area();
  const session = area();
  let nextId = 100;
  const stand = {
    storage: { local, session },
    runtime: { getManifest: () => ({ version: '2.1.0' }), getURL: (p) => `chrome-extension://x/${p}`, id: 'x' },
    windows: {
      create: async (opts) => {
        const id = (nextId += 1);
        const tabId = (nextId += 1);
        windows.push({ id, tabId, url: opts.url, focused: opts.focused });
        return { id, tabs: [{ id: tabId }] };
      },
      remove: async (id) => {
        const w = windows.find((x) => x.id === id);
        if (w) w.closed = true;
      },
    },
    tabs: { get: async (id) => ({ id, status: 'complete' }), query: async () => [] },
    scripting: {
      executeScript: async ({ target, func, args, files }) => {
        // The AI's site sent its window to a page betaU may not work in.
        if (sentTo && windows.find((x) => x.tabId === target.tabId)?.url.includes('gemini')) throw new Error(`Cannot access contents of url "${sentTo}". Extension manifest must request permission to access this host.`);
        if (files) return [{ result: undefined }];
        if (args && args[0] && args[0].message) asked.push({ tabId: target.tabId, task: args[0] });
        // The window's snapshot when 5 minutes are up.
        if (!args) return [{ result: { shown: 'hidden', focused: false, path: '/app', asked: 1, replies: 0, last: '', box: 0, stop: false, ended: false } }];
        return [{ result: undefined }];
      },
    },
  };
  const chrome = new Proxy(stand, {
    get: (t, k) =>
      k in t
        ? new Proxy(t[k], { get: (o, kk) => (kk in o ? o[kk] : any(`${String(k)}.${String(kk)}`)) })
        : any(String(k)),
  });
  const romva = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    const reply = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (path === '/api/upwork/quick-find/question') {
      return reply({ ask: { site: 'gemini', level: 'light', question: `Q ${body.job.upworkId}`, retry: 'R', choice: {} }, why: null, ...(backup ? { backup } : {}) });
    }
    if (path === '/api/upwork/quick-find/run' && body.backup) {
      const id = `run-${body.job.upworkId}`;
      runs.push({ id, job: body.job.upworkId });
      return reply({ run: { id, site: backup.site }, why: null });
    }
    if (path.startsWith('/api/upwork/quick-find/run/')) return reply({ status: 'done', site: backup.site, answer: PEOPLE });
    if (path === '/api/upwork/jobs') {
      for (const job of body.jobs) saved.push({ id: job.upworkId, source: job.source, quickFind: job.quickFind });
      return reply({ created: 1, jobs: body.jobs.map((j) => ({ id: j.upworkId })) });
    }
    if (path === '/api/upwork/ai-tasks/next') return reply({ task: null });
    if (path.endsWith('/answer') && answerFails > 0) {
      answerFails -= 1;
      return reply({}, 502);
    }
    const task = path.match(/^\/api\/upwork\/ai-tasks\/(p\d+)$/);
    if (task) return reply({ id: task[1], site: 'chatgpt', auto: false, kind: 'proposal', step: 2, question: `Q ${task[1]}`, webSearch: false, status: 'waiting' });
    return reply({});
  };
  const ctx = vm.createContext({
    chrome,
    fetch: romva,
    console,
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    structuredClone,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 50)).unref?.(),
    clearTimeout,
    AbortSignal,
    setInterval: () => 0,
    clearInterval: () => undefined,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
  });
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...files) => {
    for (const file of files) vm.runInContext(readFileSync(`${DIR}/${file}`, 'utf8'), ctx, { filename: file });
  };
  void local.set({ auth: { token: 'rmu_test', user: { id: 'u1' } } });
  ctx.importScripts('background.js');
  const message = async (msg) => {
    for (const listen of listeners['runtime.onMessage'] || []) listen(msg, {}, () => undefined);
    await settle();
  };
  return { ctx, local, session, windows, asked, saved, runs, message };
}

const PEOPLE = JSON.stringify({ client_name: 'Justin', company: { name: 'Acme', website: 'acme.com' }, people: [{ name: 'Justin Reed', role: 'ceo' }] });
const job = (id, extra = {}) => ({ upworkId: id, url: `https://www.upwork.com/jobs/${id}`, title: `Job ${id}`, clientName: 'Justin', ...extra });
const asking = async (w) => Object.fromEntries(Object.entries((await w.session.get({ aiTasks: {} })).aiTasks).map(([, s]) => [s.site, `${s.item.job.upworkId}:${s.lane}`]));
const line = async (w) => (await w.session.get({ preSave: [] })).preSave.map((i) => i.job.upworkId);
const answer = (w, id, text = PEOPLE) => w.message({ type: 'betaU:ai-answer', taskId: `job:${id}`, answer: text });

test('the backup (another AI’s window) takes a job while Gemini asks another; then the line goes on', async () => {
  const w = worker({ backup: { site: 'chatgpt', via: 'window', level: 'light', choice: {} } });
  await settle();
  for (const id of ['~01', '~02', '~03']) await w.ctx.saveJob(job(id), 'watch');
  await settle();
  assert.deepEqual(await asking(w), { gemini: '~01:main', chatgpt: '~02:backup' });
  assert.deepEqual(await line(w), ['~03']);
  // Each window asks its own job: Gemini's with romva's question, ChatGPT's (the backup) too.
  assert.deepEqual(
    w.asked.map((a) => [a.task.site, a.task.message]),
    [['gemini', 'Q ~01'], ['chatgpt', 'Q ~02']],
  );
  const board = (await w.local.get({ board: {} })).board;
  assert.equal(board['~03'].state, 'queued');
  assert.equal(board['~02'].state, 'asking');
  assert.match(board['~02'].note, /ChatGPT .*backup: Gemini is busy/);

  // Gemini answers: ~01 is saved with its find, and ~03 takes Gemini's window.
  await answer(w, '~01');
  assert.deepEqual(w.saved.map((s) => [s.id, s.quickFind?.site]), [['~01', 'gemini']]);
  assert.deepEqual(await asking(w), { gemini: '~03:main', chatgpt: '~02:backup' });
  await answer(w, '~02');
  assert.deepEqual(w.saved.map((s) => [s.id, s.quickFind?.site]), [['~01', 'gemini'], ['~02', 'chatgpt']]);
});

test('a job Gemini did not answer in 5 minutes goes to the backup (not saved without an answer)', async () => {
  const w = worker({ backup: { site: 'chatgpt', via: 'window', level: 'light', choice: {} } });
  await settle();
  // No client name on the page: before 2.1.0 a watch's job like this was skipped when Gemini did not answer.
  await w.ctx.saveJob(job('~11', { clientName: null }), 'watch');
  await settle();
  assert.deepEqual(await asking(w), { gemini: '~11:main' });
  const { aiTasks } = await w.session.get({ aiTasks: {} });
  Object.values(aiTasks).find((s) => s.site === 'gemini').startedAt -= 6 * 60_000;
  await w.session.set({ aiTasks });
  await w.ctx.takeNextTask();
  await settle();
  assert.deepEqual(await asking(w), { chatgpt: '~11:backup' });
  assert.equal(w.windows.find((x) => x.url.includes('gemini')).closed, true);
  const log = (await w.local.get({ log: [] })).log.map((e) => e.text);
  assert.ok(log.some((t) => /^Gemini at 5 minutes \(Job ~11\): page hidden .*0 answer\(s\).*the box is empty/.test(t)), log.join('\n'));
  assert.ok(log.includes('Gemini did not answer about Job ~11: asking ChatGPT (backup) instead.'), log.join('\n'));
  await answer(w, '~11');
  assert.deepEqual(w.saved.map((s) => [s.id, s.quickFind?.site, Boolean(s.quickFind?.answer)]), [['~11', 'chatgpt', true]]);
});

test('3.1.4: a Google account that may not use Gemini: one window, the backup takes the jobs, Gemini waits', async () => {
  const w = worker({ backup: { site: 'chatgpt', via: 'window', level: 'light', choice: {} }, sentTo: 'https://myaccount.google.com/restrictions/280?continue=https://gemini.google.com/app' });
  await settle();
  for (const id of ['~15', '~16']) await w.ctx.saveJob(job(id, { clientName: null }), 'watch');
  await settle();
  const gemini = w.windows.filter((x) => x.url.includes('gemini'));
  assert.deepEqual(gemini.map((x) => x.closed), [true]);
  assert.deepEqual(await asking(w), { chatgpt: '~16:backup' });
  assert.deepEqual(await line(w), ['~15']);
  assert.deepEqual(w.saved, []);
  const log = (await w.local.get({ log: [] })).log.map((e) => e.text);
  assert.ok(log.some((t) => /^Gemini: Google does not let this Chrome’s Google account use Gemini .*Sign in to Gemini with another/.test(t)), log.join('\n'));
});

test('a job saved by hand goes ahead of the watch’s jobs in the line', async () => {
  const w = worker({ backup: null });
  await settle();
  for (const id of ['~21', '~22', '~23']) await w.ctx.saveJob(job(id), 'watch');
  await settle();
  assert.deepEqual(await asking(w), { gemini: '~21:main' });
  assert.deepEqual(await line(w), ['~22', '~23']);
  await w.ctx.saveJob(job('~24'), 'page');
  await settle();
  assert.deepEqual(await line(w), ['~24', '~22', '~23']);
  // Saved by hand while the watch's copy waits: it moves ahead too, and is the user's now.
  await w.ctx.saveJob(job('~23'), 'page');
  await settle();
  assert.deepEqual(await line(w), ['~24', '~23', '~22']);
  const { preSave } = await w.session.get({ preSave: [] });
  assert.equal(preSave.find((i) => i.job.upworkId === '~23').source, 'page');
  assert.equal((await w.local.get({ board: {} })).board['~23'].read, 'hand');
});

test('a backup with a key: romva asks with it while Gemini asks another job, one at a time', async () => {
  const w = worker({ backup: { site: 'chatgpt', via: 'key' } });
  await settle();
  for (const id of ['~31', '~32', '~33']) await w.ctx.saveJob(job(id), 'watch');
  await settle();
  assert.deepEqual(await asking(w), { gemini: '~31:main' });
  assert.deepEqual(w.runs.map((r) => r.job), ['~32']);
  assert.deepEqual(await line(w), ['~33']);
  await w.ctx.pollApiRuns();
  await settle();
  assert.deepEqual(w.saved.map((s) => [s.id, s.quickFind?.site, s.quickFind?.via]), [['~32', 'chatgpt', 'api']]);
  // The key is free again: the next job goes to it (Gemini still asks ~31).
  assert.deepEqual(w.runs.map((r) => r.job), ['~32', '~33']);
  assert.deepEqual(await line(w), []);
});

test('3.0.0: two proposal steps on ChatGPT run at once, each in its own window', async () => {
  const w = worker({ backup: null });
  await settle();
  await w.message({ type: 'betaU:ai-task', taskId: 'p1' });
  await w.message({ type: 'betaU:ai-task', taskId: 'p2' });
  const open = w.windows.filter((x) => x.url.startsWith('https://chatgpt.com/'));
  assert.equal(open.length, 2);
  assert.deepEqual(w.asked.map((a) => a.task.id).sort(), ['p1', 'p2']);
  await w.message({ type: 'betaU:ai-answer', taskId: 'p1', answer: '===BEGIN===\nHi\n===END===' });
  assert.deepEqual(open.map((x) => Boolean(x.closed)), [true, false]);
});

test('3.0.2: a hand-in romva fails is tried again, and the window closes', async () => {
  const w = worker({ backup: null, answerFails: 1 });
  await settle();
  await w.message({ type: 'betaU:ai-task', taskId: 'p1' });
  await w.message({ type: 'betaU:ai-answer', taskId: 'p1', answer: '===BEGIN===\nHi\n===END===' });
  for (let i = 0; i < 20 && !w.windows[0].closed; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(w.windows[0].closed, true);
  assert.ok(w.local.data.log.some((e) => /trying again/.test(e.text)));
});
