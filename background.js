/*
 * betaU background: signs in to romva with an Upwork token, saves Upwork jobs, and watches a page.
 *
 * - Save one job: the content script's "Save to romva" button (or Alt+Shift+S,
 *   or the popup) asks for its tab to be saved. The job is read two ways (the
 *   page's own data, read in the page's world, and its visible text, read by
 *   the content script), merged, and sent to POST /api/upwork/jobs.
 * - Watch a page: a search or Find Work page is picked from the popup (or Alt+W
 *   on that page). Its jobs not seen before are read one by one: by default
 *   (1.7.0, "Preview") their card is clicked on the watched page itself, the job
 *   is read from the preview Upwork opens, saved, and the preview closed; no job
 *   tab is opened. "New tab" (Watch rules) opens them a few tabs at a time as
 *   before. The page is refreshed every few minutes for new ones.
 * - Filters (lib/filter.js, the dashboard's sidebar): a watch saves only the jobs
 *   that match. A list card that says enough rules its job out unopened (1.7.1: with
 *   the search page's own data for it: the whole description, every skill); any
 *   other is opened and checked in full, before any AI and before romva hears of
 *   it ("Skipped: …" in the log). Saving a job by hand always saves it; the toast
 *   says when it does not match.
 *
 * Seen jobs (saved, or deleted on romva) are kept in this Chrome, so a job is
 * not opened twice. State that must outlive the worker is in chrome.storage.
 *
 * - While a page is watched, romva hears from betaU every minute (POST
 *   /api/upwork/watch), and once when the watch stops: a stop the user did not
 *   ask for (the tab closed, signed out of Upwork) is a Telegram alert there.
 * - ai.js: an AI asked in a new window: the quick find of a job betaU read,
 *   before it is saved (saveTab), and a search the user started on romva.
 *   Reading jobs uses no AI.
 */
importScripts('lib/upwork-parse.js', 'lib/filter.js');
const P = self.BetaUParse;
const F = self.BetaUFilter;

const DEFAULTS = { server: 'https://romva.space', maxTabs: 1, reloadMinutes: 10, openGapSeconds: 4, refreshMethod: 'page', openIn: 'preview' };
const PUMP_ALARM = 'betaU-pump';
/** The next job tab, when the gap between tabs is longer than the worker may sleep. */
const PUMP_ONCE_ALARM = 'betaU-pump-once';
const RELOAD_ALARM = 'betaU-reload';
const JOB_TAB_TIMEOUT_MS = 90_000;
/** A preview that has not drawn its job this long: the job is opened in a new tab instead (1.7.0). */
const PREVIEW_OPEN_MS = 30_000;
/** A preview still being read this long (the worker stopped meanwhile): given up, the next one goes on. */
const PREVIEW_STUCK_MS = 4 * 60_000;
/** A job tab held by Cloudflare's check this long is closed, and its job opened once more later (1.6.4). */
const CLOUDFLARE_WAIT_MS = 3 * 60_000;
/** The shortest gap between two job tabs (Watch rules can make it longer). */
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
    // Watch rules (1.6.2): seconds between opening two job tabs, and how the watched page is refreshed.
    openGapSeconds: Math.min(600, Math.max(OPEN_GAP_MS / 1000, Math.round(Number(s.openGapSeconds)) || OPEN_GAP_MS / 1000)),
    refreshMethod: s.refreshMethod === 'soft' ? 'soft' : 'page',
    // 1.7.0: read each job in its preview on the watched page (the user's choice), or in a new tab.
    openIn: s.openIn === 'tab' ? 'tab' : 'preview',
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
  await paintBadge();
}

/** No number on the toolbar icon (the user's choice): clears one an older version left. Today's count is on the dashboard. */
async function paintBadge() {
  await chrome.action.setBadgeText({ text: '' });
}

// ------------------------------------------------------------------ seen jobs

async function seenMap() {
  const { seen = {} } = await local.get({ seen: {} });
  return seen;
}

const currentFilter = async () => F.normalize((await local.get({ filter: {} })).filter);

