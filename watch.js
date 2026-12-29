/*
 * betaU: watching Upwork search pages (loaded by background.js; 1.8.0: several pages at once).
 *
 * The user picks the pages: the romva button on an Upwork search or Find Work page (or
 * Alt+W there), or "Watch" next to an open Upwork page on the dashboard. Each watched page
 * has its own Watch rules (read each job in its preview or a new tab, refresh every …, the
 * refresh method, the gap between jobs, tabs at once), its own queue and its own counts. The
 * filters and the jobs already seen are shared: a job found on two pages is read once.
 *
 * For each page: its new cards are checked with the filters on the page's own data for them
 * (1.7.1); the jobs that match are read one by one, in the page's preview (1.7.0, no job tab)
 * or in new tabs, and saved (background.js saveTab); the page is refreshed every few minutes.
 *
 * "Upwork API" (gql.js; 1.9.0 a refresh method, 2.0.0 a watch of its own, mode 'api'; 2.0.6 betaU's
 * own queries): Upwork's search with the page's settings is sent from its tab instead of a reload, and
 * each new job is read in full by Upwork's job-details query (no preview, no tab), signed in with the
 * page's own sign-in. When that does not work, the page's own way is used for that job (or that check).
 *
 * session `watches`: { [tabId]: { tabId, windowId, url, mode?, startedAt, saved, failed, unmatched,
 *   rules, queue: [{ id, url, title, inTab?, api?, uid?, data?, apiFailed? }], open: { [jobTabId]:
 *   { id, title, openedAt, cloudflareAt?, cloudflareRetry? } }, lastOpenAt, previewing: { id,
 *   title, startedAt, api?, waitCard? } | null, cloudflareAt?, apiCheckedAt?, apiMissingSaid?,
 *   shownAt?, keepId?, apiOk?, apiFallbacks?, lastFallback?: { at, why }, authFails?, renewedAt?,
 *   renewSince?, renewNoGood?, dogAt? } }. Every change goes through mutate(), one at a time.
 *
 * 2.9.0: the API watch is the main one (the romva button and Alt+W start it; a page watch is the
 * second way). keep.js keeps an API watch going (Chrome restarted, tab closed, signed out of Upwork,
 * no check working) until Stop is pressed. A refused sign-in: the page searches again in place,
 * then the tab is reloaded; a sign-in about to end is renewed in the page before it does.
 */

const MAX_WATCHES = 6;
const WATCH_RELOAD = 'betaU-reload:';
const WATCH_PUMP_ONCE = 'betaU-pump-once:';
/** 2.9.0: an API check that did not work is tried again a minute later. */
const WATCH_RECHECK = 'betaU-recheck:';
const LIST_PAGE = /^https:\/\/www\.upwork\.com\/(?:nx\/find-work|nx\/search\/jobs|ab\/jobs\/search|nx\/jobs\/search|search\/jobs)/;

// ------------------------------------------------------------------ the watched pages, as stored

let watchLock = Promise.resolve();

/** Changes the watched pages, one change at a time: `change(watches)` edits them in place and may return a result. */
function mutate(change) {
  const run = watchLock.then(async () => {
    const { watches = {} } = await session.get({ watches: {} });
    const result = await change(watches);
    await session.set({ watches });
    return result;
  });
  watchLock = run.catch(() => undefined);
  return run;
}

async function allWatches() {
  return (await session.get({ watches: {} })).watches || {};
}

async function getWatch(tabId) {
  return (await allWatches())[tabId] || null;
}

/** The watched page whose job tab this is: { watch, info } or null. */
async function ownerOfJobTab(jobTabId) {
  for (const w of Object.values(await allWatches())) if (w.open?.[jobTabId]) return { watch: w, info: w.open[jobTabId] };
  return null;
}

/**
 * 2.0.0: a "Watch by Upwork API" (its own panel on the dashboard) or a page watch. A watch from
 * before 2.0.0 whose refresh method was "Upwork API" is an API watch.
 */
const isApiWatch = (w) => Boolean(w) && (w.mode === 'api' || (!w.mode && w.rules?.refreshMethod === 'api'));

/**
 * A watch's rules: its own, over the defaults (the dashboard's "Rules for new page watches", or
 * "Rules for new API watches"), cleaned. `mode` for a watch not made yet. An API watch: refreshed
 * by the API, and a job the API cannot read goes the page's way (its preview, then a tab).
 */
async function rulesOf(w, mode = null) {
  const d = await settings();
  const api = mode ? mode === 'api' : isApiWatch(w);
  const base = api ? { ...d, reloadMinutes: d.apiReloadMinutes, openGapSeconds: d.apiOpenGapSeconds } : d;
  const r = { ...base, ...(w?.rules || {}) };
  return {
    openIn: !api && r.openIn === 'tab' ? 'tab' : 'preview',
    reloadMinutes: Math.min(240, Math.max(2, Math.round(Number(r.reloadMinutes)) || 10)),
    refreshMethod: api ? 'api' : r.refreshMethod === 'soft' ? 'soft' : 'page',
    maxTabs: api ? 1 : Math.min(5, Math.max(1, Math.round(Number(r.maxTabs)) || 1)),
    openGapSeconds: Math.min(600, Math.max(OPEN_GAP_MS / 1000, Math.round(Number(r.openGapSeconds)) || OPEN_GAP_MS / 1000)),
  };
}

