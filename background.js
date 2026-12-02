/*
 * betaU background: signs in to romva, saves Upwork jobs, and watches a page.
 *
 * - Save one job: the content script's "Save to romva" button (or Alt+Shift+S,
 *   or the popup) asks for its tab to be saved. The job is read two ways (the
 *   page's own data, read in the page's world, and its visible text, read by
 *   the content script), merged, and sent to POST /api/upwork/jobs.
 * - Watch a page: a search or Find Work page is picked from the popup. Its job
 *   links not seen before are opened a few tabs at a time, each is saved and
 *   closed, and the page is reloaded every few minutes for new ones.
 *
 * Seen jobs (saved, or deleted on romva) are kept in this Chrome, so a job is
 * not opened twice. State that must outlive the worker is in chrome.storage.
 */
importScripts('lib/upwork-parse.js');
const P = self.BetaUParse;

const DEFAULTS = { server: 'https://romva.space', maxTabs: 1, reloadMinutes: 10 };
const PUMP_ALARM = 'betaU-pump';
const RELOAD_ALARM = 'betaU-reload';
const JOB_TAB_TIMEOUT_MS = 90_000;
const OPEN_GAP_MS = 4_000;
const SEEN_MAX = 20_000;
const LOG_MAX = 200;

// ------------------------------------------------------------------ storage

const local = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (values) => chrome.storage.local.set(values),
};
const session = {
  get: (keys) => chrome.storage.session.get(keys),
  set: (values) => chrome.storage.session.set(values),
};

async function settings() {
  const s = await local.get(DEFAULTS);
  return {
    server: String(s.server || DEFAULTS.server).replace(/\/+$/, ''),
    maxTabs: Math.min(5, Math.max(1, Number(s.maxTabs) || 1)),
    reloadMinutes: Math.min(240, Math.max(2, Number(s.reloadMinutes) || 10)),
  };
}

async function log(kind, text, extra = {}) {
  const { log: entries = [] } = await local.get({ log: [] });
  entries.unshift({ at: Date.now(), kind, text, ...extra });
  await local.set({ log: entries.slice(0, LOG_MAX) });
}

const todayKey = () => new Date().toLocaleDateString('en-CA');

async function countSaved() {
  const { today = {} } = await local.get({ today: {} });
  const key = todayKey();
  const next = { date: key, count: today.date === key ? (today.count || 0) + 1 : 1 };
  await local.set({ today: next });
  await paintBadge(next.count);
}

async function paintBadge(count) {
  if (count === undefined) {
    const { today = {} } = await local.get({ today: {} });
    count = today.date === todayKey() ? today.count || 0 : 0;
  }
  await chrome.action.setBadgeBackgroundColor({ color: '#14a800' });
  await chrome.action.setBadgeText({ text: count ? String(count) : '' });
}

// ------------------------------------------------------------------ seen jobs

async function seenMap() {
  const { seen = {} } = await local.get({ seen: {} });
  return seen;
}

async function markSeen(ids) {
  const seen = await seenMap();
  const now = Date.now();
  for (const id of ids) seen[id] = now;
  const keys = Object.keys(seen);
  if (keys.length > SEEN_MAX) {
    keys.sort((a, b) => seen[a] - seen[b]);
    for (const key of keys.slice(0, keys.length - SEEN_MAX)) delete seen[key];
  }
  await local.set({ seen });
}

/** The jobs this account already has on romva count as seen too. */
async function syncSeenFromServer() {
  try {
    const { ids } = await api('/api/upwork/jobs/ids');
    if (Array.isArray(ids) && ids.length) await markSeen(ids);
    return ids?.length || 0;
  } catch (error) {
    await log('error', `Could not read your saved jobs from romva: ${error.message}`);
    return 0;
  }
}

// ------------------------------------------------------------------ romva API

let refreshing = null;

async function tokens() {
  const { auth = null } = await local.get({ auth: null });
  return auth;
}