/** Remembers jobs: `seen` for good, `unmatched` until the filters change. */
async function markSeen(ids, where = 'seen') {
  const { [where]: seen } = await local.get({ [where]: {} });
  const now = Date.now();
  for (const id of ids) seen[id] = now;
  const keys = Object.keys(seen);
  if (keys.length > SEEN_MAX) {
    keys.sort((a, b) => seen[a] - seen[b]);
    for (const key of keys.slice(0, keys.length - SEEN_MAX)) delete seen[key];
  }
  await local.set({ [where]: seen });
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

const TOKEN_HELP = 'Ask an Upwork Admin for a token (romva → Upwork → Tokens).';

/** The sign-in: { token, user, label, expiresAt }. One from 1.0.0 (email and password) does not count. */
async function signedIn() {
  const { auth = null } = await local.get({ auth: null });
  return auth?.token ? auth : null;
}

async function request(server, token, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${server}${path}`, {
    method,
    credentials: 'omit',
    // The version: romva's study log compares betaU's rules with what an AI found.
    headers: {
      Authorization: `Bearer ${token}`,
      'X-BetaU-Version': chrome.runtime.getManifest().version,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const detail = data?.error?.details?.map?.((d) => d.message).join('; ');
    throw Object.assign(new Error(detail || data?.error?.message || `romva answered ${res.status}.`), { status: res.status });
  }
  return data;
}

/** A romva call with the token. A 401 (expired, revoked, no Upwork access) signs out and stops the watch. */
async function api(path, options) {
  const auth = await signedIn();
  if (!auth) throw new Error('Not signed in. Open the betaU popup and paste your token.');
  const { server } = await settings();
  try {
    return await request(server, auth.token, path, options);
  } catch (error) {
    // Only when this token is still the one in use: a new one may have been pasted meanwhile.
    if (error.status === 401 && (await signedIn())?.token === auth.token) {
      await local.set({ auth: null, authError: error.message });
      await log('error', `Signed out: ${error.message}`);
      await stopWatch('signed out');
    }
    throw error;
  }
}

async function signIn({ token, server }) {
  token = String(token || '').trim().replace(/^Bearer\s+/i, '');
  if (token.startsWith('rmv_')) throw new Error(`This is a Profile token (Remote), not an Upwork one. ${TOKEN_HELP}`);
  if (!/^rmu_[\w-]+$/.test(token)) throw new Error(`This is not an Upwork token: it starts with rmu_. ${TOKEN_HELP}`);
  const base = (server || DEFAULTS.server).replace(/\/+$/, '');
  let info;
  try {
    info = await request(base, token, '/api/upwork/token');
  } catch (error) {
    if (error.status === undefined) throw new Error(`Could not reach ${base}.`);
    throw error;
  }
  if (!info?.user) throw new Error(`${base} did not answer as romva does. Check the address under Server.`);
  await local.set({ server: base, authError: null, auth: { token, user: info.user, label: info.label, expiresAt: info.expiresAt } });
  await log('info', `Signed in as ${info.user.email}.`);
  const known = await syncSeenFromServer();
  if (known) await log('info', `${known} job${known === 1 ? '' : 's'} already on romva will be skipped.`);
  return { user: info.user };
}

/** Forgets the token here. It keeps working elsewhere until it expires or is revoked on romva. */
async function signOut() {
  await stopWatch('signed out');
  await local.set({ auth: null, authError: null });
  await log('info', 'Signed out.');
}

// ------------------------------------------------------------------ reading a job

/**
 * Runs in the page's own world: Upwork's job data, copied safely (no loops, limited depth).
 * `wanted` (1.7.0): the job's id; the job with that id is taken when the data holds several
 * (a search page with a preview open), else the first one found, as before. `strict` (a preview):
 * only the job with that id, or nothing.
 */
function grabState(wanted, strict) {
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
  // Upwork's search page (seen live 2026-12-05): a Vue app whose store holds the jobs; its live
  // store first (a preview opened later is there), then the data the page came with.
  try {
    const box = [...document.querySelectorAll('body, body > *, #__nuxt, #app')].find((el) => el.__vue_app__);
    const app = box && box.__vue_app__;
    const props = (app && app.config && app.config.globalProperties) || {};
    const store = props.$store || window.$nuxt?.$store;
    if (store && store.state) roots.push(store.state);
    if (props.$nuxt && props.$nuxt.payload) roots.push(props.$nuxt.payload);
  } catch {}
  const idOf = (job) => String(job.ciphertext || '').toLowerCase();
  const isWanted = (job) => !wanted || idOf(job) === wanted || (job.uid && wanted.endsWith(String(job.uid)));
  // The object holding the job: `{ job: { title, description… }, buyer… }`.
  const queue = roots.map((r) => [r, 0]);
  const visited = new WeakSet();
  let first = null;
  while (queue.length) {
    const [node, depth] = queue.shift();
    if (!node || typeof node !== 'object' || visited.has(node) || depth > 8) continue;
    visited.add(node);
    const job = node.job;
    if (job && typeof job === 'object' && (typeof job.description === 'string' || typeof job.title === 'string')) {
      if (isWanted(job)) {
        return copy({ job, buyer: node.buyer, sands: node.sands, connects: node.connects, applicationContext: node.applicationContext }, 0, new WeakSet());
      }
      if (!first) first = node;
      continue;
    }
    for (const key of Object.keys(node).slice(0, 300)) {
      try {
        const child = node[key];
        if (child && typeof child === 'object') queue.push([child, depth + 1]);
      } catch {}
    }
  }
  // A preview (strict): only its own job, never another one the page holds.
  if (strict || !first) return null;
  return copy({ job: first.job, buyer: first.buyer, sands: first.sands, connects: first.connects, applicationContext: first.applicationContext }, 0, new WeakSet());
}

/**
 * The job on a tab. `hint` ({ id, title }, 1.7.0): a watch's preview on the watched page, read
 * from the open panel with that title, and Upwork's own data only for that id.
 */
async function readJob(tabId, hint = null) {
  const tab = await chrome.tabs.get(tabId);
  const message = { type: 'betaU:read', ...(hint ? { hint } : {}) };
  let fromPage = null;
  try {
    fromPage = await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // The content script is not there yet (a tab opened before betaU was loaded).
    await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/upwork-parse.js', 'lib/reviews.js', 'content.js'] });
    fromPage = await chrome.tabs.sendMessage(tabId, message);
  }
  const id = fromPage?.upworkId || P.jobIdFrom(tab.url);
  let state = null;
  let stateExtras = {};
  // The details panel of a list page: the page's data holds many jobs, so only this one's (by its id).
  const panel = Boolean(fromPage?.panel);
  if (!panel || id) {
    try {
      const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: grabState, args: [id || null, panel] });
      state = result?.result ? P.fromState(result.result) : null;
      stateExtras = result?.result ? P.extrasFromState(result.result) : {};
    } catch {
      state = null;
    }
  }
  // Upwork's data only when it is this job (a feed page's state can hold another).
  const stateForThis = state && (!state.upworkId || !id || state.upworkId === id) && !(panel && !state.upworkId) ? state : null;
  const job = P.merge(stateForThis, fromPage?.dom, fromPage?.text);
  job.upworkId = id || job.upworkId;
  job.url = job.upworkId ? P.jobUrl(job.upworkId) : tab.url;
  // The client's box and reviews as shown: for the quick find's question, not kept by romva.
  const context = fromPage?.context;
  if (context && (context.about || context.reviews)) job.context = { about: context.about || null, reviews: context.reviews || null };
  // For the filters only (1.6.0), never sent to romva: Upwork's own data where it has it, else what the page shows.
  const shown = Object.fromEntries(Object.entries(fromPage?.extras || {}).filter(([, v]) => v !== undefined));
  job.extras = stateForThis ? { ...shown, ...stateExtras } : shown;
  return job;
}

/** The job as romva takes it: without what only betaU's filters use. */
function forRomva(job) {
  const { extras, ...rest } = job;
  return rest;
}

/**
 * The job again, with all of the client's reviews opened ("View more"): the
 * client's name may only be in an older one. The first reading stays when that
 * does not work, or the tab shows another job by then.
 */
async function withAllReviews(tabId, job, hint = null) {
  try {
    const opened = await chrome.tabs.sendMessage(tabId, { type: 'betaU:reviews', ...(hint ? { hint } : {}) });
    if (!opened) return job;
    if (opened.left) await log('info', `Some reviews stayed hidden under "View more": ${job.title}`, { url: job.url });
    const full = await readJob(tabId, hint);
    return full.upworkId === job.upworkId && !P.problem(full) ? full : job;
  } catch {
    return job;
  }
}

/**
 * Saving a job, in this order (1.5.0):
 * 1. read it on the page by betaU's rules (no AI): the job, the client's box, all their reviews;
 * 2. ask romva what to ask the quick-find AI (POST /api/upwork/quick-find/question): the
 *    title, description, client box, numbers and reviews, for the poster's name, company,
 *    city and people. No question (quick find off, a key romva uses, searched before, an
 *    older romva): saved at once, as before;
 * 3. ask that AI in betaU's window (ai.js), then send the job ONCE, with the answer
 *    (or why there is none). romva asks nothing more for it.
 */
async function saveTab(tabId, source, hint = null) {
  let job = await readJob(tabId, hint);
  const problem = P.problem(job);
  if (problem) throw new Error(problem);
  // A watch's preview (1.7.0): the panel must show the job whose card was clicked.
  if (hint?.id && job.upworkId !== hint.id) throw new Error(`the preview showed another job (${job.title || job.upworkId})`);
  // A watch skips a job that does not match before anything costly: no AI, nothing to romva.
  // Saved by hand, it is saved all the same (the user's choice, 1.6.0); the toast says why it does not match.
  const unmatched = F.check(job, await currentFilter());
  if (unmatched && source === 'watch') return { job, unmatched };
  const mismatch = unmatched || null;
  job = await withAllReviews(tabId, job, hint);
  const { ask, why } = await quickFindAsk(job);
  if (why === 'key') {
    // With the user's API key (1.6.7): romva asks before the save too (ai.js startApiRun), so a watch's
    // job it found nothing about is never sent. Not started (an older romva): saved at once, as before.
    const started = await startApiRun(job, source, tabId);
    if (started) {
      await markSeen([job.upworkId]);
      return { job, waiting: true, site: started.site, mismatch };
    }
  }
  if (ask) {
    const waiting = await waitBeforeSave({ job, source, ask, tabId: source === 'page' ? tabId : null });
    if (waiting.ok) {
      // Seen now: the watch does not open it again while it waits.
      await markSeen([job.upworkId]);
      await log('ai', `Read: ${job.title}. Asking ${aiName(ask.site)} about the client, then saving.`, { url: job.url });
      return { job, waiting: true, site: ask.site, mismatch };
    }
    return { ...(await sendJob(job, source, { site: ask.site, failed: waiting.why })), mismatch };
  }
  return { ...(await sendJob(job, source)), mismatch };
}

/**
 * What romva wants the quick-find AI asked about this job before it is saved:
 * { ask } for betaU's window, or { ask: null, why } (`key`: romva asks with the
 * user's API key, 1.6.7; anything else: save at once).
 */
async function quickFindAsk(job) {
  try {
    const result = await api('/api/upwork/quick-find/question', { method: 'POST', body: { job: forRomva(job) } });
    const ask = result && result.ask;
    return ask && ask.site && ask.question ? { ask, why: null } : { ask: null, why: (result && result.why) || null };
  } catch {
    // An older romva, or unreachable for a moment: saved as before.
    return { ask: null, why: null };
  }
}

/** The job to romva, once: with the quick find's answer, or why there is none (`quickFind`), when betaU asked. */
async function sendJob(job, source, quickFind = null) {
  const { found, total, missing } = P.coverage(job);
  const result = await api('/api/upwork/jobs', { method: 'POST', body: { jobs: [{ ...forRomva(job), source, ...(quickFind ? { quickFind } : {}) }] } });
  await markSeen([job.upworkId]);
  const created = result?.created > 0;
  if (created) await countSaved();
  await local.set({ lastJob: { at: Date.now(), title: job.title, upworkId: job.upworkId, found, total, missing } });
  const how = quickFind ? (quickFind.answer ? ` (with ${aiName(quickFind.site)}'s find)` : ` (${aiName(quickFind.site)}: ${quickFind.failed})`) : '';
  await log(created ? 'saved' : 'updated', `${created ? 'Saved' : 'Updated'}: ${job.title}${how}`, { url: job.url, found, total });
  // A search romva still queues for betaU (an older flow, a click on romva): taken a moment later.
  setTimeout(() => void takeNextTask(), 4000);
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
    const saved = await saveTab(tabId, 'page');
    const note = saved.mismatch ? ` · Doesn't match your filters: ${saved.mismatch}` : '';
    if (saved.waiting) {
      await toast(tabId, `Asking ${aiName(saved.site)} about the client first: saved to romva when it answers. ${saved.job.title}${note}`);
      return { ok: true, waiting: true, title: saved.job.title, mismatch: saved.mismatch };
    }
    const { job, created, found, total } = saved;
    await toast(tabId, `${created ? 'Saved to romva' : 'Updated on romva'}: ${job.title} (${found} of ${total} details)${note}`);
    return { ok: true, created, title: job.title, found, total, mismatch: saved.mismatch };
  } catch (error) {
    await log('error', `Could not save: ${error.message}`);
    await toast(tabId, `Could not save: ${error.message}`, true);
    return { ok: false, error: error.message };
  }
}

// ------------------------------------------------------------------ watching a page

/**
 * session: { watch: { tabId, windowId, url, startedAt, saved, failed, unmatched },
 *            queue: [{ id, url, title, inTab? }], open: { [tabId]: { id, openedAt } }, lastOpenAt,
 *            previewing: { id, title, startedAt } | null (1.7.0: the job read in the watched page's preview) }
 */
async function watchState() {
  return session.get({ watch: null, queue: [], open: {}, lastOpenAt: 0, previewing: null });
}

async function startWatch(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.pendingUrl || tab.url || '';
  if (!/^https:\/\/www\.upwork\.com\//.test(url)) throw new Error('Open an Upwork search or Find Work page first.');
  if (!(await signedIn())) throw new Error('Sign in first.');
  await stopWatch('another watch was started');
  await syncSeenFromServer();
  // The token may just have been refused.
  if (!(await signedIn())) throw new Error('Signed out. Paste a new token.');
  await session.set({
    watch: { tabId, windowId: tab.windowId, url, startedAt: Date.now(), saved: 0, failed: 0, unmatched: 0 },
    queue: [],
    open: {},
    lastOpenAt: 0,
    previewing: null,
  });
  await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => undefined);
  const { reloadMinutes, openIn } = await settings();
  await chrome.alarms.create(RELOAD_ALARM, { periodInMinutes: reloadMinutes });
  await chrome.alarms.create(PUMP_ALARM, { periodInMinutes: 1 });
  const filters = F.summary(await currentFilter());
  const how = openIn === 'preview' ? 'each job read in its preview' : 'each job read in a new tab';
  await log('info', `Watching ${shortUrl(url)} (reloads every ${reloadMinutes} min, ${how}). ${filters.length ? `Filters: ${filters.join(', ')}.` : 'No filters: every new job.'}`);
  void watchBeat(true);
  await collect();
}

/** Opens an Upwork search made from the filters, and watches it. */
async function watchSearch() {
  if (!(await signedIn())) throw new Error('Sign in first.');
  const tab = await chrome.tabs.create({ url: F.searchUrl(await currentFilter()), active: true });
  await startWatch(tab.id);
}

/** The dashboard saves as you type: only a real change is kept, logged and gives skipped jobs another look. */
async function saveFilter(filter) {
  const next = F.normalize(filter);
  const before = await currentFilter();
  if (JSON.stringify(next) === JSON.stringify(before)) return false;
  // Jobs the old filters left out get another look.
  await local.set({ filter: next, unmatched: {} });
  const was = F.summary(before).join(', ');
  const filters = F.summary(next);
  if (filters.join(', ') !== was) await log('info', filters.length ? `Filters: ${filters.join(', ')}.` : 'Filters cleared: a watch saves every new job.');
  return true;
}

/** romva hears from the watch: every minute while it watches, and once when it stops. Unreachable: the next minute tries again. */
async function watchBeat(watching, reason = null, byUser = false) {
  try {
    await api('/api/upwork/watch', { method: 'POST', body: { watching, ...(reason ? { reason } : {}), ...(byUser ? { byUser: true } : {}) } });
  } catch {
    // romva unreachable, or signed out (romva says so itself then).
  }
}

/** Stops the user asked for, or that are not a stop at all: no alert. */
const QUIET_STOPS = ['stopped from the popup', 'another watch was started', 'signed out'];

async function stopWatch(why = 'stopped') {
  const { watch, open, previewing } = await watchState();
  if (!watch) return;
  await chrome.alarms.clear(RELOAD_ALARM);
  await chrome.alarms.clear(PUMP_ALARM);
  await chrome.alarms.clear(PUMP_ONCE_ALARM);
  for (const tabId of Object.keys(open)) chrome.tabs.remove(Number(tabId)).catch(() => undefined);
  if (previewing) chrome.tabs.sendMessage(watch.tabId, { type: 'betaU:preview-close' }).catch(() => undefined);
  await chrome.tabs.update(watch.tabId, { autoDiscardable: true }).catch(() => undefined);
  await session.set({ watch: null, queue: [], open: {}, previewing: null });
  await log('info', `Stopped watching (${why}). ${watch.saved} saved.`);
  // Signed out: romva refused the token, and tells the user itself.
  if (why !== 'signed out') void watchBeat(false, why, QUIET_STOPS.includes(why));
}

const shortUrl = (url) => {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 80);
  } catch {
    return url;
  }
};

