/*
 * betaU dashboard (a full tab): sign in with a token; the watched pages (1.8.0: several, each with
 * its own Watch rules), the open Upwork pages to watch, saving the job on your Upwork tab, the
 * waiting jobs, the rules new pages start with, and the activity log. The filters are the sidebar.
 */
'use strict';

const $ = (id) => document.getElementById(id);
/**
 * A message to betaU's worker, never thrown (3.1.5): Chrome stops and starts the worker as it likes.
 * Not there yet ("Receiving end does not exist"): the message was not taken, so it is sent again.
 * Stopped before it answered: only the status is asked again; anything else may have been done already.
 */
async function send(message) {
  for (let tries = 0; ; tries += 1) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (error) {
      const notTaken = /Receiving end does not exist/i.test(error.message);
      if (tries < 2 && (notTaken || message.type === 'betaU:status')) {
        await new Promise((resolve) => setTimeout(resolve, tries ? 1000 : 300));
        continue;
      }
      return { ok: false, error: notTaken ? 'betaU is starting again. Try again in a few seconds.' : 'Chrome restarted betaU before it answered. Look whether it was done, then try again.' };
    }
  }
}
/** A button's message whose answer is not shown: only a failure is said. */
async function act(message) {
  const result = await send(message);
  if (result?.ok === false && result.error) alert(result.error);
  return result;
}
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
// 2.0.0: "Upwork API" is a watch of its own (its panel), not a page's refresh method.
const METHODS = [['page', 'Whole page'], ['soft', 'Search box ( / )']];
const OPEN_IN_HELP = {
  preview: 'betaU clicks the job’s card on the page, reads the full job from the preview Upwork opens (details, client, reviews), saves it and closes the preview. No job tab. A preview that does not open: that job is read in a new tab.',
  tab: 'Each job opens in its own tab, is read and saved, then the tab is closed.',
};
const METHOD_HELP = {
  page: 'The page is reloaded, as when you press F5.',
  soft: 'betaU writes “/” (next time “\\”) at the end of the page’s search box and presses Enter: Upwork searches again without a reload. The Find Work feed has no search box, so it is reloaded.',
};
const gapName = (s) => (s <= 4 ? 'At once' : s < 60 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

/** The rules in a few words: "Preview · refresh 10 min · whole page · next job 1 min", or "Upwork API · check 5 min · next job 30 s". */
function rulesSay(r) {
  if (r.refreshMethod === 'api') return ['Upwork API', `check ${r.reloadMinutes} min`, `next job ${gapName(r.openGapSeconds).toLowerCase()}`].join(' · ');
  return [
    r.openIn === 'preview' ? 'Preview' : `New tab${r.maxTabs > 1 ? ` ×${r.maxTabs}` : ''}`,
    `refresh ${r.reloadMinutes} min`,
    r.refreshMethod === 'soft' ? 'search box' : 'whole page',
    `next job ${gapName(r.openGapSeconds).toLowerCase()}`,
  ].join(' · ');
}

/** The "Open the next job every" row (both kinds of watch). */
function gapRule(r, label, onChange, help = 'A slower refresh and a longer gap are gentler on Upwork.') {
  return el(
    'div',
    { class: 'rule' },
    el('div', { class: 'fp-label' }, label),
    el('div', { class: 'row' }, el('div', { class: 'grow' }, segments(GAP_CHOICES.map((v) => [v, gapName(v)]), r.openGapSeconds, (v) => onChange({ openGapSeconds: v }))), other(r.openGapSeconds, GAP_CHOICES, { min: 4, max: 600, unit: 's', label: 'Next job every, seconds' }, (v) => onChange({ openGapSeconds: v }))),
    el('p', { class: 'fp-help' }, help),
  );
}

/** A "Watch by Upwork API"'s rules (2.0.0): how often it checks, and the gap between two jobs. Nothing about the page: it is not refreshed. */
function apiRulesEditor(r, onChange) {
  return el(
    'div',
    { class: 'rules' },
    el(
      'div',
      { class: 'rule' },
      el('div', { class: 'fp-label' }, 'Check for new jobs every'),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, segments(RELOAD_CHOICES.map((v) => [v, `${v} min`]), r.reloadMinutes, (v) => onChange({ reloadMinutes: v }))), other(r.reloadMinutes, RELOAD_CHOICES, { min: 2, max: 240, unit: 'min', label: 'Check every, minutes' }, (v) => onChange({ reloadMinutes: v }))),
      el('p', { class: 'fp-help' }, 'betaU sends the page’s own search again from its tab; the page is not reloaded.'),
    ),
    gapRule(r, 'Read the next job every', onChange, 'A slower check and a longer gap are gentler on Upwork.'),
  );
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
      el('div', { class: 'fp-label' }, 'Refresh the page every'),
      el('div', { class: 'row' }, el('div', { class: 'grow' }, segments(RELOAD_CHOICES.map((v) => [v, `${v} min`]), r.reloadMinutes, (v) => onChange({ reloadMinutes: v }))), other(r.reloadMinutes, RELOAD_CHOICES, { min: 2, max: 240, unit: 'min', label: 'Refresh every, minutes' }, (v) => onChange({ reloadMinutes: v }))),
    ),
    el('div', { class: 'rule' }, el('div', { class: 'fp-label' }, 'Refresh method'), segments(METHODS, r.refreshMethod, (v) => onChange({ refreshMethod: v })), el('p', { class: 'fp-help' }, METHOD_HELP[r.refreshMethod] || '')),
    preview ? null : el('div', { class: 'rule' }, el('div', { class: 'fp-label' }, 'Job tabs open at once'), segments(TAB_CHOICES.map((v) => [v, String(v)]), r.maxTabs, (v) => onChange({ maxTabs: v }))),
    gapRule(r, preview ? 'Open the next job every' : 'Open the next job tab every', onChange),
  );
}

