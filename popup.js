/* betaU popup: sign in with a token, save the job on this tab, watch this page, settings and the activity log. */
'use strict';

const $ = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage(message);
const FIELD_NAMES = {
  title: 'title', description: 'description', category: 'category', skills: 'skills', experienceLevel: 'experience',
  duration: 'duration', workload: 'hours', locationLimit: 'location', postedAt: 'posted', payType: 'pay type',
  hourlyMin: 'hourly min', hourlyMax: 'hourly max', fixedBudget: 'budget', proposals: 'proposals',
  interviewing: 'interviewing', invitesSent: 'invites', connects: 'connects', clientCountry: 'client country',
  clientCity: 'client city', clientRating: 'client rating', clientReviews: 'client reviews', clientSpent: 'client spent',
  clientHires: 'client hires', clientJobsPosted: 'client jobs posted', clientHireRate: 'client hire rate',
  clientPaymentVerified: 'payment verified', clientMemberSince: 'member since',
  clientName: 'client name', clientCompany: 'client company', clientAvgHourly: 'client average rate', clientHours: 'client hours',
  clientIndustry: 'client industry', clientCompanySize: 'company size',
};

let status = null;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}

const time = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function tabView(tab) {
  if (!tab?.id || !/^https:\/\/www\.upwork\.com\//.test(tab.url || '')) return { kind: 'none' };
  try {
    return (await chrome.tabs.sendMessage(tab.id, { type: 'betaU:view' })) || { kind: 'other' };
  } catch {
    return { kind: 'reload' };
  }
}

// ------------------------------------------------------------------ signed out

async function showSignIn(message) {
  $('main').hidden = true;
  $('signin').hidden = false;
  const { server } = status?.settings || {};
  if (server) $('server').value = server;
  if (message) {
    $('signin-error').textContent = message;
    $('signin-error').hidden = false;
  }
}

$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('signin-error').hidden = true;
  $('signin-btn').disabled = true;
  try {
    const result = await send({
      type: 'betaU:sign-in',
      token: $('token').value.trim(),
      server: $('server').value.trim() || undefined,
    });
    if (result?.ok === false) throw new Error(result.error);
    $('token').value = '';
    await render();
  } catch (error) {
    showSignIn(error.message);
  } finally {
    $('signin-btn').disabled = false;
  }
});

// ------------------------------------------------------------------ signed in