/**
 * The dashboard's "Waiting jobs" (1.6.8): the watch's jobs not opened yet, then
 * those read and waiting for the quick find before their save (ai.js).
 * Each { kind: open | asking | ai | api, id, title, url, what }.
 */
async function waitingJobs(state) {
  const toOpen = state.queue.map((q) => ({ kind: 'open', id: q.id, title: q.title || '', url: q.url || P.jobUrl(q.id), what: 'to open' }));
  return [...toOpen, ...(await aiWaitingJobs())];
}

/** One taken off the list: not opened or saved, and kept as seen so the watch does not queue it again. */
async function removeWaiting(kind, id) {
  if (!id) return false;
  let removed = false;
  if (kind === 'open') {
    const { queue } = await watchState();
    const hit = queue.find((q) => q.id === id);
    if (hit) {
      await session.set({ queue: queue.filter((q) => q.id !== id) });
      await log('info', `Removed from the waiting list, not opened: ${hit.title || P.jobUrl(id)}`);
      removed = true;
    }
  } else {
    removed = await removeAiWaiting(kind, id);
  }
  if (removed) await markSeen([id]);
  return removed;
}

/** Reads the watched page's job links and queues the new ones. */
async function collect() {
  const { watch } = await watchState();
  if (!watch) return;
  let cards = [];
  try {
    cards = (await chrome.tabs.sendMessage(watch.tabId, { type: 'betaU:cards' })) || [];
  } catch {
    return; // still loading; the page reports by itself once it has cards
  }
  await enqueue(cards);
}