// ------------------------------------------------------------------ signed in

/** Which cards' rules are open (kept across the redraw every few seconds). */
const openRules = new Set();

/** Status questions in a row with no answer. */
let missed = 0;

async function render() {
  // Typing a number in a rules box: the redraw waits, so the box keeps what is typed.
  if (document.activeElement?.matches?.('#main input[type="number"]')) return;
  const fresh = await send({ type: 'betaU:status' });
  // No answer (3.1.5): the screen stays as it is, not the sign-in form; the next redraw asks again.
  if (!fresh || fresh.ok === false) {
    missed += 1;
    if (missed > 1) {
      $('today').textContent = 'betaU is starting again…';
      $('today').hidden = false;
    }
    return;
  }
  missed = 0;
  status = fresh;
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
  // 2.7.0 (PLAN.md section 3 C): a newer betaU on romva, downloaded from the Upwork Dashboard.
  $('newer').hidden = !status.newerBetaU;
  if (status.newerBetaU) {
    $('newer').textContent = `betaU ${status.newerBetaU} is on romva: Download`;
    $('newer').href = `${status.settings.server}/upwork`;
  }

  drawWatches(status.watches || []);
  await drawPages(status.watches || []);
  await drawHere();
  drawWaiting(status.waiting || []);
  drawLast();
  drawDefaults(status.settings);
  drawActivity();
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
      const isApi = w.mode === 'api';
      const save = async (changes) => {
        const result = await send({ type: 'betaU:watch-rules', tabId: w.tabId, rules: changes });
        if (result?.ok === false) alert(result.error);
        await render();
      };
      const rules = el('details', { class: 'watch-rules' }, el('summary', {}, el('span', { class: 'fp-chev' }, '▾'), el('b', {}, 'Watch rules'), el('span', { class: 'muted small' }, rulesSay(w.rules))), isApi ? apiRulesEditor(w.rules, save) : rulesEditor(w.rules, save));
      rules.open = openRules.has(w.tabId);
      rules.addEventListener('toggle', () => (rules.open ? openRules.add(w.tabId) : openRules.delete(w.tabId)));
      const stop = el('button', { class: 'ghost small danger', onclick: async () => {
        stop.disabled = true;
        await act({ type: 'betaU:watch-stop', tabId: w.tabId });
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
          el('span', { class: `chip${isApi ? ' chip-accent' : ''}`, title: isApi ? 'Watched by Upwork API: the page is not refreshed' : 'Watched as a page: refreshed and read on the page' }, isApi ? 'Upwork API' : 'Page'),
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
        isApi ? healthLine(w) : null,
        rules,
      );
    }),
  );
}

