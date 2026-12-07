/*
 * betaU 1.9.0: Upwork's own API, from the watched tab (loaded by background.js).
 *
 * Upwork's pages ask Upwork's API themselves: a search page sends
 * POST https://www.upwork.com/api/graphql/v1?alias=userJobSearch, a job's preview or page sends
 * another alias for the job's details. gql-hook.js notes those requests in the page, content.js
 * passes them here, and a watch whose refresh method is "Upwork API" sends them again from its tab
 * (signed in as the page is, in the page's own world):
 *   - the search, instead of reloading the page: new jobs come with their whole card data;
 *   - the job's details, with the job's id changed, instead of opening its preview or a tab:
 *     the job, the client's numbers and their whole history (reviews) in one answer.
 * When one does not work (not seen yet, signed out, Cloudflare's check, another shape), the page's
 * own way is used, and the request the page then makes is noted again: it heals by itself.
 *
 * session `gql`: { search: { [tabId]: rec }, details: rec | null, seen: { [alias]: kind } },
 *   rec = { alias, url, method, headers, body, at, brokenAt? }. The headers (the page's sign-in)
 *   are kept only in this session's memory. local `gqlSamples`: { [alias]: a short copy of the
 *   answer, without headers }: the shapes Upwork sent, to read betaU's fields from.
 */
importScripts('lib/upwork-api.js');
const U = self.BetaUApi;

const GQL_URL = /^https:\/\/www\.upwork\.com\/api\/graphql\//;
const SAMPLES_MAX = 40;
/** A details request that failed is not used again until the page makes a new one, or this long. */
const DETAILS_RETRY_MS = 30 * 60_000;

let gqlLock = Promise.resolve();
/** One change of the notes at a time: `change(gql)` edits them in place and may return a result. */
function withGql(change) {
  const run = gqlLock.then(async () => {
    const { gql } = await session.get({ gql: null });
    const g = { search: {}, details: null, seen: {}, ...(gql || {}) };
    const result = await change(g);
    await session.set({ gql: g });
    return result;
  });
  gqlLock = run.catch(() => undefined);
  return run;
}

async function gqlNotes() {
  const { gql } = await session.get({ gql: null });
  return { search: {}, details: null, seen: {}, ...(gql || {}) };
}

/** A search request fits the tab: on a search page only Upwork's job search (not "similar jobs" and the like). */
function searchFits(tabUrl, alias) {
  if (/\/search\/jobs|\/jobs\/search/.test(tabUrl || '')) return /search/i.test(alias);
  return true;
}

/** A request the page made (gql-hook.js → content.js): noted when it is a search or a job's details. */
async function onGqlSeen(tab, rec, json) {
  if (!rec || typeof rec.url !== 'string' || !GQL_URL.test(rec.url) || !rec.alias) return;
  const ok = rec.status >= 200 && rec.status < 300 && json && json.data;
  const kind = ok ? U.kindOf(rec.alias, json) : 'other';
  const keep = {
    alias: String(rec.alias),
    url: rec.url,
    method: String(rec.method || 'POST'),
    headers: rec.headers && typeof rec.headers === 'object' ? rec.headers : {},
    body: typeof rec.body === 'string' ? rec.body : null,
    at: Number(rec.at) || Date.now(),
  };
  const first = await withGql((g) => {
    const was = g.seen[keep.alias];
    if (kind !== 'other' || !was) g.seen[keep.alias] = kind;
    if (kind === 'search' && tab?.id && searchFits(tab.url, keep.alias)) g.search[tab.id] = keep;
    if (kind === 'details' && (!g.details || keep.at >= (g.details.at || 0) || g.details.brokenAt)) g.details = keep;
    return was !== kind && kind !== 'other' ? kind : null;
  });
  if (json) await keepSample(keep, kind, rec.status, json);
  if (first) await log('info', `Upwork API: found Upwork’s own ${first === 'search' ? 'job search' : 'job details'} request (alias=${keep.alias}).`);
}

/** A short copy of what Upwork answered (no sign-in, lists cut short), by alias. */
async function keepSample(rec, kind, status, json) {
  const { gqlSamples = {} } = await local.get({ gqlSamples: {} });
  const was = gqlSamples[rec.alias];
  // A search or details answer is kept once an hour at most (they come often).
  if (was && was.kind === kind && Date.now() - was.at < 60 * 60_000) return;
  gqlSamples[rec.alias] = {
    at: Date.now(),
    kind,
    status,
    url: rec.url,
    method: rec.method,
    headerNames: Object.keys(rec.headers || {}),
    body: (rec.body || '').slice(0, 8000),
    answer: U.sample(json),
  };
  const keys = Object.keys(gqlSamples);
  if (keys.length > SAMPLES_MAX) {
    keys.sort((a, b) => gqlSamples[a].at - gqlSamples[b].at);
    for (const key of keys.slice(0, keys.length - SAMPLES_MAX)) delete gqlSamples[key];
  }
  await local.set({ gqlSamples });
}

/** A job-details request that can be used now. */
async function detailsRequest() {
  const { details } = await gqlNotes();
  if (!details) return null;
  if (details.brokenAt && Date.now() - details.brokenAt < DETAILS_RETRY_MS) return null;
  return details;
}

/** The details request failed: not used again until the page makes a new one (a preview read the page's way does). */
async function detailsBroken() {
  await withGql((g) => {
    if (g.details) g.details.brokenAt = Date.now();
  });
}

