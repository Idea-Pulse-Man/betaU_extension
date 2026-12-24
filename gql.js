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

/**
 * 2.0.6: the watched search page's search, as betaU's own query (lib/upwork-queries.js) with the
 * settings of the page's address, sent from its tab with the page's own sign-in (noteAuth): first
 * page, 50 jobs, newest first as the page sorts. { ok, jobs, sort } or { ok: false, why, missing?, slow? }
 * (missing: no sign-in of the page noted yet: the page searches once by its search box, and its
 * sign-in is noted then).
 */
async function apiSearch(tabId, pageUrl) {
  const { variables } = U.searchVariablesFromUrl(pageUrl);
  const own = await pageSignIns([Q.SEARCH.alias, Q.DETAILS.alias]);
  if (!own.length) return { ok: false, missing: true, why: 'no Upwork sign-in of the page noted yet' };
  const r = await upworkCall(tabId, { alias: Q.SEARCH.alias, body: { query: Q.SEARCH.query, variables }, want: 'search.universalSearchNuxt.userJobSearchV1', prefer: await lastSignIn(), own });
  if (!r.json) return refused(r);
  await session.set({ apiUsed: r.used });
  return { ok: true, jobs: U.searchJobsFrom(r.json), sort: variables.requestVariables.sort };
}

/** The sign-in that worked last (its name), tried first. */
async function lastSignIn() {
  return (await session.get({ apiUsed: null })).apiUsed;
}

/** Why Upwork gave nothing: { ok: false, why, slow?, cloudflare?, missing? }. */
function refused(r) {
  const tries = r.tries || [];
  if (r.cloudflare) return { ok: false, cloudflare: true, why: 'Cloudflare’s check' };
  if (tries.some((t) => t.status === 429)) return { ok: false, slow: true, why: 'Upwork answered 429 (too many requests: slow the watch down)' };
  if (r.error) return { ok: false, why: r.error, ...(r.errorPage ? { errorPage: true } : {}) };
  if (!tries.length) return { ok: false, missing: true, why: 'no Upwork sign-in of the page noted yet' };
  // 3.1.2: a private job is Upwork's answer about the job, not a bad sign-in.
  if (tries.some((t) => /job is private/i.test(t.errors || ''))) return { ok: false, isPrivate: true, why: 'the job is private: only freelancers its client invited can see it' };
  const said = tries.map((t) => `${t.status || 'no answer'}${t.errors ? ` ${t.errors.slice(0, 80)}` : ''}`);
  // expired (2.0.7): a sign-in that worked is refused now (401): the page renews it when it next searches.
  return { ok: false, missing: tries.every((t) => t.status === 401 || t.status === 403), expired: tries.some((t) => t.status === 401), why: `Upwork refused every sign-in (${[...new Set(said)].slice(0, 2).join('; ')})` };
}

const fallback = (message) => Object.assign(new Error(message), { fallback: true });
const sameTitle = (a, b) => {
  const n = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 40);
  return !a || !b || n(a) === n(b);
};

/**
 * One queued job read in full by betaU's own job-details query (jobAuthDetails, 2.0.6), with the
 * page's own sign-in, as a preview would give it: romva's fields, the client's box and history (their
 * reviews, for their name) for the quick find, betaU's filter extras. Only its id is needed.
 * `entry`: { id, title, data? (its search card) }. Throws with `fallback` when the page's way
 * should read it instead (no sign-in works), with `slow` when Upwork asks to slow down.
 */
