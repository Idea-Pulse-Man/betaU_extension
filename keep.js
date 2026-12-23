/*
 * betaU 2.9.0: "Keep watching" (loaded by background.js after watch.js; on by default).
 *
 * An API watch is kept going until the user presses Stop (on the dashboard or the page's romva
 * button) or signs betaU out. Whatever else ends it, betaU brings it back:
 *   - Chrome restarted, or betaU reloaded or updated (the session's watches are gone): the same
 *     search page, when Chrome reopened it, is watched again; else it opens in a new tab;
 *   - the watched tab closed, crashed or left Upwork: reopened a minute later;
 *   - signed out of Upwork: one alert on romva (Telegram), the sign-in tab is left alone while it is
 *     in front of you, and watched again as soon as it leaves Upwork's sign-in page;
 *   - the watchdog: no check worked for 3 checks (10 min at least): the tab is reloaded; still
 *     nothing after as long again: the tab is closed and opened fresh.
 * While it brings a watch back romva hears "watching" (no alert); 3 failed tries in a row are one
 * alert ("betaU could not bring the watch back"), and it keeps trying (every 15 min at most).
 *
 * local `keeps`: { [id]: { id, url, rules?, createdAt, tabId, lostAt?, why?, retryAt?, tries,
 *   restarts, restartedAt?, alerted?, waitTabId?, openingAt? } }. One change at a time (keepMutate).
 */

const KEEP_ALARM = 'betaU-keep';
/** Stops that are a real stop: the watch is forgotten. */
const USER_STOPS = ['stopped from the dashboard', 'stopped on the page', 'signed out'];
const SIGNED_OUT_OF_UPWORK = 'signed out of Upwork';
/** Tries before romva hears that betaU cannot bring a watch back. */
const KEEP_ALERT_TRIES = 3;

let keepLock = Promise.resolve();
function keepMutate(change) {
  const run = keepLock.then(async () => {
    const { keeps = {} } = await local.get({ keeps: {} });
    const result = await change(keeps);
    await local.set({ keeps });
    return result;
  });
  keepLock = run.catch(() => undefined);
  return run;
}

async function allKeeps() {
  return (await local.get({ keeps: {} })).keeps || {};
}

/** A search page's address without what changes by itself (the "/" the search box adds): two tabs on the same search match. */
function searchKey(url) {
  try {
    const u = new URL(url);
    const params = [...u.searchParams.entries()].filter(([k]) => !['q', 'nav_dir', 'page'].includes(k)).sort(([a], [b]) => a.localeCompare(b));
    const q = (u.searchParams.get('q') || '').replace(/\s*[\\/]+$/, '').trim();
    return `${u.pathname.replace(/\/+$/, '')}?${q}&${params.map(([k, v]) => `${k}=${v}`).join('&')}`;
  } catch {
    return url;
  }
}

const isSearchPage = (url) => /^https:\/\/www\.upwork\.com\/.*(?:\/search\/jobs|\/jobs\/search)/.test(url || '');

// ------------------------------------------------------------------ called by watch.js