let enqueueing = Promise.resolve();

/** One list at a time: two reports of the same page must not queue a job twice. */
function enqueue(cards) {
  enqueueing = enqueueing.then(() => addToQueue(cards)).catch((error) => log('error', `Could not read the watched page: ${error.message}`));
  return enqueueing;
}

async function addToQueue(cards) {
  // Jobs on the watched page again: Cloudflare's check there has passed (with a new page load).
  if (cards.length && (await watchState()).watch?.cloudflareAt) await watchedPagePassed();
  const { unmatched = {} } = await local.get({ unmatched: {} });
  const seen = await seenMap();
  const filter = await currentFilter();
  const { watch, queue, open, previewing } = await watchState();
  if (!watch) return;
  const queued = new Set([...queue.map((q) => q.id), ...Object.values(open).map((o) => o.id), ...(previewing ? [previewing.id] : [])]);
  const found = cards.filter((c) => c?.id && !seen[c.id] && !unmatched[c.id] && !queued.has(c.id));
  if (!found.length) return;
  // 1.7.1: each card with the page's own data for its job, so the filters see the whole card first.
  const data = await cardData(watch.tabId, found.map((c) => c.id));
  const fresh = found.map((c) => (data[c.id] ? { ...c, ...P.fromSearchJob(data[c.id]), id: c.id, full: true } : c));
  const why = new Map(fresh.map((c) => [c.id, F.check(c, filter, { card: true, full: Boolean(c.full) })]));
  const matching = fresh.filter((c) => !why.get(c.id));
  const out = fresh.filter((c) => why.get(c.id));
  // The state may have changed while the page was read: added to what is there now.
  const now = await watchState();
  if (!now.watch) return;
  const inLine = new Set(now.queue.map((q) => q.id));
  await session.set({
    watch: { ...now.watch, unmatched: now.watch.unmatched + out.length },
    queue: [...now.queue, ...matching.filter((c) => !inLine.has(c.id)).map((c) => ({ id: c.id, url: P.jobUrl(c.id), title: c.title || '' }))],
  });
  if (out.length) await markSeen(out.map((c) => c.id), 'unmatched');
  const withData = fresh.filter((c) => c.full).length;
  await log('info', `${fresh.length} new job${fresh.length === 1 ? '' : 's'} on the watched page${out.length ? `, ${out.length} skipped by your filters from the card (not opened)` : ''}${withData < fresh.length ? ` (${fresh.length - withData} with the card's text only)` : ''}.`);
  if (out.length) {
    const shown = out.slice(0, 5).map((c) => `${c.title || c.id} (${why.get(c.id)})`);
    await log('info', `Skipped from the card: ${shown.join(' · ')}${out.length > 5 ? ` · and ${out.length - 5} more` : ''}`);
  }
  void pump();
}

/**
 * Runs in the watched page's own world (1.7.1): Upwork's data for these jobs, as the search page
 * holds it behind its cards (the live store, the cards' own `job`, then the data the page came
 * with). { [id]: job }, copied safely; a job not found is left out (its card's text is used).
 */
function grabSearchJobs(ids) {
  const want = new Set(ids);
  const found = {};
  const copy = (value, depth) => {
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
    if (depth > 4) return undefined;
    if (Array.isArray(value)) return value.slice(0, 60).map((v) => copy(v, depth + 1));
    const out = {};
    for (const key of Object.keys(value).slice(0, 80)) {
      try {
        out[key] = copy(value[key], depth + 1);
      } catch {}
    }
    return out;
  };
  const isJob = (j) => j && typeof j === 'object' && typeof j.ciphertext === 'string' && typeof j.title === 'string';
  const take = (j) => {
    const id = j.ciphertext.toLowerCase();
    if (want.has(id) && !found[id]) found[id] = copy(j, 0);
  };
  const done = () => Object.keys(found).length >= want.size;
  let app = null;
  try {
    const box = [...document.querySelectorAll('body, body > *, #__nuxt, #app')].find((el) => el.__vue_app__);
    app = box ? { box, app: box.__vue_app__ } : null;
  } catch {}
  const props = (app && app.app.config && app.app.config.globalProperties) || {};
  const walkData = (root) => {
    const queue = [[root, 0]];
    const visited = new WeakSet();
    while (queue.length && !done()) {
      const [node, depth] = queue.shift();
      if (!node || typeof node !== 'object' || visited.has(node) || depth > 8) continue;
      visited.add(node);
      if (isJob(node)) {
        take(node);
        continue;
      }
      for (const key of Object.keys(node).slice(0, 300)) {
        try {
          const child = node[key];
          if (child && typeof child === 'object') queue.push([child, depth + 1]);
        } catch {}
      }
    }
  };
  try {
    const store = props.$store || (window.$nuxt && window.$nuxt.$store);
    if (store && store.state) walkData(store.state);
  } catch {}
  // The cards themselves: each JobTile is given its job.
  try {
    const stack = [[app && app.box._vnode, 0]];
    const visited = new WeakSet();
    while (stack.length && !done()) {
      const [vn, depth] = stack.pop();
      if (!vn || typeof vn !== 'object' || visited.has(vn) || depth > 3000) continue;
      visited.add(vn);
      const c = vn.component;
      if (c) {
        for (const key of Object.keys(c.props || {})) {
          try {
            if (isJob(c.props[key])) take(c.props[key]);
          } catch {}
        }
        stack.push([c.subTree, depth + 1]);
      }
      if (vn.suspense) stack.push([vn.suspense.activeBranch, depth + 1]);
      if (Array.isArray(vn.children)) for (const ch of vn.children) stack.push([ch, depth + 1]);
    }
  } catch {}
  try {
    if (!done() && props.$nuxt && props.$nuxt.payload) walkData(props.$nuxt.payload);
    if (!done() && window.__NUXT__) walkData(window.__NUXT__);
  } catch {}
  return found;
}

/** The search page's data for these cards' jobs; {} when it cannot be read (the cards' text is used then). */
async function cardData(tabId, ids) {
  if (!ids.length) return {};
  try {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: grabSearchJobs, args: [ids] });
    return result?.result && typeof result.result === 'object' ? result.result : {};
  } catch {
    return {};
  }
}