const shortUrl = (url) => {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`.slice(0, 80);
  } catch {
    return url;
  }
};

/** A page's name from its address: "Search “video editor” · 3 Upwork filters", "Find Work (Most Recent)". */
function pageLabel(url) {
  try {
    const u = new URL(url);
    if (/find-work/.test(u.pathname)) {
      const feed = u.pathname.split('/').filter(Boolean).pop();
      return feed && feed !== 'find-work' ? `Find Work (${feed.replace(/-/g, ' ')})` : 'Find Work';
    }
    const q = (u.searchParams.get('q') || '').replace(/\s*[\\/]+$/, '').trim();
    const others = [...u.searchParams.keys()].filter((k) => !['q', 'sort', 'per_page', 'page', 'nbs'].includes(k)).length;
    return `${q ? `Search “${q.slice(0, 60)}”` : 'Search (all jobs)'}${others ? ` · ${others} Upwork filter${others === 1 ? '' : 's'}` : ''}`;
  } catch {
    return 'Upwork page';
  }
}

// ------------------------------------------------------------------ starting and stopping

/**
 * Starts watching the Upwork search or Find Work page on this tab (the page already watched: nothing).
 * `mode` 'api' (2.0.0, "Watch by Upwork API"): the tab is not refreshed; betaU sends its search again.
 */
async function startWatch(tabId, mode = 'page', { keepId = null } = {}) {
  const api = mode === 'api';
  const tab = await chrome.tabs.get(tabId);
  const url = tab.pendingUrl || tab.url || '';
  if (!/^https:\/\/www\.upwork\.com\//.test(url)) throw new Error('Open an Upwork search or Find Work page first.');
  // 2.0.6: betaU's own search takes its settings from a search page's address (not the Find Work feed).
  if (api && !/\/search\/jobs|\/jobs\/search/.test(url)) throw new Error('Watch by API works on an Upwork search page (Search for jobs, with Upwork’s filters set). Watch a Find Work page as a page.');
  if (!(await signedIn())) throw new Error('Sign in first.');
  if (await getWatch(tabId)) return { already: true };
  if (Object.keys(await allWatches()).length >= MAX_WATCHES) throw new Error(`Up to ${MAX_WATCHES} pages at once: stop one on the dashboard first.`);
  await syncSeenFromServer();
  // The token may just have been refused.
  if (!(await signedIn())) throw new Error('Signed out. Paste a new token.');
  const rules = await rulesOf(null, mode);
  const watch = { tabId, windowId: tab.windowId, url, mode: api ? 'api' : 'page', startedAt: Date.now(), saved: 0, failed: 0, unmatched: 0, rules, queue: [], open: {}, lastOpenAt: 0, previewing: null };
  // 2.9.0: an API watch is kept going (keep.js) while "Keep watching" is on.
  if (api) watch.keepId = await keepFor(tabId, url, keepId);
  const added = await mutate((ws) => {
    if (ws[tabId]) return false;
    ws[tabId] = watch;
    return true;
  });
  if (!added) return { already: true };
  await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => undefined);
  await chrome.alarms.create(`${WATCH_RELOAD}${tabId}`, { periodInMinutes: rules.reloadMinutes });
  await chrome.alarms.create(PUMP_ALARM, { periodInMinutes: 1 });
  const filters = F.summary(await currentFilter());
  const how = api
    ? `by Upwork API: check every ${rules.reloadMinutes} min, no reload, each job by its details request`
    : `refresh every ${rules.reloadMinutes} min by ${rules.refreshMethod === 'soft' ? 'the search box' : 'reloading'}, ${rules.openIn === 'preview' ? 'each job read in its preview' : 'each job read in a new tab'}`;
  await log('info', `Watching ${pageLabel(url)} (${how}). ${filters.length ? `Filters: ${filters.join(', ')}.` : 'No filters: every new job.'}`, { url });
  void watchBeat(true);
  tellPage(tabId, true);
  // An API watch looks by the API at once (the page's own cards come with the search it sends).
  if (api) await apiRefresh(tabId).catch((error) => log('error', `Upwork API: the first check did not work (${error.message}).`, { url }));
  else await collect(tabId);
  return { already: false };
}

/**
 * 2.8.0 "Watch by API": opens the saved search page (or `url`) in a new tab, waits for it to load
 * (the page's own search lets betaU note its sign-in), then watches it by Upwork API.
 */
async function watchApiPage(url) {
  const target = apiWatchUrlOf(url) || (await settings()).apiWatchUrl;
  if (!(await signedIn())) throw new Error('Sign in first.');
  if (Object.keys(await allWatches()).length >= MAX_WATCHES) throw new Error(`Up to ${MAX_WATCHES} pages at once: stop one on the dashboard first.`);
  const tab = await chrome.tabs.create({ url: target, active: true });
  await tabLoaded(tab.id, 60_000);
  // The page sends its own search just after it loads.
  await sleep(3000);
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  if (!now) throw new Error('The new Upwork tab was closed.');
  if (UPWORK_SIGN_IN.test(now.url || '')) throw new Error('Upwork asked to sign in: sign in to Upwork in that tab, then press Watch by API again.');
  return startWatch(tab.id, 'api');
}

/** Stops the user asked for, or that are not a stop at all: no alert. */
const QUIET_STOPS = ['stopped from the dashboard', 'stopped on the page', 'signed out'];

/** Stops watching one page. romva hears of a stop the user did not ask for (a Telegram alert there). */
async function stopOneWatch(tabId, why = 'stopped') {
  const w = await mutate((ws) => {
    const found = ws[tabId] || null;
    delete ws[tabId];
    return found;
  });
  if (!w) return;
  await chrome.alarms.clear(`${WATCH_RELOAD}${tabId}`);
  await chrome.alarms.clear(`${WATCH_PUMP_ONCE}${tabId}`);
  await chrome.alarms.clear(`${WATCH_RECHECK}${tabId}`);
  for (const jobTabId of Object.keys(w.open || {})) chrome.tabs.remove(Number(jobTabId)).catch(() => undefined);
  if (w.previewing) chrome.tabs.sendMessage(tabId, { type: 'betaU:preview-close' }).catch(() => undefined);
  delete runningPreview[tabId];
  await chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => undefined);
  tellPage(tabId, false);
  await log('info', `Stopped watching ${pageLabel(w.url)} (${why}). ${w.saved} saved.`, { url: w.url });
  const left = Object.keys(await allWatches()).length;
  if (!left) await chrome.alarms.clear(PUMP_ALARM);
  // Signed out: romva refused the token, and tells the user itself.
  if (why === 'signed out') return void keepLost(w, why);
  // 2.9.0: an API watch keep.js brings back: no alert now (it says when it cannot).
  if (w.keepId && (await keepLost(w, why)) === 'restore') {
    if (!left) void watchBeat(true);
    return;
  }
  const quiet = QUIET_STOPS.includes(why);
  if (!left) void watchBeat(false, why, quiet);
  else if (!quiet) {
    // Other pages are still watched: the alert for this one, then watching again.
    await watchBeat(false, `${why} (${pageLabel(w.url)})`);
    void watchBeat(true);
  }
}

/** Every page (signed out, another betaU sign-in). Kept under its old name: background.js calls it. */
async function stopWatch(why = 'stopped') {
  for (const tabId of Object.keys(await allWatches())) await stopOneWatch(Number(tabId), why);
}

/** The page's romva button shows whether it is watched. */
function tellPage(tabId, watching) {
  chrome.tabs.sendMessage(tabId, { type: 'betaU:watching', on: watching }).catch(() => undefined);
}

/** romva hears from the watch: every minute while any page is watched, and when the watch stops. Unreachable: the next minute tries again. */
async function watchBeat(watching, reason = null, byUser = false) {
  try {
    await api('/api/upwork/watch', { method: 'POST', body: { watching, ...(reason ? { reason } : {}), ...(byUser ? { byUser: true } : {}) }, timeoutMs: 25_000 });
  } catch {
    // romva unreachable, or signed out (romva says so itself then).
  }
}

/** An Upwork search made from the filters, in a new tab: set Upwork's own filters there, then watch it (romva button or Alt+W). */
async function openFilterSearch() {
  const tab = await chrome.tabs.create({ url: F.searchUrl(await currentFilter()), active: true });
  return tab.id;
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

/** A page's own Watch rules changed on the dashboard: kept, and the refresh timer follows. */
async function setWatchRules(tabId, changes) {
  const before = await getWatch(tabId);
  if (!before) throw new Error('That page is not watched any more.');
  const rules = await rulesOf({ ...before, rules: { ...before.rules, ...changes } });
  await mutate((ws) => {
    if (ws[tabId]) ws[tabId].rules = rules;
  });
  if (rules.reloadMinutes !== before.rules?.reloadMinutes) await chrome.alarms.create(`${WATCH_RELOAD}${tabId}`, { periodInMinutes: rules.reloadMinutes });
  // A new gap counts from now on.
  await chrome.alarms.clear(`${WATCH_PUMP_ONCE}${tabId}`);
  void pump(tabId);
  return rules;
}

// ------------------------------------------------------------------ for the dashboard

/** Each watched page as the dashboard shows it. */
async function watchesForDashboard() {
  const out = [];
  for (const w of Object.values(await allWatches())) {
    const alarm = await chrome.alarms.get(`${WATCH_RELOAD}${w.tabId}`).catch(() => null);
    const tab = await chrome.tabs.get(w.tabId).catch(() => null);
    const rules = await rulesOf(w);
    out.push({
      tabId: w.tabId,
      url: w.url,
      label: pageLabel(w.url),
      title: tab?.title || '',
      mode: isApiWatch(w) ? 'api' : 'page',
      startedAt: w.startedAt,
      saved: w.saved,
      failed: w.failed,
      unmatched: w.unmatched,
      queued: w.queue.length,
      opened: Object.keys(w.open).length + (w.previewing ? 1 : 0),
      previewing: w.previewing ? w.previewing.title || w.previewing.id : null,
      cloudflare: Boolean(w.cloudflareAt || Object.values(w.open).some((o) => o.cloudflareAt)),
      nextRefreshAt: alarm?.scheduledTime || null,
      rules,
      // 1.9.0: what the "Upwork API" way has seen for this page.
      api: rules.refreshMethod === 'api' ? { ...(await apiState(w.tabId)), checkedAt: w.apiCheckedAt || null } : null,
      // 2.9.0: kept going by keep.js, the checks that worked and those that went the page's way.
      keep: w.keepId ? await keepSummary(w.keepId) : null,
      apiOk: w.apiOk || 0,
      apiFallbacks: w.apiFallbacks || 0,
      lastFallback: w.lastFallback || null,
    });
  }
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * The dashboard's "Waiting jobs" (1.6.8): each page's jobs not opened yet, then those read and
 * waiting for the quick find before their save (ai.js). Each { kind: open | asking | ai | api, id, title, url, what }.
 */
async function waitingJobs() {
  const toOpen = [];
  for (const w of Object.values(await allWatches())) {
    for (const q of w.queue) toOpen.push({ kind: 'open', id: q.id, title: q.title || '', url: q.url || P.jobUrl(q.id), what: q.inTab ? 'to open in a tab' : 'to read', where: pageLabel(w.url) });
  }
  return [...toOpen, ...(await aiWaitingJobs())];
}

/** One taken off the list: not opened or saved, and kept as seen so no page queues it again. */
async function removeWaiting(kind, id) {
  if (!id) return false;
  let removed = false;
  if (kind === 'open') {
    const hit = await mutate((ws) => {
      for (const w of Object.values(ws)) {
        const found = w.queue.find((q) => q.id === id);
        if (found) {
          w.queue = w.queue.filter((q) => q.id !== id);
          return found;
        }
      }
      return null;
    });
    if (hit) {
      await log('info', `Removed from the waiting list, not opened: ${hit.title || P.jobUrl(id)}`);
      removed = true;
    }
  } else {
    removed = await removeAiWaiting(kind, id);
  }
  if (removed) {
    await markSeen([id]);
    await track({ id, state: 'removed', note: 'removed by you from the waiting list' });
  }
  return removed;
}

// ------------------------------------------------------------------ new jobs on a page

/** Reads a watched page's job cards and queues the new ones. */
async function collect(tabId) {
  if (!(await getWatch(tabId))) return;
  let cards = [];
  try {
    cards = (await chrome.tabs.sendMessage(tabId, { type: 'betaU:cards' })) || [];
  } catch {
    return; // still loading; the page reports by itself once it has cards
  }
  await enqueue(tabId, cards);
}

let enqueueing = Promise.resolve();

/** One list at a time: two reports of the same page (or one job on two pages) must not queue a job twice. */
function enqueue(tabId, cards) {
  enqueueing = enqueueing.then(() => addToQueue(tabId, cards)).catch((error) => log('error', `Could not read the watched page: ${error.message}`));
  return enqueueing;
}

async function addToQueue(tabId, cards) {
  const watch = await getWatch(tabId);
  if (!watch) return;
  // Jobs on the watched page again: Cloudflare's check there has passed (with a new page load).
  if (cards.length && watch.cloudflareAt) await watchedPagePassed(tabId);
  const { unmatched = {} } = await local.get({ unmatched: {} });
  const seen = await seenMap();
  const filter = await currentFilter();
  // A job queued, open or in the preview on any page is not queued again.
  const busy = new Set();
  for (const w of Object.values(await allWatches())) {
    for (const q of w.queue) busy.add(q.id);
    for (const o of Object.values(w.open)) busy.add(o.id);
    if (w.previewing) busy.add(w.previewing.id);
  }
  const found = cards.filter((c) => c?.id && !seen[c.id] && !unmatched[c.id] && !busy.has(c.id));
  if (!found.length) return;
  // 1.7.1: each card with the page's own data for its job, so the filters see the whole card first.
  // 1.9.0: a card from Upwork's API answer has it already.
  const data = await cardData(tabId, found.filter((c) => !c.full).map((c) => c.id));
  const fresh = found.map((c) => (!c.full && data[c.id] ? { ...c, ...P.fromSearchJob(data[c.id]), id: c.id, full: true } : c));
  const why = new Map(fresh.map((c) => [c.id, F.check(c, filter, { card: true, full: Boolean(c.full) })]));
  const matching = fresh.filter((c) => !why.get(c.id));
  const out = fresh.filter((c) => why.get(c.id));
  const kept = await mutate((ws) => {
    const w = ws[tabId];
    if (!w) return false;
    const inLine = new Set(w.queue.map((q) => q.id));
    w.unmatched += out.length;
    w.queue = [...w.queue, ...matching.filter((c) => !inLine.has(c.id)).map(queueEntry)];
    return true;
  });
  if (!kept) return;
  if (out.length) await markSeen(out.map((c) => c.id), 'unmatched');
  const label = pageLabel(watch.url);
  const source = (c) => (c.api ? 'Upwork API search' : 'the page');
  await track([
    ...matching.map((c) => ({ id: c.id, title: c.title, url: P.jobUrl(c.id), where: label, state: 'found', note: `found by ${source(c)}: matches the card filters, waiting to be read` })),
    ...out.map((c) => ({ id: c.id, title: c.title, url: P.jobUrl(c.id), where: label, state: 'skipped', note: `from the card: ${why.get(c.id)}` })),
  ]);
  const withData = fresh.filter((c) => c.full).length;
  await log('info', `${label}: ${fresh.length} new job${fresh.length === 1 ? '' : 's'}${out.length ? `, ${out.length} skipped by your filters from the card (not opened)` : ''}${withData < fresh.length ? ` (${fresh.length - withData} with the card's text only)` : ''}.`, { url: watch.url });
  if (out.length) {
    const shown = out.slice(0, 5).map((c) => `${c.title || c.id} (${why.get(c.id)})`);
    await log('info', `Skipped from the card: ${shown.join(' · ')}${out.length > 5 ? ` · and ${out.length - 5} more` : ''}`);
  }
  void pump(tabId);
}

/** A job to read, as queued: one found by Upwork's API keeps its card data (1.9.0). */
function queueEntry(c) {
  const entry = { id: c.id, url: P.jobUrl(c.id), title: c.title || '' };
  if (!c.api) return entry;
  const { id, full, api, uid, ...data } = c;
  return { ...entry, api: true, ...(uid ? { uid } : {}), data };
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

// ------------------------------------------------------------------ reading the queued jobs

const pumping = new Set();

/**
 * Reads a page's queued jobs its rules' gap apart (4 s at least): one at a time in the page's
 * preview (1.7.0), or up to its tab limit in new tabs; drops tabs that took too long.
 */
async function pump(tabId) {
  if (pumping.has(tabId)) return;
  pumping.add(tabId);
  try {
    for (;;) {
      const w = await getWatch(tabId);
      if (!w) return;
      const now = Date.now();
      for (const [jobTabId, info] of Object.entries(w.open)) {
        if (info.cloudflareAt) {
          if (now - info.cloudflareAt > CLOUDFLARE_WAIT_MS) await cloudflareGaveUp(Number(jobTabId));
        } else if (now - info.openedAt > JOB_TAB_TIMEOUT_MS) {
          await finishJobTab(Number(jobTabId), new Error('the job page did not finish loading'));
        }
      }
      // A preview this worker is not reading (it stopped meanwhile, or the read hangs): opened in a tab instead.
      if (w.previewing && (runningPreview[tabId] !== w.previewing.startedAt || now - w.previewing.startedAt > PREVIEW_STUCK_MS)) {
        await previewGaveUp(tabId, w.previewing);
      }
      const fresh = await getWatch(tabId);
      if (!fresh) return;
      const rules = await rulesOf(fresh);
      const [head] = fresh.queue;
      if (!head) return;
      // An API watch (2.0.6): every job read by betaU's own job-details query, one at a time like a preview
      // (only its id is needed, so a job the page's cards showed too); the page's way only when that failed.
      const byApi = (job) => rules.refreshMethod === 'api' && !job.apiFailed && !job.inTab;
      const viaPreview = byApi(head) || (rules.openIn === 'preview' && !head.inTab);
      if (viaPreview ? fresh.previewing : Object.keys(fresh.open).length >= rules.maxTabs) return;
      // While Cloudflare's check is up, a new tab would only meet it too: the next one opens once it has passed.
      if (fresh.cloudflareAt || Object.values(fresh.open).some((o) => o.cloudflareAt)) return;
      const wait = rules.openGapSeconds * 1000 - (Date.now() - fresh.lastOpenAt);
      // A long gap (30 s, 1 min, …): an alarm wakes the worker for the next job, which may sleep meanwhile.
      if (wait > 20_000) {
        await chrome.alarms.create(`${WATCH_PUMP_ONCE}${tabId}`, { when: Date.now() + wait });
        return;
      }
      if (wait > 0) await sleep(wait);
      // Read again after the gap: a job removed on the dashboard meanwhile is not opened.
      const next = await mutate((ws) => {
        const now2 = ws[tabId];
        if (!now2 || !now2.queue.length) return null;
        const job = now2.queue[0];
        if (byApi(job) || (rules.openIn === 'preview' && !job.inTab)) {
          if (now2.previewing) return null;
          now2.queue = now2.queue.slice(1);
          // waitCard: found by the API, its card may not be on the page yet (the page is being refreshed).
          now2.previewing = { id: job.id, title: job.title || '', startedAt: Date.now(), ...(byApi(job) ? { api: true } : job.api ? { waitCard: true } : {}) };
          now2.lastOpenAt = Date.now();
          return { job, preview: now2.previewing };
        }
        if (Object.keys(now2.open).length >= rules.maxTabs) return null;
        now2.queue = now2.queue.slice(1);
        now2.lastOpenAt = Date.now();
        return { job };
      });
      if (!next) return;
      if (next.preview) {
        void track({ id: next.job.id, title: next.job.title, read: next.preview.api ? 'api' : 'preview', state: 'reading', note: next.preview.api ? 'reading by Upwork’s job-details request' : 'reading in its preview on the watched page' });
        runningPreview[tabId] = next.preview.startedAt;
        void (next.preview.api ? apiJob(tabId, next.preview, next.job) : previewJob(tabId, next.preview));
        continue;
      }
      const job = next.job;
      void track({ id: job.id, title: job.title, read: 'tab', state: 'reading', note: 'reading in a new tab' });
      const tab = await chrome.tabs.create({ url: job.url, active: false, windowId: w.windowId }).catch(() => chrome.tabs.create({ url: job.url, active: false }));
      const info = { id: job.id, title: job.title || '', openedAt: Date.now(), ...(job.cloudflareRetry ? { cloudflareRetry: true } : {}) };
      const placed = await mutate((ws) => {
        if (!ws[tabId]) return false;
        ws[tabId].open[tab.id] = info;
        return true;
      });
      if (!placed) chrome.tabs.remove(tab.id).catch(() => undefined);
    }
  } finally {
    pumping.delete(tabId);
  }
}

// ------------------------------------------------------------------ a job read in its preview (1.7.0)

/** The preview each page is being read in by this worker now ({ [tabId]: startedAt }); a worker that stopped and started again reads none. */
const runningPreview = {};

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
    let clicked = await askTab(tabId, { type: 'betaU:preview-open', id: info.id });
    // Found by Upwork's API (1.9.0): its card comes with the page's refresh, a moment later.
    for (const end = Date.now() + 25_000; info.waitCard && !clicked?.ok && Date.now() < end; ) {
      if (!(await getWatch(tabId))) break;
      await sleep(1500);
      clicked = await askTab(tabId, { type: 'betaU:preview-open', id: info.id });
    }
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
  if (runningPreview[tabId] !== info.startedAt) return;
  await closePreview(tabId, opened?.fullPage);
  delete runningPreview[tabId];
  await finishPreview(tabId, info, error, unmatched, inTab);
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
    if (!(await getWatch(tabId))) return { ok: false, why: 'the watch stopped', inTab: false };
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
  const state = () => askTab(tabId, { type: 'betaU:preview-state', id: '', title: '' });
  const waitBack = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (back(await state())) return true;
      await sleep(400);
    }
    return false;
  };
  if (back(await state())) return;
  if (!fullPage) {
    for (const how of ['button', 'escape']) {
      await askTab(tabId, { type: 'betaU:preview-close', how });
      if (await waitBack(4000)) return;
    }
  }
  const now = await state();
  // Upwork leaves a closing panel in a hidden tab until it is shown: back on the list address is enough.
  if (now && now.kind === 'list' && !now.urlId && !fullPage) return;
  if (now?.urlId || fullPage) {
    await chrome.tabs.goBack(tabId).catch(() => undefined);
    if (await waitBack(8000)) return;
  }
  const w = await getWatch(tabId);
  if (!w) return;
  await log('error', `Could not close the job preview on ${pageLabel(w.url)}: the page is loaded again.`, { url: w.url });
  await chrome.tabs.update(tabId, { url: w.url }).catch(() => undefined);
}

/** The preview's job is done: counted, or (card gone, preview did not open) put first in line for a new tab. */
async function finishPreview(tabId, info, error, unmatched, inTab) {
  const done = await mutate((ws) => {
    const w = ws[tabId];
    if (!w || w.previewing?.startedAt !== info.startedAt) return false;
    w.previewing = null;
    if (error && inTab) {
      w.queue = [{ id: info.id, url: P.jobUrl(info.id), title: info.title || '', inTab: true }, ...w.queue.filter((q) => q.id !== info.id)];
    } else if (error) w.failed += 1;
    else if (unmatched) w.unmatched += 1;
    else w.saved += 1;
    return true;
  });
  if (!done) return;
  if (error) await track({ id: info.id, state: inTab ? 'retry' : 'failed', note: inTab ? `not read in its preview (${error.message}): a new tab next` : error.message });
  if (error && inTab) {
    await log('info', `Not read in its preview (${error.message}): opening it in a new tab instead. ${info.title || info.id}`, { url: P.jobUrl(info.id) });
  } else if (error) {
    // Seen anyway: a job that cannot be read is not opened again and again.
    await markSeen([info.id]);
    await log('error', `Skipped ${info.title || info.id}: ${error.message}`, { url: P.jobUrl(info.id) });
  }
  void pump(tabId);
}

/** A preview left over (the worker stopped while reading it): its job goes to a new tab. */
async function previewGaveUp(tabId, previewing) {
  delete runningPreview[tabId];
  await finishPreview(tabId, previewing, new Error('reading its preview did not finish'), false, true);
}

// ------------------------------------------------------------------ a job read by Upwork's API (1.9.0)

/**
 * One job Upwork's API found, read by its details request from the watched tab (gql.js), and saved
 * as from its preview: filters, quick find, romva. No click, no preview, no tab. When the API way
 * does not work for it, it goes back first in line to be read the page's way (the page is refreshed
 * so its card is there).
 */
async function apiJob(tabId, info, entry) {
  let error = null;
  let unmatched = false;
  try {
    const { job, reviewsMissing } = await readJobFromApi(tabId, { ...entry, id: info.id });
    // The client has reviews Upwork's answer did not hold (asked apart, not learned yet): said once a watch.
    if (reviewsMissing) await sayOnce(tabId, 'reviewsSaid', `Upwork API: the client’s reviews are not in Upwork’s job-details answer, so the client’s name is read from the description only. Open “View more” under a client’s recent history once on Upwork so betaU sees that request too.`);
    const saved = await saveJob(job, 'watch');
    if (saved.unmatched) {
      unmatched = true;
      await markSeen([saved.job.upworkId], 'unmatched');
      // Stays in this Chrome: nothing about a skipped job goes to romva or an AI.
      await log('info', `Skipped: ${saved.unmatched} · ${saved.job.title}`, { url: saved.job.url });
    }
  } catch (e) {
    error = e;
  }
  if (runningPreview[tabId] !== info.startedAt) return;
  delete runningPreview[tabId];
  if (error?.slow) {
    // Upwork asked to slow down: this job first in line again, a minute from now.
    await mutate((ws) => {
      const w = ws[tabId];
      if (!w || w.previewing?.startedAt !== info.startedAt) return;
      w.previewing = null;
      w.queue = [entry, ...w.queue.filter((q) => q.id !== info.id)];
      w.lastOpenAt = Date.now() + 60_000;
    });
    await log('error', `Upwork API: ${error.message}. ${info.title || info.id} is read again in a minute.`, { url: P.jobUrl(info.id) });
    await track({ id: info.id, state: 'retry', note: `${error.message}: again in a minute` });
    await chrome.alarms.create(`${WATCH_PUMP_ONCE}${tabId}`, { when: Date.now() + 65_000 });
    return;
  }
  if (!error?.fallback) return finishPreview(tabId, info, error, unmatched, false);
  // 3.1.2: no connection (Chrome's error page): a new tab would fail too and the job would be lost. The
  // page is reloaded and the job read again in a minute, ten times at most.
  if (error.errorPage && (entry.offlineTries || 0) < 10) {
    const again = await mutate((ws) => {
      const w = ws[tabId];
      if (!w || w.previewing?.startedAt !== info.startedAt) return false;
      w.previewing = null;
      w.queue = [{ ...entry, offlineTries: (entry.offlineTries || 0) + 1 }, ...w.queue.filter((q) => q.id !== info.id)];
      w.lastOpenAt = Date.now() + 60_000;
      return true;
    });
    if (!again) return;
    await track({ id: info.id, state: 'retry', note: `${error.message}: again in a minute` });
    if (!entry.offlineTries) await log('error', `Upwork API: ${error.message}. ${info.title || info.id} is read again every minute until it works (10 times at most).`, { url: P.jobUrl(info.id) });
    await chrome.alarms.create(`${WATCH_PUMP_ONCE}${tabId}`, { when: Date.now() + 65_000 });
    await refreshPage(tabId, 'page');
    return;
  }
  // 3.0.5: Cloudflare's check on this one request: read by the API again in a minute, twice at most; then the page's way.
  if (error.cloudflare && (entry.cloudflareTries || 0) < 2) {
    const again = await mutate((ws) => {
      const w = ws[tabId];
      if (!w || w.previewing?.startedAt !== info.startedAt) return false;
      w.previewing = null;
      w.queue = [{ ...entry, cloudflareTries: (entry.cloudflareTries || 0) + 1 }, ...w.queue.filter((q) => q.id !== info.id)];
      w.lastOpenAt = Date.now() + 60_000;
      return true;
    });
    if (!again) return;
    await track({ id: info.id, state: 'retry', note: 'Cloudflare’s check: read by the API again in a minute' });
    await log('info', `Upwork API: Cloudflare’s check answered for ${info.title || info.id}: read again in a minute.`, { url: P.jobUrl(info.id) });
    await chrome.alarms.create(`${WATCH_PUMP_ONCE}${tabId}`, { when: Date.now() + 65_000 });
    return;
  }
  // 2.0.7: the page's sign-in had expired (an API watch never reloads the page, so it is not renewed by
  // itself): the page searches once by its search box, which renews it and lets betaU note it, and the
  // job is read by the API again. Only when that fails too, the page's way (its preview).
  if (error.expired && !entry.renewed) {
    const again = await mutate((ws) => {
      const w = ws[tabId];
      if (!w || w.previewing?.startedAt !== info.startedAt) return false;
      w.previewing = null;
      w.queue = [{ ...entry, renewed: true }, ...w.queue.filter((q) => q.id !== info.id)];
      // The renewed sign-in needs the page's search first: at least 10 s.
      w.lastOpenAt = Date.now() + 10_000;
      return true;
    });
    if (!again) return;
    await track({ id: info.id, state: 'retry', note: 'the page’s Upwork sign-in had expired: renewed by one search on the page, then read by the API again' });
    await log('info', `Upwork API: the page’s sign-in had expired (${error.message}): the page searches once by its search box to renew it, then ${info.title || info.id} is read again.`, { url: P.jobUrl(info.id) });
    await refreshPage(tabId, 'soft');
    await chrome.alarms.create(`${WATCH_PUMP_ONCE}${tabId}`, { when: Date.now() + 15_000 });
    return;
  }
  // 3.1.2: a signed-out page opens no preview (over a minute lost on each job): a new tab at once.
  const inTab = Boolean(error.expired) && (await looksSignedOut(tabId));
  const back = await mutate((ws) => {
    const w = ws[tabId];
    if (!w || w.previewing?.startedAt !== info.startedAt) return null;
    w.previewing = null;
    w.queue = [{ ...entry, apiFailed: true, ...(inTab ? { inTab } : {}) }, ...w.queue.filter((q) => q.id !== info.id)];
    return w;
  });
  if (!back) return;
  const preview = (await rulesOf(back)).openIn === 'preview' && !inTab;
  await track({ id: info.id, state: 'retry', note: `Upwork API could not read it (${error.message}): ${preview ? 'its preview' : 'a new tab'} next` });
  await log('info', `Upwork API could not read ${info.title || info.id} (${error.message}${inTab ? '; the page is signed out of Upwork' : ''}): ${preview ? 'read in its preview' : 'opened in a new tab'} instead.`, { url: P.jobUrl(info.id) });
  if (preview) await showCards(tabId);
  void pump(tabId);
}

// ------------------------------------------------------------------ a job read in a new tab

const reading = new Set();

/** A job tab a watch opened has loaded: save it and close it (once). */
async function onJobTabReady(jobTabId) {
  if (reading.has(jobTabId)) return;
  const owner = await ownerOfJobTab(jobTabId);
  if (!owner) return;
  reading.add(jobTabId);
  try {
    // Ready after Cloudflare's check (it passed with a new page load): its time counts from now.
    if (owner.info.cloudflareAt) await cloudflarePassed(jobTabId);
    // Give the page a moment to draw the client box and the activity.
    await sleep(2500);
    const { job, unmatched } = await saveTab(jobTabId, 'watch');
    if (unmatched) {
      await markSeen([job.upworkId], 'unmatched');
      // Stays in this Chrome: nothing about a skipped job goes to romva or an AI.
      await log('info', `Skipped: ${unmatched} · ${job.title}`, { url: job.url });
    }
    await finishJobTab(jobTabId, null, Boolean(unmatched));
  } catch (error) {
    await finishJobTab(jobTabId, error);
  } finally {
    reading.delete(jobTabId);
  }
}

async function finishJobTab(jobTabId, error, unmatched = false) {
  const owner = await mutate((ws) => {
    for (const w of Object.values(ws)) {
      const info = w.open[jobTabId];
      if (!info) continue;
      delete w.open[jobTabId];
      if (error) w.failed += 1;
      else if (unmatched) w.unmatched += 1;
      else w.saved += 1;
      return { tabId: w.tabId, info };
    }
    return null;
  });
  if (!owner) return;
  if (error) {
    // Seen anyway: a job that cannot be read is not opened again and again.
    await markSeen([owner.info.id]);
    await log('error', `Skipped ${owner.info.title || owner.info.id}: ${error.message}`, { url: P.jobUrl(owner.info.id) });
    await track({ id: owner.info.id, state: 'failed', note: `its tab: ${error.message}` });
  }
  chrome.tabs.remove(jobTabId).catch(() => undefined);
  void pump(owner.tabId);
}

// ------------------------------------------------------------------ Cloudflare's check (1.6.4)

/**
 * Cloudflare's "Just a moment…" / "Verify you are human" page on a watched page or one of its job
 * tabs (content.js tells). It usually passes by itself: betaU waits, opens no new job meanwhile, and
 * goes on by itself once it has passed. Still there after 15 s: the tab comes to the front for you.
 */
async function onCloudflare(tabId, { stuck = false, passed = false } = {}) {
  const watched = await getWatch(tabId);
  const owner = watched ? null : await ownerOfJobTab(tabId);
  if (!watched && !owner) return;
  const where = watched ? pageLabel(watched.url) : `the job page${owner.info.title ? ` “${owner.info.title}”` : ''}`;
  if (passed) {
    if (watched) await watchedPagePassed(tabId);
    else await cloudflarePassed(tabId);
    return;
  }
  if (stuck) {
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
    await log('error', `Cloudflare's check on ${where} did not pass by itself: click its box on that tab. betaU goes on by itself once it passes.`);
    return;
  }
  const marked = await mutate((ws) => {
    if (watched) {
      const w = ws[tabId];
      if (!w || w.cloudflareAt) return false;
      w.cloudflareAt = Date.now();
      return true;
    }
    const w = ws[owner.watch.tabId];
    const info = w?.open[tabId];
    if (!info || info.cloudflareAt) return false;
    info.cloudflareAt = Date.now();
    return true;
  });
  if (marked) await log('info', `Cloudflare's check on ${where}: waiting for it to pass.`);
}

