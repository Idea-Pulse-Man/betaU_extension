/*
 * betaU 1.9.0: Upwork's own API, from the watched tab (loaded by background.js).
 *
 * Upwork's pages ask Upwork's API themselves: a search page sends
 * POST https://www.upwork.com/api/graphql/v1?alias=userJobSearch, a job's preview or page sends
 * another alias for the job's details (and may ask the client's history apart). gql-hook.js notes
 * those requests in the page, content.js passes them here, and a watch whose refresh method is
 * "Upwork API" sends them again from its tab (signed in as the page is, in the page's own world):
 *   - the search, instead of reloading the page, from its first page with 50 jobs: new jobs come
 *     with their whole card data;
 *   - the job's details, with the job's id changed, instead of opening its preview or a tab: the
 *     job and the client's numbers; the client's history (reviews, for their name) from the same
 *     answer, or from the page's own history request made for this job's client.
 * When one does not work (not seen yet, signed out, Cloudflare's check, another shape), the page's
 * own way is used, and the request the page then makes is noted again: it heals by itself.
 *
 * session `gql`: { search: { [tabId]: rec }, detailsBy: { [alias]: rec & { score, brokenAt? } },
 *   history: rec & { used: { path: id } } | null, refs: [{ at, refs }], seen: { [alias]: kind } },
 *   rec = { alias, url, method, headers, body, at }. The headers (the page's sign-in) are kept
 *   only in this session's memory. local `gqlSamples`: a short copy of each search, details and
 *   history answer (no headers), and the names of the other requests: Upwork's shapes, to read
 *   betaU's fields from.
 */
importScripts('lib/upwork-api.js', 'lib/upwork-queries.js');
const U = self.BetaUApi;
const Q = self.BetaUQueries;

const GQL_URL = /^https:\/\/www\.upwork\.com\/api\/graphql\//;
const SAMPLES_MAX = 40;
/** A details request that failed is not used again until the page makes a new one, or this long. */
const DETAILS_RETRY_MS = 30 * 60_000;
/** How many recent jobs' ids are kept to learn a history request by. */
const REFS_MAX = 12;

let gqlLock = Promise.resolve();
/** One change of the notes at a time: `change(gql)` edits them in place and may return a result. */
function withGql(change) {
  const run = gqlLock.then(async () => {
    const g = await gqlNotes();
    const result = await change(g);
    await session.set({ gql: g });
    return result;
  });
  gqlLock = run.catch(() => undefined);
  return run;
}

async function gqlNotes() {
  const { gql } = await session.get({ gql: null });
  return { search: {}, detailsBy: {}, history: null, refs: [], seen: {}, ...(gql || {}) };
}

const LIST_ALIAS = /search|feed/i;

/**
 * A list request fits the tab: on a search page only Upwork's job search; elsewhere (Find Work) a
 * feed, and any other list only when the tab has no feed request yet.
 */
function searchFits(tabUrl, alias, was) {
  if (/\/search\/jobs|\/jobs\/search/.test(tabUrl || '')) return /search/i.test(alias);
  if (LIST_ALIAS.test(alias)) return true;
  return !was || was.alias === alias || !LIST_ALIAS.test(was.alias);
}

/** Which of the recent jobs' ids a history request carries: the best match { path: id }, or null. */
function historyRefs(rec, refs) {
  let best = null;
  for (const entry of refs) {
    const used = U.refsIn(rec, entry.refs);
    if (Object.keys(used).length && (!best || Object.keys(used).length > Object.keys(best).length)) best = used;
  }
  return best;
}

