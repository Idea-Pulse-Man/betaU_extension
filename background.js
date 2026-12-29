/*
 * betaU background: signs in to romva with an Upwork token, saves Upwork jobs, and watches a page.
 *
 * - Save one job: the content script's "Save to romva" button (or Alt+Shift+S,
 *   or the popup) asks for its tab to be saved. The job is read two ways (the
 *   page's own data, read in the page's world, and its visible text, read by
 *   the content script), merged, and sent to POST /api/upwork/jobs.
 * - Watch pages (watch.js; 1.8.0: several at once, each with its own Watch
 *   rules): the romva button on an Upwork search or Find Work page, Alt+W there,
 *   or "Watch" on the dashboard. A page's jobs not seen before are read one by
 *   one: by default (1.7.0, "Preview") their card is clicked on the page itself,
 *   the job is read from the preview Upwork opens, saved, and the preview closed;
 *   no job tab is opened. "New tab" opens them a few tabs at a time. The page is
 *   refreshed every few minutes for new ones.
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
 * - gql.js (1.9.0): the refresh method "Upwork API": the page's own Upwork
 *   search (POST /api/graphql/v1?alias=userJobSearch) and a job's details
 *   request are sent again from the watched tab, instead of reloading the page
 *   and opening each job; the page's way when that does not work.
 * - ai.js: an AI asked in a new window: the quick find of a job betaU read,
 *   before it is saved (saveTab), and a search the user started on romva.
 *   Reading jobs uses no AI.
 * - logs.js (3.1.0): the log, and its lines sent to romva every minute (the top
 *   admin downloads them there).
 * - mail.js (2.5.0): a proposal email romva's Apply asked for, sent from Gmail
 *   or Outlook signed in in this Chrome.
 */
importScripts('lib/upwork-parse.js', 'lib/filter.js');
const P = self.BetaUParse;
const F = self.BetaUFilter;

const DEFAULTS = { server: 'https://romva.space', maxTabs: 1, reloadMinutes: 10, openGapSeconds: 4, refreshMethod: 'page', openIn: 'preview', keepWatching: true };
/** Every minute while a page is watched: each page's queue goes on, and romva hears the watch is alive. */
const PUMP_ALARM = 'betaU-pump';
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
const LOG_MAX = 400;

// ------------------------------------------------------------------ storage

const local = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (values) => chrome.storage.local.set(values),
};
const session = {
  get: (keys) => chrome.storage.session.get(keys),
  set: (values) => chrome.storage.session.set(values),
};

/** 2.0.0: the rules a new "Watch by Upwork API" starts with (its own panel, apart from page watches). */
const API_DEFAULTS = { apiReloadMinutes: 5, apiOpenGapSeconds: 30 };

/**
 * 2.8.0: the search page "Watch by API" opens in a new tab and watches (the user can change it on
 * the dashboard). The default is the user's own Web/Dev search, newest first.
 */
const API_WATCH_URL = 'https://www.upwork.com/nx/search/jobs?amount=500-999,1000-4999,5000-&category2_uid=531770282580668419,531770282580668418&hourly_rate=15-&jobs_feed=all-jobs&nav_dir=pop&per_page=50&sort=recency&subcategory2_uid=531770282593251329,1356688560628174848,531770282601639948&t=0,1';

/** An Upwork search page's address (Search for jobs), or '' for anything else. */
function apiWatchUrlOf(value) {
  const text = String(value || '').trim();
  if (!/^https:\/\/www\.upwork\.com\/(?:nx\/search\/jobs|ab\/jobs\/search|nx\/jobs\/search|search\/jobs)/.test(text)) return '';
  try {
    return new URL(text).href;
  } catch {
    return '';
  }
}