async function render() {
  status = await send({ type: 'betaU:status' });
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  if (!status?.user) return showSignIn(status?.authError);

  $('signin').hidden = true;
  $('main').hidden = false;
  $('today').textContent = `${status.today} saved today`;
  $('who').textContent = status.user.email;
  const { label, expiresAt } = status.token;
  const daysLeft = Math.ceil((new Date(expiresAt) - Date.now()) / 86_400_000);
  $('level').textContent = `Token${label ? ` “${label}”` : ''} works until ${new Date(expiresAt).toLocaleDateString()}`;
  $('level').classList.toggle('error', daysLeft <= 7);
  $('open-romva').href = `${status.settings.server}/upwork/jobs`;
  $('filters').textContent = status.filters.length ? status.filters.join(' · ') : 'None: a watch saves every new job.';
  $('max-tabs').value = String(status.settings.maxTabs);
  $('reload').value = String(status.settings.reloadMinutes);

  const tab = await activeTab();
  const v = await tabView(tab);
  const watchingHere = status.watch && status.watch.tabId === tab?.id;
  const here = $('here');
  here.replaceChildren();

  if (v.kind === 'job') {
    const save = el('button', { class: 'full', id: 'save' }, 'Save this job to romva');
    save.addEventListener('click', async () => {
      save.disabled = true;
      save.textContent = 'Saving…';
      const result = await send({ type: 'betaU:save', tabId: tab.id });
      save.textContent = result?.ok ? (result.waiting ? 'Asking the AI, then saving' : result.created ? 'Saved' : 'Updated') : 'Save this job to romva';
      save.disabled = false;
      await render();
    });
    here.append(el('p', {}, v.panel ? 'A job is open in the panel.' : 'This is an Upwork job.'), save);
  } else if (v.kind === 'list' && !watchingHere) {
    const watch = el('button', { class: 'full' }, 'Watch this page');
    watch.addEventListener('click', async () => {
      const result = await send({ type: 'betaU:watch-start', tabId: tab.id });
      if (result?.ok === false) alert(result.error);
      await render();
    });
    here.append(
      el('p', {}, 'A list of Upwork jobs.'),
      el('p', { class: 'muted small' }, `Watching opens each new job here (${status.settings.maxTabs} at a time), saves it to romva if it matches your filters and closes it, then reloads this page every ${status.settings.reloadMinutes} minutes for more.`),
      watch,
    );
  } else if (v.kind === 'reload') {
    here.append(el('p', {}, 'Reload this Upwork tab so betaU can read it.'));
  } else if (!watchingHere) {
    here.append(el('p', { class: 'muted' }, 'Open a job on Upwork to save it, or a search or Find Work page to watch it.'));
  }
  here.hidden = !here.childNodes.length;

  const watching = $('watching');
  watching.replaceChildren();
  if (status.watch) {
    const w = status.watch;
    const stop = el('button', { class: 'secondary full' }, 'Stop watching');
    stop.addEventListener('click', async () => {
      await send({ type: 'betaU:watch-stop' });
      await render();
    });
    const goTo = el('button', { class: 'link' }, watchingHere ? 'Watching this page' : 'Watching another tab');
    goTo.addEventListener('click', () => chrome.tabs.update(w.tabId, { active: true }));
    watching.append(
      goTo,
      el('div', { class: 'stats' },
        el('div', {}, el('b', {}, w.saved), 'saved'),
        el('div', {}, el('b', {}, status.queued), 'waiting'),
        el('div', {}, el('b', {}, status.opened), 'open'),
        el('div', {}, el('b', {}, w.unmatched ?? 0), 'no match'),
        el('div', {}, el('b', {}, w.failed), 'failed'),
      ),
      el('p', { class: 'muted small' }, `Since ${time(w.startedAt)}`),
      stop,
    );
  }
  watching.hidden = !status.watch;

  const last = $('last');
  last.replaceChildren();
  if (status.lastJob) {
    const j = status.lastJob;
    last.append(
      el('p', {}, el('b', {}, 'Last job: '), j.title),
      el('p', { class: 'muted small' }, `${j.found} of ${j.total} details found, ${time(j.at)}`),
    );
    if (j.missing?.length) {
      last.append(el('details', {}, el('summary', {}, 'Not found on the page'), el('p', { class: 'small' }, j.missing.map((m) => FIELD_NAMES[m] || m).join(', '))));
    }
  }
  last.hidden = !status.lastJob;

  const list = $('log');
  list.replaceChildren();
  for (const entry of status.log) {
    const body = entry.url ? el('a', { href: entry.url, target: '_blank', rel: 'noreferrer' }, entry.text) : entry.text;
    list.append(el('li', { class: entry.kind === 'error' ? 'error' : '' }, el('span', { class: 'time' }, time(entry.at)), body));
  }
  if (!status.log.length) list.append(el('li', { class: 'muted' }, 'Nothing yet.'));
}

$('edit-filters').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('filters.html') }));
$('watch-search').addEventListener('click', async () => {
  const result = await send({ type: 'betaU:watch-search' });
  if (result?.ok === false) alert(result.error);
});
$('signout').addEventListener('click', async () => {
  await send({ type: 'betaU:sign-out' });
  await render();
});
$('clear-log').addEventListener('click', async () => {
  await send({ type: 'betaU:clear-log' });
  await render();
});
$('forget-seen').addEventListener('click', async () => {
  if (!confirm('Forget the jobs this Chrome has seen? Jobs you deleted on romva may be saved again.')) return;
  const result = await send({ type: 'betaU:forget-seen' });
  alert(`Done. ${result?.known ?? 0} jobs already on romva will still be skipped.`);
});
for (const [id, key] of [['max-tabs', 'maxTabs'], ['reload', 'reloadMinutes']]) {
  $(id).addEventListener('change', async (e) => {
    await send({ type: 'betaU:settings', settings: { [key]: Number(e.target.value) } });
    await render();
  });
}

render();
setInterval(() => {
  if (!$('main').hidden) void render();
}, 3000);

// The side panel stays open: show the tab the user moves to, or the page a tab goes to, right away.
const followTab = () => {
  if (!$('main').hidden) void render();
};
chrome.tabs.onActivated.addListener(followTab);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.url || change.status === 'complete')) followTab();
});