let pumping = false;

/**
 * Reads queued jobs the Watch rules' gap apart (4 s at least): one at a time in the watched page's
 * preview (1.7.0), or up to the tab limit in new tabs; drops tabs that took too long.
 */
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const { watch, open, lastOpenAt, previewing } = await watchState();
      if (!watch) return;
      const now = Date.now();
      for (const [tabId, info] of Object.entries(open)) {
        if (info.cloudflareAt) {
          if (now - info.cloudflareAt > CLOUDFLARE_WAIT_MS) await cloudflareGaveUp(Number(tabId));
        } else if (now - info.openedAt > JOB_TAB_TIMEOUT_MS) {
          await finishJobTab(Number(tabId), new Error('the job page did not finish loading'));
        }
      }
      // A preview this worker is not reading (it stopped meanwhile, or the read hangs): opened in a tab instead.
      if (previewing && (runningPreview !== previewing.startedAt || now - previewing.startedAt > PREVIEW_STUCK_MS)) await previewGaveUp(previewing);
      const fresh = await watchState();
      const { maxTabs, openGapSeconds, openIn } = await settings();
      const [head] = fresh.queue;
      if (!head) return;
      const viaPreview = openIn === 'preview' && !head.inTab;
      if (viaPreview ? fresh.previewing : Object.keys(fresh.open).length >= maxTabs) return;
      // While Cloudflare's check is up, a new tab would only meet it too: the next one opens once it has passed.
      if (fresh.watch?.cloudflareAt || Object.values(fresh.open).some((o) => o.cloudflareAt)) return;
      const wait = openGapSeconds * 1000 - (Date.now() - lastOpenAt);
      // A long gap (30 s, 1 min, …): an alarm wakes the worker for the next tab, which may sleep meanwhile.
      if (wait > 20_000) {
        await chrome.alarms.create(PUMP_ONCE_ALARM, { when: Date.now() + wait });
        return;
      }
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      // Read again after the gap: a job removed on the dashboard meanwhile is not opened.
      const latest = await watchState();
      if (!latest.watch) return;
      const [next, ...rest] = latest.queue;
      if (!next) return;
      if (openIn === 'preview' && !next.inTab) {
        if (latest.previewing) return;
        const info = { id: next.id, title: next.title || '', startedAt: Date.now() };
        runningPreview = info.startedAt;
        await session.set({ queue: rest, previewing: info, lastOpenAt: Date.now() });
        void previewJob(latest.watch.tabId, info);
        continue;
      }
      if (Object.keys(latest.open).length >= maxTabs) return;
      const tab = await chrome.tabs.create({ url: next.url, active: false, windowId: watch.windowId }).catch(() =>
        chrome.tabs.create({ url: next.url, active: false }),
      );
      const info = { id: next.id, title: next.title || '', openedAt: Date.now(), ...(next.cloudflareRetry ? { cloudflareRetry: true } : {}) };
      await session.set({ queue: rest, open: { ...latest.open, [tab.id]: info }, lastOpenAt: Date.now() });
    }
  } finally {
    pumping = false;
  }
}

// ------------------------------------------------------------------ a job read in its preview (1.7.0)

/** The preview this worker is reading now (its startedAt): a worker that stopped and started again reads none. */
let runningPreview = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const askTab = (tabId, message) => chrome.tabs.sendMessage(tabId, message).catch(() => null);

/**
 * One job, read on the watched page itself (the user's choice: no job tab): its card is clicked,
 * Upwork opens its preview with the full job, the client's box and their reviews; betaU waits until
 * it is drawn, reads and saves it as from a job tab (filters, quick find, romva), then closes the
 * preview. When the card is gone or the preview does not open, the job is opened in a new tab instead.
 * The waiting is timed here: the watched page is usually a hidden tab, where Chrome slows its timers.
 */
