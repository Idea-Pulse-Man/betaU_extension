/*
 * betaU 2.5.0: proposal emails from the mail signed in in this Chrome: romva's Apply (or a mailbox's Test) with a
 * mailbox "Mail signed in in this browser" (PLAN.md §1 phase 3). The romva page hands betaU only the email's id
 * (romva-bridge.js). betaU:
 *
 *   1. takes it from romva with its token (GET /api/upwork/mail-tasks/:id): once, so one click never sends twice;
 *   2. opens Gmail's or Outlook's compose page in a window of this Chrome, with To and Subject filled in
 *      (lib/mail-compose.js);
 *   3. puts the letter in, presses Send, and waits until the page shows it went (lib/mail-send.js);
 *   4. tells romva: POST …/sent (romva then marks the job Applied) or …/failed with the reason.
 *
 * A sign-in page instead of the mailbox (or Gmail signed in as another account): the window stays open, in front,
 * to sign in there; romva is told why. Send pressed but not seen going out: the window stays open too, and the
 * reason says to look in the Sent folder before sending again. One email at a time, 4 minutes at most.
 *
 * Loaded by background.js (importScripts, at its end): it uses its api(), log() and session, signedIn(), and
 * ai.js's tabLoaded().
 */
'use strict';

importScripts('lib/mail-compose.js');
const MAIL = self.BetaUMail;

const MAIL_ALARM = 'betaU-mail';
const MAIL_LIMIT_MS = 4 * 60_000;
const MAIL_TASK_ID = /^[0-9a-f-]{36}$/i;

/** The email being sent now (storage.session `mailTask`), or null. */
async function mailState() {
  const { mailTask = null } = await session.get({ mailTask: null });
  return mailTask;
}
const setMailState = (state) => session.set({ mailTask: state });

/** romva's Apply handed betaU an email's id (romva-bridge.js): it is taken, and sent from the browser's mail. */
async function startMailTask(taskId) {
  if (!MAIL_TASK_ID.test(String(taskId || ''))) throw new Error('Not an email of romva’s.');
  if (!(await signedIn())) throw new Error('betaU is not signed in. Open betaU and paste your Upwork token.');
  const now = await mailState();
  if (now && Date.now() - now.startedAt < MAIL_LIMIT_MS) {
    if (now.taskId === taskId) return { ok: true };
    throw new Error('betaU is sending another email now. Press Apply again in a minute.');
  }
  if (now) await finishMail({ taskId: now.taskId, error: lateReason(now) });

  const task = await api(`/api/upwork/mail-tasks/${encodeURIComponent(taskId)}`);
  const site = MAIL.mailSiteName(task.provider);
  let made;
  try {
    made = await chrome.windows.create({ url: MAIL.composeUrl(task), type: 'popup', width: 960, height: 760, left: 60, top: 40, focused: true });
  } catch (error) {
    await api(`/api/upwork/mail-tasks/${task.id}/failed`, { method: 'POST', body: { reason: `betaU could not open ${site}: ${error.message}` } }).catch(() => undefined);
    throw error;
  }
  const tabId = made.tabs?.[0]?.id;
  const state = { taskId: task.id, provider: task.provider, from: task.from, to: task.to, test: Boolean(task.test), windowId: made.id, tabId, startedAt: Date.now(), pressed: false };
  await setMailState(state);
  await chrome.alarms.create(MAIL_ALARM, { periodInMinutes: 1 });
  await log('mail', `${task.test ? 'Test email' : 'Proposal email'} to ${task.to}: opening ${site} as ${task.from}.`);
  void sendInTab(state, task);
  return { ok: true };
}

