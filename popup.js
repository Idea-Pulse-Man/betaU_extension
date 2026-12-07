/*
 * betaU dashboard (a full tab): sign in with a token; the watched pages (1.8.0: several, each with
 * its own Watch rules), the open Upwork pages to watch, saving the job on your Upwork tab, the
 * waiting jobs, the rules new pages start with, and the activity log. The filters are the sidebar.
 */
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
const LIST_PAGE = /^https:\/\/www\.upwork\.com\/(?:nx\/find-work|nx\/search\/jobs|ab\/jobs\/search|nx\/jobs\/search|search\/jobs)/;
const JOB_ID = /~0[0-9a-z]{8,40}/i;

let status = null;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const time = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const inMinutes = (at) => {
  const m = Math.round((at - Date.now()) / 60_000);
  return m <= 0 ? 'any moment' : m === 1 ? 'in 1 min' : `in ${m} min`;
};

/** A page's name from its address (as watch.js names it). */
function pageLabel(url) {
  try {
    const u = new URL(url);
    if (/find-work/.test(u.pathname)) {
      const feed = u.pathname.split('/').filter(Boolean).pop();
      return feed && feed !== 'find-work' ? `Find Work (${feed.replace(/-/g, ' ')})` : 'Find Work';
    }
    const q = (u.searchParams.get('q') || '').replace(/\s*[\\/]+$/, '').trim();
    const others = [...u.searchParams.keys()].filter((k) => !['q', 'sort', 'per_page', 'page', 'nbs'].includes(k)).length;
    return `${q ? `Search “${q.slice(0, 60)}”` : 'Search (all jobs)'}${others ? ` · ${others} Upwork filter${others === 1 ? '' : 's'}` : ''}`;
  } catch {
    return 'Upwork page';
  }
}

async function goToTab(tabId) {
  const t = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (t) await chrome.windows.update(t.windowId, { focused: true }).catch(() => undefined);
}

// ------------------------------------------------------------------ signed out

async function showSignIn(message) {
  $('main').hidden = true;
  for (const id of ['account', 'signout', 'today']) $(id).hidden = true;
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
    const result = await send({ type: 'betaU:sign-in', token: $('token').value.trim(), server: $('server').value.trim() || undefined });
    if (result?.ok === false) throw new Error(result.error);
    $('token').value = '';
    await render();
  } catch (error) {
    showSignIn(error.message);
  } finally {
    $('signin-btn').disabled = false;
  }
});

// ------------------------------------------------------------------ Watch rules (one editor, for a page or for new pages)

