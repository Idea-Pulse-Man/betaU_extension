/*
 * betaU's AI searches: Find people, or Find contact info with an AI, that the
 * user started on romva without an API key for that AI — and the quick find
 * (light: a fast model, no deep thinking). Since 1.5.0 the quick find comes
 * BEFORE the save: a job betaU read waits here (`preSave`), its AI is asked,
 * and the job goes to romva once, with the answer. A quick find romva still
 * queues (an older flow) is taken after each save and every minute
 * (GET /api/upwork/ai-tasks/next). All in a window that does not take the focus.
 * A search the user starts goes first: a waiting job goes back in line, a
 * queued quick find is stopped. A signed-out AI pauses the quick finds for 30
 * minutes, and the jobs waiting are saved without it.
 *
 * The romva page hands betaU only the search's id (romva-bridge.js). betaU reads
 * the question from romva with its own token — only this user's searches — opens
 * the AI in a new window of this Chrome, asks there (lib/ai-ask.js, made from
 * altv's), and hands the answer back to romva, so it arrives even when the romva
 * page was closed. An answer that is not the JSON asked for is asked for once
 * more in a new chat. One search per AI at a time (different AIs side by side, 1.6.1), 10 minutes at most. A signed-out AI
 * leaves its window open to sign in there.
 *
 * 2.1.0: the quick find's backup (romva My profile → AI per method → Quick find ·
 * backup): two lanes. A job waiting takes its own AI's window when free, else the
 * backup (another AI's window, or a key romva asks with), one job each at a time;
 * a job one lane could not answer (5 minutes, signed out, closed) goes to the
 * other. Jobs saved by hand go ahead of the watch's in the line.
 *
 * Reading Upwork jobs uses no AI (lib/upwork-parse.js): only these searches
 * do. State is in storage.session, so a worker that sleeps meanwhile loses nothing.
 *
 * Loaded by background.js (importScripts, at its end): it uses its api(), log(),
 * session and signedIn().
 */
'use strict';

const AI_ALARM = 'betaU-ai';
const AI_LIMIT_MS = 10 * 60_000;
const NEXT_ALARM = 'betaU-ai-next';
const PAUSE_MS = 30 * 60_000;
/** A job waiting to be saved: its AI has 5 minutes, it waits 30 at most, and 15 wait at most. */
const PRESAVE_LIMIT_MS = 5 * 60_000;
const PRESAVE_WAIT_MS = 30 * 60_000;
const PRESAVE_MAX = 15;
const limitOf = (state) => (state.local ? PRESAVE_LIMIT_MS : AI_LIMIT_MS);
const AI_NAMES = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', grok: 'Grok' };
const aiName = (site) => AI_NAMES[site] || site;

/**
 * A new chat, with web search on where the address can say so (ChatGPT's search
 * hint). `search` false (1.8.3: a proposal step that only writes): no hint.
 */
function aiChatUrl(site, search = true) {
  switch (site) {
    case 'chatgpt': {
      const url = new URL('https://chatgpt.com/');
      url.searchParams.set('temporary-chat', 'true');
      if (search) url.searchParams.set('hints', 'search');
      return url.toString();
    }
    case 'claude':
      return 'https://claude.ai/new?incognito';
    case 'gemini':
      return 'https://gemini.google.com/app';
    case 'deepseek':
      return 'https://chat.deepseek.com/';
    case 'grok':
      return 'https://grok.com/';
    default:
      throw new Error(`Unknown AI: ${site}`);
  }
}

/*
 * Different AIs side by side (1.6.1), and since 3.0.0 several searches of the same AI too
 * (user, 2026-12-21: "make multi process working"): the user's own searches (a proposal step,
 * Find people, Find contact info) each get their own window, up to MAX_WINDOWS per AI; the
 * quick finds stay one per AI. storage.session `aiTasks`: { [taskId]: state }.
 */
const MAX_WINDOWS = 4;
/** A quick find (a job waiting to be saved, or romva's queued one), not a search the user started. */
const isQuickFind = (state) => Boolean(state.local || state.auto);
let aiLock = Promise.resolve();
/** One change of the AIs' states at a time. `change(map)` → the new map, or null (unchanged). */
function withAi(change) {
  const run = aiLock.then(async () => {
    const { aiTasks = {} } = await session.get({ aiTasks: {} });
    const next = await change(aiTasks);
    if (next) await session.set({ aiTasks: next });
    return next || aiTasks;
  });
  aiLock = run.catch(() => undefined);
  return run;
}
async function aiStates() {
  const { aiTasks = {} } = await session.get({ aiTasks: {} });
  return aiTasks;
}
const aiStateById = async (taskId) => (await aiStates())[taskId] || null;
const aiStatesOf = async (site) => Object.values(await aiStates()).filter((s) => s.site === site);
const aiStateWhere = async (test) => Object.values(await aiStates()).find(test) || null;
const setAiState = (state) => withAi((map) => ({ ...map, [state.taskId]: state }));
/**
 * That search's state gone: { left, removed }. Not removed: another call ended it already (the
 * minute's alarm and the next look can find the same late search at once), so it is not ended twice.
 */
async function takeAiState(state) {
  let removed = false;
  const left = await withAi((map) => {
    if (!map[state.taskId]) return null;
    removed = true;
    const next = { ...map };
    delete next[state.taskId];
    return next;
  });
  return { left, removed };
}
const clearAiState = async (state) => (await takeAiState(state)).left;
/** Still within its time. */
const isLive = (state) => Boolean(state) && Date.now() - state.startedAt < limitOf(state);

/** A signed-out AI (or a "verify you are human" check) waits 30 minutes; the other AIs go on. */
async function pausedSites() {
  const { aiPaused = {} } = await session.get({ aiPaused: {} });
  return Object.keys(aiPaused).filter((site) => aiPaused[site] > Date.now());
}
async function pauseAi(site, ms) {
  const { aiPaused = {} } = await session.get({ aiPaused: {} });
  await session.set({ aiPaused: { ...aiPaused, [site]: ms ? Date.now() + ms : 0 } });
}

/** Each AI's window a little apart, so two open at once do not hide each other (`nth`: that AI's nth window open, from 0). */
const windowLeft = (site, nth = 0) => 40 + Math.max(0, Object.keys(AI_NAMES).indexOf(site)) * 60 + nth * 30;
const windowTop = (nth = 0) => 40 + nth * 30;

function tabLoaded(tabId, ms = 60_000) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listen);
      clearTimeout(timer);
      resolve();
    };
    const listen = (id, info) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(listen);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && done(), done);
  });
}

/**
 * 3.1.4 (log of 12-29: 160 windows in four days, each job saved or skipped without its AI): the AI's site
 * sent the window to its sign-in or account pages, where betaU may not work. Google does it to an account that
 * may not use Gemini (myaccount.google.com/restrictions/…). The AI cannot be used, as when signed out: it waits
 * 30 minutes, the backup takes the jobs, and romva's Telegram alert says it ("sign in"). Null: some other error.
 */