/** A request the page made (gql-hook.js → content.js): noted when it is a search, a job's details or a client's history. */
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
    if (kind === 'search' && tab?.id && searchFits(tab.url, keep.alias, g.search[tab.id])) g.search[tab.id] = keep;
    if (kind === 'details') {
      const d = U.detailsFrom(json);
      g.detailsBy[keep.alias] = { ...keep, score: U.detailsScore(d) };
      g.refs = [{ at: keep.at, refs: U.refsOf(json) }, ...g.refs].slice(0, REFS_MAX);
      // A history request seen before its job's details: learned now.
      if (g.history && !g.history.used) {
        const used = historyRefs(g.history, g.refs);
        if (used) g.history.used = used;
      }
    }
    if (kind === 'history') {
      // Its job's details usually come just before it; when after, it is learned then (above).
      const used = historyRefs(keep, g.refs);
      if (used || !g.history?.used) g.history = { ...keep, ...(used ? { used } : {}) };
    }
    return was !== kind && kind !== 'other' ? kind : null;
  });
  await keepSample(keep, kind, rec.status, json);
  const said = { search: 'job search', details: 'job details', history: 'client history' };
  if (first) await log('info', `Upwork API: found Upwork’s own ${said[first]} request (alias=${keep.alias}).`);
}

/**
 * What Upwork answered, kept short by alias: a copy (no sign-in, lists cut short) of a search,
 * details or history answer; only the request's name and its answer's top names for any other
 * (they can hold your messages or profile).
 */
async function keepSample(rec, kind, status, json) {
  const { gqlSamples = {} } = await local.get({ gqlSamples: {} });
  const was = gqlSamples[rec.alias];
  // Kept once an hour at most (they come often).
  if (was && was.kind === kind && Date.now() - was.at < 60 * 60_000) return;
  const known = kind !== 'other';
  gqlSamples[rec.alias] = {
    at: Date.now(),
    kind,
    status,
    url: rec.url.split('?')[0] + (rec.alias ? `?alias=${rec.alias}` : ''),
    method: rec.method,
    headerNames: Object.keys(rec.headers || {}),
    ...(known ? { body: (rec.body || '').slice(0, 8000), answer: U.sample(json) } : { answerKeys: json?.data && typeof json.data === 'object' ? Object.keys(json.data).slice(0, 20) : [] }),
  };
  const keys = Object.keys(gqlSamples);
  if (keys.length > SAMPLES_MAX) {
    keys.sort((a, b) => gqlSamples[a].at - gqlSamples[b].at);
    for (const key of keys.slice(0, keys.length - SAMPLES_MAX)) delete gqlSamples[key];
  }
  await local.set({ gqlSamples });
}

const usable = (rec) => rec && !(rec.brokenAt && Date.now() - rec.brokenAt < DETAILS_RETRY_MS);

/** The job-details request to use now: the one whose answer holds the most (job text, client, history), then the newest. */
async function detailsRequest() {
  const all = Object.values((await gqlNotes()).detailsBy).filter(usable);
  all.sort((a, b) => (b.score || 0) - (a.score || 0) || b.at - a.at);
  return all[0] || null;
}

/** That details request failed: not used again until the page makes it anew (a preview read the page's way does), or 30 min. */
async function detailsBroken(alias) {
  await withGql((g) => {
    if (g.detailsBy[alias]) g.detailsBy[alias].brokenAt = Date.now();
  });
}

/**
 * In the Upwork tab's own world: the request sent again, signed in as the page is (its cookies,
 * and the headers it sent: the page's newer ones for the same request, its newer XSRF cookie).
 * Refused as signed out: once more with the newest sign-in the page used for any request.
 * { status, json } | { status: 0, error } | { status, cloudflare: true }.
 */