const RELOAD_CHOICES = [2, 5, 10, 15, 30, 60];
const TAB_CHOICES = [1, 2, 3, 4, 5];
/** Seconds between two jobs; 4 is the shortest ("At once"). */
const GAP_CHOICES = [4, 10, 30, 60, 120, 300];
const OPEN_IN = [['preview', 'Preview (no tab)'], ['tab', 'New tab']];
const METHODS = [['page', 'Whole page'], ['soft', 'Search box ( / )'], ['api', 'Upwork API']];
const OPEN_IN_HELP = {
  preview: 'betaU clicks the job’s card on the page, reads the full job from the preview Upwork opens (details, client, reviews), saves it and closes the preview. No job tab. A preview that does not open: that job is read in a new tab.',
  tab: 'Each job opens in its own tab, is read and saved, then the tab is closed.',
};
const METHOD_HELP = {
  page: 'The page is reloaded, as when you press F5.',
  soft: 'betaU writes “/” (next time “\\”) at the end of the page’s search box and presses Enter: Upwork searches again without a reload. The Find Work feed has no search box, so it is reloaded.',
  api: 'No reload: betaU sends the page’s own Upwork search again from its tab (https://www.upwork.com/api/graphql/v1?alias=userJobSearch, signed in as the page is) and reads each new job by Upwork’s own job-details request: no preview, no job tab, the client’s whole history in one answer. betaU learns both requests from the page: the first check searches once by the search box, and the first job is read in its preview. When the API does not work (signed out, Cloudflare’s check), that check or that job goes the page’s way.',
};
const gapName = (s) => (s <= 4 ? 'At once' : s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

/** The rules in a few words: "Preview · refresh 10 min · whole page · next job 1 min". */
function rulesSay(r) {
  return [
    r.openIn === 'preview' ? 'Preview' : `New tab${r.maxTabs > 1 ? ` ×${r.maxTabs}` : ''}`,
    `${r.refreshMethod === 'api' ? 'check' : 'refresh'} ${r.reloadMinutes} min`,
    r.refreshMethod === 'api' ? 'Upwork API' : r.refreshMethod === 'soft' ? 'search box' : 'whole page',
    `next job ${gapName(r.openGapSeconds).toLowerCase()}`,
  ].join(' · ');
}

function segments(choices, chosen, onPick) {
  return el(
    'div',
    { class: 'fp-seg', role: 'group' },
    choices.map(([value, label]) =>
      el('button', { type: 'button', class: value === chosen ? 'on' : '', 'aria-pressed': String(value === chosen), onclick: () => onPick(value) }, label),
    ),
  );
}

/** "Other": a number of minutes or seconds that is not a segment. */
function other(value, choices, { min, max, unit, label }, onPick) {
  const input = el('input', { type: 'number', min, max, step: 1, placeholder: 'Other', 'aria-label': label });
  input.value = choices.includes(value) ? '' : String(value);
  input.addEventListener('change', () => {
    const v = Math.round(Number(input.value));
    if (Number.isFinite(v) && v >= min && v <= max) onPick(v);
  });
  return el('label', { class: 'rule-custom', title: `Any number, ${min} to ${max}` }, input, unit);
}

/** The Watch rules editor: `onChange({ key: value })` saves one change. */
function rulesEditor(r, onChange) {
  const preview = r.openIn === 'preview';
  return el(
    'div',
    { class: 'rules' },
    el('div', { class: 'rule' }, el('div', { class: 'fp-label' }, 'Read each new job in'), segments(OPEN_IN, r.openIn, (v) => onChange({ openIn: v })), el('p', { class: 'fp-help' }, OPEN_IN_HELP[r.openIn])),
    el(
      'div',
      { class: 'rule' },
      el('div', { class: 'fp-label' }, r.refreshMethod === 'api' ? 'Check for new jobs every' : 'Refresh the page every'),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, segments(RELOAD_CHOICES.map((v) => [v, `${v} min`]), r.reloadMinutes, (v) => onChange({ reloadMinutes: v }))), other(r.reloadMinutes, RELOAD_CHOICES, { min: 2, max: 240, unit: 'min', label: 'Refresh every, minutes' }, (v) => onChange({ reloadMinutes: v }))),
    ),
    el('div', { class: 'rule' }, el('div', { class: 'fp-label' }, 'Refresh method'), segments(METHODS, r.refreshMethod, (v) => onChange({ refreshMethod: v })), el('p', { class: 'fp-help' }, METHOD_HELP[r.refreshMethod])),
    preview ? null : el('div', { class: 'rule' }, el('div', { class: 'fp-label' }, 'Job tabs open at once'), segments(TAB_CHOICES.map((v) => [v, String(v)]), r.maxTabs, (v) => onChange({ maxTabs: v }))),
    el(
      'div',
      { class: 'rule' },
      el('div', { class: 'fp-label' }, preview ? 'Open the next job every' : 'Open the next job tab every'),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, segments(GAP_CHOICES.map((v) => [v, gapName(v)]), r.openGapSeconds, (v) => onChange({ openGapSeconds: v }))), other(r.openGapSeconds, GAP_CHOICES, { min: 4, max: 600, unit: 's', label: 'Next job every, seconds' }, (v) => onChange({ openGapSeconds: v }))),
      el('p', { class: 'fp-help' }, 'A slower refresh and a longer gap are gentler on Upwork.'),
    ),
  );
}

