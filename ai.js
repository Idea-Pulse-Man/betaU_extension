/*
 * betaU's AI searches: Find people, or Find contact info with an AI, that the
 * user started on romva without an API key for that AI — and the quick find
 * romva queues after each saved job (light: a fast model, no deep thinking).
 * betaU takes the queued ones itself: after each save, and every minute
 * (GET /api/upwork/ai-tasks/next), in a window that does not take the focus.
 * A search the user starts goes first: a quick find running then is stopped.
 * A signed-out AI pauses the quick finds for 30 minutes.
 *
 * The romva page hands betaU only the search's id (romva-bridge.js). betaU reads
 * the question from romva with its own token — only this user's searches — opens
 * the AI in a new window of this Chrome, asks there (lib/ai-ask.js, made from
 * altv's), and hands the answer back to romva, so it arrives even when the romva
 * page was closed. An answer that is not the JSON asked for is asked for once
 * more in a new chat. One search at a time, 10 minutes at most. A signed-out AI
 * leaves its window open to sign in there.
 *
 * Reading and saving Upwork jobs uses no AI (lib/upwork-parse.js): only these
 * searches, started by the user, do. State is in storage.session, so a worker
 * that sleeps meanwhile loses nothing.
 *
 * Loaded by background.js (importScripts, at its end): it uses its api(), log(),
 * session and signedIn().
 */
'use strict';

const AI_ALARM = 'betaU-ai';
const AI_LIMIT_MS = 10 * 60_000;
const NEXT_ALARM = 'betaU-ai-next';
const PAUSE_MS = 30 * 60_000;
const AI_NAMES = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek', grok: 'Grok' };
const aiName = (site) => AI_NAMES[site] || site;