/** A job tab's check has passed: the job is read as usual, with the usual time to load. */
async function cloudflarePassed(jobTabId) {
  const took = await mutate((ws) => {
    for (const w of Object.values(ws)) {
      const info = w.open[jobTabId];
      if (!info?.cloudflareAt) continue;
      const ms = Date.now() - info.cloudflareAt;
      delete info.cloudflareAt;
      info.openedAt = Date.now();
      return ms;
    }
    return null;
  });
  if (took !== null) await log('info', `Cloudflare's check passed (${Math.round(took / 1000)} s): reading the job.`);
}

/** A watched page's check has passed: its jobs are read, and jobs open again. */
async function watchedPagePassed(tabId) {
  const took = await mutate((ws) => {
    const w = ws[tabId];
    if (!w?.cloudflareAt) return null;
    const ms = Date.now() - w.cloudflareAt;
    delete w.cloudflareAt;
    return ms;
  });
  if (took === null) return;
  await log('info', `Cloudflare's check on the watched page passed (${Math.round(took / 1000)} s): going on.`);
  setTimeout(() => void collect(tabId), 2000);
  void pump(tabId);
}

/** A job tab Cloudflare held too long: closed, and its job opened once more at the end of its page's queue (not marked seen). */
async function cloudflareGaveUp(jobTabId) {
  const owner = await ownerOfJobTab(jobTabId);
  if (!owner) return;
  const { info } = owner;
  if (info.cloudflareRetry) {
    await finishJobTab(jobTabId, new Error(`Cloudflare's check did not pass in ${CLOUDFLARE_WAIT_MS / 60_000} min, twice`));
    return;
  }
  await mutate((ws) => {
    const w = ws[owner.watch.tabId];
    if (!w) return;
    delete w.open[jobTabId];
    w.queue = [...w.queue.filter((q) => q.id !== info.id), { id: info.id, url: P.jobUrl(info.id), title: info.title || '', cloudflareRetry: true, inTab: true }];
  });
  chrome.tabs.remove(jobTabId).catch(() => undefined);
  await log('error', `Cloudflare's check did not pass in ${CLOUDFLARE_WAIT_MS / 60_000} min: ${info.title || info.id} is opened once more later.`, { url: P.jobUrl(info.id) });
}