function sentAway(site, error, url) {
  const at = /Cannot access contents of (?:the )?(?:url|page)[^"]*"([^"]+)"/i.exec(error?.message || '')?.[1] || url || '';
  let host = '';
  try {
    host = new URL(at).hostname;
  } catch {
    return null;
  }
  if (!/^(?:my)?accounts?\.google\.com$|^auth\.openai\.com$|^accounts\.x\.ai$/.test(host)) return null;
  const name = aiName(site);
  if (/\/restrictions\//.test(at)) {
    return { blocked: true, reason: `Google does not let this Chrome’s Google account use ${name} (its “restrictions” page). Sign in to ${name} with another Google account, or choose another AI on romva.` };
  }
  return { blocked: false, reason: `${name} is not signed in: its window went to ${host}. Sign in there.` };
}

/** Types the question in the tab's AI and waits for the whole answer (it comes back as a message). */
async function askInTab(tabId, task) {
  try {
    await putInTab(tabId, task);
  } catch (error) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const away = sentAway(task.site, error, tab?.url);
    if (!away) throw error;
    // A blocked account's window closes (nothing to do in it); a sign-in page stays open to sign in.
    await finishAiTask({ taskId: task.id, error: away.reason, unavailable: true, closeWindow: away.blocked });
  }
}

async function putInTab(tabId, task) {
  await tabLoaded(tabId);
  // 2.4.0: the page is marked as betaU's, so lib/ai-render-shim.js keeps it drawing while hidden.
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      document.documentElement.setAttribute('data-betau-ask', '');
      document.dispatchEvent(new Event('betau-render-pump'));
    },
  });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/ai-ask.js'] });
  await chrome.scripting.executeScript({ target: { tabId }, func: (t) => void window.__betaUAsk(t), args: [task] });
  if (String(task.message || '').includes('===END===')) {
    // 3.0.4: in every frame, with the reader that does not need ChatGPT's element names (lib/end-read.js).
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['lib/end-read.js'] });
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: watchEndLine, args: [task.id, END_LINE_HOLD_MS] });
  }
}

/**
 * 3.0.1 (user 2026-12-21, "again same mistake"): a proposal step's ChatGPT window kept its whole
 * answer, ===END=== line and end buttons on screen for minutes and betaU never took it (lib/ai-ask.js,
 * altv's copy, saw no end). This watcher in the same window takes an answer whose ===END=== line
 * is there and has held still END_LINE_HOLD_MS, and says what the page showed, so the log tells why ai-ask missed it.
 */
const END_LINE_HOLD_MS = 8000;
function watchEndLine(taskId, holdMs) {
  if (window.__betaUEndWatch === taskId) return;
  window.__betaUEndWatch = taskId;
  let seen = '';
  let since = 0;
  let sentAt = 0;
  let sends = 0;
  const timer = setInterval(() => {
    if (window.__betaUEndWatch !== taskId) return clearInterval(timer);
    if (typeof window.__betaUEndRead !== 'function') return;
    const read = window.__betaUEndRead();
    const text = read.text;
    if (!/===END===/.test(text)) {
      seen = '';
      return;
    }
    if (text !== seen) {
      seen = text;
      since = Date.now();
      return;
    }
    if (Date.now() - since < holdMs) return;
    // 3.0.2: sent again every 15 s while this window is open (one send could be lost); betaU closes it once taken.
    if (sentAt && Date.now() - sentAt < 15_000) return;
    sentAt = Date.now();
    sends += 1;
    document.documentElement.setAttribute('data-betau-end-sent', String(sends));
    const heading = /(^|\n)\s*ChatGPT said:?\s*(\n|$)/i.test(document.body.innerText || '');
    try {
      const page = { shown: document.visibilityState, focused: document.hasFocus(), stop: read.stop, heading, sends, how: read.how, diag: sends === 1 ? read.diag : '' };
      const sent = chrome.runtime.sendMessage({ type: 'betaU:ai-end-line', taskId, answer: text, page });
      if (sent && typeof sent.catch === 'function') sent.catch(() => {});
    } catch {
      // Cut off from betaU (reloaded): nothing to tell.
      clearInterval(timer);
    }
  }, 1000);
}

/** The watcher's answer: taken when the search is still open (ai-ask did not hand it in first). */
async function endLineSeen({ taskId, answer, page = {} }) {
  const state = await aiStateById(taskId);
  if (!state || typeof answer !== 'string') return;
  // A hand-in of this search is going now (ai-ask's, or an earlier send): the window sends again in 15 s.
  const since = finishing.get(taskId);
  if (since && Date.now() - since < FINISH_HOLD_MS) return;
  const what = state.kind === 'proposal' ? `proposal step ${state.step ?? '?'}` : 'the answer';
  const why = [
    `page ${page.shown || '?'}${page.focused ? ' and focused' : ''}`,
    page.stop ? 'a Stop button was still there' : 'no Stop button',
    page.heading === false ? 'no "ChatGPT said" heading' : null,
    page.sends > 1 ? `sent ${page.sends} times by the window` : null,
    page.how ? `read from the ${page.how}` : null,
    page.diag ? `page: ${page.diag}` : null,
  ].filter(Boolean);
  await log('ai', `${aiName(state.site)}: ${what} ended with ===END=== but was not taken; taken now (${why.join(', ')}).`);
  await finishAiTask({ taskId, answer });
}

/**
 * The model, by the search's level, when romva sends no choice (an older romva;
 * 1.5.2+ uses the user's My profile choice). light (the quick find): fast, no deep
 * thinking. deep (a search started on romva): thinking on, high effort. Gemini
 * and Grok ask with their own default. ChatGPT's temporary chat has no mode
 * switch, so only its model and effort are chosen.
 */
function modelChoice(site, level) {
  const deep = level !== 'light';
  switch (site) {
    case 'chatgpt':
      return { model: 'GPT-6.2 Sol', effort: deep ? 'high' : 'low' };
    case 'claude':
      return { thinking: deep };
    case 'deepseek':
      return { deepThink: deep, search: true };
    default:
      return {};
  }
}

/** The user's choice on romva's My profile (1.5.2, romva sends it), else the level's own. */
const choiceOf = (state) =>
  state.choice && typeof state.choice === 'object' && !Array.isArray(state.choice) ? state.choice : modelChoice(state.site, state.level);

const askTask = (state, question) => ({
  id: state.taskId,
  site: state.site,
  message: question,
  // Web search: ChatGPT's search hint (in the address), DeepSeek's Search switch. Off when romva says so (1.8.3: proposal steps).
  options: { webSearch: state.webSearch !== false, temporary: true, choice: choiceOf(state) },
});

/**
 * A search's id → its question from romva, a new window, the answer back. The
 * romva page's click (`auto` false) opens a focused window and stops a quick
 * find that runs; a quick find (`auto`) opens one that does not take the focus.
 */
const starting = new Set();
async function startAiTask(taskId, options = {}) {
  // The page's click and the minute's look can name the same search at once: one window.
  if (starting.has(taskId)) return { ok: true };
  starting.add(taskId);
  try {
    return await openAiTask(taskId, options);
  } finally {
    starting.delete(taskId);
  }
}