async function readJobFromApi(tabId, entry) {
  const own = await pageSignIns([Q.DETAILS.alias, Q.SEARCH.alias]);
  if (!own.length) throw fallback('no Upwork sign-in of the page noted yet');
  const r = await upworkCall(tabId, { alias: Q.DETAILS.alias, body: { query: Q.DETAILS.query, variables: { id: entry.id, isFreelancerOrAgency: true, isLoggedIn: true } }, want: 'jobAuthDetails.opening', prefer: await lastSignIn(), own });
  if (!r.json) {
    const why = refused(r);
    if (why.slow) throw Object.assign(new Error(why.why), { slow: true });
    if (why.cloudflare) throw Object.assign(fallback(why.why), { cloudflare: true });
    // Its page would only say "Access denied" (saved as a job of that name before 3.1.2).
    if (why.isPrivate) throw new Error(why.why);
    if (why.errorPage) throw Object.assign(fallback(why.why), { errorPage: true });
    throw Object.assign(fallback(why.why), { expired: Boolean(why.expired || why.missing) });
  }
  await session.set({ apiUsed: r.used });
  const d = U.detailsFrom(r.json);
  if (!d || !d.job.title) throw fallback('Upwork’s answer had no job');
  if ((d.job.upworkId && d.job.upworkId !== entry.id) || (!d.job.upworkId && !sameTitle(d.job.title, entry.title))) throw fallback(`Upwork answered another job (${d.job.title})`);
  // 2.0.9: the Connects it costs, by the page's own connects query (not known: left out).
  const connects = await readConnects(tabId, entry.id, r.used);
  if (connects.price !== null) d.job.connects = connects.price;
  const card = entry.data || {};
  const job = P.merge(d.job, card);
  job.upworkId = entry.id;
  job.url = P.jobUrl(entry.id);
  if (d.context.about || d.context.reviews || d.context.freelancerReviews || d.context.historyItems?.length || d.context.pastJobs)
    job.context = { about: d.context.about, reviews: d.context.reviews, freelancerReviews: d.context.freelancerReviews || null, historyItems: d.context.historyItems?.length ? d.context.historyItems : null, pastJobs: d.context.pastJobs || null };
  job.extras = { ...(card.extras || {}), ...d.extras };
  const hadReviews = Number(d.job.clientReviews ?? card.clientReviews) > 0;
  return { job, reviewsMissing: hadReviews && !d.reviews };
}

/**
 * 2.0.9: the Connects a proposal for this job costs (gql-query-get-connects-data, as the job's
 * preview asks it), with the page's own sign-in: { price (null: not read), used?, tries }.
 * Never throws: a job is read without it.
 */