// ------------------------------------------------------------------ refreshing a page

/**
 * The watched page again, by its rules' method: `page` reloads the whole page; `soft` (1.6.3) writes
 * "/" or "\" at the end of the page's search box and searches, as a person would, so Upwork loads the list
 * again without reloading the page. Upwork ignores the sign, so the jobs found stay the same. When the search
 * does not start, the same search is loaded as an address; a page with no search box is reloaded.
 */
async function refreshWatched(tabId) {
  const w = await getWatch(tabId);
  if (!w) return;
  // While jobs are still open, queued or in the preview, the page waits for them.
  if (w.queue.length || Object.keys(w.open).length || w.previewing) return;
  const { refreshMethod } = await rulesOf(w);
  if (refreshMethod === 'api') return apiRefresh(tabId);
  await refreshPage(tabId, refreshMethod);
}

/** 2.9.1: what betaU last did to a watched page, for learning how the page renews its sign-in (gql.js). */
let lastPageAction = null;

/** The watched page loaded again by this method ('page' or 'soft'); the tab gone: the watch stops. */
async function refreshPage(tabId, refreshMethod) {
  lastPageAction = { what: refreshMethod === 'soft' ? 'searched again in place' : 'reloaded the page', at: Date.now() };
  await mutate((ws) => {
    if (ws[tabId]) ws[tabId].shownAt = Date.now();
  });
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
    // 3.1.2: an error page (no connection) or a page still loading cannot be searched in: that tab is not gone.
    if (!(await chrome.tabs.get(tabId).catch(() => null))) return void stopOneWatch(tabId, 'the watched tab is gone');
    await chrome.tabs.reload(tabId).catch(() => undefined);
  }
}