async function openAiTask(taskId, { auto = false, site: knownSite = null } = {}) {
  if (!(await signedIn())) throw new Error('betaU is not signed in. Open betaU and paste your token.');
  // Which AI first (a peek leaves the search waiting on romva): only that AI's window has to be free.
  // (takeNextTask knows the site and whether it is a queued quick find; the page's click peeks.)
  const peek = knownSite ? null : await api(`/api/upwork/ai-tasks/${encodeURIComponent(taskId)}?peek=1`);
  const site = knownSite || peek.site;
  const queued = peek ? Boolean(peek.auto) : auto;
  if (await aiStateById(taskId)) return { ok: true };
  // 3.0.0: several at once. Searches past their time end first (their windows close).
  for (const old of await aiStatesOf(site)) if (!isLive(old)) await endLate(old);
  const open = await aiStatesOf(site);
  // romva's queued quick find: one per AI (the user's own searches run beside it).
  if (queued && open.some(isQuickFind)) throw new Error(`betaU is already asking ${aiName(site)} for a quick find.`);
  const mine = open.filter((s) => !isQuickFind(s));
  if (!queued && mine.length >= MAX_WINDOWS) throw new Error(`betaU is asking ${aiName(site)} for ${mine.length} searches now (${MAX_WINDOWS} at most). Try again when one is done.`);
  const task = await api(`/api/upwork/ai-tasks/${encodeURIComponent(taskId)}`);
  // 1.8.3: romva says whether the AI may search the web (a proposal step that only writes: no).
  const webSearch = task.webSearch !== false;
  const nth = open.length % 6;
  const made = await chrome.windows.create({ url: aiChatUrl(task.site, webSearch), type: 'popup', width: 520, height: 720, left: windowLeft(task.site, nth), top: windowTop(nth), focused: !auto });
  const tabId = made.tabs?.[0]?.id;
  if (!tabId) throw new Error('betaU could not open a window.');
  const level = task.level === 'light' ? 'light' : 'deep';
  const state = { taskId: task.id, site: task.site, kind: task.kind, step: task.step ?? null, level, choice: task.choice ?? null, webSearch, auto: Boolean(task.auto), windowId: made.id, tabId, startedAt: Date.now() };
  await setAiState(state);
  await chrome.alarms.create(AI_ALARM, { periodInMinutes: 1 });
  const what =
    task.kind === 'proposal'
      ? `Proposal step ${task.step ?? '?'} (${aiName(task.site)})`
      : task.kind === 'linkedin'
        ? (state.auto ? 'Quick find (people)' : 'Find people')
        : 'Find contact info';
  await log('ai', `Asking ${aiName(task.site)} for romva: ${what}${level === 'light' ? ', light model' : ''}.`);
  askInTab(tabId, askTask(state, task.question)).catch((error) =>
    finishAiTask({ taskId: task.id, error: `Could not work in the ${aiName(task.site)} window: ${error.message}` }),
  );
  return { ok: true };
}

/**
 * The search's end here: the state cleared, the window closed (kept for a sign-in).
 * romva's search: `failReason` is told to romva. A job waiting to be saved
 * (`state.local`): saved now, with the `answer` or the reason; `requeue`: back
 * to the front of the line instead.
 */
async function endAiTask(state, failReason, { keepWindow = false, answer = undefined, requeue = false } = {}) {
  // Cleared first: the window's closing, or the alarm, then finds nothing left to end.
  const { left, removed } = await takeAiState(state);
  if (!Object.keys(left).length) await chrome.alarms.clear(AI_ALARM);
  if (!keepWindow && state.windowId) chrome.windows.remove(state.windowId).catch(() => undefined);
  if (!removed) return;
  if (state.local) {
    if (requeue) {
      await withPreSave(async (list) => ({ list: [state.item, ...list], result: null }));
      return;
    }
    if (failReason) await log('error', `${aiName(state.site)}: ${failReason}`);
    // 2.1.0: no answer in this lane: the other one (the backup, or the job's own AI) when it has one left.
    if (answer === undefined && (await tryOtherLane(state.item, state.lane || 'main', state.site))) return;
    await saveWaiting(state.item, answer !== undefined ? { site: state.site, answer } : { site: state.site, failed: failReason || 'The AI did not answer.' });
    return;
  }
  if (failReason) {
    await api(`/api/upwork/ai-tasks/${state.taskId}/failed`, { method: 'POST', body: { reason: failReason } }).catch(() => undefined);
    await log('error', `${aiName(state.site)}: ${failReason}`);
  }
}

// ------------------------------------------------------------------ jobs waiting to be saved

/*
 * A job betaU has read is saved only after the quick-find AI answered about it
 * (background.js saveTab): the waiting list is storage.session's `preSave`,
 * [{ job, source, ask: { site, level, question, retry }, tabId, at }], asked
 * one at a time per AI, before romva's own queue. A signed-out AI, a full list or a
 * long wait: the job is saved at once, with the reason.
 */

let preSaveLock = Promise.resolve();

/** One change of the list at a time (a watch reads several tabs at once). `change(list)` → { list (null: unchanged), result }. */
function withPreSave(change) {
  const run = preSaveLock.then(async () => {
    const { preSave = [] } = await session.get({ preSave: [] });
    const { list, result } = await change(preSave);
    if (list) await session.set({ preSave: list });
    return result;
  });
  preSaveLock = run.catch(() => undefined);
  return run;
}

/*
 * The two lanes of a waiting job (2.1.0): `main`, its own AI's window, and `backup`, the AI
 * romva named for it (another AI's window, or a key romva asks with). Each lane one job at
 * a time; `tried` lists the lanes that could not answer about this job.
 */
const laneSite = (item, lane) => (lane === 'backup' ? item.backup.site : item.ask.site);
const laneName = (item, lane) =>
  lane === 'backup' ? `${aiName(item.backup.site)} (backup${item.backup.via === 'key' ? ', your API key' : ''})` : aiName(item.ask.site);
/** The lanes not tried yet. */
const lanesOf = (item) => ['main', ...(item.backup ? ['backup'] : [])].filter((lane) => !(item.tried || []).includes(lane));
/** A lane that can be used now: a window whose AI is not paused (signed out, a check); a key always. */
const laneUsable = (item, lane, paused) => (lane === 'backup' && item.backup.via === 'key') || !paused.includes(laneSite(item, lane));
/** Saved by hand: ahead of the watch's jobs (after the other jobs saved by hand). */
function inLine(list, item) {
  if (item.source !== 'page') return [...list, item];
  const at = list.findIndex((w) => w.source !== 'page');
  return at < 0 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)];
}

/**
 * Puts a read job on the list: { ok: true }, else { ok: false, why } and it is saved at once.
 * A job already waiting, or asked now, is not put twice (`already`: 'waiting' or 'asking');
 * saved by hand meanwhile, it becomes the user's (saved even when the AI finds nothing) and
 * goes ahead in the line.
 */
async function waitBeforeSave(item) {
  const name = aiName(item.ask.site);
  const paused = await pausedSites();
  if (!lanesOf(item).some((lane) => laneUsable(item, lane, paused))) return { ok: false, why: `${name} could not be used a moment ago (signed out, or a check). Not asked.` };
  const id = item.job.upworkId;
  const byHand = item.source === 'page';
  // Asked now (in a window, or romva with a key): only marked as saved by hand.
  const asking = await aiStateWhere((s) => s.local && s.item?.job?.upworkId === id);
  if (asking) {
    if (byHand && asking.item.source !== 'page') {
      await withAi((map) => {
        const now = map[asking.taskId];
        if (!now) return null;
        return { ...map, [asking.taskId]: { ...now, item: { ...now.item, source: 'page', tabId: item.tabId ?? now.item.tabId } } };
      });
    }
    return { ok: true, already: 'asking' };
  }
  const { apiRuns = [] } = await session.get({ apiRuns: [] });
  if (apiRuns.some((r) => r.job?.upworkId === id)) {
    if (byHand) await session.set({ apiRuns: apiRuns.map((r) => (r.job?.upworkId === id ? { ...r, source: 'page', tabId: item.tabId ?? r.tabId, waiting: r.waiting ? { ...r.waiting, source: 'page' } : r.waiting } : r)) });
    return { ok: true, already: 'asking' };
  }
  const result = await withPreSave(async (list) => {
    const at = list.findIndex((w) => w.job.upworkId === id);
    if (at >= 0) {
      if (!byHand || list[at].source === 'page') return { list: null, result: { ok: true, already: 'waiting' } };
      const mine = { ...list[at], source: 'page', tabId: item.tabId ?? list[at].tabId };
      return { list: inLine(list.filter((_, i) => i !== at), mine), result: { ok: true, already: 'waiting' } };
    }
    // A full line refuses the watch's jobs; one saved by hand always waits.
    if (!byHand && list.length >= PRESAVE_MAX) return { list: null, result: { ok: false, why: `${PRESAVE_MAX} jobs were already waiting for ${name}. Not asked.` } };
    return { list: inLine(list, { ...item, at: Date.now() }), result: { ok: true } };
  });
  if (result.ok) void takeNextTask();
  return result;
}