async function replayGql(rec) {
  const store = window[Symbol.for('betaU.gql')];
  const records = (store && store.records) || {};
  const own = records[rec.alias];
  const headers = { ...(rec.headers || {}) };
  if (own && own.at > (rec.at || 0)) Object.assign(headers, own.headers || {});
  for (const name of Object.keys(headers)) {
    if (/^(content-length|cookie|host|origin|referer|user-agent|accept-encoding|connection)$/i.test(name)) delete headers[name];
  }
  const xsrf = (document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/) || [])[1];
  if (xsrf) for (const name of Object.keys(headers)) if (/csrf|xsrf/i.test(name)) headers[name] = decodeURIComponent(xsrf);
  const send = async (h) => {
    const res = await fetch(rec.url, { method: rec.method || 'POST', headers: h, body: rec.method === 'GET' ? undefined : rec.body, credentials: 'include' });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, cloudflare: !json && /just a moment|cf-chl|challenge-platform|verify you are human/i.test(text.slice(0, 6000)) };
  };
  try {
    let out = await send(headers);
    if (out.status === 401 || out.status === 403) {
      const auth = Object.keys(headers).find((k) => /^authorization$/i.test(k));
      const newest = Object.values(records)
        .filter((r) => r && r.headers)
        .sort((a, b) => b.at - a.at)
        .map((r) => Object.entries(r.headers).find(([k]) => /^authorization$/i.test(k)))
        .find(Boolean);
      if (auth && newest && newest[1] !== headers[auth]) out = await send({ ...headers, [auth]: newest[1] });
    }
    return out;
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
  if (r.status === 429) return { ok: false, why: 'Upwork answered 429 (too many requests: slow the watch down)', slow: true };
  if (r.status < 200 || r.status >= 300) return { ok: false, why: `Upwork answered ${r.status}` };
  const errors = U.errorsOf(r.json);
  if (!r.json?.data) return { ok: false, why: errors || 'Upwork’s answer had no data', expired: /auth|token|unauthori|permission|forbidden/i.test(errors) };
  return { ok: true, json: r.json, errors };
}

/** The watched page's own search, sent again from its first page: { ok, jobs, sort } or { ok: false, why, missing? }. */
async function apiSearch(tabId) {
  const rec = (await gqlNotes()).search[tabId];
  if (!rec) return { ok: false, missing: true, why: 'the page’s own job search was not seen yet' };
  const r = await sendAgain(tabId, U.firstPage(rec));
  if (!r.ok) return r;
  const jobs = U.searchJobsFrom(r.json);
  if (!jobs.length && r.errors) return { ok: false, why: r.errors };
  return { ok: true, jobs, sort: U.sortOf(rec) };
}

const fallback = (message) => Object.assign(new Error(message), { fallback: true });
const sameTitle = (a, b) => {
  const n = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
  return !a || !b || n(a) === n(b);
};

/** The client's history for this job, by the page's own history request made for this job's client: [] when it cannot be. */
async function apiHistory(tabId, detailsJson) {
  const { history } = await gqlNotes();
  if (!history?.used) return [];
  const req = U.swapRefs(history, history.used, U.refsOf(detailsJson));
  if (!req) return [];
  const r = await sendAgain(tabId, U.firstPage(req));
  return r.ok ? U.historyFrom(r.json) : [];
}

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
    await detailsBroken(rec.alias);
    throw fallback('the job-details request has no job id betaU can change');
  }
  const r = await sendAgain(tabId, req);
  if (!r.ok) {
    // Too many requests: the same job again a minute later, by the API (the page's way would ask Upwork as much).
    if (r.slow) throw Object.assign(new Error(r.why), { slow: true });
    // Cloudflare's check: the request is fine, only this time is not.
    if (!r.cloudflare) await detailsBroken(rec.alias);
    throw fallback(r.why);
  }
  let d = U.detailsFrom(r.json);
  if (!d || !d.job.title) {
    await detailsBroken(rec.alias);
    throw fallback('Upwork’s answer had no job');
  }
  if ((d.job.upworkId && d.job.upworkId !== entry.id) || (!d.job.upworkId && !sameTitle(d.job.title, entry.title))) {
    await detailsBroken(rec.alias);
    throw fallback(`Upwork answered another job (${d.job.title})`);
  }
  // The client's reviews: in the answer, or asked apart as the page does.
  const card = entry.data || {};
  const hadReviews = Number(d.job.clientReviews ?? card.clientReviews) > 0;
  if (!d.reviews && hadReviews) d = U.withHistory(d, await apiHistory(tabId, r.json));
  const job = P.merge(d.job, card);
  job.upworkId = entry.id;
  job.url = P.jobUrl(entry.id);
  if (d.context.about || d.context.reviews) job.context = { about: d.context.about, reviews: d.context.reviews };
  job.extras = { ...(card.extras || {}), ...d.extras };
  return { job, reviewsMissing: hadReviews && !d.reviews };
}

