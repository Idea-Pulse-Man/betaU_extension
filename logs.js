/*
 * betaU 3.1.0: every line of the log goes to romva too (POST /api/upwork/betau-logs), once a minute,
 * where it is kept 30 days and the top admin can download it. The dashboard's Log tab shows only the
 * newest LOG_MAX lines, and Clear empties only that.
 *
 * local `logOut`: the lines not on romva yet, oldest first: { n, at, kind, text, url?, u? } (n: the line's
 * number in this browser, so a batch sent twice is kept once; u: who was signed in: a line goes only with
 * its own user's token). Without a connection, or with an older romva, they wait here (LOG_OUT_MAX).
 * Loaded by background.js before anything logs.
 */
'use strict';

const LOGS_ALARM = 'betaU-logs';
const LOG_OUT_MAX = 3000;
/** The lines in one call (romva takes 300), and the calls in one minute. */
const LOG_BATCH = 300;
const LOG_CALLS = 4;

let logLock = Promise.resolve();
/** One change of the log at a time: lines written at the same moment are all kept. */
function withLog(change) {
  const run = logLock.then(change);
  logLock = run.catch(() => undefined);
  return run;
}

function log(kind, text, extra = {}) {
  const at = Date.now();
  return withLog(async () => {
    const { log: entries = [], logOut, logSeq = 0, auth = null } = await local.get(['log', 'logOut', 'logSeq', 'auth']);
    let seq = logSeq;
    // The first line since 3.1.0: the ones already in the log go to romva too.
    const out = Array.isArray(logOut) ? logOut : [...entries].reverse().map((e) => ({ n: (seq += 1), at: e.at, kind: e.kind, text: e.text, ...(e.url ? { url: e.url } : {}) }));
    const line = { at, kind, text, ...extra };
    entries.unshift(line);
    out.push({ n: (seq += 1), at, kind: String(kind), text: String(text), ...(extra.url ? { url: String(extra.url) } : {}), ...(auth?.user?.id ? { u: auth.user.id } : {}) });
    await local.set({ log: entries.slice(0, LOG_MAX), logOut: out.slice(-LOG_OUT_MAX), logSeq: seq });
  });
}

/** This browser's id for romva's log (made once). */
async function logInstall() {
  const { logInstallId } = await local.get(['logInstallId']);
  if (logInstallId) return logInstallId;
  const id = crypto.randomUUID();
  await local.set({ logInstallId: id });
  return id;
}

const dropLines = (lines) => {
  const gone = new Set(lines.map((e) => e.n));
  return withLog(async () => {
    const { logOut = [] } = await local.get(['logOut']);
    await local.set({ logOut: logOut.filter((e) => !gone.has(e.n)) });
  });
};

let sendingLogs = false;
/** The waiting lines, sent. Never throws and never logs: a line about the log would only make more. */
async function sendLogs() {
  if (sendingLogs) return;
  sendingLogs = true;
  try {
    const { logRetryAt = 0 } = await local.get(['logRetryAt']);
    if (Date.now() < logRetryAt) return;
    for (let call = 0; call < LOG_CALLS; call += 1) {
      const auth = await signedIn();
      if (!auth) return;
      const { logOut = [] } = await local.get(['logOut']);
      const lines = logOut.filter((e) => !e.u || e.u === auth.user?.id).slice(0, LOG_BATCH);
      if (!lines.length) return;
      try {
        await api('/api/upwork/betau-logs', { method: 'POST', body: { install: await logInstall(), entries: lines.map(({ u, ...line }) => line) }, timeoutMs: 25_000 });
      } catch (error) {
        // Refused as they are: sent again, they would block the ones after them.
        if (error.status === 400) {
          await dropLines(lines);
          continue;
        }
        // An older romva (403, 404), or too many calls (429): not every minute. Anything else: in a minute.
        if ([403, 404, 429].includes(error.status)) await local.set({ logRetryAt: Date.now() + 15 * 60_000 });
        return;
      }
      await dropLines(lines);
      if (lines.length < LOG_BATCH) return;
    }
  } catch {
    // The next minute tries again.
  } finally {
    sendingLogs = false;
  }
}

chrome.alarms.get(LOGS_ALARM).then((alarm) => alarm || chrome.alarms.create(LOGS_ALARM, { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LOGS_ALARM) void sendLogs();
});