// ------------------------------------------------------------------ signed in

/** Which cards' rules are open (kept across the redraw every few seconds). */
const openRules = new Set();

async function render() {
  // Typing a number in a rules box: the redraw waits, so the box keeps what is typed.
  if (document.activeElement?.matches?.('#main input[type="number"]')) return;
  status = await send({ type: 'betaU:status' });
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
  if (!status?.user) return showSignIn(status?.authError);

  $('signin').hidden = true;
  $('main').hidden = false;
  for (const id of ['account', 'signout', 'today']) $(id).hidden = false;
  void mountPanel();
  $('today').textContent = `${status.today} saved today`;
  $('who').textContent = status.user.email;
  const { label, expiresAt } = status.token;
  const daysLeft = Math.ceil((new Date(expiresAt) - Date.now()) / 86_400_000);
  $('level').textContent = `Token${label ? ` “${label}”` : ''} until ${new Date(expiresAt).toLocaleDateString()}`;
  $('level').classList.toggle('error', daysLeft <= 7);
  $('open-romva').href = `${status.settings.server}/upwork/jobs`;

  drawWatches(status.watches || []);
  await drawPages(status.watches || []);
  await drawHere();
  drawWaiting(status.waiting || []);
  drawLast();
  drawDefaults(status.settings);
  drawLog();
}

function drawWatches(watches) {
  $('watch-count').textContent = `${watches.length} of ${status.maxWatches}`;
  $('stop-all').hidden = watches.length < 2;
  const box = $('watches');
  if (!watches.length) {
    box.replaceChildren(
      el('div', { class: 'empty' }, el('b', {}, 'No page is watched.'), el('p', { class: 'muted small' }, 'Pick one below, or press the romva button on an Upwork search page (Alt+W).')),
    );
    return;
  }
  box.replaceChildren(
    ...watches.map((w) => {
      const state = w.cloudflare ? ['warn', 'Waiting for Cloudflare’s check on that page'] : w.previewing ? ['busy', `Reading: ${w.previewing}`] : w.queued || w.opened ? ['busy', `${w.queued} job${w.queued === 1 ? '' : 's'} to read`] : ['ok', `Up to date · next ${w.api ? 'check' : 'refresh'} ${w.nextRefreshAt ? inMinutes(w.nextRefreshAt) : 'soon'}`];
      const rules = el('details', { class: 'watch-rules' }, el('summary', {}, el('span', { class: 'fp-chev' }, '▾'), el('b', {}, 'Watch rules'), el('span', { class: 'muted small' }, rulesSay(w.rules))), rulesEditor(w.rules, async (changes) => {
        const result = await send({ type: 'betaU:watch-rules', tabId: w.tabId, rules: changes });
        if (result?.ok === false) alert(result.error);
        await render();
      }));
      rules.open = openRules.has(w.tabId);
      rules.addEventListener('toggle', () => (rules.open ? openRules.add(w.tabId) : openRules.delete(w.tabId)));
      const stop = el('button', { class: 'ghost small danger', onclick: async () => {
        stop.disabled = true;
        await send({ type: 'betaU:watch-stop', tabId: w.tabId });
        await render();
      } }, 'Stop');
      return el(
        'article',
        { class: `watch watch-${state[0]}` },
        el(
          'div',
          { class: 'watch-head' },
          el('span', { class: 'dot', title: state[1] }),
          el('div', { class: 'grow' }, el('a', { href: w.url, class: 'watch-name', title: 'Go to this tab', onclick: (e) => { e.preventDefault(); void goToTab(w.tabId); } }, w.label), el('div', { class: 'muted small ellipsis', title: w.url }, w.url.replace('https://www.upwork.com', ''))),
          el('button', { class: 'ghost small', onclick: () => goToTab(w.tabId) }, 'Go to tab'),
          stop,
        ),
        el('div', { class: `watch-state ${state[0]}` }, state[1]),
        el(
          'div',
          { class: 'stats' },
          [['saved', w.saved], ['waiting', w.queued], ['reading', w.opened], ['no match', w.unmatched ?? 0], ['failed', w.failed]].map(([name, n]) => el('div', { class: n && name === 'failed' ? 'bad' : '' }, el('b', {}, n), name)),
        ),
        el('div', { class: 'muted small' }, `Watching since ${time(w.startedAt)}`),
        w.api ? apiLine(w.api) : null,
        rules,
      );
    }),
  );
}