async function previewJob(tabId, info) {
  const hint = { id: info.id, title: info.title };
  let error = null;
  let unmatched = false;
  let inTab = false;
  let opened = null;
  try {
    const clicked = await askTab(tabId, { type: 'betaU:preview-open', id: info.id });
    if (!clicked?.ok) {
      inTab = true;
      throw new Error(clicked?.why || 'the watched page did not answer');
    }
    opened = await previewDrawn(tabId, hint);
    if (!opened.ok) {
      inTab = opened.inTab;
      throw new Error(opened.why);
    }
    // Give the panel a moment to draw the client's box and the activity.
    await sleep(1500);
    const saved = await saveTab(tabId, 'watch', opened.fullPage ? null : hint);
    if (saved.unmatched) {
      unmatched = true;
      await markSeen([saved.job.upworkId], 'unmatched');
      // Stays in this Chrome: nothing about a skipped job goes to romva or an AI.
      await log('info', `Skipped: ${saved.unmatched} · ${saved.job.title}`, { url: saved.job.url });
    }
  } catch (e) {
    error = e;
  }
  // Given up meanwhile (previewGaveUp): another job may be in the preview now, so nothing more here.
  if (runningPreview !== info.startedAt) return;
  await closePreview(tabId, opened?.fullPage);
  runningPreview = null;
  await finishPreview(info, error, unmatched, inTab);
}

/**
 * Waits for the job's preview: its title and "About the client" drawn, then the client's reviews
 * (up to 4 s more). Cloudflare's check on the page: waited for, up to its own limit.
 * { ok, fullPage } (fullPage: the click opened the job's own page in the watched tab) or { ok: false, why, inTab }.
 */
async function previewDrawn(tabId, hint) {
  let started = Date.now();
  const firstAt = started;
  let drawnAt = 0;
  for (;;) {
    const s = await askTab(tabId, { type: 'betaU:preview-state', id: hint.id, title: hint.title });
    const now = Date.now();
    if (!(await watchState()).watch) return { ok: false, why: 'the watch stopped', inTab: false };
    if (s?.cloudflare) {
      // The watched page's own Cloudflare handling (onCloudflare) logs it and brings the tab up when stuck.
      if (now - firstAt > CLOUDFLARE_WAIT_MS) return { ok: false, why: `Cloudflare's check did not pass in ${CLOUDFLARE_WAIT_MS / 60_000} min`, inTab: true };
      started = now;
      drawnAt = 0;
    } else if (s?.drawn && (!s.fullPage || s.urlId === hint.id)) {
      if (!drawnAt) drawnAt = now;
      if (s.reviews || now - drawnAt > 4000) return { ok: true, fullPage: s.fullPage };
    } else if (now - started > PREVIEW_OPEN_MS) {
      return { ok: false, why: 'its preview did not open', inTab: true };
    }
    await sleep(500);
  }
}

/**
 * Closes the preview so the watched list is back: its own back/close button, then Escape, then the
 * browser's Back (when Upwork put the job in the address); a job's own page opened by the click: Back.
 * Still not back: the watched page is loaded again.
 */
async function closePreview(tabId, fullPage) {
  const back = (s) => s && s.kind === 'list' && !s.urlId && !s.anyPanel;
  const waitBack = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const s = await askTab(tabId, { type: 'betaU:preview-state', id: '', title: '' });
      if (back(s)) return true;
      await sleep(400);
    }
    return false;
  };
  const first = await askTab(tabId, { type: 'betaU:preview-state', id: '', title: '' });
  if (back(first)) return;
  if (!fullPage) {
    for (const how of ['button', 'escape']) {
      await askTab(tabId, { type: 'betaU:preview-close', how });
      if (await waitBack(4000)) return;
    }
  }
  const now = await askTab(tabId, { type: 'betaU:preview-state', id: '', title: '' });
  // Upwork leaves a closing panel in a hidden tab until it is shown: back on the list address is enough.
  if (now && now.kind === 'list' && !now.urlId && !fullPage) return;
  if (now?.urlId || fullPage) {
    await chrome.tabs.goBack(tabId).catch(() => undefined);
    if (await waitBack(8000)) return;
  }
  const { watch } = await watchState();
  if (!watch || watch.tabId !== tabId) return;
  await log('error', 'Could not close the job preview on the watched page: the page is loaded again.');
  await chrome.tabs.update(tabId, { url: watch.url }).catch(() => undefined);
}

/** The preview's job is done: counted, or (card gone, preview did not open) put first in line for a new tab. */
async function finishPreview(info, error, unmatched, inTab) {
  const state = await watchState();
  if (!state.watch || state.previewing?.startedAt !== info.startedAt) return;
  const watch = { ...state.watch };
  let queue = state.queue;
  if (error && inTab) {
    queue = [{ id: info.id, url: P.jobUrl(info.id), title: info.title || '', inTab: true }, ...queue.filter((q) => q.id !== info.id)];
    await log('info', `Not read in its preview (${error.message}): opening it in a new tab instead. ${info.title || info.id}`, { url: P.jobUrl(info.id) });
  } else if (error) {
    watch.failed += 1;
    // Seen anyway: a job that cannot be read is not opened again and again.
    await markSeen([info.id]);
    await log('error', `Skipped ${info.title || info.id}: ${error.message}`, { url: P.jobUrl(info.id) });
  } else if (unmatched) {
    watch.unmatched += 1;
  } else {
    watch.saved += 1;
  }
  await session.set({ watch, queue, previewing: null });
  void pump();
}

/** A preview left over (the worker stopped while reading it): its job goes to a new tab. */
async function previewGaveUp(previewing) {
  runningPreview = null;
  await finishPreview(previewing, new Error('reading its preview did not finish'), false, true);
}

const reading = new Set();

/** A job tab the watch opened has loaded: save it and close it (once). */
async function onJobTabReady(tabId) {
  if (reading.has(tabId)) return;
  const { open } = await watchState();
  if (!open[tabId]) return;
  reading.add(tabId);
  try {
    // Ready after Cloudflare's check (it passed with a new page load): its time counts from now.
    if (open[tabId].cloudflareAt) await cloudflarePassed(tabId);
    // Give the page a moment to draw the client box and the activity.
    await new Promise((r) => setTimeout(r, 2500));
    const { job, unmatched } = await saveTab(tabId, 'watch');
    if (unmatched) {
      await markSeen([job.upworkId], 'unmatched');
      // Stays in this Chrome: nothing about a skipped job goes to romva or an AI.
      await log('info', `Skipped: ${unmatched} · ${job.title}`, { url: job.url });
    }
    await finishJobTab(tabId, null, Boolean(unmatched));
  } catch (error) {
    await finishJobTab(tabId, error);
  } finally {
    reading.delete(tabId);
  }
}

// ------------------------------------------------------------------ Cloudflare's check (1.6.4)

/**
 * Cloudflare's "Just a moment…" / "Verify you are human" page on a tab of the watch (content.js tells).
 * It usually passes by itself: betaU waits, opens no new job tab meanwhile, and goes on by itself once
 * it has passed. Still there after 15 s: the tab comes to the front for you to click its box.
 */