/** 2.9.0: an API watch's checks (by the API / the page's way) and Keep watching's restarts. */
function healthLine(w) {
  const parts = [`Checks by the API: ${w.apiOk}`];
  if (w.apiFallbacks) parts.push(`the page’s way: ${w.apiFallbacks}${w.lastFallback ? ` (last ${time(w.lastFallback.at)}: ${w.lastFallback.why})` : ''}`);
  if (w.keep) parts.push(w.keep.restarts ? `kept going · brought back ${w.keep.restarts} time${w.keep.restarts === 1 ? '' : 's'} (last ${time(w.keep.restartedAt)}: ${w.keep.lastWhy})` : 'kept going (Keep watching)');
  return el('div', { class: 'muted small api-line' }, parts.join(' · '));
}

/** 1.9.0: what the "Upwork API" way has learned from the page, and its last check. */
function apiLine(a) {
  // 2.0.6: betaU's own queries, signed in with the page's own sign-in (noted when the page searches).
  return el(
    'div',
    { class: 'muted small api-line' },
    'Upwork API: ',
    el('span', { class: a.signIn ? 'api-ok' : 'api-no' }, a.signIn ? `✓ the page’s sign-in noted${a.used ? ` (${a.used.replace(/^the page’s own (.*) sign-in$/, '$1')})` : ''}` : '… the page’s sign-in not noted yet (the next check searches once by the search box)'),
    a.checkedAt ? ` · checked ${time(a.checkedAt)}` : '',
  );
}

/**
 * The Upwork search and Find Work tabs open in Chrome that are not watched: Watch next to each in
 * "Pick a page to watch", 2.8.0: "Watch by Upwork API" opens its saved page in a new tab instead.
 */
async function drawPages(watches) {
  const watched = new Set(watches.map((w) => w.tabId));
  const tabs = (await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []))
    .filter((t) => t.id && LIST_PAGE.test(t.url || '') && !JOB_ID.test(t.url || '') && !watched.has(t.id))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  drawPageList($('pages'), tabs, watches, 'page');
  drawApiUrl(watches);
}

/** An Upwork search page's address (Search for jobs), as betaU's worker takes it. */
const API_URL = /^https:\/\/www\.upwork\.com\/(?:nx\/search\/jobs|ab\/jobs\/search|nx\/jobs\/search|search\/jobs)/;

/** 2.8.0: the saved page "Watch by API" opens in a new tab (left alone while the box is being typed in). */
function drawApiUrl(watches) {
  const s = status.settings || {};
  const box = $('api-url');
  if (document.activeElement !== box) box.value = s.apiWatchUrl || '';
  $('api-url-reset').hidden = !s.apiWatchUrlDefault || s.apiWatchUrl === s.apiWatchUrlDefault;
  $('keep-watching').checked = s.keepWatching !== false;
  drawRestoring(status.restoring || []);
  drawSignIn(status.signIn, watches.some((w) => w.mode === 'api'));
  const full = watches.length >= status.maxWatches;
  const btn = $('api-watch-btn');
  if (btn.textContent !== 'Opening…') btn.disabled = full;
  btn.title = full ? `Up to ${status.maxWatches} pages at once` : 'Open this page in a new tab and watch it by Upwork API';
}

/** 2.9.0: the API watches Keep watching is bringing back, each with Forget. */
function drawRestoring(rows) {
  const list = $('restoring');
  list.hidden = !rows.length;
  list.replaceChildren(
    ...rows.map((k) => {
      const forget = el('button', { class: 'ghost small danger', title: 'Do not bring this watch back' }, 'Forget');
      forget.addEventListener('click', async () => {
        forget.disabled = true;
        await act({ type: 'betaU:keep-forget', id: k.id });
        await render();
      });
      const when = k.opening ? 'opening it now…' : k.signedOut ? 'waiting for you to sign in to Upwork' : k.retryAt ? `next try ${inMinutes(k.retryAt)}` : 'soon';
      return el(
        'li',
        { class: 'page' },
        el('span', { class: `dot ${k.signedOut || k.alerted ? 'dot-warn' : 'dot-busy'}` }),
        el('div', { class: 'grow' }, el('div', { class: 'page-name' }, `Bringing back: ${k.label}`), el('div', { class: 'muted small' }, `Stopped: ${k.why}${k.tries ? ` · tried ${k.tries} time${k.tries === 1 ? '' : 's'}` : ''} · ${when}`)),
        forget,
      );
    }),
  );
}