async function readConnects(tabId, id, prefer) {
  try {
    const own = await pageSignIns([Q.CONNECTS.alias, Q.DETAILS.alias, Q.SEARCH.alias]);
    const r = await upworkCall(tabId, { alias: Q.CONNECTS.alias, body: { query: Q.CONNECTS.query, variables: { jobId: U.jobNumber(id) } }, want: 'pricingJobPost', prefer, own });
    return { price: r.json ? U.connectsFrom(r.json) : null, used: r.used || null, tries: r.tries || [], error: r.error || null };
  } catch (error) {
    return { price: null, tries: [], error: String(error?.message || error) };
  }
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
      // 2.9.0: since = when this sign-in was first seen (on any request), to learn how long one lasts.
      const same = Object.values(gqlAuth).find((x) => x && x.auth === auth);
      // 2.9.1: a sign-in not seen before: what came just before it is noted (names only).
      if (!same) void noteRenewal('new sign-in', { by: alias });
      gqlAuth[alias] = { auth, tenant: tenant || null, at: Date.now(), since: same ? same.since || same.at : Date.now() };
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

/**
 * 2.9.0: Upwork refused the sign-in that worked last (401): how long it lasted is noted (local
 * `signInLife`, the last 8, in ms; no token), and it is dropped so the page's next one is used.
 */
const SIGN_IN_LIFE_MAX = 8;
async function noteExpired() {
  const alias = (String((await lastSignIn()) || '').match(/^the page’s own (.+) sign-in$/) || [])[1];
  if (!alias) return;
  const run = authLock.then(async () => {
    const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
    const rec = gqlAuth[alias];
    if (!rec) return;
    for (const key of Object.keys(gqlAuth)) if (gqlAuth[key].auth === rec.auth) delete gqlAuth[key];
    await session.set({ gqlAuth, apiUsed: null });
    const lasted = Date.now() - (rec.since || rec.at);
    if (lasted < 2 * 60_000) return;
    const { signInLife = [] } = await local.get({ signInLife: [] });
    await local.set({ signInLife: [...signInLife, lasted].slice(-SIGN_IN_LIFE_MAX) });
  });
  authLock = run.catch(() => undefined);
  return run.catch(() => undefined);
}

/** A sign-in's end from the token itself, when it is a JWT with `exp` (ms), or null. */
function jwtExp(auth) {
  try {
    const part = String(auth || '').replace(/^bearer\s+/i, '').split('.');
    if (part.length !== 3) return null;
    const b64 = part[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')));
    return Number(json.exp) > 0 ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * 2.9.0, for the dashboard and the early renewal: the newest sign-in the page sent, how old it is
 * and when it is expected to end: { noted, since?, expiresAt?, by: 'token' | 'learned' | null,
 * life (ms, the shortest half of the ones learned), samples }.
 */
async function signInInfo() {
  const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
  const { signInLife = [] } = await local.get({ signInLife: [] });
  const sorted = [...signInLife].sort((a, b) => a - b);
  const life = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
  const entries = Object.values(gqlAuth).filter((x) => x && x.auth);
  if (!entries.length) return { noted: false, life, samples: sorted.length, by: null };
  const newest = entries.reduce((a, b) => ((b.since || b.at) > (a.since || a.at) ? b : a));
  const since = newest.since || newest.at;
  const exp = jwtExp(newest.auth);
  return { noted: true, since, expiresAt: exp || (life ? since + life : null), by: exp ? 'token' : life ? 'learned' : null, life, samples: sorted.length };
}

// ------------------------------------------------------------------ how the page renews its sign-in (2.9.1, PLAN.md §5 3B)

/*
 * To renew the sign-in with no search at all, betaU must know the request the Upwork page uses to
 * renew it. This learns it: every Upwork request's path (GraphQL with its alias), method, status and
 * the NAMES of the cookies its answer sets are kept in the worker's memory for a minute (no address
 * values, no headers, no cookie values, no tokens). When the page sends a sign-in not seen before,
 * or an answer sets a sign-in cookie, the requests of the 20 seconds before are kept in local
 * `signInRenewals` (the last 20), with what betaU had just done to the page. Claude reads it from
 * disk to build the renewal.
 */
const TRAIL_MS = 20_000;
const SIGN_IN_COOKIE = /token|oauth|auth|sess|_vt|refresh|login/i;
const trail = [];
const renewalSeen = {};
const pathOf = (url) => {
  try {
    const u = new URL(url);
    const alias = u.searchParams.get('alias');
    return `${u.host === 'www.upwork.com' ? '' : u.host}${u.pathname}${alias ? `?alias=${alias}` : ''}`.slice(0, 160);
  } catch {
    return '';
  }
};

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (/\.(?:js|mjs|css|png|jpe?g|gif|svg|woff2?|ttf|ico|webp|avif|map|mp4|webm)(?:[?#]|$)/i.test(d.url)) return;
    const cookies = (d.responseHeaders || []).filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => String(h.value || '').split('=')[0].trim()).filter(Boolean);
    trail.push({ at: Date.now(), method: d.method, path: pathOf(d.url), type: d.type, status: d.statusCode, tab: d.tabId, cookies });
    const cut = Date.now() - 3 * TRAIL_MS;
    while (trail.length && (trail[0].at < cut || trail.length > 400)) trail.shift();
    const signInCookies = cookies.filter((n) => SIGN_IN_COOKIE.test(n));
    if (signInCookies.length) void noteRenewal('sign-in cookie set', { by: pathOf(d.url), method: d.method, status: d.statusCode, type: d.type, cookies: signInCookies });
  },
  { urls: ['https://www.upwork.com/*', 'https://*.upwork.com/*'] },
  ['responseHeaders', 'extraHeaders'],
);

/** One renewal seen: the requests just before it, kept (the same kind from the same request: once in 10 min). */
async function noteRenewal(kind, info) {
  const key = `${kind}|${info.by || ''}|${(info.cookies || []).join(',')}`;
  if (renewalSeen[key] && Date.now() - renewalSeen[key] < 10 * 60_000) return;
  renewalSeen[key] = Date.now();
  const now = Date.now();
  const before = trail
    .filter((e) => e.at >= now - TRAIL_MS)
    .slice(-30)
    .map((e) => ({ ago: Math.round((now - e.at) / 100) / 10, m: e.method, p: e.path, s: e.status, t: e.type, ...(e.tab < 0 ? { worker: true } : {}), ...(e.cookies.some((n) => SIGN_IN_COOKIE.test(n)) ? { c: e.cookies.filter((n) => SIGN_IN_COOKIE.test(n)).slice(0, 8) } : {}) }));
  const did = typeof lastPageAction === 'object' && lastPageAction && now - lastPageAction.at < 60_000 ? { betaU: lastPageAction.what, ago: Math.round((now - lastPageAction.at) / 1000) } : null;
  const { signInRenewals = [] } = await local.get({ signInRenewals: [] });
  signInRenewals.unshift({ at: now, kind, ...info, ...(did ? { did } : {}), before });
  await local.set({ signInRenewals: signInRenewals.slice(0, 20) });
}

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
      // 3.0.5: Cloudflare's check, not a bad sign-in: no other sign-in is tried. Upwork's own check page
      // ("Challenge - Upwork") is 346,000 characters with Cloudflare's script at its very end (HAR 2026-12-22).
      if (!json && (res.headers.get('cf-mitigated') === 'challenge' || /just a moment|<title>\s*challenge - upwork|cf-chl|challenge-platform|verify you are human/i.test(text))) return { status: res.status, cloudflare: true, tries };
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
  let errorPage = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const [out] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: upworkCallInPage, args: [args] });
      if (out?.result) return out.result;
      error = out?.error?.message || 'the tab gave no answer (it may have reloaded meanwhile)';
      errorPage = false;
    } catch (e) {
      // 3.1.2: Chrome's own "This site can't be reached" page: no connection (or its proxy), not a sign-in.
      errorPage = /error page/i.test(e.message);
      error = errorPage ? 'Chrome shows an error page in the tab: no connection to Upwork, check the internet or the proxy' : `the Upwork tab could not be used (${e.message})`;
    }
    await new Promise((done) => setTimeout(done, 3000));
  }
  return { status: 0, tries: [], error, ...(errorPage ? { errorPage } : {}) };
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
 * then the full details and the Connects price of the newest job (2.0.9), each with the sign-in that works.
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
    const c = await readConnects(tabId, first.upworkId, d.used || s.used);
    const details = d.json ? U.detailsFrom(d.json) : null;
    const job = P.merge(details?.job || {}, first);
    if (c.price !== null) job.connects = c.price;
    const have = DETAIL_FIELDS.filter((f) => filled(job[f]));
    const missing = DETAIL_FIELDS.filter((f) => !filled(job[f]));
    // 2.0.9: the ones Upwork's own answer has empty for this job, apart from the ones betaU did not read.
    const empty = new Set(d.json ? U.emptyAtUpwork(d.json) : []);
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
      missing: missing.filter((f) => !empty.has(f)),
      noneAtUpwork: missing.filter((f) => empty.has(f)),
      interviewing: job.interviewing ?? null,
      invitesSent: job.invitesSent ?? null,
      reviews: Boolean(details?.reviews),
      clientName: job.clientName || null,
      category: job.category || null,
      filter: F.check(job, await currentFilter()) || 'matches your filters',
    };
    result.connects = { ok: c.price !== null, price: c.price, used: c.used || null, tries: c.tries, error: c.error };
  }
  await local.set({ apiTest: result });
  const said = (part, ok, extra) => `${part} ${ok ? '✓' : '✗'}${extra ? ` ${extra}` : ''}`;
  const lines = [
    said('search', result.search.ok, result.search.ok ? `${jobs.length} jobs of ${total ?? '?'} (sign-in: ${s.used})` : `(${s.cloudflare ? 'Cloudflare’s check' : s.error || (s.tries || []).map((t) => `${t.label}: ${t.status}${t.errors ? ` ${t.errors}` : ''}`).join(', ') || 'no sign-in found in the tab'})`),
  ];
  if (result.details) {
    const r = result.details;
    lines.push(said('details', r.ok, r.ok ? `${r.found} of ${r.total} details for “${r.title}”${r.clientName ? `, client ${r.clientName}` : ''} (sign-in: ${r.used})` : `(${(r.tries || []).map((t) => `${t.label}: ${t.status}${t.errors ? ` ${t.errors}` : ''}`).join(', ')})`));
    lines.push(said('connects', result.connects.ok, result.connects.ok ? String(result.connects.price) : ''));
  }
  await log(result.search.ok && result.details?.ok ? 'info' : 'error', `Upwork API test: ${lines.join(' · ')}.`, { url: tab.url });
  return result;
}

/** For the dashboard (2.0.6): whether the page's own sign-in is noted, and the one that worked last. */
async function apiState() {
  const { gqlAuth = {} } = await session.get({ gqlAuth: {} });
  return { signIn: Object.keys(gqlAuth).length > 0, used: await lastSignIn() };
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