/** An API watch started on `tabId`: kept going (a new entry, or `keepId`'s coming back). Gives its id, or null when "Keep watching" is off. */
async function keepFor(tabId, url, keepId = null) {
  if (!(await settings()).keepWatching) return null;
  const id = await keepMutate((keeps) => {
    // The same page being brought back (Watch by API pressed meanwhile): that entry, not a second one.
    const key = searchKey(url);
    const k = (keepId && keeps[keepId]) || Object.values(keeps).find((x) => x.tabId === tabId) || Object.values(keeps).find((x) => !x.tabId && searchKey(x.url) === key) || null;
    // openingAt: keepTick leaves it alone while its watch is being added.
    if (k) {
      Object.assign(k, { tabId, url, lostAt: null, why: null, retryAt: null, tries: 0, alerted: false, waitTabId: null, openingAt: Date.now() });
      return k.id;
    }
    const fresh = `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    keeps[fresh] = { id: fresh, url, createdAt: Date.now(), tabId, tries: 0, restarts: 0, openingAt: Date.now() };
    return fresh;
  });
  await chrome.alarms.create(KEEP_ALARM, { periodInMinutes: 1 });
  return id;
}

/**
 * The watch `w` ended (`why`). Gives 'restore' when keep.js brings it back without an alert now,
 * 'alert' when it brings it back but romva should hear now (signed out of Upwork), null when it
 * is forgotten (the user stopped it, or "Keep watching" is off).
 */
async function keepLost(w, why) {
  if (!w?.keepId) return null;
  if (USER_STOPS.includes(why) || !(await settings()).keepWatching) {
    await keepMutate((keeps) => void delete keeps[w.keepId]);
    return null;
  }
  const signedOut = why === SIGNED_OUT_OF_UPWORK;
  const kept = await keepMutate((keeps) => {
    const k = keeps[w.keepId];
    if (!k) return false;
    Object.assign(k, {
      url: w.url || k.url,
      rules: w.rules || k.rules,
      tabId: null,
      lostAt: Date.now(),
      why,
      // A closed tab: a minute (time to stop it on the dashboard); signed out: when the sign-in tab leaves the sign-in page.
      retryAt: signedOut ? Date.now() + 10 * 60_000 : Date.now() + (/closed/.test(why) ? 60_000 : 5_000),
      tries: 0,
      alerted: signedOut,
      waitTabId: signedOut ? w.tabId : null,
      openingAt: null,
    });
    return true;
  });
  if (!kept) return null;
  await chrome.alarms.create(KEEP_ALARM, { periodInMinutes: 1 });
  // A short wait: tried as soon as it ends, not at the next minute.
  if (!signedOut && !/closed/.test(why)) setTimeout(() => void keepTick(), 6_000);
  await log(signedOut ? 'error' : 'info', signedOut
    ? `Keep watching: signed out of Upwork. Sign in to Upwork in that tab (or any): betaU watches ${pageLabel(w.url)} again by itself.`
    : `Keep watching: ${pageLabel(w.url)} stopped (${why}). betaU brings it back ${/closed/.test(why) ? 'in a minute (press Forget on the dashboard to let it go)' : 'now'}.`, { url: w.url });
  return signedOut ? 'alert' : 'restore';
}

/** The watched page's address changed (Upwork's filters): kept for the next time it comes back. */
async function keepUrl(id, url) {
  await keepMutate((keeps) => {
    if (keeps[id]) keeps[id].url = url;
  });
}

/** For a watch's card: { restarts, restartedAt, lastWhy }. */
async function keepSummary(id) {
  const k = (await allKeeps())[id];
  return k ? { restarts: k.restarts || 0, restartedAt: k.restartedAt || null, lastWhy: k.lastWhy || null } : null;
}

/** The watches being brought back, for the dashboard. */
async function keepsRestoring() {
  const running = new Set(Object.values(await allWatches()).map((w) => w.keepId).filter(Boolean));
  return Object.values(await allKeeps())
    .filter((k) => !running.has(k.id))
    .map((k) => ({ id: k.id, url: k.url, label: pageLabel(k.url), why: k.why || 'Chrome or betaU restarted', lostAt: k.lostAt || null, retryAt: k.retryAt || null, tries: k.tries || 0, alerted: Boolean(k.alerted), signedOut: k.why === SIGNED_OUT_OF_UPWORK, opening: Boolean(k.openingAt && Date.now() - k.openingAt < 3 * 60_000) }));
}

/** "Forget" on the dashboard: not brought back. */
async function keepForget(id) {
  const k = (await allKeeps())[id];
  if (!k) return;
  await keepMutate((keeps) => void delete keeps[id]);
  await log('info', `Keep watching: ${pageLabel(k.url)} forgotten; it is not brought back.`, { url: k.url });
  if (!Object.keys(await allWatches()).length && !Object.keys(await allKeeps()).length) void watchBeat(false, 'forgotten on the dashboard', true);
}

/** The switch: on = the API watches now open are kept going; off = none is (nothing is brought back). */
async function keepSwitched(on) {
  if (!on) {
    await local.set({ keeps: {} });
    await mutate((ws) => {
      for (const w of Object.values(ws)) delete w.keepId;
    });
    await chrome.alarms.clear(KEEP_ALARM);
    await log('info', 'Keep watching: off. A watch that stops is not brought back.');
    return;
  }
  for (const w of Object.values(await allWatches())) {
    if (!isApiWatch(w) || w.keepId) continue;
    const id = await keepFor(w.tabId, w.url);
    await mutate((ws) => {
      if (ws[w.tabId]) ws[w.tabId].keepId = id;
    });
  }
  await log('info', 'Keep watching: on. An API watch is brought back until you press Stop.');
}

// ------------------------------------------------------------------ bringing watches back

const reopening = new Set();
const backoff = (tries) => [1, 2, 5, 10, 15][Math.min(tries, 4)] * 60_000;

/** Every minute (and when Chrome or betaU starts): each kept watch that is not running is brought back when its time has come. */
async function keepTick() {
  const keeps = await allKeeps();
  if (!Object.keys(keeps).length) {
    await chrome.alarms.clear(KEEP_ALARM);
    return;
  }
  if (!(await settings()).keepWatching || !(await signedIn())) return;
  const running = new Set(Object.values(await allWatches()).map((w) => w.keepId).filter(Boolean));
  let restoring = false;
  for (const k of Object.values(keeps)) {
    if (running.has(k.id)) continue;
    // Its watch is gone with no word: the session was emptied (Chrome or betaU restarted).
    if (!k.lostAt) {
      await keepMutate((ks) => {
        if (ks[k.id]) Object.assign(ks[k.id], { lostAt: Date.now(), why: 'Chrome or betaU restarted', retryAt: Date.now(), tries: 0, tabId: null });
      });
      k.retryAt = Date.now();
      k.why = 'Chrome or betaU restarted';
    }
    if (!k.alerted) restoring = true;
    if (reopening.has(k.id) || (k.openingAt && Date.now() - k.openingAt < 3 * 60_000)) continue;
    if (Date.now() < (k.retryAt || 0)) continue;
    void reopenKept(k.id);
  }
  // romva: still watching (being brought back), not stopped.
  if (restoring) void watchBeat(true);
}

/** One kept watch brought back: its tab if Chrome has it open, else a new tab (in the background). */
async function reopenKept(id) {
  if (reopening.has(id)) return;
  reopening.add(id);
  let k = (await allKeeps())[id];
  try {
    if (!k) return;
    if (Object.keys(await allWatches()).length >= MAX_WATCHES) {
      await keepMutate((ks) => {
        if (ks[id]) ks[id].retryAt = Date.now() + 5 * 60_000;
      });
      return;
    }
    const tabs = await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []);
    const waiting = k.waitTabId ? tabs.find((t) => t.id === k.waitTabId) : null;
    // Signed out of Upwork: the sign-in tab is not touched while it is in front of you (you may be typing).
    if (waiting && UPWORK_SIGN_IN.test(waiting.url || '') && waiting.active) {
      const win = await chrome.windows.get(waiting.windowId).catch(() => null);
      if (win?.focused) {
        await keepMutate((ks) => {
          if (ks[id]) ks[id].retryAt = Date.now() + 10 * 60_000;
        });
        return;
      }
    }
    await keepMutate((ks) => {
      if (ks[id]) ks[id].openingAt = Date.now();
    });
    const watched = new Set(Object.keys(await allWatches()).map(Number));
    const key = searchKey(k.url);
    let tab = tabs.find((t) => t.id && !watched.has(t.id) && isSearchPage(t.url) && searchKey(t.url) === key) || waiting || null;
    if (tab) {
      if (tab.discarded || searchKey(tab.url || '') !== key) tab = await chrome.tabs.update(tab.id, { url: k.url });
      else if (tab.status !== 'complete') await tabLoaded(tab.id, 60_000);
    } else {
      // 3.1.2: Chrome running with no window open ("No current window"): one is made for it.
      tab = await chrome.tabs.create({ url: k.url, active: false }).catch(async (error) => {
        if (!/no current window/i.test(error.message)) throw error;
        return (await chrome.windows.create({ url: k.url, focused: false })).tabs[0];
      });
    }
    await tabLoaded(tab.id, 60_000);
    // The page sends its own search (and sign-in) just after it loads.
    await sleep(4000);
    const now = await chrome.tabs.get(tab.id).catch(() => null);
    if (!now) throw new Error('the tab was closed');
    if (UPWORK_SIGN_IN.test(now.url || '')) {
      const first = !k.alerted;
      await keepMutate((ks) => {
        if (ks[id]) Object.assign(ks[id], { waitTabId: now.id, why: SIGNED_OUT_OF_UPWORK, retryAt: Date.now() + 10 * 60_000, alerted: true, openingAt: null });
      });
      if (first) {
        await log('error', `Keep watching: Upwork asks to sign in. Sign in to Upwork in that tab: betaU watches ${pageLabel(k.url)} again by itself.`, { url: k.url });
        void watchBeat(false, `${SIGNED_OUT_OF_UPWORK} (sign in to Upwork in Chrome: betaU goes on by itself)`);
      }
      return;
    }
    const why = k.why || 'Chrome or betaU restarted';
    await startWatch(now.id, 'api', { keepId: id });
    await keepMutate((ks) => {
      if (!ks[id]) return;
      Object.assign(ks[id], { restarts: (ks[id].restarts || 0) + 1, restartedAt: Date.now(), lastWhy: why, openingAt: null });
    });
    await log('info', `Keep watching: watching ${pageLabel(k.url)} again (it had stopped: ${why}).`, { url: k.url });
  } catch (error) {
    k = (await allKeeps())[id];
    if (!k) return;
    const tries = (k.tries || 0) + 1;
    const alert = tries >= KEEP_ALERT_TRIES && !k.alerted;
    await keepMutate((ks) => {
      if (ks[id]) Object.assign(ks[id], { tries, retryAt: Date.now() + backoff(tries), openingAt: null, ...(alert ? { alerted: true } : {}) });
    });
    await log('error', `Keep watching: could not bring back ${pageLabel(k.url)} (${error.message}). Tried ${tries} time${tries === 1 ? '' : 's'}; next in ${backoff(tries) / 60_000} min.`, { url: k.url });
    if (alert) void watchBeat(false, `betaU could not bring the watch back (${error.message}); it keeps trying`);
  } finally {
    reopening.delete(id);
  }
}

// ------------------------------------------------------------------ the watchdog

/**
 * Every minute: an API watch with no check working for 3 checks (10 min at least, and nothing
 * read meanwhile) gets its tab reloaded; still nothing after as long again: kept, its tab is
 * closed and opened fresh by keepTick; not kept: reloaded again.
 */
async function watchdog() {
  for (const w of Object.values(await allWatches())) {
    if (!isApiWatch(w)) continue;
    const rules = await rulesOf(w);
    const limit = Math.max(10, 3 * rules.reloadMinutes + 2) * 60_000;
    const last = Math.max(w.apiCheckedAt || 0, w.startedAt || 0, w.lastOpenAt || 0, w.dogAt || 0);
    if (Date.now() - last < limit) continue;
    const mins = Math.round((Date.now() - Math.max(w.apiCheckedAt || 0, w.startedAt || 0)) / 60_000);
    if (w.dogAt && w.keepId) {
      await log('error', `Watchdog: still no check worked on ${pageLabel(w.url)} (${mins} min): its tab is closed and opened fresh.`, { url: w.url });
      await stopOneWatch(w.tabId, `no check worked for ${mins} min`);
      await chrome.tabs.remove(w.tabId).catch(() => undefined);
      continue;
    }
    await log('error', `Watchdog: no check worked on ${pageLabel(w.url)} for ${mins} min: its tab is reloaded.`, { url: w.url });
    await mutate((ws) => {
      const x = ws[w.tabId];
      if (!x) return;
      x.dogAt = Date.now();
      x.previewing = null;
    });
    delete runningPreview[w.tabId];
    await chrome.tabs.reload(w.tabId).catch(() => undefined);
    await chrome.alarms.create(`${WATCH_RECHECK}${w.tabId}`, { delayInMinutes: 1 });
  }
}

// ------------------------------------------------------------------ events

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEP_ALARM) void keepTick();
  if (alarm.name === PUMP_ALARM) void watchdog();
});

// Signed back in to Upwork in the tab that waited: brought back at once.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (!change.url || UPWORK_SIGN_IN.test(change.url)) return;
  void allKeeps().then(async (keeps) => {
    const k = Object.values(keeps).find((x) => x.waitTabId === tabId);
    if (!k) return;
    await keepMutate((ks) => {
      if (ks[k.id]) ks[k.id].retryAt = Date.now() + 5_000;
    });
    setTimeout(() => void keepTick(), 6_000);
  });
});

// Chrome started (its tabs coming back first), or betaU was reloaded or updated.
chrome.runtime.onStartup.addListener(() => setTimeout(() => void keepTick(), 15_000));
chrome.runtime.onInstalled.addListener(() => setTimeout(() => void keepTick(), 5_000));
// Alarms may not outlive a Chrome restart: set again whenever the worker starts.
allKeeps().then((keeps) => {
  if (Object.keys(keeps).length) void chrome.alarms.create(KEEP_ALARM, { periodInMinutes: 1 });
});