/**
 * A lane that could not answer about this job (5 minutes, signed out, its window closed): the
 * job goes back to the front of the line for its other lane, when it has one left. True: it did.
 */
async function tryOtherLane(item, lane, site) {
  const next = { ...item, tried: [...new Set([...(item.tried || []), lane])] };
  const other = lanesOf(next).find((l) => laneUsable(next, l, []));
  if (!other) return false;
  const paused = await pausedSites();
  if (!laneUsable(next, other, paused)) return false;
  await withPreSave(async (list) => ({ list: [next, ...list.filter((w) => w.job.upworkId !== item.job.upworkId)], result: null }));
  await log('ai', `${aiName(site)} did not answer about ${item.job.title}: asking ${laneName(next, other)} instead.`, { url: item.job.url });
  await track({ id: item.job.upworkId, state: 'queued', note: `${aiName(site)} did not answer · waiting for ${laneName(next, other)}` });
  return true;
}

// 2.6.0: whether a watch's job names nobody and its quick find found nothing is decided on romva
// (client-read.ts, PLAN.md section 3 B): betaU sends the job with the answer, romva says if it was skipped.

/*
 * The quick find with the user's API key (1.6.7): romva asks the AI before the
 * save (POST /api/upwork/quick-find/run) and betaU asks for the answer every few
 * seconds (an extension worker's request may not wait 30 s), then saves the job
 * once with it, or skips a watch's job it found nothing about (saveWaiting), as
 * with the window. storage.session `apiRuns`: [{ runId, site, job, source, tabId, at }];
 * a restarted worker goes on with them (the alarm, and the start below).
 */
const API_RUN_ALARM = 'betaU-api-runs';
const API_RUN_POLL_MS = 3000;
/** romva's search may take 3 minutes; after this the job is saved without it. */
const API_RUN_MAX_MS = 6 * 60_000;

/** Starts romva's search with the key for a job betaU read: { site } (saved when it answers), or null: save at once. */
async function startApiRun(job, source, tabId) {
  let run;
  try {
    run = (await api('/api/upwork/quick-find/run', { method: 'POST', body: { job: forRomva(job) } }))?.run;
  } catch {
    // An older romva (no such route), or unreachable for a moment: saved at once, romva searches after the save.
    return null;
  }
  if (!run?.id) return null;
  const { apiRuns = [] } = await session.get({ apiRuns: [] });
  await session.set({ apiRuns: [...apiRuns, { runId: run.id, site: run.site, job, source, tabId: source === 'page' ? tabId : null, at: Date.now() }] });
  await chrome.alarms.create(API_RUN_ALARM, { periodInMinutes: 1 });
  await log('ai', `Read: ${job.title}. Asking ${aiName(run.site)} with your API key on romva, then saving.`, { url: job.url });
  scheduleApiRuns();
  return { site: run.site };
}

/**
 * 2.1.0: a waiting job to the backup's key (its own AI's window is busy): romva asks with the
 * key the user put on "Quick find · backup", betaU asks for the answer as with startApiRun.
 * romva would not (an older romva, the key gone): the job goes back for its own AI.
 */
async function startBackupRun(item) {
  let run = null;
  try {
    run = (await api('/api/upwork/quick-find/run', { method: 'POST', body: { job: forRomva(item.job), backup: true } }))?.run;
  } catch {
    // An older romva, or unreachable for a moment: as below.
  }
  if (!run?.id) {
    const next = { ...item, tried: [...new Set([...(item.tried || []), 'backup'])] };
    if (lanesOf(next).length) await withPreSave(async (list) => ({ list: [next, ...list], result: null }));
    else await saveWaiting(item, { site: item.backup.site, via: 'api', failed: 'romva could not ask with the backup’s key.' });
    return false;
  }
  const { apiRuns = [] } = await session.get({ apiRuns: [] });
  await session.set({
    apiRuns: [...apiRuns, { runId: run.id, site: run.site, job: item.job, source: item.source, tabId: item.tabId ?? null, at: Date.now(), backup: true, waiting: item }],
  });
  await chrome.alarms.create(API_RUN_ALARM, { periodInMinutes: 1 });
  await log('ai', `Asking ${aiName(run.site)} (backup, your API key on romva) before saving: ${item.job.title}`, { url: item.job.url });
  await track({ id: item.job.upworkId, ai: `${aiName(run.site)} (backup, your API key)`, state: 'asking', note: `${aiName(item.ask.site)} was busy · romva asks ${aiName(run.site)} with your API key, then saves` });
  scheduleApiRuns();
  return true;
}

let apiRunTimer = null;
function scheduleApiRuns() {
  if (apiRunTimer) return;
  apiRunTimer = setTimeout(() => {
    apiRunTimer = null;
    void pollApiRuns();
  }, API_RUN_POLL_MS);
}

let apiRunsBusy = false;
/** Each run waiting: still searching (asked again soon), or its job saved / skipped now. */
async function pollApiRuns() {
  if (apiRunsBusy) return;
  apiRunsBusy = true;
  let freedBackup = false;
  try {
    const { apiRuns = [] } = await session.get({ apiRuns: [] });
    for (const item of apiRuns) {
      let quickFind;
      try {
        const run = await api(`/api/upwork/quick-find/run/${item.runId}`);
        if (run?.status === 'done') quickFind = { site: item.site, via: 'api', ...(typeof run.answer === 'string' ? { answer: run.answer } : { failed: run.failed || 'The search failed.' }) };
        else if (Date.now() - item.at > API_RUN_MAX_MS) quickFind = { site: item.site, via: 'api', failed: 'romva’s search with the API key took too long.' };
        else continue;
      } catch (error) {
        // romva restarted (the search is gone): saved without it, and romva searches after the save.
        if (error.status === 404) quickFind = null;
        else if (Date.now() - item.at > API_RUN_MAX_MS) quickFind = { site: item.site, via: 'api', failed: `romva could not be reached: ${error.message}` };
        else continue;
      }
      const { apiRuns: now = [] } = await session.get({ apiRuns: [] });
      // Removed on the dashboard meanwhile: not saved.
      const current = now.find((r) => r.runId === item.runId);
      if (!current) continue;
      await session.set({ apiRuns: now.filter((r) => r.runId !== item.runId) });
      if (current.backup) {
        // 2.1.0: the backup's key is free again; a key that could not answer leaves the job to its own AI's window.
        freedBackup = true;
        if (current.waiting && quickFind?.failed) {
          await log('error', `${aiName(current.site)} (backup, your API key): ${quickFind.failed}`);
          if (await tryOtherLane({ ...current.waiting, source: current.source, tabId: current.tabId }, 'backup', current.site)) continue;
        }
      }
      await saveWaiting(current, quickFind);
    }
  } finally {
    apiRunsBusy = false;
  }
  if (freedBackup) void takeNextTask();
  const { apiRuns: left = [] } = await session.get({ apiRuns: [] });
  if (left.length) scheduleApiRuns();
  else await chrome.alarms.clear(API_RUN_ALARM);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === API_RUN_ALARM) void pollApiRuns();
});
// A worker started again (Chrome stops an idle one): the runs it left go on.
void pollApiRuns();

