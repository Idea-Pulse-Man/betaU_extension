/* betaU dashboard (a full tab): sign in with a token, save the job on your Upwork tab, watch a page, settings and the activity log. */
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

/** The Upwork tab used last (the dashboard is a tab of its own, so not the active one): what "Your Upwork tab" shows. */
async function upworkTab() {
  const tabs = await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []);
  return tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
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
  void mountPanel();
  $('today').textContent = `${status.today} saved today`;
  $('who').textContent = status.user.email;
  const { label, expiresAt } = status.token;
  const daysLeft = Math.ceil((new Date(expiresAt) - Date.now()) / 86_400_000);
  $('level').textContent = `Token${label ? ` “${label}”` : ''} works until ${new Date(expiresAt).toLocaleDateString()}`;
  $('level').classList.toggle('error', daysLeft <= 7);
  $('open-romva').href = `${status.settings.server}/upwork/jobs`;
  drawRules(status.settings);

  const tab = await upworkTab();
  const v = await tabView(tab);
  const watchingHere = status.watch && status.watch.tabId === tab?.id;
  const here = $('here');
  here.replaceChildren();
  if (tab?.id) {
    const go = el('button', { class: 'link small' }, 'Go to the tab');
    go.addEventListener('click', async () => {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    });
    here.append(el('div', { class: 'row' }, el('b', { class: 'grow tab-title', title: tab.title || '' }, `Your Upwork tab: ${tab.title || tab.url}`), go));
  }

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
    here.append(el('p', {}, v.panel ? 'A job is open in its details panel.' : 'An Upwork job.'), save);
  } else if (v.kind === 'list' && !watchingHere) {
    const watch = el('button', { class: 'full' }, 'Watch that page');
    watch.addEventListener('click', async () => {
      const result = await send({ type: 'betaU:watch-start', tabId: tab.id });
      if (result?.ok === false) alert(result.error);
      await render();
    });
    here.append(
      el('p', {}, 'A list of Upwork jobs.'),
      el('p', { class: 'muted small' }, `Watching opens each new job from it (${status.settings.maxTabs} at a time), saves it to romva if it matches your filters and closes it, then reloads the page every ${status.settings.reloadMinutes} minutes for more.`),
      watch,
    );
  } else if (v.kind === 'reload') {
    here.append(el('p', {}, 'Reload that Upwork tab so betaU can read it.'));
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
    const goTo = el('button', { class: 'link' }, watchingHere ? 'Watching your Upwork tab' : 'Watching another Upwork tab');
    goTo.addEventListener('click', async () => {
      const t = await chrome.tabs.update(w.tabId, { active: true }).catch(() => null);
      if (t) await chrome.windows.update(t.windowId, { focused: true }).catch(() => undefined);
    });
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
  drawWaiting(status.waiting || []);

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

/** The summary over the watch button, as the sidebar changes. */
const showFilters = (words) => {
  $('filters').textContent = words.length ? words.join(' · ') : 'None: a watch saves every new job.';
};
let panelMounted = false;
async function mountPanel() {
  if (panelMounted) return;
  panelMounted = true;
  await globalThis.BetaUFilterPanel.mount($('filter-panel'), { changed: showFilters });
}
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
// ------------------------------------------------------------------ watch rules (1.6.1: the filters' style)

const RELOAD_CHOICES = [2, 5, 10, 15, 30, 60];
const TAB_CHOICES = [1, 2, 3, 4, 5];
/** Seconds between two job tabs; 4 is the shortest ("At once"). */
const GAP_CHOICES = [4, 10, 30, 60, 120, 300];
const METHODS = ['page', 'soft'];
/** 1.7.0: where a watch reads each job. */
const OPEN_IN = ['preview', 'tab'];
const OPEN_IN_NAMES = { preview: 'Preview (no tab)', tab: 'New tab' };
const OPEN_IN_HELP = {
  preview: 'betaU clicks the job’s card on the watched page, reads the full job from the preview Upwork opens (details, client, reviews), saves it and closes the preview. No job tab is opened. A job whose preview does not open is read in a new tab instead.',
  tab: 'Each new job opens in its own tab, is read and saved, then the tab is closed.',
};
const METHOD_NAMES = { page: 'Whole page', soft: 'Search box ( / )' };
const METHOD_HELP = {
  page: 'The watched page is reloaded, as when you press F5.',
  soft: 'betaU writes “/” (next time “\\”) at the end of the page’s search box and presses Enter, so Upwork searches again without reloading the page. Upwork ignores the sign, so the jobs stay the same. On a page with no search box (the Find Work feed), the page is reloaded.',
};
const gapName = (s) => (s <= 4 ? 'At once' : s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

async function saveRule(key, value) {
  await send({ type: 'betaU:settings', settings: { [key]: value } });
  await render();
}

/** One of: segments, the chosen one green. */
function segments(box, choices, chosen, label, key) {
  box.replaceChildren(...choices.map((v) =>
    el('button', { type: 'button', class: v === chosen ? 'on' : '', 'aria-pressed': String(v === chosen), onclick: () => saveRule(key, v) }, label(v))));
}

function drawRules(s) {
  segments($('openin-seg'), OPEN_IN, s.openIn, (v) => OPEN_IN_NAMES[v], 'openIn');
  $('openin-help').textContent = OPEN_IN_HELP[s.openIn];
  const preview = s.openIn === 'preview';
  $('tabs-rule').hidden = preview;
  $('gap-label').textContent = preview ? 'Open the next job every' : 'Open the next job tab every';
  segments($('reload-seg'), RELOAD_CHOICES, s.reloadMinutes, (v) => `${v} min`, 'reloadMinutes');
  segments($('tabs-seg'), TAB_CHOICES, s.maxTabs, (v) => String(v), 'maxTabs');
  segments($('gap-seg'), GAP_CHOICES, s.openGapSeconds, gapName, 'openGapSeconds');
  segments($('method-seg'), METHODS, s.refreshMethod, (v) => METHOD_NAMES[v], 'refreshMethod');
  $('method-help').textContent = METHOD_HELP[s.refreshMethod];
  const gap = $('gap-custom');
  if (document.activeElement !== gap) gap.value = GAP_CHOICES.includes(s.openGapSeconds) ? '' : String(s.openGapSeconds);
  gap.placeholder = 'Other';
  // The rules in one sentence: "Up to 5 job tabs, a new one every 1 min: 5 jobs in about 5 min."
  const tabs = s.maxTabs;
  const span = Math.round((tabs * s.openGapSeconds) / 60);
  $('rules-say').textContent = preview
    ? `One job at a time in its preview${s.openGapSeconds > 4 ? `, the next one ${gapName(s.openGapSeconds)} after the one before` : ''}.`
    : tabs === 1
    ? `One job tab at a time${s.openGapSeconds > 4 ? `, the next one ${gapName(s.openGapSeconds)} after the one before` : ''}.`
    : `Up to ${tabs} job tabs open, a new one ${s.openGapSeconds > 4 ? `every ${gapName(s.openGapSeconds)}` : 'right after another'}${span >= 1 ? `: ${tabs} jobs in about ${span} min` : ''}.`;
  // Another number of minutes: in the box (it shows the one chosen when it is not a segment).
  const custom = $('reload-custom');
  if (document.activeElement !== custom) custom.value = RELOAD_CHOICES.includes(s.reloadMinutes) ? '' : String(s.reloadMinutes);
  custom.placeholder = 'Other';
}

$('gap-custom').addEventListener('change', (e) => {
  const v = Math.round(Number(e.target.value));
  if (Number.isFinite(v) && v >= 4 && v <= 600) void saveRule('openGapSeconds', v);
});
$('reload-custom').addEventListener('change', (e) => {
  const v = Math.round(Number(e.target.value));
  if (Number.isFinite(v) && v >= 2 && v <= 240) void saveRule('reloadMinutes', v);
});

/**
 * The jobs waiting (1.6.8): the watch's not opened yet, and those read and waiting
 * for the quick find before their save. Title (a link to the job), what it waits
 * for, and Remove: not opened or saved, and the watch does not queue it again.
 */
function drawWaiting(rows) {
  const card = $('waiting');
  const list = $('waiting-list');
  $('waiting-title').textContent = `Waiting jobs (${rows.length})`;
  list.replaceChildren(
    ...rows.map((row) => {
      const link = el('a', { href: row.url, target: '_blank', rel: 'noreferrer', class: 'grow waiting-job', title: row.title || row.url }, row.title || row.url);
      const remove = el('button', { class: 'link small' }, 'Remove');
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        remove.textContent = 'Removing…';
        await send({ type: 'betaU:waiting-remove', kind: row.kind, id: row.id });
        await render();
      });
      return el('li', { class: 'row' }, link, el('span', { class: 'muted small waiting-what' }, row.what), remove);
    }),
  );
  card.hidden = rows.length === 0;
}

render();
setInterval(() => {
  if (!$('main').hidden) void render();
}, 3000);

// The dashboard stays open: show the Upwork tab the user moves to, or the page it goes to, right away.
const followTab = () => {
  if (!$('main').hidden) void render();
};
chrome.tabs.onActivated.addListener(followTab);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if ((change.url || change.status === 'complete') && (tab.active || /^https:\/\/www\.upwork\.com\//.test(tab.url || ''))) followTab();
});