// ------------------------------------------------------------------ the page's own sign-in (2.0.4)

/*
 * The page sends its search (userJobSearch) and a job in full (jobAuthDetails) where gql-hook.js
 * cannot see them, and with a sign-in it does not show its scripts: the tokens the page shows
 * (oauth2_global_js_token …) are refused those ("not enough oauth2 permissions/scopes", live test
 * 2026-12-07). Chrome's own record of each request has it: the Authorization (and tenant) the page
 * sent, noted by request name in this session's memory only (session `gqlAuth`: { [alias]: { auth,
 * tenant, at } }), never on disk. betaU's own requests carry x-betau and are not noted.
 */
const AUTH_MAX = 40;
let authLock = Promise.resolve();
function noteAuth(alias, auth, tenant) {
  authLock = authLock
    .then(async () => {
      const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
      gqlAuth[alias] = { auth, tenant: tenant || null, at: Date.now() };
      const keys = Object.keys(gqlAuth).sort((a, b) => gqlAuth[b].at - gqlAuth[a].at);
      for (const key of keys.slice(AUTH_MAX)) delete gqlAuth[key];
      await session.set({ gqlAuth });
    })
    .catch(() => undefined);
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  (d) => {
    const h = {};
    for (const x of d.requestHeaders || []) h[x.name.toLowerCase()] = x.value;
    if (!h.authorization || h['x-betau']) return;
    const alias = U.aliasOf(d.url);
    if (alias) noteAuth(alias, h.authorization, h['x-upwork-api-tenantid']);
  },
  { urls: ['https://www.upwork.com/api/graphql/*'] },
  ['requestHeaders', 'extraHeaders'],
);

/** The page's own sign-ins, the ones its `aliases` requests used first: [{ label, auth, tenant }]. */
async function pageSignIns(aliases) {
  const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
  const names = [...aliases.filter((a) => gqlAuth[a]), ...Object.keys(gqlAuth).filter((a) => !aliases.includes(a)).sort((a, b) => gqlAuth[b].at - gqlAuth[a].at)];
  return names.map((alias) => ({ label: `the page’s own ${alias} sign-in`, auth: gqlAuth[alias].auth, tenant: gqlAuth[alias].tenant }));
}

// ------------------------------------------------------------------ "Test Upwork API" (2.0.2)

/**
 * In the Upwork tab's own world: one of betaU's own queries (lib/upwork-queries.js), sent with each
 * sign-in the page has until Upwork answers with data: the Authorization of the page's own recorded
 * requests (newest first), then the page's token cookies. `prefer`: the sign-in that worked before,
 * tried first. Gives { status, json?, used?, tries: [{ label, status, errors? }], cloudflare? }:
 * the names of the sign-ins only, never a token.
 */