/** 1.9.0: what the "Upwork API" way has learned from the page, and its last check. */
function apiLine(a) {
  const part = (ok, yes, no) => el('span', { class: ok ? 'api-ok' : 'api-no' }, ok ? `✓ ${yes}` : `… ${no}`);
  return el(
    'div',
    { class: 'muted small api-line' },
    'Upwork API: ',
    part(a.search, 'job search', 'job search not seen yet (the next check searches once by the search box)'),
    ' · ',
    part(a.details, 'job details', 'job details not seen yet (the next new job is read in its preview)'),
    a.history ? ' · ✓ client history' : '',
    a.checkedAt ? ` · checked ${time(a.checkedAt)}` : '',
  );
}

/** The Upwork search and Find Work tabs open in Chrome that are not watched: Watch next to each. */
async function drawPages(watches) {
  const watched = new Set(watches.map((w) => w.tabId));
  const tabs = (await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []))
    .filter((t) => t.id && LIST_PAGE.test(t.url || '') && !JOB_ID.test(t.url || '') && !watched.has(t.id))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const list = $('pages');
  if (!tabs.length) {
    list.replaceChildren(el('li', { class: 'muted small empty-row' }, 'No Upwork search or Find Work page is open in Chrome.'));
    return;
  }
  const full = watches.length >= status.maxWatches;
  list.replaceChildren(
    ...tabs.map((t) => {
      const watch = el('button', { class: 'small', disabled: full || undefined, title: full ? `Up to ${status.maxWatches} pages at once` : 'Watch this page' }, 'Watch');
      watch.addEventListener('click', async () => {
        watch.disabled = true;
        watch.textContent = 'Starting…';
        const result = await send({ type: 'betaU:watch-start', tabId: t.id });
        if (result?.ok === false) alert(result.error);
        await render();
      });
      return el(
        'li',
        { class: 'page' },
        el('div', { class: 'grow' }, el('a', { href: t.url, class: 'page-name', onclick: (e) => { e.preventDefault(); void goToTab(t.id); } }, pageLabel(t.url)), el('div', { class: 'muted small ellipsis', title: t.url }, t.url.replace('https://www.upwork.com', ''))),
        watch,
      );
    }),
  );
}

/** The Upwork job on your last-used tab: save it by hand. */
async function drawHere() {
  const here = $('here');
  const tabs = await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []);
  const tab = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  here.replaceChildren();
  if (tab?.id && JOB_ID.test(tab.url || '') && !(status.watches || []).some((w) => w.tabId === tab.id)) {
    const save = el('button', { class: 'full' }, 'Save this job to romva');
    save.addEventListener('click', async () => {
      save.disabled = true;
      save.textContent = 'Saving…';
      const result = await send({ type: 'betaU:save', tabId: tab.id });
      save.textContent = result?.ok ? (result.waiting ? 'Asking the AI, then saving' : result.created ? 'Saved' : 'Updated') : 'Save this job to romva';
      if (result?.ok === false) alert(result.error);
      save.disabled = false;
      await render();
    });
    here.append(el('div', { class: 'panel-head' }, el('h2', {}, 'Your Upwork tab'), el('button', { class: 'ghost small', onclick: () => goToTab(tab.id) }, 'Go to tab')), el('p', { class: 'ellipsis' }, tab.title || tab.url), save);
  }
  here.hidden = !here.childNodes.length;
}

