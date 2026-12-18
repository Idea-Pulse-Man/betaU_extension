/*
 * betaU on romva.space: tells the page that betaU is here (`<html data-betau>`)
 * and whose it is, and passes on a search the user started there — only its id:
 * betaU reads the question from romva itself, with its own token (ai.js). The
 * page cannot make betaU ask anything else. It also opens an Upwork job's page
 * in a tab behind romva's (romva keeps the focus), and (2.5.0) passes on an
 * email the user's Apply asked betaU to send from the browser's mail: again only
 * its id; betaU reads the email from romva with its token. Nothing else happens here.
 */
(function () {
  'use strict';
  if (window.__betaUBridge) return;
  window.__betaUBridge = true;

  document.documentElement.dataset.betau = chrome.runtime.getManifest().version;

  const TASK_ID = /^[0-9a-f-]{36}$/i;
  const UPWORK_URL = /^https:\/\/www\.upwork\.com\//i;

  function send(message, done) {
    try {
      chrome.runtime.sendMessage(message, (result) => {
        if (chrome.runtime.lastError) done({ ok: false, error: chrome.runtime.lastError.message });
        else done(result || { ok: false, error: 'No answer from betaU.' });
      });
    } catch {
      // betaU was reloaded after this page opened: the page must be refreshed.
      done({ ok: false, error: 'betaU was updated. Refresh this page and try again.' });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'romva-site') return;
    const { type, requestId } = event.data;
    const answer = (result) => window.postMessage({ source: 'betaU', type: `${type}-result`, requestId, ...result }, window.location.origin);
    if (type === 'betaU-who') send({ type: 'betaU:who' }, answer);
    else if (type === 'betaU-ai-task' && TASK_ID.test(String(event.data.taskId || ''))) {
      send({ type: 'betaU:ai-task', taskId: event.data.taskId, auto: event.data.auto === true }, answer);
    } else if (type === 'betaU-open-tab' && UPWORK_URL.test(String(event.data.url || ''))) {
      send({ type: 'betaU:open-tab', url: String(event.data.url) }, answer);
    } else if (type === 'betaU-mail-task' && TASK_ID.test(String(event.data.taskId || ''))) {
      send({ type: 'betaU:mail-task', taskId: event.data.taskId }, answer);
    }
  });
})();