async function refreshTokens() {
  refreshing ??= (async () => {
    const auth = await tokens();
    if (!auth?.refreshToken) throw new Error('Not signed in.');
    const { server } = await settings();
    const res = await fetch(`${server}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: auth.refreshToken }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409) throw Object.assign(new Error('busy'), { retry: true });
    if (!res.ok || !body.accessToken) {
      await local.set({ auth: null });
      await log('error', 'Signed out: sign in again in the betaU popup.');
      throw new Error(body?.error?.message || 'Signed out. Sign in again.');
    }
    await local.set({ auth: { ...auth, accessToken: body.accessToken, refreshToken: body.refreshToken, user: body.user } });
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** A romva call with the account's token; a 401 renews it once. */
async function api(path, { method = 'GET', body, retried = false } = {}) {
  const auth = await tokens();
  if (!auth?.accessToken) throw new Error('Not signed in. Open the betaU popup and sign in.');
  const { server } = await settings();
  const res = await fetch(`${server}${path}`, {
    method,
    credentials: 'omit',
    headers: { Authorization: `Bearer ${auth.accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !retried) {
    try {
      await refreshTokens();
    } catch (error) {
      if (error.retry) await new Promise((r) => setTimeout(r, 1500));
      else throw error;
    }
    return api(path, { method, body, retried: true });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.error?.details?.map?.((d) => d.message).join('; ');
    throw new Error(detail || data?.error?.message || `romva answered ${res.status}.`);
  }
  return data;
}

async function signIn({ email, password, code, challengeId, server }) {
  if (server) await local.set({ server: server.replace(/\/+$/, '') });
  const base = (await settings()).server;
  const path = challengeId ? '/api/auth/login/verify' : '/api/auth/login';
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(challengeId ? { challengeId, code } : { email, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Sign-in failed (${res.status}).`);
  if (body.mfa) return { mfa: body.mfa };
  if (!body.accessToken) throw new Error('romva did not send a session. Update the server.');
  if (body.user?.upwork === 'none') {
    throw new Error(
      body.user.remote === 'none'
        ? 'This account is waiting for access. Ask an admin to give it Upwork access.'
        : 'This account has no Upwork access. Ask an admin for it.',
    );
  }
  await local.set({ auth: { accessToken: body.accessToken, refreshToken: body.refreshToken, user: body.user } });
  await log('info', `Signed in as ${body.user.email}.`);
  const known = await syncSeenFromServer();
  if (known) await log('info', `${known} job${known === 1 ? '' : 's'} already on romva will be skipped.`);
  return { user: body.user };
}

async function signOut() {
  const auth = await tokens();
  await stopWatch('signed out');
  if (auth?.refreshToken) {
    const { server } = await settings();
    fetch(`${server}/api/auth/logout`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: auth.refreshToken }),
    }).catch(() => undefined);
  }
  await local.set({ auth: null });
  await log('info', 'Signed out.');
}

// ------------------------------------------------------------------ reading a job

/** Runs in the page's own world: Upwork's job data, copied safely (no loops, limited depth). */
function grabState() {
  const copy = (value, depth, seen) => {
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
    if (depth > 7 || seen.has(value)) return undefined;
    seen.add(value);
    if (Array.isArray(value)) return value.slice(0, 80).map((v) => copy(v, depth + 1, seen));
    const out = {};
    for (const key of Object.keys(value).slice(0, 200)) {
      try {
        out[key] = copy(value[key], depth + 1, seen);
      } catch {
        // a getter that throws
      }
    }
    return out;
  };
  const roots = [];
  try {
    if (window.__NUXT__) roots.push(window.__NUXT__);
  } catch {}
  try {
    const pinia = window.$nuxt?.$pinia?.state?.value || window.__pinia;
    if (pinia) roots.push(pinia);
  } catch {}
  // The object holding the job: `{ job: { title, description… }, buyer… }`.
  const queue = roots.map((r) => [r, 0]);
  const visited = new WeakSet();
  while (queue.length) {
    const [node, depth] = queue.shift();
    if (!node || typeof node !== 'object' || visited.has(node) || depth > 8) continue;
    visited.add(node);
    const job = node.job;
    if (job && typeof job === 'object' && (typeof job.description === 'string' || typeof job.title === 'string')) {
      return copy({ job, buyer: node.buyer, sands: node.sands, connects: node.connects, applicationContext: node.applicationContext }, 0, new WeakSet());
    }
    for (const key of Object.keys(node).slice(0, 300)) {
      try {
        const child = node[key];
        if (child && typeof child === 'object') queue.push([child, depth + 1]);
      } catch {}
    }
  }
  return null;
}

async function readJob(tabId) {
  const tab = await chrome.tabs.get(tabId);
  let fromPage = null;
  try {
    fromPage = await chrome.tabs.sendMessage(tabId, { type: 'betaU:read' });
  } catch {
    // The content script is not there yet (a tab opened before betaU was loaded).
    await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/upwork-parse.js', 'content.js'] });
    fromPage = await chrome.tabs.sendMessage(tabId, { type: 'betaU:read' });
  }
  let state = null;
  // The details panel of a Find Work page holds a different job than the page's state.
  if (!fromPage?.panel) {
    try {
      const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: grabState });
      state = result?.result ? P.fromState(result.result) : null;
    } catch {
      state = null;
    }
  }
  const id = fromPage?.upworkId || P.jobIdFrom(tab.url);
  // Upwork's data only when it is this job (a feed page's state can hold another).
  const stateForThis = state && (!state.upworkId || !id || state.upworkId === id) ? state : null;
  const job = P.merge(stateForThis, fromPage?.dom, fromPage?.text);
  job.upworkId = id || job.upworkId;
  job.url = job.upworkId ? P.jobUrl(job.upworkId) : tab.url;
  return job;
}

async function saveTab(tabId, source) {
  const job = await readJob(tabId);
  const problem = P.problem(job);
  if (problem) throw new Error(problem);
  const { found, total, missing } = P.coverage(job);
  const result = await api('/api/upwork/jobs', { method: 'POST', body: { jobs: [{ ...job, source }] } });
  await markSeen([job.upworkId]);
  const created = result?.created > 0;
  if (created) await countSaved();
  await local.set({ lastJob: { at: Date.now(), title: job.title, upworkId: job.upworkId, found, total, missing } });
  await log(created ? 'saved' : 'updated', `${created ? 'Saved' : 'Updated'}: ${job.title}`, { url: job.url, found, total });
  return { job, created, found, total, missing };
}

async function toast(tabId, text, error = false) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'betaU:toast', text, error });
  } catch {
    // the tab has gone
  }
}

async function saveFromUser(tabId) {
  try {
    const { job, created, found, total } = await saveTab(tabId, 'page');
    await toast(tabId, `${created ? 'Saved to romva' : 'Updated on romva'}: ${job.title} (${found} of ${total} details)`);
    return { ok: true, created, title: job.title, found, total };
  } catch (error) {
    await log('error', `Could not save: ${error.message}`);
    await toast(tabId, `Could not save: ${error.message}`, true);
    return { ok: false, error: error.message };
  }
}

// ------------------------------------------------------------------ watching a page

/**
 * session: { watch: { tabId, windowId, url, startedAt, saved, failed },
 *            queue: [{ id, url, title }], open: { [tabId]: { id, openedAt } }, lastOpenAt }
 */
async function watchState() {
  return session.get({ watch: null, queue: [], open: {}, lastOpenAt: 0 });
}

async function startWatch(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https:\/\/www\.upwork\.com\//.test(tab.url || '')) throw new Error('Open an Upwork search or Find Work page first.');
  const auth = await tokens();
  if (!auth) throw new Error('Sign in first.');
  await syncSeenFromServer();
  await session.set({
    watch: { tabId, windowId: tab.windowId, url: tab.url, startedAt: Date.now(), saved: 0, failed: 0 },
    queue: [],
    open: {},
    lastOpenAt: 0,
  });
  await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => undefined);
  const { reloadMinutes } = await settings();
  await chrome.alarms.create(RELOAD_ALARM, { periodInMinutes: reloadMinutes });
  await chrome.alarms.create(PUMP_ALARM, { periodInMinutes: 1 });
  await log('info', `Watching ${shortUrl(tab.url)} (reloads every ${reloadMinutes} min).`);
  await collect();
}

async function stopWatch(why = 'stopped') {
  const { watch, open } = await watchState();
  if (!watch) return;
  await chrome.alarms.clear(RELOAD_ALARM);
  await chrome.alarms.clear(PUMP_ALARM);
  for (const tabId of Object.keys(open)) chrome.tabs.remove(Number(tabId)).catch(() => undefined);
  await chrome.tabs.update(watch.tabId, { autoDiscardable: true }).catch(() => undefined);
  await session.set({ watch: null, queue: [], open: {} });
  await log('info', `Stopped watching (${why}). ${watch.saved} saved.`);
}

const shortUrl = (url) => {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 80);
  } catch {
    return url;
  }
};

/** Reads the watched page's job links and queues the new ones. */
async function collect() {
  const { watch, queue, open } = await watchState();
  if (!watch) return;
  let cards = [];
  try {
    cards = (await chrome.tabs.sendMessage(watch.tabId, { type: 'betaU:cards' })) || [];
  } catch {
    return; // still loading; the page reports by itself once it has cards
  }
  await enqueue(cards, { watch, queue, open });
}

async function enqueue(cards, state) {
  const { watch, queue, open } = state || (await watchState());
  if (!watch) return;
  const seen = await seenMap();
  const queued = new Set([...queue.map((q) => q.id), ...Object.values(open).map((o) => o.id)]);
  const fresh = cards.filter((c) => c?.id && !seen[c.id] && !queued.has(c.id));
  if (!fresh.length) return;
  await session.set({ queue: [...queue, ...fresh.map((c) => ({ id: c.id, url: P.jobUrl(c.id), title: c.title || '' }))] });
  await log('info', `${fresh.length} new job${fresh.length === 1 ? '' : 's'} on the watched page.`);
  await pump();
}

let pumping = false;

/** Opens queued jobs, up to the tab limit, a few seconds apart; drops tabs that took too long. */
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const { watch, queue, open, lastOpenAt } = await watchState();
      if (!watch) return;
      const now = Date.now();
      for (const [tabId, info] of Object.entries(open)) {
        if (now - info.openedAt > JOB_TAB_TIMEOUT_MS) {
          await finishJobTab(Number(tabId), new Error('the job page did not finish loading'));
        }
      }
      const fresh = await watchState();
      const { maxTabs } = await settings();
      if (!fresh.queue.length || Object.keys(fresh.open).length >= maxTabs) return;
      const wait = OPEN_GAP_MS - (Date.now() - lastOpenAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const [next, ...rest] = fresh.queue;
      const tab = await chrome.tabs.create({ url: next.url, active: false, windowId: watch.windowId }).catch(() =>
        chrome.tabs.create({ url: next.url, active: false }),
      );
      await session.set({ queue: rest, open: { ...fresh.open, [tab.id]: { id: next.id, openedAt: Date.now() } }, lastOpenAt: Date.now() });
    }
  } finally {
    pumping = false;
  }
}

const reading = new Set();

/** A job tab the watch opened has loaded: save it and close it (once). */
async function onJobTabReady(tabId) {
  if (reading.has(tabId)) return;
  const { open } = await watchState();
  if (!open[tabId]) return;
  reading.add(tabId);
  try {
    // Give the page a moment to draw the client box and the activity.
    await new Promise((r) => setTimeout(r, 2500));
    const { job } = await saveTab(tabId, 'watch');
    await finishJobTab(tabId, null, job);
  } catch (error) {
    await finishJobTab(tabId, error);
  } finally {
    reading.delete(tabId);
  }
}

async function finishJobTab(tabId, error, job) {
  const state = await watchState();
  const info = state.open[tabId];
  if (!info) return;
  const open = { ...state.open };
  delete open[tabId];
  const watch = state.watch ? { ...state.watch } : null;
  if (watch) {
    if (error) watch.failed += 1;
    else watch.saved += 1;
  }
  await session.set({ open, watch });
  if (error) {
    // Seen anyway: a job that cannot be read is not opened again and again.
    await markSeen([info.id]);
    await log('error', `Skipped ${info.id}: ${error.message}`, { url: P.jobUrl(info.id) });
  }
  chrome.tabs.remove(tabId).catch(() => undefined);
  void job;
  void pump();
}

// ------------------------------------------------------------------ events

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const reply = (promise) => {
    promise.then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  };
  switch (message?.type) {
    case 'betaU:save':
      return reply(saveFromUser(message.tabId ?? sender.tab?.id));
    case 'betaU:cards-changed':
      if (sender.tab?.id) {
        watchState().then((state) => {
          if (state.watch?.tabId === sender.tab.id) void enqueue(message.cards, state);
        });
      }
      return false;
    case 'betaU:job-ready':
      if (sender.tab?.id) void onJobTabReady(sender.tab.id);
      return false;
    case 'betaU:sign-in':
      return reply(signIn(message));
    case 'betaU:sign-out':
      return reply(signOut().then(() => ({ ok: true })));
    case 'betaU:watch-start':
      return reply(startWatch(message.tabId).then(() => ({ ok: true })));
    case 'betaU:watch-stop':
      return reply(stopWatch('stopped from the popup').then(() => ({ ok: true })));
    case 'betaU:status':
      return reply(
        (async () => {
          const [auth, watch, s, stored] = await Promise.all([
            tokens(),
            watchState(),
            settings(),
            local.get({ today: {}, lastJob: null, log: [] }),
          ]);
          return {
            user: auth?.user || null,
            settings: s,
            watch: watch.watch,
            queued: watch.queue.length,
            opened: Object.keys(watch.open).length,
            today: stored.today.date === todayKey() ? stored.today.count || 0 : 0,
            lastJob: stored.lastJob,
            log: stored.log.slice(0, 60),
          };
        })(),
      );
    case 'betaU:settings':
      return reply(
        (async () => {
          await local.set(message.settings);
          const { watch } = await watchState();
          if (watch) {
            const { reloadMinutes } = await settings();
            await chrome.alarms.create(RELOAD_ALARM, { periodInMinutes: reloadMinutes });
          }
          return { ok: true };
        })(),
      );
    case 'betaU:clear-log':
      return reply(local.set({ log: [] }).then(() => ({ ok: true })));
    case 'betaU:forget-seen':
      return reply(local.set({ seen: {} }).then(() => syncSeenFromServer()).then((n) => ({ ok: true, known: n })));
    default:
      return false;
  }
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'complete') return;
  void watchState().then((state) => {
    if (state.watch?.tabId === tabId) setTimeout(() => void collect(), 3000);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void watchState().then((state) => {
    if (state.watch?.tabId === tabId) void stopWatch('the watched tab was closed');
    else if (state.open[tabId]) void finishJobTab(tabId, new Error('the tab was closed'));
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === PUMP_ALARM) void pump();
  if (alarm.name === RELOAD_ALARM) {
    void watchState().then((state) => {
      if (!state.watch) return;
      // While jobs are still open or queued, the page waits for them.
      if (state.queue.length || Object.keys(state.open).length) return;
      chrome.tabs.reload(state.watch.tabId).catch(() => void stopWatch('the watched tab is gone'));
    });
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-job') return;
  const target = tab?.id ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (target?.id && /upwork\.com/.test(target.url || '')) void saveFromUser(target.id);
});

chrome.runtime.onStartup.addListener(() => void paintBadge());
chrome.runtime.onInstalled.addListener(() => void paintBadge());