/**
 * The jobs read and waiting before their save (1.6.8, the dashboard's "Waiting
 * jobs"): asked now in an AI's window, waiting for one, or romva's search with the key.
 */
async function aiWaitingJobs() {
  const row = (kind, job, site, what) => ({ kind, id: job.upworkId, title: job.title || '', url: job.url || '', what: `${what} ${aiName(site)}` });
  const rows = [];
  for (const state of Object.values(await aiStates())) if (state.local && state.item) rows.push(row('asking', state.item.job, state.site, 'asking'));
  const { preSave = [], apiRuns = [] } = await session.get({ preSave: [], apiRuns: [] });
  for (const item of preSave) {
    const lanes = lanesOf(item);
    rows.push({ ...row('ai', item.job, item.ask.site, 'waiting for'), what: `waiting for ${lanes.length ? lanes.map((lane) => laneName(item, lane)).join(' or ') : aiName(item.ask.site)}` });
  }
  for (const item of apiRuns) rows.push(row('api', item.job, item.site, 'romva asking'));
  return rows;
}

/** One of those taken off: not saved (it stays seen); the one asked now has its window closed and the next goes. True: removed. */
async function removeAiWaiting(kind, id) {
  const same = (job) => job && job.upworkId === id;
  let title = null;
  if (kind === 'asking') {
    const state = await aiStateWhere((s) => s.local && same(s.item?.job));
    if (state) {
      title = state.item.job.title;
      const left = await clearAiState(state);
      if (!Object.keys(left || {}).length) await chrome.alarms.clear(AI_ALARM);
      if (state.windowId) chrome.windows.remove(state.windowId).catch(() => undefined);
      void takeNextTask();
    }
  } else if (kind === 'ai') {
    title = await withPreSave(async (list) => {
      const hit = list.find((w) => same(w.job));
      return hit ? { list: list.filter((w) => w !== hit), result: hit.job.title } : { list: null, result: null };
    });
  } else if (kind === 'api') {
    const { apiRuns = [] } = await session.get({ apiRuns: [] });
    const hit = apiRuns.find((r) => same(r.job));
    if (hit) {
      title = hit.job.title;
      await session.set({ apiRuns: apiRuns.filter((r) => r !== hit) });
      if (hit.backup) void takeNextTask();
    }
  }
  if (title === null) return false;
  await log('info', `Removed from the waiting list, not saved: ${title}`);
  return true;
}

/** The waiting job to romva, once, with what its AI said (`quickFind`; null: nothing, romva searches after the save); a toast in the tab it was saved from. */
async function saveWaiting(item, quickFind) {
  // 2.6.0: a watch's job the quick find found nothing about (or that did not answer) and that names nobody
  // is not kept by romva, which says so (`skipped`, logged by sendJob) and notes the client itself; it stays
  // seen, so the watch does not open it again. Saved by hand, it is saved all the same.
  try {
    const saved = await sendJob(item.job, item.source, quickFind);
    if (saved.skipped) return;
    if (item.tabId) {
      const how = quickFind?.answer ? ` with ${aiName(quickFind.site)}'s find` : '';
      await toast(item.tabId, `${saved.created ? 'Saved to romva' : 'Updated on romva'}${how}: ${item.job.title}`);
    }
  } catch (error) {
    await log('error', `Could not save ${item.job.title}: ${error.message}`, { url: item.job.url });
    await track({ id: item.job.upworkId, state: 'failed', note: `romva: ${error.message}` });
    if (item.tabId) await toast(item.tabId, `Could not save: ${error.message}`, true);
  }
}

/** Every waiting job (or those waiting longer than `olderThan` ms; only for `sites` when given), saved at once with `why`. */
async function flushPreSaves(why, olderThan = 0, sites = null) {
  const now = Date.now();
  const gone = await withPreSave(async (list) => {
    const out = list.filter((w) => now - (w.at || 0) >= olderThan && (!sites || sites.includes(w.ask.site)));
    return out.length ? { list: list.filter((w) => !out.includes(w)), result: out } : { list: null, result: [] };
  });
  for (const item of gone) await saveWaiting(item, { site: item.ask.site, failed: why });
}

/** The waiting jobs no lane can take now (each tried, or its AI paused: signed out, a check): saved at once with `why`. */
async function flushStuck(why) {
  const paused = await pausedSites();
  const gone = await withPreSave(async (list) => {
    const out = list.filter((w) => !lanesOf(w).some((lane) => laneUsable(w, lane, paused)));
    return out.length ? { list: list.filter((w) => !out.includes(w)), result: out } : { list: null, result: [] };
  });
  for (const item of gone) await saveWaiting(item, { site: item.ask.site, failed: why });
}

