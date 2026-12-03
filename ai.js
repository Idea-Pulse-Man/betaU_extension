/*
 * betaU's AI searches: Find LinkedIn, or Find contact info with an AI, that the
 * user started on romva without an API key for that AI.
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
const AI_NAMES = { chatgpt: 'ChatGPT', gemini: 'Gemini', claude: 'Claude', deepseek: 'DeepSeek' };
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

const askTask = (state, question) => ({
  id: state.taskId,
  site: state.site,
  message: question,
  // Web search: ChatGPT's search hint (in the address), DeepSeek's Search switch.
  options: { webSearch: true, temporary: true, choice: {} },
});

/** The romva page's "ask in a new tab": the search's id → its question from romva, a new window, the answer back. */
async function startAiTask(taskId) {
  if (!(await signedIn())) throw new Error('betaU is not signed in. Open betaU and paste your token.');
  const now = await aiState();
  if (now && Date.now() - now.startedAt < AI_LIMIT_MS) {
    if (now.taskId === taskId) return { ok: true };
    throw new Error(`betaU is asking ${aiName(now.site)} for another search now. Try again when it is done.`);
  }
  if (now) await endAiTask(now, 'The AI did not answer in 10 minutes.');
  const task = await api(`/api/upwork/ai-tasks/${encodeURIComponent(taskId)}`);
  const made = await chrome.windows.create({ url: aiChatUrl(task.site), type: 'popup', width: 520, height: 720, left: 40, top: 40, focused: true });
  const tabId = made.tabs?.[0]?.id;
  if (!tabId) throw new Error('betaU could not open a window.');
  const state = { taskId: task.id, site: task.site, kind: task.kind, windowId: made.id, tabId, startedAt: Date.now() };
  await setAiState(state);
  await chrome.alarms.create(AI_ALARM, { periodInMinutes: 1 });
  await log('ai', `Asking ${aiName(task.site)} for romva: ${task.kind === 'linkedin' ? 'Find LinkedIn' : 'Find contact info'}.`);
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
    // Signed out, or a "verify you are human" check: the window stays open to sign in there.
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
  } catch (e) {
    await log('error', `Could not hand ${aiName(state.site)}'s answer to romva: ${e.message}`);
  }
  await endAiTask(state, null);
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
      startAiTask(message.taskId).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    case 'betaU:who':
      whoAmI().then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    default:
      return false;
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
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