async function onCloudflare(tabId, { stuck = false, passed = false } = {}) {
  const state = await watchState();
  const watched = state.watch?.tabId === tabId;
  const info = state.open[tabId];
  if (!watched && !info) return;
  const where = watched ? 'the watched page' : `the job page${info.title ? ` “${info.title}”` : ''}`;
  if (passed) {
    if (watched) await watchedPagePassed();
    else await cloudflarePassed(tabId);
    return;
  }
  if (stuck) {
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    await log('error', `Cloudflare's check on ${where} did not pass by itself: click its box on that tab. betaU goes on by itself once it passes.`);
    return;
  }
  if (watched) {
    if (state.watch.cloudflareAt) return;
    await session.set({ watch: { ...state.watch, cloudflareAt: Date.now() } });
  } else {
    if (info.cloudflareAt) return;
    await session.set({ open: { ...state.open, [tabId]: { ...info, cloudflareAt: Date.now() } } });
  }
  await log('info', `Cloudflare's check on ${where}: waiting for it to pass.`);
}

/** A job tab's check has passed: the job is read as usual, with the usual time to load. */
async function cloudflarePassed(tabId) {
  const state = await watchState();
  const info = state.open[tabId];
  if (!info?.cloudflareAt) return;
  const { cloudflareAt, ...rest } = info;
  await session.set({ open: { ...state.open, [tabId]: { ...rest, openedAt: Date.now() } } });
  await log('info', `Cloudflare's check passed (${Math.round((Date.now() - cloudflareAt) / 1000)} s): reading the job.`);
}

/** The watched page's check has passed: its jobs are read, and job tabs open again. */
async function watchedPagePassed() {
  const { watch } = await watchState();
  if (!watch?.cloudflareAt) return;
  const { cloudflareAt, ...rest } = watch;
  await session.set({ watch: rest });
  await log('info', `Cloudflare's check on the watched page passed (${Math.round((Date.now() - cloudflareAt) / 1000)} s): going on.`);
  setTimeout(() => void collect(), 2000);
  void pump();
}

/** A job tab Cloudflare held too long: closed, and its job opened once more at the end of the queue (not marked seen). */
async function cloudflareGaveUp(tabId) {
  const state = await watchState();
  const info = state.open[tabId];
  if (!info) return;
  if (info.cloudflareRetry) {
    await finishJobTab(tabId, new Error(`Cloudflare's check did not pass in ${CLOUDFLARE_WAIT_MS / 60_000} min, twice`));
    return;
  }
  const open = { ...state.open };
  delete open[tabId];
  const queue = [...state.queue.filter((q) => q.id !== info.id), { id: info.id, url: P.jobUrl(info.id), title: info.title || '', cloudflareRetry: true }];
  await session.set({ open, queue });
  chrome.tabs.remove(tabId).catch(() => undefined);
  await log('error', `Cloudflare's check did not pass in ${CLOUDFLARE_WAIT_MS / 60_000} min: ${info.title || info.id} is opened once more later.`, { url: P.jobUrl(info.id) });
}

async function finishJobTab(tabId, error, unmatched = false) {
  const state = await watchState();
  const info = state.open[tabId];
  if (!info) return;
  const open = { ...state.open };
  delete open[tabId];
  const watch = state.watch ? { ...state.watch } : null;
  if (watch) {
    if (error) watch.failed += 1;
    else if (unmatched) watch.unmatched += 1;
    else watch.saved += 1;
  }
  await session.set({ open, watch });
  if (error) {
    // Seen anyway: a job that cannot be read is not opened again and again.
    await markSeen([info.id]);
    await log('error', `Skipped ${info.id}: ${error.message}`, { url: P.jobUrl(info.id) });
  }
  chrome.tabs.remove(tabId).catch(() => undefined);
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
          if (state.watch?.tabId === sender.tab.id) void enqueue(message.cards);
        });
      }
      return false;
    case 'betaU:job-ready':
      if (sender.tab?.id) void onJobTabReady(sender.tab.id);
      return false;
    case 'betaU:cloudflare':
      if (sender.tab?.id) void onCloudflare(sender.tab.id, message);
      return false;
    case 'betaU:pause':
      // A hidden tab's wait, timed here (content.js pause(), 1.7.0).
      setTimeout(() => sendResponse(true), Math.min(10_000, Math.max(0, Number(message.ms) || 0)));
      return true;
    case 'betaU:sign-in':
      return reply(signIn(message));
    case 'betaU:sign-out':
      return reply(signOut().then(() => ({ ok: true })));
    case 'betaU:watch-start':
      return reply(startWatch(message.tabId).then(() => ({ ok: true })));
    case 'betaU:watch-search':
      return reply(watchSearch().then(() => ({ ok: true })));
    case 'betaU:filter-save':
      return reply(
        (async () => {
          const changed = await saveFilter(message.filter);
          if (message.watch) await watchSearch();
          else if (changed) void collect();
          return { ok: true, changed };
        })(),
      );
    case 'betaU:watch-stop':
      return reply(stopWatch('stopped from the popup').then(() => ({ ok: true })));
    case 'betaU:status':
      return reply(
        (async () => {
          const [auth, watch, s, stored] = await Promise.all([
            signedIn(),
            watchState(),
            settings(),
            local.get({ today: {}, lastJob: null, log: [], authError: null, filter: {} }),
          ]);
          return {
            user: auth?.user || null,
            token: auth ? { label: auth.label, expiresAt: auth.expiresAt } : null,
            authError: stored.authError,
            settings: s,
            filters: F.summary(stored.filter),
            watch: watch.watch,
            waiting: await waitingJobs(watch),
            queued: watch.queue.length,
            opened: Object.keys(watch.open).length + (watch.previewing ? 1 : 0),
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
            // A new gap counts from now on.
            await chrome.alarms.clear(PUMP_ONCE_ALARM);
            void pump();
          }
          return { ok: true };
        })(),
      );
    case 'betaU:waiting-remove':
      return reply(removeWaiting(String(message.kind || ''), String(message.id || '')).then((removed) => ({ ok: removed })));
    case 'betaU:clear-log':
      return reply(local.set({ log: [] }).then(() => ({ ok: true })));
    case 'betaU:forget-seen':
      return reply(local.set({ seen: {} }).then(() => syncSeenFromServer()).then((n) => ({ ok: true, known: n })));
    default:
      return false;
  }
});

/** Upwork's sign-in page: the watch cannot go on. */
const UPWORK_SIGN_IN = /^https:\/\/www\.upwork\.com\/(ab\/account-security\/login|nx\/login|login)\b/;

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url && UPWORK_SIGN_IN.test(change.url)) {
    void watchState().then((state) => {
      if (state.watch?.tabId === tabId) void stopWatch('signed out of Upwork');
    });
  }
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
  if (alarm.name === PUMP_ONCE_ALARM) void pump();
  if (alarm.name === PUMP_ALARM) {
    void pump();
    void watchState().then((state) => state.watch && watchBeat(true));
  }
  if (alarm.name === RELOAD_ALARM) {
    void watchState().then((state) => {
      if (!state.watch) return;
      // While jobs are still open, queued or in the preview, the page waits for them.
      if (state.queue.length || Object.keys(state.open).length || state.previewing) return;
      void refreshWatched(state.watch.tabId);
    });
  }
});