/** 2.9.0: the page's Upwork sign-in betaU uses: its age, and when it is renewed. */
function drawSignIn(si, watching) {
  const line = $('api-signin');
  if (!si || !watching) {
    line.textContent = si?.life ? `A page’s Upwork sign-in lasted about ${Math.round(si.life / 60_000)} min (learned from ${si.samples}).` : '';
    return;
  }
  if (!si.noted) {
    line.textContent = 'Upwork sign-in: not noted yet (the page’s next search notes it).';
    return;
  }
  const age = Math.max(0, Math.round((Date.now() - si.since) / 60_000));
  const ends = si.expiresAt ? (si.expiresAt > Date.now() ? `ends ${inMinutes(si.expiresAt)}, renewed in the page just before` : 'should end about now') : 'how long it lasts is not learned yet (betaU learns it the first time Upwork refuses one)';
  line.textContent = `Upwork sign-in: noted ${age ? `${age} min ago` : 'just now'} · ${ends}${si.by === 'learned' ? ` (one lasts about ${Math.round(si.life / 60_000)} min, learned from ${si.samples})` : si.by === 'token' ? ' (from the token itself)' : ''}.`;
}

/** Saves the box's address; false (and says why) when it is not an Upwork search page. */
async function saveApiUrl() {
  const box = $('api-url');
  const url = box.value.trim();
  const say = $('api-url-say');
  if (!API_URL.test(url)) {
    say.textContent = 'Paste an Upwork search page (https://www.upwork.com/nx/search/jobs?…).';
    say.classList.add('bad');
    return false;
  }
  say.classList.remove('bad');
  if (url !== status.settings?.apiWatchUrl) {
    if ((await act({ type: 'betaU:settings', settings: { apiWatchUrl: url } }))?.ok === false) return false;
    say.textContent = 'Saved.';
    await render();
  }
  return true;
}