/**
 * In the Upwork tab's own world: the request sent again, signed in as the page is (its cookies,
 * and the headers it sent: the page's newer ones for the same request, its newer XSRF cookie).
 * { status, json } | { status: 0, error } | { status, cloudflare: true }.
 */
async function replayGql(rec) {
  const store = window[Symbol.for('betaU.gql')];
  const own = store && store.records && store.records[rec.alias];
  const headers = { ...(rec.headers || {}) };
  if (own && own.at > (rec.at || 0)) Object.assign(headers, own.headers || {});
  for (const name of Object.keys(headers)) {
    if (/^(content-length|cookie|host|origin|referer|user-agent|accept-encoding|connection)$/i.test(name)) delete headers[name];
  }
  const xsrf = (document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/) || [])[1];
  if (xsrf) for (const name of Object.keys(headers)) if (/csrf|xsrf/i.test(name)) headers[name] = decodeURIComponent(xsrf);
  try {
    const res = await fetch(rec.url, { method: rec.method || 'POST', headers, body: rec.method === 'GET' ? undefined : rec.body, credentials: 'include' });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, cloudflare: !json && /just a moment|cf-chl|challenge-platform|verify you are human/i.test(text.slice(0, 6000)) };
  } catch (error) {
    return { status: 0, error: String((error && error.message) || error) };
  }
}

/** The request sent again from this tab: { ok: true, json } or { ok: false, why, expired?, cloudflare? }. */
async function sendAgain(tabId, rec) {
  if (!rec || !GQL_URL.test(rec.url || '')) return { ok: false, why: 'not an Upwork API address' };
  let out;
  try {
    [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: replayGql, args: [rec] });
  } catch (error) {
    return { ok: false, why: `the watched tab could not be used (${error.message})` };
  }
  const r = out?.result || {};
  if (r.cloudflare) return { ok: false, why: 'Cloudflare’s check', cloudflare: true };
  if (!r.status) return { ok: false, why: r.error || 'no answer' };
  if (r.status === 401 || r.status === 403) return { ok: false, why: `Upwork answered ${r.status} (the page’s sign-in has expired)`, expired: true };
  if (r.status < 200 || r.status >= 300) return { ok: false, why: `Upwork answered ${r.status}` };
  const errors = U.errorsOf(r.json);
  if (!r.json?.data) return { ok: false, why: errors || 'Upwork’s answer had no data', expired: /auth|token|unauthori|permission|forbidden/i.test(errors) };
  return { ok: true, json: r.json, errors };
}

/** The watched page's own search, sent again: { ok, jobs } or { ok: false, why, missing? }. */
async function apiSearch(tabId) {
  const rec = (await gqlNotes()).search[tabId];
  if (!rec) return { ok: false, missing: true, why: 'the page’s own job search was not seen yet' };
  const r = await sendAgain(tabId, rec);
  if (!r.ok) return r;
  const jobs = U.searchJobsFrom(r.json);
  if (!jobs.length && r.errors) return { ok: false, why: r.errors };
  return { ok: true, jobs };
}

const fallback = (message) => Object.assign(new Error(message), { fallback: true });
const sameTitle = (a, b) => {
  const n = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
  return !a || !b || n(a) === n(b);
};

/**
 * One queued job read by Upwork's API (its details request, with its id), as a job tab would give
 * it: romva's fields, the client's box and history for the quick find, betaU's filter extras.
 * `entry`: { id, uid?, title, data? (its search card) }. Throws with `fallback` when the page's
 * way should read it instead.
 */
async function readJobFromApi(tabId, entry) {
  const rec = await detailsRequest();
  if (!rec) throw fallback('no job-details request seen yet');
  const req = U.swapJobId(rec, { id: entry.id, uid: entry.uid });
  if (!req) {
    await detailsBroken();
    throw fallback('the job-details request has no job id betaU can change');
  }
  const r = await sendAgain(tabId, req);
  if (!r.ok) {
    if (r.expired || !r.cloudflare) await detailsBroken();
    throw fallback(r.why);
  }
  const d = U.detailsFrom(r.json);
  if (!d || !d.job.title) {
    await detailsBroken();
    throw fallback('Upwork’s answer had no job');
  }
  if ((d.job.upworkId && d.job.upworkId !== entry.id) || (!d.job.upworkId && !sameTitle(d.job.title, entry.title))) {
    await detailsBroken();
    throw fallback(`Upwork answered another job (${d.job.title})`);
  }
  const card = entry.data || {};
  const job = P.merge(d.job, card);
  job.upworkId = entry.id;
  job.url = P.jobUrl(entry.id);
  if (d.context.about || d.context.reviews) job.context = { about: d.context.about, reviews: d.context.reviews };
  job.extras = { ...(card.extras || {}), ...d.extras };
  return job;
}

/** For the dashboard: what the API way of a watched page has seen. */
async function apiState(tabId) {
  const g = await gqlNotes();
  return { search: Boolean(g.search[tabId]), details: Boolean(g.details && !(g.details.brokenAt && Date.now() - g.details.brokenAt < DETAILS_RETRY_MS)) };
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'betaU:gql') return false;
  void onGqlSeen(sender.tab, message.rec, message.json).catch(() => undefined);
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void gqlNotes().then((g) => {
    if (g.search[tabId]) void withGql((n) => void delete n.search[tabId]);
  });
});