/** The answer's JSON object (from the first "{" to the last "}"), or null. */
function answerObject(answer) {
  const text = String(answer || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Gemini often answers `{ "answer_format": { …the answer… } }`, taking the name of the
 * question's example for a wrapper (2026-12-14: most "not the JSON asked for" retries):
 * the answer inside is the one asked for, so it is what goes on.
 */
function unwrapAnswer(answer) {
  const value = answerObject(answer);
  const inner = value?.answer_format;
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return answer;
  const { answer_format: _wrapper, ...rest } = value;
  return JSON.stringify({ ...rest, ...inner });
}

/** The AI's answer has the people list asked for (romva checks it fully). */
function looksLikePeople(answer) {
  const value = answerObject(answer);
  if (value) return Array.isArray(value.people);
  return /"people"\s*:\s*\[/.test(String(answer || ''));
}

/** The first waiting job: its AI (the lane's: its own, or the backup's) in a window that does not take the focus. */
async function startPreSave(item, lane = 'main') {
  const site = laneSite(item, lane);
  const nth = (await aiStatesOf(site)).length % 6;
  const made = await chrome.windows.create({ url: aiChatUrl(site), type: 'popup', width: 520, height: 720, left: windowLeft(site, nth), top: windowTop(nth), focused: false });
  const tabId = made.tabs?.[0]?.id;
  if (!tabId) throw new Error('betaU could not open a window.');
  const level = item.ask.level === 'deep' ? 'deep' : 'light';
  const choice = (lane === 'backup' ? item.backup.choice : item.ask.choice) ?? null;
  const state = { taskId: `job:${item.job.upworkId}`, local: true, item, lane, site, kind: 'linkedin', level, choice, auto: true, attempt: 1, windowId: made.id, tabId, startedAt: Date.now() };
  await setAiState(state);
  await chrome.alarms.create(AI_ALARM, { periodInMinutes: 1 });
  const why = lane === 'backup' ? ` (backup: ${(item.tried || []).includes('main') ? `${aiName(item.ask.site)} did not answer` : `${aiName(item.ask.site)} is busy`})` : '';
  await log('ai', `Asking ${aiName(site)}${why} before saving${level === 'light' ? ' (light model)' : ''}: ${item.job.title}`, { url: item.job.url });
  await track({ id: item.job.upworkId, ai: `${aiName(site)} (window${lane === 'backup' ? ', backup' : ''})`, state: 'asking', note: `asking ${aiName(site)} in its window${why}, then saves` });
  askInTab(tabId, askTask(state, item.ask.question)).catch((error) =>
    finishAiTask({ taskId: state.taskId, error: `Could not work in the ${aiName(site)} window: ${error.message}` }),
  );
}

/** A waiting job's answer: not the JSON asked for, asked once more in a new chat; then the job is saved. */
async function finishPreSave(state, { answer, error, unavailable, closeWindow = false }) {
  if (answer !== undefined && !looksLikePeople(answer) && state.attempt < 2) {
    await log('ai', `${aiName(state.site)}: the answer was not the JSON asked for. Asking once more.`);
    const next = { ...state, attempt: 2, askedAt: Date.now(), nudged: 0 };
    await setAiState(next);
    await chrome.tabs.update(state.tabId, { url: aiChatUrl(state.site) });
    askInTab(state.tabId, askTask(next, state.item.ask.retry || state.item.ask.question)).catch((e) =>
      finishAiTask({ taskId: state.taskId, error: `Could not work in the ${aiName(state.site)} window: ${e.message}` }),
    );
    return;
  }
  if (answer === undefined) {
    // Signed out, or a "verify you are human" check: the window stays open to sign in there,
    // quick finds wait 30 minutes, and the jobs waiting are saved now without it.
    if (unavailable) await pauseAi(state.site, PAUSE_MS);
    await endAiTask(state, error || 'The AI did not answer.', { keepWindow: unavailable && !closeWindow });
    if (unavailable) await flushStuck(`${aiName(state.site)} could not be used (signed out, or a check). Not asked.`);
  } else {
    await pauseAi(state.site, 0);
    await endAiTask(state, null, { answer });
  }
  void takeNextTask();
}

/** The tab's answer (or why there is none), to romva. Not the JSON asked for: asked once more, in a new chat. */
// 3.0.1: ai-ask and the ===END=== watcher can hand in the same answer: only the first goes to romva.
// 3.0.2: one that has waited over a minute no longer holds the others back (a hand-in that hung
// blocked the watcher's for good, and the window sat with its answer).
const finishing = new Map();
const FINISH_HOLD_MS = 60_000;
async function finishAiTask(end) {
  const since = finishing.get(end.taskId);
  if (since && Date.now() - since < FINISH_HOLD_MS) return;
  const mine = Date.now();
  finishing.set(end.taskId, mine);
  try {
    return await finishAiTaskOnce(end);
  } finally {
    if (finishing.get(end.taskId) === mine) finishing.delete(end.taskId);
  }
}

/**
 * 3.0.2: the answer to romva, with a time limit and two more tries (2026-12-21: step 3's window sat with
 * its ===END=== answer and nothing in the log). A 409 means romva has the search ended already
 * (an earlier try got there): taken.
 */
const HANDIN_TIMEOUT_MS = 25_000;
async function handIn(taskId, answer) {
  let last = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const began = Date.now();
    try {
      const result = await api(`/api/upwork/ai-tasks/${taskId}/answer`, { method: 'POST', body: { answer }, timeoutMs: HANDIN_TIMEOUT_MS });
      const took = Math.round((Date.now() - began) / 1000);
      if (attempt > 1 || took >= 10) await log('info', `romva took the answer after ${took} s${attempt > 1 ? ` (try ${attempt})` : ''}.`);
      return result;
    } catch (error) {
      if (error?.status === 409) return { done: true, status: 'already' };
      if (error?.status && error.status < 500) throw error;
      last = error?.name === 'TimeoutError' ? new Error(`romva did not answer in ${HANDIN_TIMEOUT_MS / 1000} s`) : error;
      await log('error', `Handing the answer to romva: ${last.message}${attempt < 3 ? '; trying again' : ''}.`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  throw last;
}

async function finishAiTaskOnce({ taskId, answer, error, unavailable = false, closeWindow = false }) {
  const state = await aiStateWhere((s) => s.taskId === taskId);
  if (!state) return;
  if (answer !== undefined && state.kind !== 'proposal') answer = unwrapAnswer(answer);
  if (state.local) return finishPreSave(state, { answer, error, unavailable, closeWindow });
  if (answer === undefined) {
    // Signed out, or a "verify you are human" check: the window stays open to sign in there,
    // and that AI's quick finds wait 30 minutes (romva sends the Telegram alert once).
    if (unavailable) {
      await pauseAi(state.site, PAUSE_MS);
      if (state.auto) await log('ai', `Quick finds wait 30 minutes: ${aiName(state.site)} could not be used.`);
    }
    await endAiTask(state, error || 'The AI did not answer.', { keepWindow: unavailable && !closeWindow });
    return;
  }
  try {
    const result = await handIn(taskId, answer);
    if (result && result.again && result.question) {
      await log('ai', `${aiName(state.site)}: ${state.kind === 'proposal' ? 'the answer had no proposal text' : 'the answer was not the JSON asked for'}. Asking once more.`);
      await setAiState({ ...state, askedAt: Date.now(), nudged: 0 });
      await chrome.tabs.update(state.tabId, { url: aiChatUrl(state.site, state.webSearch !== false) });
      askInTab(state.tabId, askTask(state, result.question)).catch((e) =>
        finishAiTask({ taskId, error: `Could not work in the ${aiName(state.site)} window: ${e.message}` }),
      );
      return;
    }
    await log(
      'ai',
      state.kind === 'proposal'
        ? `${aiName(state.site)} wrote proposal step ${state.step ?? '?'}${result && result.status === 'failed' ? ': no text' : ''}.`
        : `${aiName(state.site)} answered: ${result && result.status === 'found' ? 'found' : result && result.status === 'not_found' ? 'nothing found' : 'done'}.`,
    );
    await pauseAi(state.site, 0);
  } catch (e) {
    await log('error', `Could not hand ${aiName(state.site)}'s answer to romva: ${e.message}`);
  }
  await endAiTask(state, null);
  void takeNextTask();
}

/**
 * The next search waiting for this user (a quick find, or a click romva could
 * not hand over), when nothing is being asked now. Quiet when signed out,
 * paused, or romva cannot be reached: the next minute tries again.
 */
let taking = false;
async function takeNextTask() {
  if (taking) return;
  taking = true;
  try {
    if (!(await signedIn())) return;
    // A search past its time ends (its AI is free again).
    for (const state of Object.values(await aiStates())) {
      if (!isLive(state)) await endLate(state);
    }
    const paused = await pausedSites();
    if (paused.length) await flushStuck('The quick-find AI could not be used (signed out, or a check). Not asked.');
    // One that waited 30 minutes is saved without its AI.
    await flushPreSaves('Waited 30 minutes for the AI. Not asked.', PRESAVE_WAIT_MS);
    // 3.0.0: an AI is busy for the quick finds while one of them runs there (the user's own searches
    // run beside it), and for romva's queue also when the user's searches fill its windows.
    const states = Object.values(await aiStates());
    const busy = new Set([...states.filter(isQuickFind).map((s) => s.site), ...paused]);
    const full = Object.keys(AI_NAMES).filter((s) => states.filter((st) => st.site === s && !isQuickFind(st)).length >= MAX_WINDOWS);
    const { apiRuns = [] } = await session.get({ apiRuns: [] });
    let keyBusy = apiRuns.some((r) => r.backup);
    /** The lane free for this job now: its own AI's window first, else the backup (2.1.0). */
    const freeLane = (w) =>
      lanesOf(w).find((lane) =>
        lane === 'main' ? !busy.has(w.ask.site) : w.backup.via === 'key' ? !keyBusy : w.backup.site !== w.ask.site && !busy.has(w.backup.site),
      );
    // Jobs waiting to be saved go first, in the line's order: each to a lane that is free.
    for (;;) {
      const pick = await withPreSave(async (list) => {
        const at = list.findIndex((w) => freeLane(w));
        return at < 0 ? { list: null, result: null } : { list: list.filter((_, i) => i !== at), result: { item: list[at], lane: freeLane(list[at]) } };
      });
      if (!pick) break;
      const { item, lane } = pick;
      if (lane === 'backup' && item.backup.via === 'key') {
        keyBusy = true;
        await startBackupRun(item);
        continue;
      }
      const site = laneSite(item, lane);
      busy.add(site);
      await startPreSave(item, lane).catch(async (error) => {
        await log('error', `Could not open the AI's window: ${error.message}`);
        if (await tryOtherLane(item, lane, site)) return;
        await saveWaiting(item, { site, failed: `betaU could not open ${aiName(site)}'s window.` });
      });
    }
    // Then romva's own queue, for the AIs still free.
    for (let n = 0; n < Object.keys(AI_NAMES).length; n += 1) {
      const skip = [...new Set([...busy, ...full])].join(',');
      const next = await api(`/api/upwork/ai-tasks/next${skip ? `?busy=${encodeURIComponent(skip)}` : ''}`).catch(() => null);
      // (An older romva gives the oldest search whatever its AI: it waits for the next look.)
      if (!next || !next.task || busy.has(next.task.site)) break;
      busy.add(next.task.site);
      await startAiTask(next.task.id, { auto: Boolean(next.task.auto), site: next.task.site }).catch((error) => log('error', `Quick find: ${error.message}`));
    }
  } finally {
    taking = false;
  }
}

/** Who betaU is signed in as, for the romva page (it searches only for its own account). */
async function whoAmI() {
  const auth = await signedIn();
  return {
    ok: true,
    version: chrome.runtime.getManifest().version,
    signedIn: Boolean(auth),
    user: auth && auth.user ? { id: auth.user.id, email: auth.user.email } : null,
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message && message.type) {
    case 'betaU:ai-answer':
      void finishAiTask({ taskId: message.taskId, answer: message.answer });
      return false;
    case 'betaU:ai-error':
      void finishAiTask({ taskId: message.taskId, error: message.reason, unavailable: Boolean(message.unavailable) });
      return false;
    case 'betaU:ai-note':
      void log('ai', message.text);
      return false;
    case 'betaU:ai-end-line':
      void endLineSeen(message);
      return false;
    case 'betaU:ai-task':
      // `auto` (1.8.3): Run all's later proposal steps, handed over by the page: a window that does not take the focus.
      startAiTask(message.taskId, { auto: message.auto === true }).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    case 'betaU:who':
      whoAmI().then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    default:
      return false;
  }
});

// Every minute: a queued search to take.
chrome.alarms.get(NEXT_ALARM).then((alarm) => alarm || chrome.alarms.create(NEXT_ALARM, { periodInMinutes: 1 }));

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === NEXT_ALARM) {
    void takeNextTask();
    return;
  }
  if (alarm.name !== AI_ALARM) return;
  const states = Object.values(await aiStates());
  if (!states.length) {
    await chrome.alarms.clear(AI_ALARM);
    return;
  }
  let ended = false;
  for (const state of states) {
    if (isLive(state)) {
      // 2.0.8: stopped on romva (the Stop by "Finding…"): the window closes, nothing is sent.
      if (!state.local && (await stoppedOnRomva(state))) {
        await endAiTask(state, null);
        await log('ai', `${aiName(state.site)}: the search was stopped on romva; its window is closed.`);
        ended = true;
        continue;
      }
      if (await endLineStuck(state)) {
        ended = true;
        continue;
      }
      await nudgeWindow(state);
      continue;
    }
    await endLate(state);
    ended = true;
  }
  if (ended) void takeNextTask();
});

/**
 * A search past its time (2.1.0): what its window shows is noted in the log first (the page
 * hidden or not, an answer or none, the question still in the box), so a stall can be told
 * apart later; then it ends (a waiting job: the other lane, or saved without the AI).
 */
async function endLate(state) {
  const now = await aiStateById(state.taskId);
  if (!now) return;
  // 2.4.0: a whole answer already on the page (its end buttons never drawn) is taken, not lost.
  // 2.9.6: a proposal step's too, when its ===END=== line is there (a long answer whose end was missed).
  if (now.tabId) {
    const proposal = now.kind === 'proposal';
    // 3.0.4: a proposal's by lib/end-read.js (all frames, also from the page's text).
    const reply = proposal ? (await readEndInTab(now.tabId))?.text || '' : unwrapAnswer(await lastReply(now.tabId));
    if (proposal ? /===END===/.test(reply) : now.kind === 'linkedin' ? looksLikePeople(reply) : Boolean(answerObject(reply))) {
      await log('ai', `${aiName(now.site)} at ${limitOf(now) / 60_000} minutes${now.local ? ` (${now.item?.job?.title || 'a job'})` : ''}: its whole answer was on the page; taken.`);
      await finishAiTask({ taskId: now.taskId, answer: reply });
      return;
    }
  }
  let seen = now.tabId ? await windowSnapshot(now.tabId) : '';
  // 3.0.4: how the page is built, so a page betaU cannot read shows ChatGPT's new names in the log.
  if (seen && now.kind === 'proposal') {
    const page = await readEndInTab(now.tabId, true);
    if (page && page.diag) seen += `; page: ${page.diag}`;
  }
  if (seen) await log('ai', `${aiName(now.site)} at ${limitOf(now) / 60_000} minutes${now.local ? ` (${now.item?.job?.title || 'a job'})` : ''}: ${seen}`);
  await endAiTask(now, `${aiName(now.site)} did not answer in ${limitOf(now) / 60_000} minutes.`);
}

/**
 * 3.0.4: a window's ===END=== answer as lib/end-read.js finds it, from every frame:
 * { text, how, stop, complete, diag, sends, shown }, or null when the page cannot be read.
 */
async function readEndInTab(tabId, withDiag = false) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['lib/end-read.js'] });
    const frames = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [withDiag],
      func: (diag) => {
        const read = window.__betaUEndRead ? window.__betaUEndRead(diag) : { text: '', stop: false, how: '', diag: '' };
        return { ...read, sends: Number(document.documentElement.getAttribute('data-betau-end-sent') || 0), shown: document.visibilityState };
      },
    });
    const results = frames.map((f) => f && f.result).filter(Boolean);
    const page = results.find((r) => /===END===/.test(r.text)) || results[0] || null;
    if (page) {
      page.sends = results.reduce((n, r) => n + (r.sends || 0), 0);
      if (withDiag) page.diag = results.map((r) => r.diag).filter(Boolean).join(' | ');
    }
    return page;
  } catch {
    return null;
  }
}