/** 3.1.2: whether the page is Upwork's signed-out one: "Log in" in its top bar (its searches still show jobs, so nothing else tells). */
async function looksSignedOut(tabId) {
  const [out] = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: () => [...document.querySelectorAll('header a[href*="login"], nav a[href*="login"]')].some((a) => a.getClientRects().length > 0 && /^log ?in$/i.test((a.innerText || '').trim())),
    })
    .catch(() => []);
  return Boolean(out?.result);
}

/**
 * 3.1.2: a signed-out watched page is taken to Upwork's own sign-in page. Still remembered there, Upwork
 * signs it in and sends it back by itself, and the watch goes on; else the sign-in page stays, and the
 * watch waits for you as "signed out of Upwork" (keep.js: one alert, on again once you have signed in).
 */
async function toSignIn(tabId, url) {
  lastPageAction = { what: 'opened the sign-in page', at: Date.now() };
  const to = new URL(url);
  await chrome.tabs.update(tabId, { url: `https://www.upwork.com/ab/account-security/login?redir=${encodeURIComponent(to.pathname + to.search)}` });
  await sleep(1500);
  await tabLoaded(tabId, 60_000).catch(() => undefined);
  await sleep(3000);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !(await getWatch(tabId))) return;
  if (UPWORK_SIGN_IN.test(tab.url || '')) return stopOneWatch(tabId, 'signed out of Upwork');
  // Sent somewhere else after the sign-in: back to the watched search (onUpdated may have followed the page).
  const w = await mutate((ws) => {
    if (!ws[tabId]) return null;
    ws[tabId].url = url;
    delete ws[tabId].signingInAt;
    return ws[tabId];
  });
  if (w?.keepId) await keepUrl(w.keepId, url);
  if (w && searchKey(tab.url || '') !== searchKey(url)) await chrome.tabs.update(tabId, { url });
}