function drawPageList(list, tabs, watches, mode) {
  if (!tabs.length) {
    list.replaceChildren(el('li', { class: 'muted small empty-row' }, 'No Upwork search or Find Work page is open in Chrome.'));
    return;
  }
  const full = watches.length >= status.maxWatches;
  const label = mode === 'api' ? 'Watch by API' : 'Watch as a page';
  list.replaceChildren(
    ...tabs.map((t) => {
      const watch = el('button', { class: 'small', disabled: full || undefined, title: full ? `Up to ${status.maxWatches} pages at once` : mode === 'api' ? 'Watch this page by Upwork API (no reload)' : 'Watch this page' }, label);
      watch.addEventListener('click', async () => {
        watch.disabled = true;
        watch.textContent = 'Starting…';
        const result = await send({ type: 'betaU:watch-start', tabId: t.id, mode });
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
        await act({ type: 'betaU:waiting-remove', kind: row.kind, id: row.id });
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
      await act({ type: 'betaU:settings', settings: changes });
      await render();
    }),
  );
  // 2.0.0: a new API watch's rules, kept as apiReloadMinutes / apiOpenGapSeconds.
  const api = { refreshMethod: 'api', reloadMinutes: s.apiReloadMinutes, openGapSeconds: s.apiOpenGapSeconds };
  $('api-defaults-say').textContent = rulesSay(api);
  $('api-defaults-rules').replaceChildren(
    apiRulesEditor(api, async (changes) => {
      const out = {};
      if ('reloadMinutes' in changes) out.apiReloadMinutes = changes.reloadMinutes;
      if ('openGapSeconds' in changes) out.apiOpenGapSeconds = changes.openGapSeconds;
      await act({ type: 'betaU:settings', settings: out });
      await render();
    }),
  );
}

// ------------------------------------------------------------------ Activity: Jobs and Log (1.9.2)

/** Which tab and which filter (kept in this Chrome), and which jobs' steps are open. */
const view = {
  tab: localStorage.getItem('betaU.tab') === 'log' ? 'log' : 'jobs',
  jobs: localStorage.getItem('betaU.jobsShow') || 'all',
  log: localStorage.getItem('betaU.logShow') || 'all',
};
const openJobs = new Set();
let drawnKey = '';

const STATE = {
  found: ['Waiting', 'busy'],
  reading: ['Reading', 'busy'],
  retry: ['Retrying', 'warn'],
  queued: ['Waiting for AI', 'busy'],
  asking: ['Asking AI', 'ai'],
  saved: ['Saved', 'ok'],
  updated: ['Updated', 'ok'],
  skipped: ['Skipped', 'quiet'],
  failed: ['Failed', 'bad'],
  removed: ['Removed', 'quiet'],
};
const READ = { api: 'Upwork API', preview: 'Preview', tab: 'New tab', hand: 'Saved by you' };
const IN_PROGRESS = new Set(['found', 'reading', 'retry', 'queued', 'asking']);
const JOB_SHOWS = [
  ['all', 'All', () => true],
  ['progress', 'In progress', (j) => IN_PROGRESS.has(j.state)],
  ['saved', 'Saved', (j) => j.state === 'saved' || j.state === 'updated'],
  ['skipped', 'Skipped', (j) => j.state === 'skipped' || j.state === 'removed'],
  ['failed', 'Failed', (j) => j.state === 'failed'],
];

/** A log line's kind, for its badge and the filters. */
function logKind(entry) {
  if (entry.kind === 'error') return 'problem';
  if (entry.kind === 'saved' || entry.kind === 'updated') return 'saved';
  if (/^Skipped/i.test(entry.text)) return 'skipped';
  if (/^Upwork API/i.test(entry.text)) return 'api';
  if (entry.kind === 'ai') return 'ai';
  // 2.5.0: proposal emails sent from the browser's mail.
  if (entry.kind === 'mail') return 'mail';
  return 'info';
}
const LOG_BADGE = { problem: 'Problem', saved: 'Saved', skipped: 'Skipped', api: 'API', ai: 'AI', mail: 'Mail', info: 'Info' };
const LOG_SHOWS = [
  ['all', 'All', () => true],
  ['problem', 'Problems', (k) => k === 'problem'],
  ['saved', 'Saved', (k) => k === 'saved'],
  ['skipped', 'Skipped', (k) => k === 'skipped'],
  ['ai', 'AI', (k) => k === 'ai'],
  ['mail', 'Mail', (k) => k === 'mail'],
  ['api', 'Upwork API', (k) => k === 'api'],
];

const dayName = (at) => {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
};

/** The chips over the list: one per filter, with how many each shows. */
function drawChips(shows, chosen, count, onPick) {
  $('activity-chips').replaceChildren(
    ...shows.map(([key, label]) =>
      el('button', { type: 'button', class: `chip-btn${key === chosen ? ' on' : ''}`, 'aria-pressed': String(key === chosen), onclick: () => onPick(key) }, label, el('span', { class: 'chip-n' }, String(count(key)))),
    ),
  );
}

function drawActivity(force = false) {
  const board = status.board || [];
  const log = status.log || [];
  // Redrawn only when something changed: an open job's steps and the scroll stay put.
  const key = JSON.stringify([view, board.length && board[0].at, board.length, log.length && log[0].at, log.length, [...openJobs]]);
  if (!force && key === drawnKey) return;
  drawnKey = key;
  for (const tab of ['jobs', 'log']) {
    $(`tab-${tab}`).classList.toggle('on', view.tab === tab);
    $(`tab-${tab}`).setAttribute('aria-selected', String(view.tab === tab));
    $(tab).hidden = view.tab !== tab;
  }
  const busy = board.filter((j) => IN_PROGRESS.has(j.state)).length;
  $('jobs-count').textContent = busy ? `${busy} in progress` : String(board.length);
  const problems = log.filter((e) => logKind(e) === 'problem' && Date.now() - e.at < 3_600_000).length;
  $('log-count').textContent = problems ? `${problems} problem${problems === 1 ? '' : 's'}` : '';
  $('log-count').classList.toggle('bad', problems > 0);
  $('clear-log').textContent = view.tab === 'jobs' ? 'Clear jobs' : 'Clear log';
  if (view.tab === 'jobs') drawJobs(board);
  else drawLog(log);
}

function pick(tabKey, value) {
  view[tabKey] = value;
  localStorage.setItem(tabKey === 'jobs' ? 'betaU.jobsShow' : 'betaU.logShow', value);
  drawActivity(true);
}

/** One row per job: its status, how it was read and asked about, why; its steps when opened. */
function drawJobs(board) {
  const shows = Object.fromEntries(JOB_SHOWS.map(([k, , f]) => [k, f]));
  drawChips(JOB_SHOWS, view.jobs, (k) => board.filter(shows[k]).length, (k) => pick('jobs', k));
  const rows = board.filter(shows[view.jobs] || shows.all).slice(0, 150);
  const list = $('jobs');
  if (!rows.length) {
    list.replaceChildren(el('li', { class: 'empty-row muted' }, board.length ? 'No job here.' : 'No job yet. A watched page’s jobs show here, each with its status.'));
    return;
  }
  list.replaceChildren(
    ...rows.map((j) => {
      const [label, tone] = STATE[j.state] || [j.state || '…', 'quiet'];
      const how = [READ[j.read], j.ai, j.where].filter(Boolean);
      const row = el(
        'details',
        { class: `job job-${tone}` },
        el(
          'summary',
          {},
          el('span', { class: `pill pill-${tone}` }, label),
          el(
            'div',
            { class: 'job-main' },
            el('div', { class: 'job-top' }, el('a', { href: j.url || '#', target: '_blank', rel: 'noreferrer', class: 'job-title', title: j.title || j.id, onclick: (e) => e.stopPropagation() }, j.title || j.id), el('span', { class: 'time' }, time(j.at))),
            how.length ? el('div', { class: 'job-how' }, how.flatMap((h, i) => [i ? el('span', { class: 'sep' }, '·') : null, el('span', {}, h)])) : null,
            j.note ? el('div', { class: 'job-note' }, j.note) : null,
          ),
        ),
        el(
          'ol',
          { class: 'steps' },
          (j.steps || []).map((s) => el('li', {}, el('span', { class: 'time' }, time(s.at)), el('span', { class: `step-state pill-${(STATE[s.state] || [])[1] || 'quiet'}` }, (STATE[s.state] || [s.state])[0]), el('span', {}, s.note || ''))),
        ),
      );
      row.open = openJobs.has(j.id);
      row.addEventListener('toggle', () => {
        if (row.open) openJobs.add(j.id);
        else openJobs.delete(j.id);
      });
      return row;
    }),
  );
}

/** The log: by day, newest first; a badge for what each line is; the same line in a row shown once with ×N. */
function drawLog(log) {
  const kinds = log.map(logKind);
  const shows = Object.fromEntries(LOG_SHOWS.map(([k, , f]) => [k, f]));
  drawChips(LOG_SHOWS, view.log, (k) => kinds.filter(shows[k]).length, (k) => pick('log', k));
  const want = shows[view.log] || shows.all;
  const items = [];
  let lastDay = '';
  let last = null;
  log.forEach((entry, i) => {
    const kind = kinds[i];
    if (!want(kind)) return;
    if (last && last.entry.text === entry.text) {
      last.times += 1;
      return;
    }
    const day = dayName(entry.at);
    if (day !== lastDay) {
      items.push({ day });
      lastDay = day;
    }
    last = { entry, kind, times: 1 };
    items.push(last);
  });
  const list = $('log');
  if (!items.length) {
    list.replaceChildren(el('li', { class: 'empty-row muted' }, log.length ? 'Nothing of this kind.' : 'Nothing yet.'));
    return;
  }
  list.replaceChildren(
    ...items.map((item) => {
      if (item.day) return el('li', { class: 'log-day' }, item.day);
      const { entry, kind, times } = item;
      // "Search (all jobs) · 5 Upwork filters: 1 new job." → the part before the colon stands out.
      const at = entry.text.indexOf(': ');
      const head = at > 0 && at < 80 ? entry.text.slice(0, at) : '';
      const rest = head ? entry.text.slice(at + 2) : entry.text;
      const text = el('span', { class: 'log-text' }, head ? el('b', {}, `${head}: `) : null, rest);
      const body = entry.url ? el('a', { href: entry.url, target: '_blank', rel: 'noreferrer', class: 'log-body', title: entry.text }, text) : el('span', { class: 'log-body', title: entry.text }, text);
      return el(
        'li',
        { class: `log-row log-${kind}` },
        el('span', { class: 'time' }, time(entry.at)),
        el('span', { class: `badge badge-${kind}` }, LOG_BADGE[kind]),
        body,
        times > 1 ? el('span', { class: 'times', title: `${times} times in a row` }, `×${times}`) : null,
      );
    }),
  );
}

for (const tab of ['jobs', 'log']) {
  $(`tab-${tab}`).addEventListener('click', () => {
    view.tab = tab;
    localStorage.setItem('betaU.tab', tab);
    drawActivity(true);
  });
}

let panelMounted = false;
async function mountPanel() {
  if (panelMounted) return;
  panelMounted = true;
  await globalThis.BetaUFilterPanel.mount($('filter-panel'), { changed: () => undefined });
}

// ------------------------------------------------------------------ "Test Upwork API" (2.0.2)

const DETAIL_NAMES = { ...FIELD_NAMES, interviewing: 'interviewing', invitesSent: 'invites' };

/** The last live test, in a few lines: what Upwork answered, with which sign-in, and which details came. */
function drawApiTest(r) {
  const box = $('api-test');
  if (!r) {
    box.hidden = true;
    return;
  }
  const tries = (list) => (list || []).map((t) => `${t.label}: ${t.status || 'no answer'}${t.errors ? ` (${t.errors})` : ''}`).join(' · ');
  const line = (ok, head, text, more) =>
    el('div', { class: `api-test-line ${ok ? 'ok' : 'bad'}` }, el('b', {}, `${ok ? '✓' : '✗'} ${head}`), ' ', text, more ? el('div', { class: 'muted small' }, more) : null);
  const s = r.search || {};
  const rows = [
    el('div', { class: 'muted small' }, `Tested ${time(r.at)} on ${pageLabel(r.page)}`),
    line(s.ok, 'Search:', s.ok ? `${s.jobs} jobs (of ${s.total ?? '?'} Upwork has), signed in by ${s.used}.` : s.cloudflare ? 'Cloudflare’s check is on that tab: pass it, then test again.' : s.error || 'Upwork gave no jobs.', s.ok ? null : tries(s.tries) || 'No sign-in found in that tab: reload it once, then test again.'),
  ];
  // 2.0.4: the page's own sign-in is noted when the page searches (and opens a preview) after betaU started.
  const seen = r.pageSignIns || [];
  if (!s.ok && !seen.includes('userJobSearch')) {
    rows.push(el('div', { class: 'muted small' }, 'betaU has not seen that page send its own search yet (it notes the page’s own sign-in then): reload the Upwork search page, open one job’s preview there and close it, then test again.'));
  }
  if (r.guessed?.length) rows.push(el('div', { class: 'muted small' }, `Upwork filters sent by their facet names (to check): ${r.guessed.join(', ')}.`));
  if (r.ignored?.length) rows.push(el('div', { class: 'muted small' }, `Not sent (betaU’s filters still check them): ${r.ignored.join(', ')}.`));
  const d = r.details;
  if (d && r.fromCards) rows.push(el('div', { class: 'muted small' }, 'The search gave no job, so the newest job on that page’s own cards was read in full.'));
  if (d) {
    rows.push(
      line(
        d.ok && d.sameJob,
        'Job in full:',
        d.ok ? `“${d.title}”: ${d.found} of ${d.total} details${d.clientName ? `, client ${d.clientName}` : ''}${d.category ? `, ${d.category}` : ''}; signed in by ${d.used}.` : 'not read.',
        d.ok
          ? [
              `Not read: ${d.missing.map((m) => DETAIL_NAMES[m] || m).join(', ') || 'nothing'}.`,
              // 2.0.9: empty in Upwork's own answer for this job (no rate set, no reviews yet, the other pay type…).
              d.noneAtUpwork?.length ? ` Upwork has none for this job: ${d.noneAtUpwork.map((m) => DETAIL_NAMES[m] || m).join(', ')}.` : '',
              ` Your filters: ${d.filter}.`,
            ].join('')
          : d.error || tries(d.tries),
      ),
    );
    // 2.0.9: interviewing and invites come in the job in full; the Connects price by its own query.
    if (d.ok) rows.push(el('div', { class: 'muted small' }, `Activity (in the job in full): interviewing ${d.interviewing ?? 'none counted'}, invites ${d.invitesSent ?? 'none counted'}.`));
    const c = r.connects;
    if (c) rows.push(line(c.ok, 'Connects:', c.ok ? `${c.price} to send a proposal; signed in by ${c.used}.` : 'not read.', c.ok ? null : c.error || tries(c.tries)));
  } else if (s.ok) rows.push(el('div', { class: 'muted small' }, 'No job in the search answer to read in full.'));
  box.replaceChildren(...rows);
  box.hidden = false;
}

chrome.storage.local.get({ apiTest: null }).then(({ apiTest }) => drawApiTest(apiTest));

$('api-test-btn').addEventListener('click', async () => {
  const tabs = (await chrome.tabs.query({ url: 'https://www.upwork.com/*' }).catch(() => []))
    .filter((t) => t.id && LIST_PAGE.test(t.url || ''))
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  if (!tabs.length) return alert('Open an Upwork search page first (set Upwork’s filters there), then test.');
  const btn = $('api-test-btn');
  btn.disabled = true;
  btn.textContent = 'Testing…';
  try {
    const out = await send({ type: 'betaU:api-test', tabId: tabs[0].id });
    if (out?.ok === false) alert(out.error);
    else drawApiTest(out.result);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test Upwork API';
  }
});

$('api-url').addEventListener('change', () => void saveApiUrl());
$('keep-watching').addEventListener('change', async (e) => {
  await act({ type: 'betaU:settings', settings: { keepWatching: e.target.checked } });
  await render();
});
$('api-url-reset').addEventListener('click', async () => {
  await act({ type: 'betaU:settings', settings: { apiWatchUrl: null } });
  $('api-url-say').textContent = '';
  await render();
});
$('api-watch-btn').addEventListener('click', async () => {
  if (!(await saveApiUrl())) return;
  const btn = $('api-watch-btn');
  btn.disabled = true;
  btn.textContent = 'Opening…';
  try {
    const result = await send({ type: 'betaU:watch-api-url', url: $('api-url').value.trim() });
    if (result?.ok === false) alert(result.error);
  } finally {
    btn.textContent = 'Watch by API';
    await render();
  }
});

$('open-search').addEventListener('click', async () => {
  const result = await send({ type: 'betaU:open-search' });
  if (result?.ok === false) alert(result.error);
});
$('stop-all').addEventListener('click', async () => {
  if (!confirm('Stop watching every page?')) return;
  await act({ type: 'betaU:watch-stop' });
  await render();
});
$('signout').addEventListener('click', async () => {
  await act({ type: 'betaU:sign-out' });
  await render();
});
$('clear-log').addEventListener('click', async () => {
  if (view.tab === 'jobs') {
    if (!confirm('Clear the Jobs list? The jobs stay seen and saved; only this list is emptied.')) return;
    await act({ type: 'betaU:clear-board' });
  } else {
    await act({ type: 'betaU:clear-log' });
  }
  await render();
  drawActivity(true);
});
$('forget-seen').addEventListener('click', async () => {
  if (!confirm('Forget the jobs this Chrome has seen? Jobs you deleted on romva may be saved again.')) return;
  const result = await act({ type: 'betaU:forget-seen' });
  if (result?.ok === false) return;
  alert(`Done. ${result?.known ?? 0} jobs already on romva will still be skipped.`);
});

render();
setInterval(() => {
  if (!status || !$('main').hidden) void render();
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