/** A new chat, with web search on where the address can say so (ChatGPT's search hint). */
function aiChatUrl(site) {
  switch (site) {
    case 'chatgpt': {
      const url = new URL('https://chatgpt.com/');
      url.searchParams.set('temporary-chat', 'true');
      url.searchParams.set('hints', 'search');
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

async function aiState() {
  const { aiTask = null } = await session.get({ aiTask: null });
  return aiTask;
}
const setAiState = (aiTask) => session.set({ aiTask });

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

/** Types the question in the tab's AI and waits for the whole answer (it comes back as a message). */
async function askInTab(tabId, task) {
  await tabLoaded(tabId);
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/ai-ask.js'] });
  await chrome.scripting.executeScript({ target: { tabId }, func: (t) => void window.__betaUAsk(t), args: [task] });
}

/**
 * The model, by the search's level. light (the quick find): fast, no deep
 * thinking. deep (a search started on romva): thinking on, high effort. Gemini
 * and Grok ask with their own default. ChatGPT's temporary chat has no mode
 * switch, so only its model and effort are chosen.
 */
function modelChoice(site, level) {
  const deep = level !== 'light';
  switch (site) {
    case 'chatgpt':
      return { model: 'GPT-6', effort: deep ? 'high' : 'low' };
    case 'claude':
      return { thinking: deep };
    case 'deepseek':
      return { deepThink: deep, search: true };
    default:
      return {};
  }
}

const askTask = (state, question) => ({
  id: state.taskId,
  site: state.site,
  message: question,
  // Web search: ChatGPT's search hint (in the address), DeepSeek's Search switch.
  options: { webSearch: true, temporary: true, choice: modelChoice(state.site, state.level) },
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

async function openAiTask(taskId, { auto = false } = {}) {
  if (!(await signedIn())) throw new Error('betaU is not signed in. Open betaU and paste your token.');
  const now = await aiState();
  if (now && Date.now() - now.startedAt < AI_LIMIT_MS) {
    if (now.taskId === taskId) return { ok: true };
    if (auto || !now.auto) throw new Error(`betaU is asking ${aiName(now.site)} for another search now. Try again when it is done.`);
    await endAiTask(now, 'Stopped for a search started on romva.');
  } else if (now) {
    await endAiTask(now, 'The AI did not answer in 10 minutes.');
  }
  const task = await api(`/api/upwork/ai-tasks/${encodeURIComponent(taskId)}`);
  const made = await chrome.windows.create({ url: aiChatUrl(task.site), type: 'popup', width: 520, height: 720, left: 40, top: 40, focused: !auto });
  const tabId = made.tabs?.[0]?.id;
  if (!tabId) throw new Error('betaU could not open a window.');
  const level = task.level === 'light' ? 'light' : 'deep';
  const state = { taskId: task.id, site: task.site, kind: task.kind, level, auto: Boolean(task.auto), windowId: made.id, tabId, startedAt: Date.now() };
  await setAiState(state);
  await chrome.alarms.create(AI_ALARM, { periodInMinutes: 1 });
  const what = task.kind === 'linkedin' ? (state.auto ? 'Quick find (people)' : 'Find people') : 'Find contact info';
  await log('ai', `Asking ${aiName(task.site)} for romva: ${what}${level === 'light' ? ', light model' : ''}.`);
  askInTab(tabId, askTask(state, task.question)).catch((error) =>
    finishAiTask({ taskId: task.id, error: `Could not work in the ${aiName(task.site)} window: ${error.message}` }),
  );
  return { ok: true };
}

/** The search's end here: the window closed (kept for a sign-in), the state cleared. `failReason`: told to romva first. */
async function endAiTask(state, failReason, { keepWindow = false } = {}) {
  if (failReason) {
    await api(`/api/upwork/ai-tasks/${state.taskId}/failed`, { method: 'POST', body: { reason: failReason } }).catch(() => undefined);
    await log('error', `${aiName(state.site)}: ${failReason}`);
  }
  await setAiState(null);
  await chrome.alarms.clear(AI_ALARM);
  if (!keepWindow && state.windowId) chrome.windows.remove(state.windowId).catch(() => undefined);
}

/** The tab's answer (or why there is none), to romva. Not the JSON asked for: asked once more, in a new chat. */
async function finishAiTask({ taskId, answer, error, unavailable = false }) {
  const state = await aiState();
  if (!state || state.taskId !== taskId) return;
  if (answer === undefined) {
    // Signed out, or a "verify you are human" check: the window stays open to sign in there,
    // and quick finds wait 30 minutes (romva sends the Telegram alert once).
    if (unavailable) {
      await session.set({ aiPausedUntil: Date.now() + PAUSE_MS });
      if (state.auto) await log('ai', `Quick finds wait 30 minutes: ${aiName(state.site)} could not be used.`);
    }
    await endAiTask(state, error || 'The AI did not answer.', { keepWindow: unavailable });
    return;
  }
  try {
    const result = await api(`/api/upwork/ai-tasks/${taskId}/answer`, { method: 'POST', body: { answer } });
    if (result && result.again && result.question) {
      await log('ai', `${aiName(state.site)}: the answer was not the JSON asked for. Asking once more.`);
      await chrome.tabs.update(state.tabId, { url: aiChatUrl(state.site) });
      askInTab(state.tabId, askTask(state, result.question)).catch((e) =>
        finishAiTask({ taskId, error: `Could not work in the ${aiName(state.site)} window: ${e.message}` }),
      );
      return;
    }
    await log('ai', `${aiName(state.site)} answered: ${result && result.status === 'found' ? 'found' : result && result.status === 'not_found' ? 'nothing found' : 'done'}.`);
    await session.set({ aiPausedUntil: 0 });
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
    const now = await aiState();
    if (now && Date.now() - now.startedAt < AI_LIMIT_MS) return;
    const { aiPausedUntil = 0 } = await session.get({ aiPausedUntil: 0 });
    if (Date.now() < aiPausedUntil) return;
    const next = await api('/api/upwork/ai-tasks/next').catch(() => null);
    if (!next || !next.task) return;
    await startAiTask(next.task.id, { auto: Boolean(next.task.auto) }).catch((error) => log('error', `Quick find: ${error.message}`));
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
    case 'betaU:ai-task':
      startAiTask(message.taskId, { auto: false }).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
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
  const state = await aiState();
  if (!state) {
    await chrome.alarms.clear(AI_ALARM);
    return;
  }
  if (Date.now() - state.startedAt > AI_LIMIT_MS) await endAiTask(state, `${aiName(state.site)} did not answer in 10 minutes.`);
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const state = await aiState();
  if (state && state.windowId === windowId) await endAiTask(state, `The ${aiName(state.site)} window was closed.`, { keepWindow: true });
});