/**
 * 3.0.2, every minute: a proposal step whose ===END=== answer is on the page and the same as a minute
 * ago is taken by betaU itself (the window's own hand-ins did not get through). The log says how many
 * times the window had sent it, which tells a lost message from a missed end.
 */
async function endLineStuck(state) {
  if (state.kind !== 'proposal' || !state.tabId) return false;
  const page = await readEndInTab(state.tabId);
  // 3.0.4: a Stop button no longer holds it back: the ===END=== line is the answer's last, and the
  // text has to stay the same a whole minute (2026-12-21: the signed-in page showed a Stop for 10 minutes).
  if (!page || !/===END===/.test(page.text)) return false;
  const mark = `${page.text.length}:${page.text.slice(-200)}`;
  const now = await aiStateById(state.taskId);
  if (!now) return false;
  if (now.endMark !== mark) {
    await setAiState({ ...now, endMark: mark });
    return false;
  }
  const since = finishing.get(state.taskId);
  const handing = since ? `, a hand-in started ${Math.round((Date.now() - since) / 1000)} s ago` : '';
  await log(
    'ai',
    `${aiName(state.site)}: proposal step ${state.step ?? '?'} sat a minute with its ===END=== answer (page ${page.shown}, the window sent it ${page.sends} time(s)${handing}${page.stop ? ', a Stop button showed' : ''}, read from the ${page.how}${page.diag ? `; page: ${page.diag}` : ''}); taken now.`,
  );
  finishing.delete(state.taskId);
  await finishAiTask({ taskId: state.taskId, answer: page.text });
  return true;
}