async function upworkCallInPage({ alias, body, want, prefer, own = [] }) {
  const records = Object.values((window[Symbol.for('betaU.gql')] || {}).records || {});
  const cookie = (name) => (document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)) || [])[1];
  const tenantCookie = cookie('current_organization_uid');
  const signIns = [];
  const known = new Set();
  const add = (label, auth, tenant) => {
    if (!auth || known.has(auth)) return;
    known.add(auth);
    signIns.push({ label, auth, tenant });
  };
  // 2.0.4: the sign-ins the page itself sent (Chrome's record of its requests) first.
  for (const s of own) add(s.label, s.auth, s.tenant);
  for (const r of records.filter((x) => x && x.headers).sort((a, b) => b.at - a.at)) {
    const h = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v]));
    add(`the page’s ${r.alias} request`, h.authorization, h['x-upwork-api-tenantid']);
  }
  for (const part of document.cookie.split(/;\s*/)) {
    const at = part.indexOf('=');
    const name = part.slice(0, at);
    const value = decodeURIComponent(part.slice(at + 1));
    if (/(_vt|oauth2_global_js_token|_token)$/i.test(name) && /^[\w.~+/=-]{20,}$/.test(value)) add(`cookie ${name}`, `bearer ${value}`, null);
  }
  signIns.sort((a, b) => (b.label === prefer) - (a.label === prefer));
  const tries = [];
  for (const s of signIns) {
    // x-betau: betaU's own request, not noted as the page's sign-in (gql.js noteAuth).
    const headers = { 'content-type': 'application/json', accept: '*/*', 'x-upwork-accept-language': 'en-US', 'x-betau': '1', authorization: s.auth };
    if (s.tenant || tenantCookie) headers['x-upwork-api-tenantid'] = s.tenant || decodeURIComponent(tenantCookie);
    try {
      const res = await fetch(`https://www.upwork.com/api/graphql/v1?alias=${encodeURIComponent(alias)}`, { method: 'POST', headers, body: JSON.stringify(body), credentials: 'include' });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      const errors = ((json && json.errors) || []).map((e) => e && e.message).filter(Boolean).slice(0, 2).join('; ');
      tries.push({ label: s.label, status: res.status, ...(errors ? { errors: errors.slice(0, 700) } : {}) });
      if (!json && /just a moment|cf-chl|challenge-platform|verify you are human/i.test(text.slice(0, 6000))) return { status: res.status, cloudflare: true, tries };
      const data = json && json.data;
      const has = data && want.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), data);
      if (res.status === 200 && has) return { status: 200, json, used: s.label, tries };
    } catch (error) {
      tries.push({ label: s.label, status: 0, errors: String((error && error.message) || error).slice(0, 200) });
    }
  }
  return { status: 0, tries, none: !signIns.length };
}

/** One call in the tab; cut off (the tab reloaded or moved meanwhile, e.g. by a page watch): tried once more. */
async function upworkCall(tabId, args) {
  let error = 'no answer from the tab';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: upworkCallInPage, args: [args] });
      if (out?.result) return out.result;
      error = out?.error?.message || 'the tab gave no answer (it may have reloaded meanwhile)';
    } catch (e) {
      error = `the Upwork tab could not be used (${e.message})`;
    }
    await new Promise((done) => setTimeout(done, 3000));
  }
  return { status: 0, tries: [], error };
}

/** The 33 details a job read in full can have (as the dashboard's "Last job" counts them). */
const DETAIL_FIELDS = [
  'title', 'description', 'category', 'skills', 'experienceLevel', 'duration', 'workload', 'locationLimit', 'postedAt', 'payType',
  'hourlyMin', 'hourlyMax', 'fixedBudget', 'proposals', 'interviewing', 'invitesSent', 'connects', 'clientCountry', 'clientCity',
  'clientRating', 'clientReviews', 'clientSpent', 'clientHires', 'clientJobsPosted', 'clientHireRate', 'clientPaymentVerified',
  'clientMemberSince', 'clientName', 'clientCompany', 'clientAvgHourly', 'clientHours', 'clientIndustry', 'clientCompanySize',
];
const filled = (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length);

/**
 * The live test: from an Upwork search tab, betaU's own search (settings from the tab's address),
 * then the full details and the activity of the newest job, each with the sign-in that works.
 * Nothing is saved to romva and no job is marked seen. The result (no tokens) is kept in
 * storage.local `apiTest` and logged.
 */