/** 3.1.2: checks refused in a row that are tried again a minute later; after them, only at the watch's own period. */
const QUICK_RECHECKS = 3;
/** How long a Cloudflare check on the watched page is left alone to be clicked. */
const CLOUDFLARE_LEAVE_MS = 10 * 60_000;

/** Checks in a row answered by Cloudflare's check before the watched tab is reloaded to show it (3.0.5). */
const CLOUDFLARE_CHECKS_MAX = 3;

/**
 * "Upwork API" (1.9.0): the page's own search sent again from its tab (gql.js), no reload. Its new
 * jobs are queued with their whole card data, as from the page. Not seen yet, or not working
 * (signed out, Cloudflare's check): the page searches by its search box this time, and the request
 * it makes then is used next time.
 */
async function apiRefresh(tabId) {
  const w = await getWatch(tabId);
  if (!w) return;
  // 3.1.2: Cloudflare's check is on the page: a reload would only start it over while you click its box.
  if (w.cloudflareAt && Date.now() - w.cloudflareAt < CLOUDFLARE_LEAVE_MS) return;
  // On Upwork's sign-in page just now (toSignIn).
  if (w.signingInAt && Date.now() - w.signingInAt < 90_000) return;
  const found = await apiSearch(tabId, w.url);
  if (!found.ok && found.slow) {
    // Upwork asks to slow down: no reload either (it would only ask more); the next check tries again.
    await log('error', `Upwork API: ${found.why}. Nothing done this time; a longer “Check for new jobs every” is gentler.`, { url: w.url });
    return;
  }
  if (!found.ok && found.cloudflare) {
    // 3.0.5: Cloudflare's check on this one request: the sign-in is still good, and searching again or
    // reloading only asks more. The next check tries again; the third in a row reloads the tab, so
    // the check shows there and can be clicked.
    const times = await mutate((ws) => {
      const x = ws[tabId];
      if (!x) return 0;
      x.lastFallback = { at: Date.now(), why: found.why };
      const n = (x.cloudflareChecks || 0) + 1;
      x.cloudflareChecks = n >= CLOUDFLARE_CHECKS_MAX ? 0 : n;
      return n;
    });
    if (!times) return;
    const show = times >= CLOUDFLARE_CHECKS_MAX;
    await log(
      show ? 'error' : 'info',
      `Upwork API: Cloudflare’s check answered the search on ${pageLabel(w.url)} (${times} in a row): ${show ? 'the tab is reloaded, so the check shows there' : 'nothing done this time, the next check tries again'}.`,
      { url: w.url },
    );
    if (show) await refreshPage(tabId, 'page');
    return;
  }
  if (!found.ok) {
    // 2.9.0: a refused sign-in: how long it lasted is learned, and it is dropped.
    if (found.expired) await noteExpired();
    const fails = await mutate((ws) => {
      const x = ws[tabId];
      if (!x) return 0;
      if (found.missing) x.apiMissingSaid = true;
      x.apiFallbacks = (x.apiFallbacks || 0) + 1;
      x.lastFallback = { at: Date.now(), why: found.why };
      x.authFails = (x.authFails || 0) + 1;
      return x.authFails;
    });
    // 3.1.2: refused again and the page shows "Log in": Upwork's sign-in page, once in 30 min.
    if (fails >= 2 && !found.errorPage && Date.now() - (w.signInTriedAt || 0) > 30 * 60_000 && (await looksSignedOut(tabId))) {
      await mutate((ws) => {
        if (ws[tabId]) ws[tabId].signingInAt = ws[tabId].signInTriedAt = Date.now();
      });
      await log('error', `Upwork API: ${pageLabel(w.url)} is signed out of Upwork (its page shows “Log in”; ${found.why}): Upwork’s sign-in page is opened in its tab.`, { url: w.url });
      await chrome.alarms.create(`${WATCH_RECHECK}${tabId}`, { delayInMinutes: 2 });
      return toSignIn(tabId, w.url);
    }
    // 2.9.0: first the page searches again in place (it sends a new sign-in); still refused: the tab is reloaded.
    const how = fails >= 2 || found.errorPage ? 'page' : 'soft';
    // 3.1.2: hours of refusals were a reload and a line every minute, and Cloudflare's check after many of them.
    const quick = fails <= QUICK_RECHECKS;
    const quiet = (found.missing && w.apiMissingSaid && how === 'soft') || (!quick && fails % 12 !== 0);
    if (!quiet) {
      await log(
        found.missing && fails < 2 ? 'info' : 'error',
        found.missing && fails < 2
          ? `Upwork API: betaU has no working Upwork sign-in of ${pageLabel(w.url)} now (${found.why}): the page searches once in place, and its new sign-in is noted then.`
          : `Upwork API: the search did not work (${found.why}): ${how === 'page' ? 'the tab is reloaded' : 'the page searches again in place'} this time${fails === QUICK_RECHECKS ? ', and from now on only at each check, not every minute' : quick ? '' : ` (${fails} checks in a row)`}.`,
        { url: w.url },
      );
    }
    // Checked again in a minute, not at the next period (3.1.2: the first times only).
    if (quick) await chrome.alarms.create(`${WATCH_RECHECK}${tabId}`, { delayInMinutes: 1 });
    return refreshPage(tabId, how);
  }
  const before = await mutate((ws) => {
    const x = ws[tabId];
    if (!x) return null;
    const was = { authFails: x.authFails || 0, renewedAt: x.renewedAt || 0, renewSince: x.renewSince || 0, renewNoGood: Boolean(x.renewNoGood) };
    x.apiCheckedAt = Date.now();
    x.apiOk = (x.apiOk || 0) + 1;
    delete x.apiMissingSaid;
    delete x.authFails;
    delete x.cloudflareChecks;
    delete x.dogAt;
    return was;
  });
  if (!before) return;
  if (before.authFails) await log('info', `Upwork API: ${pageLabel(w.url)} works again by the API.`, { url: w.url });
  // Sorted by relevance, a new job can sit below the 50 Upwork sends: newest first is needed.
  if (found.sort && !/recen|newest|date|posted|publish|create/i.test(found.sort)) {
    await sayOnce(tabId, 'sortSaid', `Upwork API: ${pageLabel(w.url)} is sorted by “${found.sort}”, so a new job can be missed. Sort it by Most recent on Upwork (the watch follows the page).`);
  }
  await enqueue(tabId, found.jobs.map((j) => ({ ...j, id: j.upworkId, full: true, api: true })));
  await renewEarly(tabId, before);
}

