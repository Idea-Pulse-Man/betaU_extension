/*
 * betaU 2.5.0: emails from the mail signed in in this Chrome (romva's Apply with a mailbox "Mail signed in in
 * this browser", PLAN.md §1 phase 3). Pure helpers, loaded by the worker (mail.js, importScripts) and by
 * test/mail.test.mjs in Node:
 *   - composeUrl(task): Gmail's or Outlook's compose page, with To and Subject filled in;
 *   - onMailSite(url, provider): the page is the mailbox itself (else: a sign-in page, or another page);
 *   - mailSiteName(provider).
 */
(function (root) {
  'use strict';

  const NAMES = { gmail: 'Gmail', outlook: 'Outlook', office: 'Outlook (work or school)' };
  const mailSiteName = (provider) => NAMES[provider] || String(provider || 'the mail site');

  /**
   * The compose page. Gmail: `authuser` picks the Google account that sends when several are signed in, and
   * view=cm&fs=1 is its full-page compose. Outlook.com and Outlook for work or school: their compose deeplink.
   * The letter is not in the address (it would lose its HTML): lib/mail-send.js puts it in.
   */
  function composeUrl(task) {
    const to = String(task.to || '');
    const subject = String(task.subject || '');
    if (task.provider === 'gmail') {
      const url = new URL('https://mail.google.com/mail/');
      if (task.from) url.searchParams.set('authuser', String(task.from));
      url.searchParams.set('view', 'cm');
      url.searchParams.set('fs', '1');
      url.searchParams.set('to', to);
      url.searchParams.set('su', subject);
      return url.toString();
    }
    const url = new URL(task.provider === 'office' ? 'https://outlook.office.com/mail/deeplink/compose' : 'https://outlook.live.com/mail/0/deeplink/compose');
    url.searchParams.set('to', to);
    url.searchParams.set('subject', subject);
    return url.toString();
  }

  const OUTLOOK_WORK_HOSTS = ['outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'];

  /** The page is the mailbox (signed in), not a sign-in or welcome page the site sent the window to. */
  function onMailSite(url, provider) {
    let page;
    try {
      page = new URL(String(url || ''));
    } catch {
      return false;
    }
    const host = page.hostname.toLowerCase();
    if (provider === 'gmail') return host === 'mail.google.com' && page.pathname.startsWith('/mail');
    if (provider === 'office') return OUTLOOK_WORK_HOSTS.includes(host) && page.pathname.startsWith('/mail');
    return host === 'outlook.live.com' && page.pathname.startsWith('/mail');
  }

  root.BetaUMail = { composeUrl, onMailSite, mailSiteName };
})(typeof globalThis !== 'undefined' ? globalThis : self);