/**
 * The jobs waiting (1.6.8): each page's not read yet, and those read and waiting for the quick
 * find before their save. Title (a link to the job), what it waits for, and Remove: not opened or
 * saved, and no page queues it again.
 */
function drawWaiting(rows) {
  $('waiting-title').textContent = `Waiting jobs (${rows.length})`;
  $('waiting-list').replaceChildren(
    ...rows.map((row) => {
      const remove = el('button', { class: 'link small' }, 'Remove');
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        remove.textContent = 'Removing…';
        await send({ type: 'betaU:waiting-remove', kind: row.kind, id: row.id });
        await render();
      });
      return el(
        'li',
        { class: 'row' },
        el('div', { class: 'grow' }, el('a', { href: row.url, target: '_blank', rel: 'noreferrer', class: 'waiting-job', title: row.title || row.url }, row.title || row.url), row.where ? el('div', { class: 'muted small ellipsis' }, row.where) : null),
        el('span', { class: 'chip' }, row.what),
        remove,
      );
    }),
  );
  $('waiting').hidden = rows.length === 0;
}

function drawLast() {
  const last = $('last');
  last.replaceChildren();
  const j = status.lastJob;
  if (j) {
    last.append(
      el('div', { class: 'panel-head' }, el('h2', {}, 'Last job'), el('span', { class: 'muted small' }, time(j.at))),
      el('p', {}, j.title),
      el('div', { class: 'meter', title: `${j.found} of ${j.total} details found` }, el('span', { style: `width:${Math.round((j.found / Math.max(1, j.total)) * 100)}%` })),
      el('p', { class: 'muted small' }, `${j.found} of ${j.total} details found`),
    );
    if (j.missing?.length) last.append(el('details', {}, el('summary', { class: 'small' }, 'Not found on the page'), el('p', { class: 'small' }, j.missing.map((m) => FIELD_NAMES[m] || m).join(', '))));
  }
  last.hidden = !j;
}

function drawDefaults(s) {
  $('defaults-say').textContent = rulesSay(s);
  $('defaults-rules').replaceChildren(
    rulesEditor(s, async (changes) => {
      await send({ type: 'betaU:settings', settings: changes });
      await render();
    }),
  );
}

const LOG_KIND = { saved: 'saved', updated: 'saved', error: 'error', ai: 'ai', info: 'info' };
function drawLog() {
  const list = $('log');
  list.replaceChildren(
    ...status.log.map((entry) => {
      const body = entry.url ? el('a', { href: entry.url, target: '_blank', rel: 'noreferrer' }, entry.text) : el('span', {}, entry.text);
      return el('li', { class: `log-${LOG_KIND[entry.kind] || 'info'}` }, el('span', { class: 'time' }, time(entry.at)), body);
    }),
  );
  if (!status.log.length) list.append(el('li', { class: 'muted' }, 'Nothing yet.'));
}

let panelMounted = false;
async function mountPanel() {
  if (panelMounted) return;
  panelMounted = true;
  await globalThis.BetaUFilterPanel.mount($('filter-panel'), { changed: () => undefined });
}

$('open-search').addEventListener('click', async () => {
  const result = await send({ type: 'betaU:open-search' });
  if (result?.ok === false) alert(result.error);
});
$('stop-all').addEventListener('click', async () => {
  if (!confirm('Stop watching every page?')) return;
  await send({ type: 'betaU:watch-stop' });
  await render();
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

render();
setInterval(() => {
  if (!$('main').hidden) void render();
}, 3000);

// The dashboard stays open: the Upwork pages and tabs follow Chrome's right away.
const followTabs = () => {
  if (!$('main').hidden) void render();
};
chrome.tabs.onActivated.addListener(followTabs);
chrome.tabs.onRemoved.addListener(followTabs);
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if ((change.url || change.status === 'complete') && /^https:\/\/www\.upwork\.com\//.test(tab.url || '')) followTabs();
});