/** The AI's last answer as the page shows it (a code block's JSON first; `whole`: all its text), '' when none. */
async function lastReply(tabId, whole = false) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [whole],
      func: (all) => {
        const replies = document.querySelectorAll('model-response, [data-message-author-role="assistant"], [data-message-role="assistant"], [data-message-role="assistant"] [data-assistant-markdown-root], [data-testid="assistant-message"], .font-claude-response, .ds-markdown');
        const last = replies[replies.length - 1];
        if (!last) return '';
        if (all) return last.innerText || '';
        const block = Array.from(last.querySelectorAll('pre')).map((p) => p.innerText || '').reverse().find((t) => t.includes('{') && t.includes('}'));
        return block || last.innerText || '';
      },
    });
    return String(result || '');
  } catch {
    return '';
  }
}

/**
 * Every minute while an AI is asked (2.4.0): the hidden page is pumped (lib/ai-render-shim.js),
 * and a question still in its box a minute after it was typed (Gemini, 2026-12-14: "0 question(s)
 * sent … the box still holds 9086 characters") is sent again, twice at most.
 */
async function nudgeWindow(state) {
  if (!state.tabId) return;
  const age = Date.now() - (state.askedAt || state.startedAt);
  let did = null;
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: state.tabId },
      args: [age >= 60_000 && (state.nudged || 0) < 2],
      func: (mayResend) => {
        document.dispatchEvent(new Event('betau-render-pump'));
        if (!mayResend) return null;
        const asked = document.querySelectorAll('user-query, [data-message-author-role="user"], [data-message-role="user"], [data-testid="user-message"]').length;
        const box = document.querySelector('rich-textarea [contenteditable="true"], #prompt-textarea, div.ProseMirror[contenteditable="true"], [contenteditable="true"][role="textbox"], textarea');
        const held = box ? String(box.value ?? box.innerText ?? '').trim().length : 0;
        if (asked || held < 200) return null;
        const send = Array.from(
          document.querySelectorAll(
            'button[data-testid="send-button"], #composer-submit-button, button[aria-label="Send message"], button[aria-label="Send Message"], button[aria-label="Send prompt"], button[aria-label="Send"], button[data-testid="chat-submit"]',
          ),
        ).find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
        if (send) {
          send.click();
          return `pressed Send (${held} characters were still in its box)`;
        }
        box.focus();
        for (const type of ['keydown', 'keypress', 'keyup']) {
          box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        }
        return `pressed Enter (${held} characters were still in its box)`;
      },
    });
    did = result || null;
  } catch {
    return;
  }
  if (!did) return;
  const now = await aiStateById(state.taskId);
  if (now) await setAiState({ ...now, nudged: (now.nudged || 0) + 1 });
  await log('ai', `${aiName(state.site)}: the question had not gone; ${did}.`);
}

/** One line on what the AI's window shows now. */
async function windowSnapshot(tabId) {
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const flat = (text) => String(text || '').replace(/\s+/g, ' ').trim();
        const replies = document.querySelectorAll('model-response, [data-message-author-role="assistant"], [data-message-role="assistant"], [data-message-role="assistant"] [data-assistant-markdown-root], [data-testid="assistant-message"], .font-claude-response, .ds-markdown');
        const asked = document.querySelectorAll('user-query, [data-message-author-role="user"], [data-message-role="user"], [data-testid="user-message"]');
        const last = replies[replies.length - 1];
        const box = document.querySelector('rich-textarea [contenteditable="true"], #prompt-textarea, [contenteditable="true"][role="textbox"], div.ProseMirror[contenteditable="true"], textarea');
        const boxText = box ? flat(box.value ?? box.innerText) : '';
        const label = (b) => `${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-testid') || ''}`;
        const stop = Array.from(document.querySelectorAll('button')).some((b) => {
          const icon = b.querySelector('[data-composer-stop-icon]');
          if (icon) return !icon.hidden;
          if (b.hasAttribute('data-stop-label')) return b.getAttribute('aria-label') === b.getAttribute('data-stop-label');
          return /\bstop\b/i.test(label(b));
        });
        const ended = last ? last.closest('[data-message-role="assistant"]')?.hasAttribute('data-message-complete') || Array.from((last.closest('[data-message-role="assistant"]') || last).querySelectorAll('button')).some((b) => /^(copy|redo|good response|bad response|show more options)\b/i.test(label(b).trim())) : false;
        const answers = new Set(Array.from(replies).map((r) => r.closest('[data-message-role]') || r)).size;
        return { shown: document.visibilityState, focused: document.hasFocus(), path: location.pathname, asked: asked.length, replies: answers, last: flat(last?.innerText).slice(0, 160), box: boxText.length, stop, ended };
      },
    });
    if (!result) return '';
    const parts = [
      `page ${result.shown}${result.focused ? ' and focused' : ''} (${result.path})`,
      `${result.asked} question(s) sent, ${result.replies} answer(s)${result.stop ? ', still writing' : ''}${result.replies ? (result.ended ? ', the answer shows its end buttons' : ', no end buttons under the answer') : ''}`,
      result.box ? `the box still holds ${result.box} characters` : 'the box is empty',
    ];
    if (result.last) parts.push(`last answer: “${result.last}”`);
    return parts.join('; ');
  } catch (error) {
    return `its page could not be read (${error.message})`;
  }
}

/** romva's search has ended without betaU (the user pressed Stop): romva answers 409 (or 404: gone). */
async function stoppedOnRomva(state) {
  try {
    await api(`/api/upwork/ai-tasks/${encodeURIComponent(state.taskId)}?peek=1`, { timeoutMs: 20_000 });
    return false;
  } catch (error) {
    return error?.status === 409 || error?.status === 404;
  }
}

chrome.windows.onRemoved.addListener(async (windowId) => {
  const state = await aiStateWhere((s) => s.windowId === windowId);
  if (state) {
    await endAiTask(state, `The ${aiName(state.site)} window was closed.`, { keepWindow: true });
    void takeNextTask();
  }
});