/**
 * 2.9.0: the page's sign-in renewed before Upwork refuses it: when the newest one is expected to
 * end (the token's own end, or how long the last ones lasted) before the next check, the page
 * searches again in place (no reload), and sends a new one. When that gave no new sign-in, betaU
 * stops renewing early on this page and waits for Upwork's refusal instead (no needless reloads).
 */
async function renewEarly(tabId, before) {
  const w = await getWatch(tabId);
  if (!w || w.queue.length || w.previewing) return;
  const info = await signInInfo();
  // The last early renewal: did the page send a new sign-in?
  if (before.renewedAt && !before.renewNoGood && before.renewSince && info.since === before.renewSince) {
    await mutate((ws) => {
      if (ws[tabId]) ws[tabId].renewNoGood = true;
    });
    await log('info', `Upwork API: searching again in the page gave no new sign-in, so betaU renews it when Upwork refuses it (one search in place, then a reload).`, { url: w.url });
    return;
  }
  if (before.renewNoGood || !info.noted || !info.expiresAt) return;
  if (Date.now() - before.renewedAt < 10 * 60_000) return;
  const rules = await rulesOf(w);
  if (Date.now() < info.expiresAt - (rules.reloadMinutes + 2) * 60_000) return;
  await mutate((ws) => {
    if (!ws[tabId]) return;
    ws[tabId].renewedAt = Date.now();
    ws[tabId].renewSince = info.since;
  });
  await log('info', `Upwork API: the page’s sign-in ends ${info.expiresAt > Date.now() ? `in about ${Math.max(1, Math.round((info.expiresAt - Date.now()) / 60_000))} min` : 'about now'}: renewed early, the page searches again in place.`, { url: w.url });
  await refreshPage(tabId, 'soft');
}

/** A note logged once per watched page (`flag` remembers it on the watch). */
async function sayOnce(tabId, flag, text) {
  const first = await mutate((ws) => {
    const w = ws[tabId];
    if (!w || w[flag]) return false;
    w[flag] = true;
    return true;
  });
  if (first) await log('info', text);
}

/** The watched page refreshed so the cards of jobs the API found are on it (at most once in 90 s). */
async function showCards(tabId) {
  const w = await getWatch(tabId);
  if (!w || Date.now() - (w.shownAt || 0) < 90_000) return;
  await refreshPage(tabId, 'soft');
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

// ------------------------------------------------------------------ the page's romva button and Alt+W

/**
 * The romva button on a search page, or Alt+W there (1.6.5): watch this page; on a watched page
 * the button stops it (it asks first, on the page). The page's toast says what happened.
 */
async function watchFromPage(tabId, { toggle = false } = {}) {
  const v = await chrome.tabs.sendMessage(tabId, { type: 'betaU:view' }).catch(() => null);
  if (!v) return log('error', 'Alt+W: this Upwork tab has no betaU yet. Reload the page, then press Alt+W again.');
  const watched = await getWatch(tabId);
  if (watched) {
    if (!toggle) return toast(tabId, `Already watching this page (${pageLabel(watched.url)}). Stop it with the romva button or on the dashboard.`);
    await stopOneWatch(tabId, 'stopped on the page');
    return toast(tabId, 'Stopped watching this page.');
  }
  if (v.kind === 'job' && v.panel) return toast(tabId, 'Close the job’s details panel first, then watch the search page.', true);
  if (v.kind !== 'list') return toast(tabId, 'betaU watches an Upwork search page. Open one, then press its romva button or Alt+W.', true);
  try {
    // 2.9.0: the API watch first. A Find Work page has no search settings: the saved search page is watched instead.
    const tab = await chrome.tabs.get(tabId);
    if (!/\/search\/jobs|\/jobs\/search/.test(tab.url || '')) {
      await toast(tabId, 'Find Work has no search settings for Upwork’s API: betaU opens your saved search page in a new tab and watches it.');
      await watchApiPage();
      return;
    }
    await startWatch(tabId, 'api');
    const w = await getWatch(tabId);
    const rules = await rulesOf(w);
    const others = Object.keys(await allWatches()).length - 1;
    await toast(tabId, `Watching this page by Upwork API: every ${rules.reloadMinutes} min betaU searches it, no reload; new jobs that match your filters are saved to romva.${others ? ` ${others + 1} pages watched now.` : ''}`);
  } catch (error) {
    await log('error', `Could not watch: ${error.message}`);
    await toast(tabId, `Could not watch: ${error.message}`, true);
  }
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-job' && command !== 'watch-page') return;
  const target = tab?.id ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!target?.id || !/^https:\/\/www\.upwork\.com\//.test(target.url || '')) return;
  void (command === 'save-job' ? saveFromUser(target.id) : watchFromPage(target.id));
});

