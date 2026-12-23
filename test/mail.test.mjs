// node --test test/*.test.mjs
// 2.5.0: the compose page of the mail signed in in this Chrome, and telling it from a sign-in page (lib/mail-compose.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/mail-compose.js';

const M = globalThis.BetaUMail;
const task = { from: 'alex@gmail.com', to: 'justin@acme.com', subject: 'Your sales dashboard & more' };

test('the compose page: Gmail as that account, Outlook.com and Outlook for work, with To and Subject', () => {
  const gmail = new URL(M.composeUrl({ ...task, provider: 'gmail' }));
  assert.equal(gmail.origin + gmail.pathname, 'https://mail.google.com/mail/');
  assert.deepEqual(Object.fromEntries(gmail.searchParams), { authuser: 'alex@gmail.com', view: 'cm', fs: '1', to: 'justin@acme.com', su: 'Your sales dashboard & more' });
  const outlook = new URL(M.composeUrl({ ...task, provider: 'outlook' }));
  assert.equal(outlook.origin + outlook.pathname, 'https://outlook.live.com/mail/0/deeplink/compose');
  assert.equal(outlook.searchParams.get('subject'), 'Your sales dashboard & more');
  assert.equal(new URL(M.composeUrl({ ...task, provider: 'office' })).hostname, 'outlook.office.com');
});

test('a sign-in page is not the mailbox', () => {
  assert.equal(M.onMailSite('https://mail.google.com/mail/u/0/?view=cm&fs=1', 'gmail'), true);
  assert.equal(M.onMailSite('https://accounts.google.com/v3/signin/identifier?continue=https://mail.google.com', 'gmail'), false);
  assert.equal(M.onMailSite('https://workspace.google.com/intl/en/gmail/', 'gmail'), false);
  assert.equal(M.onMailSite('https://outlook.live.com/mail/0/deeplink/compose?to=a', 'outlook'), true);
  assert.equal(M.onMailSite('https://login.live.com/login.srf', 'outlook'), false);
  assert.equal(M.onMailSite('https://outlook.live.com/owa/', 'outlook'), false);
  assert.equal(M.onMailSite('https://outlook.cloud.microsoft/mail/deeplink/compose', 'office'), true);
  assert.equal(M.mailSiteName('office'), 'Outlook (work or school)');
});