async function settings() {
  const s = await local.get({ ...DEFAULTS, apiReloadMinutes: null, apiOpenGapSeconds: null, apiWatchUrl: null });
  // Before 2.0.0 "Upwork API" was a refresh method of a page's rules: its minutes become the API watch's own.
  if (s.refreshMethod === 'api') {
    const moved = {
      refreshMethod: 'soft',
      apiReloadMinutes: s.apiReloadMinutes ?? s.reloadMinutes,
      apiOpenGapSeconds: s.apiOpenGapSeconds ?? s.openGapSeconds,
    };
    await local.set(moved);
    Object.assign(s, moved);
  }
  return {
    server: String(s.server || DEFAULTS.server).replace(/\/+$/, ''),
    maxTabs: Math.min(5, Math.max(1, Number(s.maxTabs) || 1)),
    reloadMinutes: Math.min(240, Math.max(2, Number(s.reloadMinutes) || 10)),
    // Watch rules (1.6.2): seconds between opening two job tabs, and how the watched page is refreshed.
    openGapSeconds: Math.min(600, Math.max(OPEN_GAP_MS / 1000, Math.round(Number(s.openGapSeconds)) || OPEN_GAP_MS / 1000)),
    // A page watch: 'page' reloads it, 'soft' searches again by its search box (2.0.0: "Upwork API" is a watch of its own).
    refreshMethod: s.refreshMethod === 'soft' ? 'soft' : 'page',
    // 1.7.0: read each job in its preview on the watched page (the user's choice), or in a new tab.
    openIn: s.openIn === 'tab' ? 'tab' : 'preview',
    // 2.0.0: a new "Watch by Upwork API": check every … min, the next job every … s.
    apiReloadMinutes: Math.min(240, Math.max(2, Math.round(Number(s.apiReloadMinutes)) || API_DEFAULTS.apiReloadMinutes)),
    apiOpenGapSeconds: Math.min(600, Math.max(OPEN_GAP_MS / 1000, Math.round(Number(s.apiOpenGapSeconds)) || API_DEFAULTS.apiOpenGapSeconds)),
    // 2.8.0: the page "Watch by API" opens and watches.
    apiWatchUrl: apiWatchUrlOf(s.apiWatchUrl) || API_WATCH_URL,
    apiWatchUrlDefault: API_WATCH_URL,
    // 2.9.0: an API watch is brought back until Stop is pressed (keep.js).
    keepWatching: s.keepWatching !== false,
  };
}

// log(kind, text, { url }): logs.js (3.1.0: each line goes to romva too).
importScripts('logs.js');

// ------------------------------------------------------------------ each job's status (1.9.2, the dashboard's Jobs tab)

/** The jobs, newest first, for the dashboard. */
async function boardList() {
  const { board = {} } = await local.get({ board: {} });
  return Object.values(board).sort((a, b) => b.at - a.at);
}

/**
 * local `board`: { [upworkId]: { id, title, url, where, read, ai, state, note, at, steps: [{ at, state, note }] } }.
 *   state  found | skipped | reading | retry | queued (2.1.0: in line for the quick find's AI) | asking | saved | updated | failed | removed
 *   read   how the job was read: api (Upwork API) | preview | tab | hand (saved from its tab)
 *   ai     how its quick find ran: "Gemini (window)", "Gemini (your API key)"
 * The newest BOARD_MAX jobs are kept.
 */
const BOARD_MAX = 300;
let boardLock = Promise.resolve();

/** One step of one or more jobs: track([{ id, title?, url?, where?, read?, ai?, state, note? }]). */
function track(items) {
  const list = (Array.isArray(items) ? items : [items]).filter((i) => i && i.id);
  if (!list.length) return Promise.resolve();
  const run = boardLock.then(async () => {
    const { board = {} } = await local.get({ board: {} });
    const now = Date.now();
    for (const { id, state, note = '', ...rest } of list) {
      const was = board[id] || { id, steps: [] };
      const known = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && v !== ''));
      const steps = state ? [...(was.steps || []), { at: now, state, note }].slice(-15) : was.steps || [];
      board[id] = { ...was, ...known, ...(state ? { state, note } : {}), at: now, steps };
    }
    const ids = Object.keys(board);
    if (ids.length > BOARD_MAX) {
      ids.sort((a, b) => board[b].at - board[a].at);
      for (const id of ids.slice(BOARD_MAX)) delete board[id];
    }
    await local.set({ board });
  });
  boardLock = run.catch(() => undefined);
  return run;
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