/**
 * The watched page again, by the Watch rules' method: `page` reloads the whole page; `soft` (1.6.3) writes
 * "/" or "\" at the end of the page's search box and searches, as a person would, so Upwork loads the list
 * again without reloading the page. Upwork ignores the sign, so the jobs found stay the same. When the search
 * does not start, the same search is loaded as an address; a page with no search box is reloaded.
 */
async function refreshWatched(tabId) {
  const { refreshMethod } = await settings();
  try {
    if (refreshMethod === 'soft') {
      const [result] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: softRefresh });
      if (result?.result === 'page') return;
      if (result?.result) {
        await chrome.tabs.update(tabId, { url: result.result });
        return;
      }
    }
    await chrome.tabs.reload(tabId);
  } catch {
    void stopWatch('the watched tab is gone');
  }
}

/**
 * In the watched page (MAIN world): the search box gets "/" at its end, or "\" when it ends with "/" already,
 * and Enter. Gives 'page' when Upwork searched, the search's address when it did not, '' off a search page.
 */
async function softRefresh() {
  if (!/\/search\/jobs/.test(location.pathname)) return '';
  const visible = (el) => el.offsetParent !== null && !el.disabled;
  const boxes = [...document.querySelectorAll('input[type="search"], input[type="text"], input:not([type])')].filter(
    (el) => visible(el) && /search/i.test(`${el.placeholder} ${el.getAttribute('aria-label')} ${el.name} ${el.id} ${el.dataset.test || ''}`),
  );
  // The box above the list, not the one in Upwork's top bar.
  const box = boxes.find((el) => !el.closest('header, nav, [role="banner"]')) || null;
  const url = new URL(location.href);
  const now = box ? box.value : url.searchParams.get('q') || '';
  const base = now.replace(/\s*[\\/]+$/, '');
  const sign = /\/$/.test(now) ? '\\' : '/';
  const next = base ? `${base} ${sign}` : sign;
  url.searchParams.set('q', next);
  if (!box) return url.href;

  const before = location.href;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  box.focus();
  setter.call(box, next);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
  for (const type of ['keydown', 'keypress', 'keyup']) box.dispatchEvent(new KeyboardEvent(type, key));
  const moved = () => new Promise((done) => setTimeout(() => done(location.href !== before), 2500));
  if (await moved()) return 'page';
  // Enter did nothing: the box's own search button, then the address.
  const scope = box.form || box.closest('[role="search"], [class*="search" i]') || box.parentElement;
  const button = scope?.querySelector('button[type="submit"], button[aria-label*="search" i], button[data-test*="search" i]');
  if (button) {
    button.click();
    if (await moved()) return 'page';
  }
  return url.href;
}

// romva's "Open on Upwork": the job's page in a tab right behind romva's, which keeps the focus.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'betaU:open-tab') return false;
  const url = String(message.url || '');
  if (!/^https:\/\/www\.upwork\.com\//i.test(url)) {
    sendResponse({ ok: false, error: 'Only Upwork pages.' });
    return false;
  }
  const from = sender.tab;
  chrome.tabs
    .create({ url, active: false, ...(from ? { index: from.index + 1, openerTabId: from.id, windowId: from.windowId } : {}) })
    .then(() => sendResponse({ ok: true }), (error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

/**
 * Alt+W (1.6.5): watch the search or Find Work page on this tab, as the
 * dashboard's "Watch that page" does; the page's toast says what happened.
 */
async function watchFromUser(tabId) {
  const v = await chrome.tabs.sendMessage(tabId, { type: 'betaU:view' }).catch(() => null);
  if (!v) return log('error', 'Alt+W: this Upwork tab has no betaU yet. Reload the page, then press Alt+W again.');
  if (v.kind === 'job' && v.panel) return toast(tabId, 'Alt+W: close the job’s details panel first, then press Alt+W on the search page.', true);
  if (v.kind !== 'list') return toast(tabId, 'Alt+W watches a search or Find Work page. Open one, then press Alt+W.', true);
  const { watch } = await watchState();
  if (watch?.tabId === tabId) return toast(tabId, 'Already watching this page. Stop it on the dashboard.');
  try {
    await startWatch(tabId);
    const { reloadMinutes } = await settings();
    await toast(tabId, `Watching this page: new jobs are saved to romva (refresh every ${reloadMinutes} min).${watch ? ' The other watch was stopped.' : ''}`);
  } catch (error) {
    await log('error', `Could not watch: ${error.message}`);
    await toast(tabId, `Could not watch: ${error.message}`, true);
  }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-job' && command !== 'watch-page') return;
  const target = tab?.id ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!target?.id || !/^https:\/\/www\.upwork\.com\//.test(target.url || '')) return;
  void (command === 'save-job' ? saveFromUser(target.id) : watchFromUser(target.id));
});

/**
 * The toolbar icon opens betaU's dashboard as a full tab (1.5.3; it was a side
 * panel): the one already open is brought to the front instead of a second one.
 */
const DASHBOARD = chrome.runtime.getURL('popup.html');
chrome.action.onClicked.addListener(async () => {
  const [open] = await chrome.tabs.query({ url: DASHBOARD }).catch(() => []);
  if (open?.id) {
    await chrome.tabs.update(open.id, { active: true });
    await chrome.windows.update(open.windowId, { focused: true }).catch(() => undefined);
  } else {
    await chrome.tabs.create({ url: DASHBOARD, active: true });
  }
});

chrome.runtime.onStartup.addListener(() => void paintBadge());
/**
 * Upwork tabs open from before betaU was installed, reloaded or updated: betaU is
 * put in again, so their Save button works without refreshing the page (the old
 * copy there is cut off from betaU and steps aside: content.js).
 */
async function intoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []);
  for (const tab of tabs) {
    if (!tab.id || tab.discarded) continue;
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['lib/upwork-parse.js', 'lib/reviews.js', 'content.js'] });
    } catch {
      // A tab that cannot take it (still loading, an error page): its next load does.
    }
  }
}

// Once per load of betaU (storage.session is emptied when betaU is reloaded or updated, not when
// its worker only sleeps): into the Upwork tabs already open. A tab with a live betaU is skipped.
session.get({ inTabs: false }).then(({ inTabs }) => {
  if (inTabs) return;
  void session.set({ inTabs: true });
  void intoOpenTabs();
});

chrome.runtime.onInstalled.addListener(async () => {
  void paintBadge();
  // 1.0.0 kept an email-and-password session: not used any more.
  if (!(await signedIn())) await local.set({ auth: null });
});

// An AI asked in a new window, for a search the user started on romva (it uses the helpers above).
importScripts('ai.js');