/** In the compose page: the account checked, the letter put in, Send pressed (lib/mail-send.js answers by message). */
async function sendInTab(state, task) {
  const site = MAIL.mailSiteName(task.provider);
  try {
    if (!state.tabId) throw new Error('no tab in the window');
    await tabLoaded(state.tabId, 60_000);
    const tab = await chrome.tabs.get(state.tabId);
    if (!MAIL.onMailSite(tab.url || tab.pendingUrl || '', task.provider)) {
      await finishMail({ taskId: state.taskId, signIn: true, error: `${site} is not signed in in this Chrome. Sign in as ${task.from} in the betaU window, then press Apply again.` });
      return;
    }
    await chrome.scripting.executeScript({ target: { tabId: state.tabId }, files: ['lib/mail-send.js'] });
    await chrome.scripting.executeScript({ target: { tabId: state.tabId }, func: (t) => void window.__betaUSend(t), args: [task] });
  } catch (error) {
    await finishMail({ taskId: state.taskId, error: `Could not work in the ${site} window: ${error.message}` });
  }
}

/** Why an email ended without word from its page. */
const lateReason = (state) =>
  state.pressed
    ? 'Send was pressed, but betaU did not see the email go out. Look in the Sent folder before sending again.'
    : `No word from the ${MAIL.mailSiteName(state.provider)} window in ${MAIL_LIMIT_MS / 60_000} minutes. Nothing was sent.`;

/**
 * The email's end: romva told (sent, or why not), the state cleared. Sent: the window closes. A sign-in to do:
 * it stays, in front. Send pressed but not seen: it stays, to look at.
 */
async function finishMail({ taskId, ok = false, error = null, signIn = false, pressed = false }) {
  const state = await mailState();
  if (!state || state.taskId !== taskId) return;
  await setMailState(null);
  await chrome.alarms.clear(MAIL_ALARM);
  const site = MAIL.mailSiteName(state.provider);
  if (ok) {
    try {
      await api(`/api/upwork/mail-tasks/${taskId}/sent`, { method: 'POST', body: {} });
    } catch (e) {
      await log('error', `${site} sent the email to ${state.to}, but romva could not be told: ${e.message}`);
    }
    await log('mail', `Sent from ${site} (${state.from}) to ${state.to}${state.test ? ': the test' : ''}.`);
    if (state.windowId) chrome.windows.remove(state.windowId).catch(() => undefined);
    return;
  }
  const reason = error || `${site} did not send it.`;
  await api(`/api/upwork/mail-tasks/${taskId}/failed`, { method: 'POST', body: { reason } }).catch(() => undefined);
  await log('error', `${site}: ${reason}`);
  if (!state.windowId) return;
  if (signIn) chrome.windows.update(state.windowId, { focused: true }).catch(() => undefined);
  else if (!(pressed || state.pressed)) chrome.windows.remove(state.windowId).catch(() => undefined);
}

/** A step the page took: noted in the log; Send pressed is kept (an end after it says to look in Sent). */
async function mailProgress({ taskId, text, pressed }) {
  const state = await mailState();
  if (!state || state.taskId !== taskId) return;
  if (pressed && !state.pressed) await setMailState({ ...state, pressed: true });
  if (text) await log('mail', `${MAIL.mailSiteName(state.provider)}: ${text}`);
}

/** Only the page betaU opened for this email may say how it went. */
const fromMailTab = async (sender) => {
  const state = await mailState();
  return Boolean(state && sender && sender.tab && sender.tab.id === state.tabId);
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message && message.type) {
    case 'betaU:mail-task':
      startMailTask(message.taskId).then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    case 'betaU:mail-progress':
      void fromMailTab(sender).then((mine) => mine && mailProgress(message));
      return false;
    case 'betaU:mail-result':
      void fromMailTab(sender).then((mine) => mine && finishMail(message));
      return false;
    default:
      return false;
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== MAIL_ALARM) return;
  const state = await mailState();
  if (!state) {
    await chrome.alarms.clear(MAIL_ALARM);
    return;
  }
  if (Date.now() - state.startedAt >= MAIL_LIMIT_MS) await finishMail({ taskId: state.taskId, error: lateReason(state) });
});

chrome.windows.onRemoved.addListener(async (windowId) => {
  const state = await mailState();
  if (!state || state.windowId !== windowId) return;
  await finishMail({
    taskId: state.taskId,
    error: state.pressed
      ? 'The window was closed after Send was pressed. Look in the Sent folder before sending again.'
      : `The ${MAIL.mailSiteName(state.provider)} window was closed before the email was sent.`,
  });
});