/** 2.7.0 (PLAN.md section 3 C): a copy downloaded from romva carries its id (romva-copy.json); null: none. */
let copyId;
async function copyOf() {
  if (copyId !== undefined) return copyId;
  try {
    const res = await fetch(chrome.runtime.getURL('romva-copy.json'));
    copyId = res.ok ? String((await res.json())?.copy || '') || null : null;
  } catch {
    copyId = null;
  }
  return copyId;
}

/** "2.7.1" is newer than "2.7.0". */
function newerVersion(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/**
 * 2.7.0: the newest betaU on romva when it is newer than this one (the dashboard says "betaU X is on
 * romva"), else null. Asked again every 30 minutes at most, in the background.
 */
async function newerBetaU() {
  const { latestBetaU = null, latestCheckedAt = 0 } = await local.get({ latestBetaU: null, latestCheckedAt: 0 });
  if (Date.now() - latestCheckedAt > 30 * 60_000 && (await signedIn())) {
    await local.set({ latestCheckedAt: Date.now() });
    void api('/api/upwork/token')
      .then((info) => local.set({ latestBetaU: info?.latestBetaU || null }))
      .catch(() => undefined);
  }
  return latestBetaU && newerVersion(latestBetaU, chrome.runtime.getManifest().version) ? latestBetaU : null;
}

async function request(server, token, path, { method = 'GET', body, timeoutMs = method === 'GET' ? 25_000 : 0 } = {}) {
  const copy = await copyOf();
  // 3.0.2: a call that may not wait for ever (Chrome stops betaU's worker when an answer takes over 30 s). 3.1.5: every read.
  const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  const res = await fetch(`${server}${path}`, {
    method,
    signal,
    credentials: 'omit',
    // The version: romva's study log notes which betaU sent a job. The copy (2.7.0): whose download this is.
    headers: {
      Authorization: `Bearer ${token}`,
      'X-BetaU-Version': chrome.runtime.getManifest().version,
      ...(copy ? { 'X-BetaU-Copy': copy } : {}),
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
  await local.set({
    server: base,
    authError: null,
    auth: { token, user: info.user, label: info.label, expiresAt: info.expiresAt },
    // 2.7.0: the newest betaU on romva (an older romva says none).
    latestBetaU: info.latestBetaU || null,
    latestCheckedAt: Date.now(),
  });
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
      // 1.8.5: the screening questions in Upwork's own data, where it has them.
      const questions = result?.result ? P.questionsFromState(result.result) : null;
      if (state && questions) state.screeningQuestions = questions;
    } catch {
      state = null;
    }
  }
  // Upwork's data only when it is this job (a feed page's state can hold another).
  const stateForThis = state && (!state.upworkId || !id || state.upworkId === id) && !(panel && !state.upworkId) ? state : null;
  const job = P.merge(stateForThis, fromPage?.dom, fromPage?.text);
  job.upworkId = id || job.upworkId;
  job.url = job.upworkId ? P.jobUrl(job.upworkId) : tab.url;
  // The client's box and reviews as shown: for the quick find's question, and (pastJobs, 3.1.3) for romva to keep.
  const context = fromPage?.context;
  if (context && (context.about || context.reviews || context.freelancerReviews || context.history))
    job.context = { about: context.about || null, reviews: context.reviews || null, freelancerReviews: context.freelancerReviews || null, history: context.history || null, pastJobs: context.pastJobs || null };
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
  const job = await readJob(tabId, hint);
  const problem = P.problem(job);
  if (problem) throw new Error(problem);
  // A watch's preview (1.7.0): the panel must show the job whose card was clicked.
  if (hint?.id && job.upworkId !== hint.id) throw new Error(`the preview showed another job (${job.title || job.upworkId})`);
  return saveJob(job, source, { tabId, hint });
}

/**
 * A job read (on a tab, or by Upwork's API, 1.9.0) saved as above from step 2 on. `tabId`: the
 * tab it was read on, whose client reviews are opened in full; none for one read by the API
 * (its answer has the whole history).
 */
async function saveJob(job, source, { tabId = null, hint = null } = {}) {
  const problem = P.problem(job);
  if (problem) throw new Error(problem);
  // A watch skips a job that does not match before anything costly: no AI, nothing to romva.
  // Saved by hand, it is saved all the same (the user's choice, 1.6.0); the toast says why it does not match.
  const filter = await currentFilter();
  const unmatched = F.check(job, filter);
  const who = { id: job.upworkId, title: job.title, url: job.url, ...(source === 'page' ? { read: 'hand' } : {}) };
  if (unmatched && source === 'watch') {
    await track({ ...who, state: 'skipped', note: `read in full: ${unmatched}` });
    return { job, unmatched };
  }
  const mismatch = unmatched || null;
  if (tabId) job = await withAllReviews(tabId, job, hint);
  const { ask, why, backup, skip } = await quickFindAsk(job, source, filter.knownClients !== false);
  // 2.6.0: romva decides what needs who the client is (PLAN.md section 3 B): a watch's job known only by
  // its country (2.3.2), or whose client was searched before with nobody found (2.3.0). The watch logs it
  // and marks it as it does a job that does not match (nothing goes to romva).
  if (skip && source === 'watch') {
    await track({ ...who, state: 'skipped', note: skip });
    return { job, unmatched: skip };
  }
  if (why === 'known' || why === 'nobody') {
    await log('info', `Known client (another job of theirs): saved with what romva has, no AI asked · ${job.title}`, { url: job.url });
  }
  if (why === 'key') {
    // With the user's API key (1.6.7): romva asks before the save too (ai.js startApiRun), so a watch's
    // job it found nothing about is never sent. Not started (an older romva): saved at once, as before.
    const started = await startApiRun(job, source, tabId);
    if (started) {
      await markSeen([job.upworkId]);
      await track({ ...who, ai: `${aiName(started.site)} (your API key)`, state: 'asking', note: `romva asks ${aiName(started.site)} with your API key, then saves` });
      return { job, waiting: true, site: started.site, mismatch };
    }
  }
  if (ask) {
    const waiting = await waitBeforeSave({ job, source, ask, backup, tabId: source === 'page' ? tabId : null });
    if (waiting.ok) {
      // Seen now: the watch does not open it again while it waits.
      await markSeen([job.upworkId]);
      if (waiting.already) {
        // Already in line (or asked now): the board shows it again as such, saved by you when you did.
        await track({ ...who, state: waiting.already === 'asking' ? 'asking' : 'queued', note: `${source === 'page' ? 'saved by you · ' : ''}${waiting.already === 'asking' ? 'its AI is asking now' : 'already in line for the AI'}, then saves` });
        return { job, waiting: true, site: ask.site, mismatch };
      }
      // 2.1.0: in line for its AI's window, or the backup's when that AI is busy with another job.
      const or = backup ? ` (or the backup, ${aiName(backup.site)}${backup.via === 'key' ? ' with your API key' : ''}, when ${aiName(ask.site)} is busy)` : '';
      await log('ai', `Read: ${job.title}. Asking ${aiName(ask.site)}${or} about the client, then saving.`, { url: job.url });
      await track({ ...who, ai: `${aiName(ask.site)} (window)${backup ? ` · backup ${aiName(backup.site)}` : ''}`, state: 'queued', note: `waiting for ${aiName(ask.site)}${backup ? ` or ${aiName(backup.site)}` : ''}, then saves` });
      return { job, waiting: true, site: ask.site, mismatch };
    }
    return { ...(await sendJob(job, source, { site: ask.site, failed: waiting.why })), mismatch };
  }
  return { ...(await sendJob(job, source)), mismatch };
}

/**
 * What romva wants the quick-find AI asked about this job before it is saved:
 * { ask } for betaU's window, or { ask: null, why } (`key`: romva asks with the
 * user's API key, 1.6.7; anything else: save at once). 2.1.0: with `backup`, the
 * AI that takes the job while the quick find's own is busy (My profile → AI per
 * method → Quick find · backup): { site, via: 'window', choice } or { site, via: 'key' }.
 * 2.6.0: asked before every save, the quick find on or off, with where the job comes from and the
 * dashboard's "Hide clients known only by their country": `skip` says why a watch's job is not saved.
 */
async function quickFindAsk(job, source = 'page', knownClients = true) {
  try {
    const result = await api('/api/upwork/quick-find/question', { method: 'POST', body: { job: forRomva(job), source, knownClients } });
    const ask = result && result.ask;
    const b = result && result.backup;
    const backup = b && AI_NAMES[b.site] && (b.via === 'key' || (b.via === 'window' && b.site !== ask?.site)) ? b : null;
    const skip = (result && typeof result.skip === 'string' && result.skip) || null;
    return ask && ask.site && ask.question ? { ask, why: null, backup, skip } : { ask: null, why: (result && result.why) || null, backup: null, skip };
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
  // 2.6.0: romva did not keep a watch's job its quick find found nothing about (or that did not answer) and
  // that names nobody; it noted the client itself (PLAN.md section 3 B).
  const skipped = (result?.skipped || []).find((s) => s && s.upworkId === job.upworkId);
  if (skipped) {
    await log('info', `Skipped: ${skipped.why} (only city/country at most) · ${job.title}`, { url: job.url });
    await track({ id: job.upworkId, title: job.title, url: job.url, state: 'skipped', note: skipped.why });
    return { job, skipped: skipped.why, created: false };
  }
  const created = result?.created > 0;
  if (created) await countSaved();
  await local.set({ lastJob: { at: Date.now(), title: job.title, upworkId: job.upworkId, found, total, missing } });
  const how = quickFind ? (quickFind.answer ? ` (with ${aiName(quickFind.site)}'s find)` : ` (${aiName(quickFind.site)}: ${quickFind.failed})`) : '';
  await log(created ? 'saved' : 'updated', `${created ? 'Saved' : 'Updated'}: ${job.title}${how}`, { url: job.url, found, total });
  const aiSaid = quickFind ? (quickFind.answer ? `with ${aiName(quickFind.site)}’s find` : `${aiName(quickFind.site)}: ${quickFind.failed}`) : 'no quick find';
  await track({ id: job.upworkId, title: job.title, url: job.url, ...(source === 'page' ? { read: 'hand' } : {}), state: created ? 'saved' : 'updated', note: `${found} of ${total} details · ${aiSaid}` });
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
    await track({ id: P.jobIdFrom((await chrome.tabs.get(tabId).catch(() => null))?.url || ''), read: 'hand', state: 'reading', note: 'saved by you from its tab' });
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

// ------------------------------------------------------------------ watching pages (watch.js, 1.8.0: several at once)

importScripts('watch.js');
// Upwork's own API from the watched tab (1.9.0): the refresh method "Upwork API".
importScripts('gql.js');
// 2.9.0: "Keep watching": an API watch is brought back until Stop is pressed (it uses watch.js and gql.js).
importScripts('keep.js');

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
      // 1.9.0: the page's own API requests are noted from now on (its earlier ones were not seen).
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['gql-hook.js'] }).catch(() => undefined);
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
// 2.5.0: a proposal email sent from the mail signed in in this Chrome (romva's Apply; it uses ai.js's tabLoaded).
importScripts('mail.js');