async function apiTest(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !/^https:\/\/www\.upwork\.com\//.test(tab.url || '')) throw new Error('Open an Upwork search page first.');
  const at = Date.now();
  const { variables, guessed, ignored } = U.searchVariablesFromUrl(tab.url);
  const result = { at, page: tab.url, guessed, ignored };
  const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
  result.pageSignIns = Object.keys(gqlAuth);
  const s = await upworkCall(tabId, { alias: Q.SEARCH.alias, body: { query: Q.SEARCH.query, variables }, want: 'search.universalSearchNuxt.userJobSearchV1', own: await pageSignIns([Q.SEARCH.alias, Q.DETAILS.alias]) });
  const jobs = s.json ? U.searchJobsFrom(s.json) : [];
  const total = s.json?.data?.search?.universalSearchNuxt?.userJobSearchV1?.paging?.total ?? null;
  result.search = { ok: Boolean(s.json), used: s.used || null, tries: s.tries, cloudflare: Boolean(s.cloudflare), error: s.error || null, jobs: jobs.length, total, first: jobs[0] ? { id: jobs[0].upworkId, title: jobs[0].title } : null };
  // The search did not work: the newest job on the tab's own cards is read in full all the same.
  let first = jobs[0];
  if (!first) {
    const cards = (await chrome.tabs.sendMessage(tabId, { type: 'betaU:cards' }).catch(() => null)) || [];
    if (cards[0]?.id) first = { ...cards[0], upworkId: cards[0].id };
    result.fromCards = Boolean(first);
  }
  if (first) {
    const d = await upworkCall(tabId, { alias: Q.DETAILS.alias, body: { query: Q.DETAILS.query, variables: { id: first.upworkId, isFreelancerOrAgency: true, isLoggedIn: true } }, want: 'jobAuthDetails.opening', prefer: s.used, own: await pageSignIns([Q.DETAILS.alias, Q.SEARCH.alias]) });
    const a = await upworkCall(tabId, { alias: Q.ACTIVITY.alias, body: { query: Q.ACTIVITY.query, variables: { id: first.upworkId } }, want: 'jobPubDetails', prefer: s.used, own: await pageSignIns([Q.ACTIVITY.alias, Q.DETAILS.alias, Q.SEARCH.alias]) });
    const details = d.json ? U.detailsFrom(d.json) : null;
    const activity = a.json?.data?.jobPubDetails?.opening?.clientActivity || null;
    const job = P.merge(details?.job || {}, first);
    if (activity) {
      if (job.interviewing == null && activity.totalInvitedToInterview != null) job.interviewing = activity.totalInvitedToInterview;
      if (job.invitesSent == null && activity.invitationsSent != null) job.invitesSent = activity.invitationsSent;
    }
    const have = DETAIL_FIELDS.filter((f) => filled(job[f]));
    result.details = {
      ok: Boolean(details && details.job.title),
      used: d.used || null,
      tries: d.tries,
      error: d.error || null,
      cloudflare: Boolean(d.cloudflare),
      title: details?.job.title || null,
      sameJob: !details?.job.upworkId || details.job.upworkId === first.upworkId,
      found: have.length,
      total: DETAIL_FIELDS.length,
      missing: DETAIL_FIELDS.filter((f) => !filled(job[f])),
      reviews: Boolean(details?.reviews),
      clientName: job.clientName || null,
      category: job.category || null,
      filter: F.check(job, await currentFilter()) || 'matches your filters',
    };
    result.activity = { ok: Boolean(a.json), used: a.used || null, tries: a.tries };
  }
  await local.set({ apiTest: result });
  const said = (part, ok, extra) => `${part} ${ok ? '✓' : '✗'}${extra ? ` ${extra}` : ''}`;
  const lines = [
    said('search', result.search.ok, result.search.ok ? `${jobs.length} jobs of ${total ?? '?'} (sign-in: ${s.used})` : `(${s.cloudflare ? 'Cloudflare’s check' : s.error || (s.tries || []).map((t) => `${t.label}: ${t.status}${t.errors ? ` ${t.errors}` : ''}`).join(', ') || 'no sign-in found in the tab'})`),
  ];
  if (result.details) {
    const r = result.details;
    lines.push(said('details', r.ok, r.ok ? `${r.found} of ${r.total} details for “${r.title}”${r.clientName ? `, client ${r.clientName}` : ''} (sign-in: ${r.used})` : `(${(r.tries || []).map((t) => `${t.label}: ${t.status}${t.errors ? ` ${t.errors}` : ''}`).join(', ')})`));
    lines.push(said('activity', result.activity.ok, ''));
  }
  await log(result.search.ok && result.details?.ok ? 'info' : 'error', `Upwork API test: ${lines.join(' · ')}.`, { url: tab.url });
  return result;
}

/** For the dashboard: what the API way of a watched page has seen. */
async function apiState(tabId) {
  const g = await gqlNotes();
  return { search: Boolean(g.search[tabId]), details: Boolean(await detailsRequest()), history: Boolean(g.history?.used) };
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