// ------------------------------------------------------------------ events

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const reply = (promise) => {
    promise.then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  };
  const fromTab = sender.tab?.id;
  switch (message?.type) {
    case 'betaU:save':
      return reply(saveFromUser(message.tabId ?? fromTab));
    case 'betaU:cards-changed':
      if (fromTab) {
        getWatch(fromTab).then((w) => {
          if (w) void enqueue(fromTab, message.cards);
        });
      }
      return false;
    case 'betaU:job-ready':
      if (fromTab) void onJobTabReady(fromTab);
      return false;
    case 'betaU:cloudflare':
      if (fromTab) void onCloudflare(fromTab, message);
      return false;
    case 'betaU:pause':
      // A hidden tab's wait, timed here (content.js pause(), 1.7.0).
      setTimeout(() => sendResponse(true), Math.min(10_000, Math.max(0, Number(message.ms) || 0)));
      return true;
    case 'betaU:sign-in':
      return reply(signIn(message));
    case 'betaU:sign-out':
      return reply(signOut().then(() => ({ ok: true })));
    // The romva button on a search page (1.8.0): watch it, or stop watching it.
    case 'betaU:watch-toggle':
      return reply(watchFromPage(fromTab, { toggle: true }).then(async () => ({ ok: true, watching: Boolean(await getWatch(fromTab)) })));
    case 'betaU:watch-status':
      return reply(getWatch(fromTab).then((w) => ({ watching: Boolean(w) })));
    case 'betaU:watch-start':
      return reply(startWatch(Number(message.tabId), message.mode === 'api' ? 'api' : 'page').then((r) => ({ ok: true, ...r })));
    // 2.8.0: "Watch by API" opens the saved search page in a new tab and watches it.
    case 'betaU:watch-api-url':
      return reply(watchApiPage(message.url).then((r) => ({ ok: true, ...r })));
    // 2.9.0: a watch keep.js is bringing back, forgotten (not brought back).
    case 'betaU:keep-forget':
      return reply(keepForget(String(message.id || '')).then(() => ({ ok: true })));
    case 'betaU:watch-stop':
      return reply((message.tabId ? stopOneWatch(Number(message.tabId), 'stopped from the dashboard') : stopWatch('stopped from the dashboard')).then(() => ({ ok: true })));
    case 'betaU:watch-rules':
      return reply(setWatchRules(Number(message.tabId), message.rules || {}).then((rules) => ({ ok: true, rules })));
    // 2.0.2: the live "Test Upwork API" (gql.js): betaU's own search and job-details queries from an Upwork tab.
    case 'betaU:api-test':
      return reply(apiTest(Number(message.tabId)).then((result) => ({ ok: true, result })));
    case 'betaU:open-search':
    case 'betaU:watch-search':
      return reply(openFilterSearch().then(() => ({ ok: true })));
    case 'betaU:filter-save':
      return reply(
        (async () => {
          const changed = await saveFilter(message.filter);
          if (message.watch) await openFilterSearch();
          else if (changed) for (const tabId of Object.keys(await allWatches())) void collect(Number(tabId));
          return { ok: true, changed };
        })(),
      );
    case 'betaU:status':
      return reply(
        (async () => {
          const [auth, s, stored] = await Promise.all([signedIn(), settings(), local.get({ today: {}, lastJob: null, log: [], authError: null, filter: {} })]);
          return {
            user: auth?.user || null,
            token: auth ? { label: auth.label, expiresAt: auth.expiresAt } : null,
            // 2.7.0: a newer betaU on romva, or null.
            newerBetaU: auth ? await newerBetaU() : null,
            authError: stored.authError,
            settings: s,
            filters: F.summary(stored.filter),
            watches: await watchesForDashboard(),
            // 2.9.0: API watches keep.js is bringing back, and the page's sign-in (age, expected end).
            restoring: await keepsRestoring(),
            signIn: await signInInfo(),
            maxWatches: MAX_WATCHES,
            waiting: await waitingJobs(),
            today: stored.today.date === todayKey() ? stored.today.count || 0 : 0,
            lastJob: stored.lastJob,
            log: stored.log.slice(0, LOG_MAX),
            // 1.9.2: each job's status (the Jobs tab).
            board: await boardList(),
          };
        })(),
      );
    // The rules a newly watched page starts with (the dashboard's "Rules for new pages").
    case 'betaU:settings':
      return reply(
        local.set(message.settings).then(async () => {
          // 2.9.0: "Keep watching" switched: the API watches now open are kept going, or none is.
          if (message.settings && 'keepWatching' in message.settings) await keepSwitched(Boolean(message.settings.keepWatching));
          return { ok: true };
        }),
      );
    case 'betaU:waiting-remove':
      return reply(removeWaiting(String(message.kind || ''), String(message.id || '')).then((removed) => ({ ok: removed })));
    case 'betaU:clear-log':
      return reply(withLog(() => local.set({ log: [] })).then(() => ({ ok: true })));
    case 'betaU:clear-board':
      return reply(boardLock.then(() => local.set({ board: {} })).then(() => ({ ok: true })));
    case 'betaU:forget-seen':
      return reply(local.set({ seen: {} }).then(() => syncSeenFromServer()).then((n) => ({ ok: true, known: n })));
    default:
      return false;
  }
});

/** Upwork's sign-in page: the watch cannot go on. */
const UPWORK_SIGN_IN = /^https:\/\/www\.upwork\.com\/(ab\/account-security\/login|nx\/login|login)\b/;

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) {
    void getWatch(tabId).then(async (w) => {
      if (!w) return;
      if (UPWORK_SIGN_IN.test(change.url)) {
        // Opened by betaU itself, it may go on by itself: toSignIn looks where it ended.
        if (w.signingInAt && Date.now() - w.signingInAt < 90_000) return;
        return stopOneWatch(tabId, 'signed out of Upwork');
      }
      // Upwork's own filters changed on the watched page (a new search address): the watch follows it.
      if (LIST_PAGE.test(change.url) && !P.jobIdFrom(change.url) && change.url !== w.url) {
        await mutate((ws) => {
          if (ws[tabId]) ws[tabId].url = change.url;
        });
        if (w.keepId) await keepUrl(w.keepId, change.url);
      }
    });
  }
  if (change.status !== 'complete') return;
  void getWatch(tabId).then((w) => {
    if (!w) return;
    tellPage(tabId, true);
    setTimeout(() => void collect(tabId), 3000);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void getWatch(tabId).then(async (w) => {
    if (w) return stopOneWatch(tabId, 'the watched tab was closed');
    if (await ownerOfJobTab(tabId)) return finishJobTab(tabId, new Error('the tab was closed'));
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith(WATCH_PUMP_ONCE)) void pump(Number(alarm.name.slice(WATCH_PUMP_ONCE.length)));
  if (alarm.name.startsWith(WATCH_RELOAD)) void refreshWatched(Number(alarm.name.slice(WATCH_RELOAD.length)));
  if (alarm.name.startsWith(WATCH_RECHECK)) void refreshWatched(Number(alarm.name.slice(WATCH_RECHECK.length)));
  if (alarm.name === PUMP_ALARM) {
    void allWatches().then((ws) => {
      const ids = Object.keys(ws);
      for (const tabId of ids) void pump(Number(tabId));
      if (ids.length) void watchBeat(true);
    });
  }
});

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
