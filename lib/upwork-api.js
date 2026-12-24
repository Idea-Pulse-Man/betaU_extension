/*
 * betaU 1.9.0: Upwork's own API, as Upwork's own pages call it (POST /api/graphql/v1?alias=…).
 *
 * The page's own requests are recorded (gql-hook.js, in the page's world) and sent again from the
 * watched tab, signed in as the page is: the search (alias=userJobSearch on a search page) instead
 * of reloading the page, and the job's details (the request a preview or a job page makes) instead
 * of opening the job. Their answers are read here into the fields romva keeps.
 *
 * Pure functions: loaded by the background worker (importScripts) and by test/api.test.mjs in Node.
 * Upwork's names are tried in the ways known; a field not found is left to the other sources.
 */
(function (root) {
  'use strict';

  const P = root.BetaUParse;
  const JOB_ID_RE = /~0[0-9a-z]{8,40}/i;
  const JOB_ID_ALL = /~0[0-9a-z]{8,40}/gi;

  const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  function pick(obj, ...paths) {
    for (const path of paths) {
      let cur = obj;
      for (const key of path.split('.')) {
        if (cur === undefined || cur === null) break;
        cur = cur[key];
      }
      if (cur !== undefined && cur !== null && cur !== '') return cur;
    }
    return null;
  }

  function isoDate(value) {
    if (!value) return null;
    const at = new Date(/^\d{10,13}$/.test(String(value)) ? Number(value) : value);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  }

  /** The alias of a GraphQL address: "userJobSearch" from "/api/graphql/v1?alias=userJobSearch". */
  function aliasOf(url) {
    try {
      return new URL(url, 'https://www.upwork.com').searchParams.get('alias') || '';
    } catch {
      return '';
    }
  }

  /** The job id (~01…/~02…) in an object, at most `depth` levels down, by its usual names first. */
  function jobIdIn(obj, depth = 3) {
    if (!isObj(obj)) return null;
    for (const key of ['ciphertext', 'cipherText', 'jobCiphertext', 'cipher']) {
      const v = obj[key];
      if (typeof v === 'string' && JOB_ID_RE.test(v)) return P.jobIdFrom(v);
    }
    if (depth <= 0) return null;
    for (const key of ['jobTile', 'job', 'opening', 'jobInfo', 'info']) {
      const found = jobIdIn(obj[key], depth - 1);
      if (found) return found;
    }
    return null;
  }

  // ------------------------------------------------------------------ the search (a list of jobs)

  /** The lists of jobs in an answer: arrays whose items each hold a job id and a title. */
  function resultsIn(json) {
    const out = [];
    const seen = new Set();
    const queue = [[json, 0]];
    while (queue.length) {
      const [node, depth] = queue.shift();
      if (!node || typeof node !== 'object' || depth > 12) continue;
      if (Array.isArray(node)) {
        const jobs = node.filter((item) => isObj(item) && jobIdIn(item) && typeof (item.title ?? pick(item, 'jobTile.job.title', 'job.title')) === 'string');
        if (jobs.length && jobs.length >= Math.ceil(node.length / 2)) {
          for (const item of jobs) {
            const id = jobIdIn(item);
            if (!seen.has(id)) {
              seen.add(id);
              out.push(item);
            }
          }
          continue;
        }
        for (const item of node.slice(0, 200)) queue.push([item, depth + 1]);
        continue;
      }
      for (const key of Object.keys(node)) queue.push([node[key], depth + 1]);
    }
    return out;
  }

  const WORKLOAD = (v) => {
    const t = String(v || '').toLowerCase();
    if (/part|less|lt_?30|under/.test(t)) return 'Less than 30 hrs/week';
    if (/full|more|gt_?30|over/.test(t)) return 'More than 30 hrs/week';
    return null;
  };

  /**
   * One job of a search answer. Two shapes are known: userJobSearch's `{ title, description,
   * ontologySkills, jobTile: { job: { ciphertext, jobType, hourlyBudgetMin… } }, upworkHistoryData:
   * { client } }`, and the search page's own store / the Find Work feed (P.fromSearchJob).
   * { ...romva's fields, uid, extras } with only what was found.
   */
  function fromSearchResult(r) {
    if (!isObj(r)) return null;
    const base = P.fromSearchJob(r);
    const job = pick(r, 'jobTile.job') || r.job || {};
    const client = pick(r, 'upworkHistoryData.client') || r.client || {};
    const typeRaw = String(pick(job, 'jobType', 'type') ?? pick(r, 'jobType') ?? '').toLowerCase();
    let payType = base.payType || (typeRaw.includes('fixed') ? 'fixed' : typeRaw.includes('hourly') ? 'hourly' : null);
    const positive = (v) => {
      const n = P.money(v);
      return n && n > 0 ? n : null;
    };
    const hourlyMin = positive(pick(job, 'hourlyBudgetMin', 'hourlyBudget.min'));
    const hourlyMax = positive(pick(job, 'hourlyBudgetMax', 'hourlyBudget.max'));
    const fixed = positive(pick(job, 'fixedPriceAmount.amount', 'amount.amount', 'budget.amount'));
    if (!payType) payType = hourlyMin || hourlyMax ? 'hourly' : fixed ? 'fixed' : null;
    const verified = pick(client, 'paymentVerificationStatus', 'isPaymentVerified', 'paymentVerified');
    const rating = Number(pick(client, 'totalFeedback', 'rating'));
    const skills = P.skillNames(pick(r, 'ontologySkills', 'skills', 'attrs') || []);
    const out = {
      upworkId: jobIdIn(r),
      title: clean(r.title) || clean(job.title) || base.title || null,
      description: typeof r.description === 'string' ? r.description.trim() : typeof job.description === 'string' ? job.description.trim() : base.description || null,
      skills: [...new Set([...(base.skills || []), ...skills])],
      postedAt: isoDate(pick(job, 'publishTime', 'createTime', 'publishedOn', 'createdOn')) || base.postedAt || null,
      payType,
      hourlyMin: payType === 'hourly' ? hourlyMin || base.hourlyMin || null : null,
      hourlyMax: payType === 'hourly' ? hourlyMax || base.hourlyMax || null : null,
      fixedBudget: payType === 'fixed' ? fixed || base.fixedBudget || null : null,
      experienceLevel: P.experience(pick(job, 'contractorTier', 'tier')) || base.experienceLevel || null,
      duration: clean(pick(job, 'hourlyEngagementDuration.label', 'fixedPriceEngagementDuration.label', 'durationLabel')) || base.duration || null,
      workload: WORKLOAD(pick(job, 'hourlyEngagementType', 'engagement')) || base.workload || null,
      proposals: P.proposalsTier(pick(job, 'totalApplicants')) || base.proposals || null,
      clientCountry: clean(pick(client, 'country', 'location.country')) || base.clientCountry || null,
      clientPaymentVerified: verified === null ? base.clientPaymentVerified ?? null : verified === true || (/verified/i.test(String(verified)) && !/not|un/i.test(String(verified))),
      clientSpent: P.money(pick(client, 'totalSpent.amount', 'totalSpent')) ?? base.clientSpent ?? null,
      clientReviews: P.int(pick(client, 'totalReviews')) ?? base.clientReviews ?? null,
      clientRating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 100) / 100 : base.clientRating || null,
      freelancersToHire: P.int(pick(job, 'personsToHire', 'freelancersToHire')) ?? base.freelancersToHire ?? null,
    };
    const uid = String(pick(job, 'id', 'uid') ?? pick(r, 'uid', 'id') ?? '');
    const featured = pick(job, 'premium', 'isPremium') ?? pick(r, 'premium', 'isPremium');
    const result = Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && !v.length)));
    if (!result.upworkId) return null;
    if (/^\d{6,}$/.test(uid)) result.uid = uid;
    if (typeof featured === 'boolean') result.extras = { featured };
    return result;
  }

  /** Every job of a search answer (see fromSearchResult), newest first as Upwork sent them. */
  function searchJobsFrom(json) {
    return resultsIn(json).map(fromSearchResult).filter(Boolean);
  }

  /** A GraphQL answer's own errors, in a few words (none: ''). */
  function errorsOf(json) {
    const list = json && Array.isArray(json.errors) ? json.errors : [];
    return list
      .map((e) => clean(e && (e.message || pick(e, 'extensions.code'))))
      .filter(Boolean)
      .slice(0, 3)
      .join('; ');
  }

  // ------------------------------------------------------------------ one job's details

  /**
   * The job in a node of a details answer. Known shapes: jobAuthDetails' `opening` (its
   * `description` on itself, its title and id under `opening.info`), `opening.job`, or `job`.
   */
  function jobOf(node) {
    const op = isObj(node.opening) ? node.opening : null;
    const job = (op && isObj(op.job) && op.job) || (isObj(node.job) && node.job) || op;
    if (!job) return null;
    const title = job.title ?? pick(job, 'info.title') ?? (op && pick(op, 'info.title'));
    return typeof job.description === 'string' || typeof title === 'string' ? job : null;
  }

  /** The part of a details answer that holds the job: { base, job } or null (the one with its buyer first). */
  function detailsRoot(json) {
    const queue = [[json, 0]];
    const visited = new Set();
    let loose = null;
    while (queue.length) {
      const [node, depth] = queue.shift();
      if (!isObj(node) || visited.has(node) || depth > 10) continue;
      visited.add(node);
      const job = jobOf(node);
      if (job) {
        if (node.buyer) return { base: node, job };
        if (!loose) loose = { base: node, job };
      }
      for (const key of Object.keys(node)) {
        const child = node[key];
        if (child && typeof child === 'object') queue.push([Array.isArray(child) ? { list: child } : child, depth + 1]);
      }
    }
    return loose;
  }

  /** The first object under this key anywhere in the answer. */
  function findKey(json, key, depth = 10) {
    const queue = [[json, 0]];
    while (queue.length) {
      const [node, d] = queue.shift();
      if (!node || typeof node !== 'object' || d > depth) continue;
      if (!Array.isArray(node) && node[key] !== undefined && node[key] !== null) return node[key];
      for (const child of Array.isArray(node) ? node.slice(0, 50) : Object.values(node)) if (child && typeof child === 'object') queue.push([child, d + 1]);
    }
    return null;
  }

  /** The buyer, with Upwork's `info` part brought up: { stats, location, company, jobs, avgHourlyJobsRate… }. */
  function buyerOf(base, json) {
    const raw = (isObj(base.buyer) && base.buyer) || findKey(json, 'buyer') || {};
    const info = isObj(raw.info) ? raw.info : {};
    return { ...info, ...raw, stats: { ...(info.stats || {}), ...(raw.stats || {}) }, location: raw.location || info.location, company: raw.company || info.company, jobs: raw.jobs || info.jobs };
  }

  const HISTORY_ITEM = (e) => isObj(e) && (isObj(e.feedbackToClient) || isObj(e.contractorInfo) || isObj(e.freelancerFeedback) || isObj(e.feedbackToBuyer));

  /** The client's history list in an answer: `workHistory`, else any list of past contracts with feedback. */
  function historyList(json) {
    const named = findKey(json, 'workHistory');
    if (Array.isArray(named)) return named;
    if (isObj(named)) for (const v of Object.values(named)) if (Array.isArray(v) && v.some(HISTORY_ITEM)) return v;
    const queue = [[json, 0]];
    while (queue.length) {
      const [node, d] = queue.shift();
      if (!node || typeof node !== 'object' || d > 10) continue;
      if (Array.isArray(node)) {
        if (node.length && node.filter(HISTORY_ITEM).length >= Math.ceil(node.length / 2)) return node;
        for (const item of node.slice(0, 50)) queue.push([item, d + 1]);
        continue;
      }
      for (const child of Object.values(node)) if (child && typeof child === 'object') queue.push([child, d + 1]);
    }
    return [];
  }

  /** Each past contract: { title, review (the freelancer's, about the client), freelancer, score, toFreelancer (the client's, about them), toScore, from, to }. */
  function historyFrom(json) {
    return historyList(json)
      .filter(isObj)
      .map((e) => ({
        title: clean(pick(e, 'jobInfo.title', 'title', 'jobTitle')) || '',
        review: clean(pick(e, 'feedbackToClient.comment', 'feedbackToClient.feedback', 'freelancerFeedback.comment', 'feedbackToBuyer.comment')) || '',
        freelancer: clean(pick(e, 'contractorInfo.contractorName', 'contractorInfo.name', 'freelancer.name', 'contractorName')) || '',
        score: Number(pick(e, 'feedbackToClient.score', 'freelancerFeedback.score')) || null,
        toFreelancer: clean(pick(e, 'feedback.comment', 'clientFeedback.comment')) || '',
        toScore: Number(pick(e, 'feedback.score', 'clientFeedback.score')) || null,
        from: clean(String(pick(e, 'startDate', 'contractStartDate') || '')),
        to: clean(String(pick(e, 'endDate', 'contractEndDate') || '')),
      }));
  }

  const month = (v) => {
    const iso = isoDate(v);
    return iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  };

  /** The client's history as the job page shows it, for the quick find's question (never kept). */
  function historyText(history) {
    if (!history.length) return null;
    const lines = ["Client's recent history"];
    for (const h of history.slice(0, 30)) {
      lines.push(h.title || 'A job');
      const when = [month(h.from), month(h.to)].filter(Boolean).join(' - ');
      if (when) lines.push(when);
      lines.push(h.review || 'No feedback given');
      if (h.freelancer) lines.push(`To freelancer: ${h.freelancer}`);
      if (h.toFreelancer) lines.push(h.toFreelancer);
    }
    return lines.join('\n');
  }

  /** The client's box as the job page shows it, for the quick find's question (never kept). */
  function aboutText(job) {
    const lines = ['About the client'];
    if (job.clientPaymentVerified !== undefined && job.clientPaymentVerified !== null) lines.push(job.clientPaymentVerified ? 'Payment method verified' : 'Payment method not verified');
    if (job.clientRating) lines.push(`Rating ${job.clientRating}${job.clientReviews ? ` of ${job.clientReviews} reviews` : ''}`);
    const place = [job.clientCountry, job.clientCity].filter(Boolean).join(', ');
    if (place) lines.push(place);
    if (job.clientJobsPosted !== null && job.clientJobsPosted !== undefined) lines.push(`${job.clientJobsPosted} jobs posted${job.clientHireRate !== null && job.clientHireRate !== undefined ? `, ${job.clientHireRate}% hire rate` : ''}`);
    if (job.clientSpent) lines.push(`$${job.clientSpent} total spent${job.clientHires ? `, ${job.clientHires} hires` : ''}`);
    if (job.clientAvgHourly) lines.push(`$${job.clientAvgHourly} /hr avg hourly rate paid${job.clientHours ? `, ${job.clientHours} hours` : ''}`);
    if (job.clientIndustry) lines.push(job.clientIndustry);
    if (job.clientCompanySize) lines.push(job.clientCompanySize);
    if (job.clientCompany) lines.push(job.clientCompany);
    if (job.clientMemberSince) lines.push(`Member since ${job.clientMemberSince}`);
    return lines.length > 1 ? lines.join('\n') : null;
  }

  /** The client's history added to a details result (from the details answer itself, or a request of its own). */
  function withHistory(d, history) {
    if (!history.length) return d;
    const job = { ...d.job };
    // 2.6.0: who the client is is read on romva from each review and its freelancer (PLAN.md section 3 B).
    const historyItems = history
      .filter((h) => h.review)
      .slice(0, 30)
      .map((h) => ({ review: String(h.review).slice(0, 3000), freelancer: h.freelancer ? String(h.freelancer).slice(0, 100) : null }));
    const dates = (h) => [month(h.from), month(h.to)].filter(Boolean).join(' - ') || null;
    // 3.1.3: both reviews of each past job, marked apart, for romva to keep (never for finding the contact).
    const pastJobs = P.pastJobsForRomva(
      history.map((h) => ({ title: h.title, dates: dates(h), freelancer: h.freelancer, byFreelancer: { rating: h.score, review: h.review }, byClient: { rating: h.toScore, review: h.toFreelancer } })),
    );
    // 2.3.1: the freelancers' reviews of the client, for "Copy reviews" (never the client's own of them).
    const theirs = history
      .filter((h) => h.review)
      .map((h) => ({ title: h.title, dates: dates(h), freelancer: h.freelancer, rating: h.score ? String(h.score) : null, review: h.review }));
    return { ...d, job, context: { ...d.context, reviews: historyText(history), freelancerReviews: P.freelancerReviewsText(theirs), historyItems, pastJobs }, reviews: history.length };
  }

  /**
   * One job's details answer → { job: romva's fields, context: { about, reviews }, extras, reviews }
   * or null. jobAuthDetails (as Upwork's web app is known to ask it): `opening` with its
   * `description`, `info` { ciphertext, id, type, title, premium… }, `sandsData` (skills),
   * `clientActivity`, `extendedBudgetInfo`, `engagementDuration`; `questions` and
   * `qualifications` next to `opening`; `buyer` { location, stats, company, jobs,
   * avgHourlyJobsRate } (or under `buyer.info`). Older shapes (`opening.job`, `job`) are read too.
   */
  function detailsFrom(json) {
    const found = detailsRoot(json);
    if (!found) return null;
    const { base } = found;
    const opening = isObj(base.opening) ? base.opening : {};
    const raw = found.job;
    const info = (isObj(raw.info) && raw.info) || (isObj(opening.info) && opening.info) || {};
    const job = { ...info, ...opening, ...raw };
    job.title = raw.title || opening.title || info.title || null;
    job.ciphertext = jobIdIn(raw, 1) || jobIdIn(opening, 1) || jobIdIn(info, 0) || jobIdIn(base, 2) || null;
    job.questions = raw.questions || opening.questions || base.questions || null;
    job.qualifications = raw.qualifications || opening.qualifications || base.qualifications || null;
    job.clientActivity = raw.clientActivity || opening.clientActivity || base.clientActivity || findKey(json, 'clientActivity');
    if (job.isPremium === undefined && typeof info.premium === 'boolean') job.isPremium = info.premium;
    const buyer = buyerOf(base, json);
    const sands = base.sands || opening.sands || opening.sandsData || raw.sandsData || findKey(json, 'sandsData') || findKey(json, 'sands') || {};
    const state = { job, buyer, sands, connects: base.connects, applicationContext: base.applicationContext };
    const fields = P.fromState(state);
    // userJobSearch-like names the state reader does not know.
    const more = fromSearchResult({ ...job, title: job.title || fields.title, ciphertext: fields.upworkId || job.ciphertext });
    const out = Object.fromEntries(Object.entries({ ...(more || {}), ...fields }).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
    delete out.uid;
    delete out.extras;
    if (more?.skills?.length || fields.skills?.length) out.skills = [...new Set([...(fields.skills || []), ...(more?.skills || [])])];
    const industry = clean(pick(buyer, 'company.profile.industry', 'company.industry', 'industry'));
    const size = clean(String(pick(buyer, 'company.profile.size', 'company.size', 'companySize') ?? ''));
    if (industry) out.clientIndustry = industry;
    if (size) out.clientCompanySize = /^\d+$/.test(size) ? `${size} people` : size;
    const where = locationLimitOf(job.qualifications, base.workLocation);
    if (where) out.locationLimit = where;
    const questions = P.questionsFromState(state);
    if (questions) out.screeningQuestions = questions;
    const extras = { ...P.extrasFromState(state) };
    if (isObj(job.qualifications)) extras.qualificationsRead = true;
    const result = { job: out, context: { about: aboutText(out), reviews: null }, extras, reviews: 0 };
    return withHistory(result, historyFrom(json));
  }

  const US_NAMES = /^(?:us|usa|u\.s\.a?\.?|united states(?: of america)?)$/i;

  /**
   * 2.0.9: where the freelancer must be, as the job page says it ("Worldwide", "U.S. only", "Only
   * freelancers located in …"), from jobAuthDetails' `qualifications` (countries, regions, states,
   * location) and `workLocation` (on-site jobs). Qualifications with none of them: "Worldwide".
   * No qualifications in the answer: null (not known).
   */
  function locationLimitOf(q, work) {
    const names = [];
    const add = (v) => {
      for (const x of Array.isArray(v) ? v : [v]) {
        const name = clean(typeof x === 'string' ? x : pick(x, 'name', 'prefLabel', 'label', 'country'));
        if (name && !names.includes(name)) names.push(name);
      }
    };
    if (isObj(q)) {
      add(q.countries || []);
      add(q.regions || []);
      add(q.states || []);
      if (isObj(q.location)) add([q.location.state, q.location.country].filter(Boolean));
    }
    if (isObj(work)) add([work.onSiteCity, work.onSiteState, work.onSiteCountry].filter(Boolean));
    if (names.length) return names.every((n) => US_NAMES.test(n)) ? 'U.S. only' : `Only freelancers located in ${names.join(', ')}`;
    if (!isObj(q)) return null;
    // Location ids only (no names): not known.
    if (Array.isArray(q.locations) && q.locations.length) return null;
    return 'Worldwide';
  }

  /** 2.0.9: the Connects a proposal costs, from a gql-query-get-connects-data answer (null: not in it). */
  function connectsFrom(json) {
    const price = findKey(json, 'pricingJobPost') || findKey(json, 'jobConnectsPriceFreelancer');
    const raw = isObj(price) ? price.price : price;
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }

  /** The job's number, as the connects query wants it: "~022130…" → "2130…". */
  const jobNumber = (id) => String(id || '').replace(/^~0\d/, '');

  /**
   * 2.0.9: the details Upwork's own answer has empty for this job (so nobody could read them): the
   * other pay type's budget, no rate range set, a client with no city, company name, average rate,
   * rating or reviews to take a name from, no activity counted yet. The live test tells these
   * apart from the details betaU did not read.
   */
  function emptyAtUpwork(json) {
    const found = detailsRoot(json);
    const d = found && detailsFrom(json);
    if (!d) return [];
    const job = found.job;
    const opening = isObj(found.base.opening) ? found.base.opening : {};
    const buyer = buyerOf(found.base, json);
    const none = (v) => v === null || v === undefined || v === '' || Number(v) === 0;
    const out = [];
    const ext = pick(job, 'extendedBudgetInfo') || pick(opening, 'extendedBudgetInfo') || {};
    if (d.job.payType === 'hourly') {
      out.push('fixedBudget');
      if (none(ext.hourlyBudgetMin)) out.push('hourlyMin');
      if (none(ext.hourlyBudgetMax)) out.push('hourlyMax');
    } else if (d.job.payType === 'fixed') {
      out.push('hourlyMin', 'hourlyMax');
      if (none(pick(job, 'budget.amount') ?? pick(opening, 'budget.amount'))) out.push('fixedBudget');
    }
    if (none(pick(buyer, 'location.city'))) out.push('clientCity');
    if (none(pick(buyer, 'company.name'))) out.push('clientCompany');
    if (none(pick(buyer, 'avgHourlyJobsRate.amount'))) out.push('clientAvgHourly');
    if (none(pick(buyer, 'stats.score'))) out.push('clientRating');
    if (!historyFrom(json).some((h) => h.review)) out.push('clientName');
    const activity = pick(job, 'clientActivity') || findKey(json, 'clientActivity');
    if (isObj(activity)) {
      if (activity.totalInvitedToInterview === null || activity.totalInvitedToInterview === undefined) out.push('interviewing');
      if (activity.invitationsSent === null || activity.invitationsSent === undefined) out.push('invitesSent');
    }
    return out;
  }

  /** How much a details answer holds (the richest request is the one used): job text, client, history. */
  function detailsScore(d) {
    if (!d || !d.job || !d.job.title) return 0;
    const j = d.job;
    return 1 + (j.description ? 2 : 0) + (j.clientCountry ? 1 : 0) + (j.clientSpent !== undefined ? 1 : 0) + (j.clientCity ? 1 : 0) + (j.clientJobsPosted !== undefined ? 1 : 0) + (d.reviews ? 3 : 0);
  }

  /**
   * The ids a details answer names, by where they are: the job's (`job.id`, `job.uid`) and the
   * client's (every id under `buyer`). A history request recorded for one job is made for another
   * by putting the new answer's ids where the old ones were (swapRefs).
   */
  function refsOf(json) {
    const out = {};
    const found = detailsRoot(json);
    if (!found) return out;
    const d = detailsFrom(json);
    if (d?.job?.upworkId) {
      out['job.id'] = d.job.upworkId;
      const n = d.job.upworkId.replace(/^~0\d/, '');
      if (/^\d{6,}$/.test(n)) out['job.uid'] = n;
    }
    // `buyer.info.company` and `buyer.company` are the same place (two shapes of one answer).
    const walk = (node, path, depth) => {
      if (!isObj(node) || depth > 4) return;
      for (const [key, v] of Object.entries(node)) {
        const at = key === 'info' ? path : `${path}.${key}`;
        if ((typeof v === 'string' || typeof v === 'number') && /(^id$|uid$|Id$|cipher|rid$)/i.test(key) && String(v).length >= 6) out[at] = String(v);
        else if (isObj(v)) walk(v, at, depth + 1);
      }
    };
    walk(found.base.buyer || findKey(json, 'buyer'), 'buyer', 0);
    return out;
  }

  /** Which of these ids a recorded request carries: { path: value } (none: {}). */
  function refsIn(rec, refs) {
    const where = `${decodeURIComponentSafe(rec.url || '')}\n${rec.body || ''}`.toLowerCase();
    const out = {};
    for (const [path, value] of Object.entries(refs || {})) if (value && where.includes(String(value).toLowerCase())) out[path] = value;
    return out;
  }

  /** A recorded request with its ids (refsIn) changed to another answer's: null when one is missing there. */
  function swapRefs(rec, used, refs) {
    const pairs = Object.entries(used || {});
    if (!pairs.length) return null;
    let url = String(rec.url || '');
    let body = typeof rec.body === 'string' ? rec.body : '';
    for (const [path, old] of pairs) {
      const now = refs[path];
      if (!now) return null;
      const re = new RegExp(escapeRe(old), 'gi');
      body = body.replace(re, now);
      url = url.replace(new RegExp(escapeRe(old).replace('~', '(?:~|%7E)'), 'gi'), (m) => (m[0] === '%' ? `%7E${now.slice(1)}` : now));
    }
    return { ...rec, url, body: rec.body === null || rec.body === undefined ? rec.body : body };
  }

  const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function decodeURIComponentSafe(s) {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  }

  /**
   * A list request asked again from its first page, with as many as Upwork's own page offers (50):
   * a recorded search on page 2, or 10 a page, would miss new jobs. Unchanged when its body is not JSON.
   */
  function firstPage(rec, count = 50) {
    if (!rec || typeof rec.body !== 'string') return rec;
    let parsed;
    try {
      parsed = JSON.parse(rec.body);
    } catch {
      return rec;
    }
    let changed = false;
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 8) return;
      if (isObj(node.paging)) {
        const pg = node.paging;
        if (typeof pg.offset === 'number' && pg.offset !== 0) {
          pg.offset = 0;
          changed = true;
        }
        if (typeof pg.count === 'number' && pg.count < count) {
          pg.count = count;
          changed = true;
        }
      }
      for (const v of Object.values(node)) walk(v, depth + 1);
    };
    walk(parsed, 0);
    return changed ? { ...rec, body: JSON.stringify(parsed) } : rec;
  }

  /** The order a recorded search asks for ("recency", "relevance+desc"…), or '' when it does not say. */
  function sortOf(rec) {
    const m = String(rec?.body || '').match(/"sort"\s*:\s*"([^"]{1,60})"/i) || decodeURIComponentSafe(String(rec?.url || '')).match(/[?&]sort=([^&]{1,60})/i);
    return m ? m[1] : '';
  }

  // ------------------------------------------------------------------ sending a recorded request again

  /**
   * The details request recorded for one job, made for another: every job id in it (~01…, and its
   * number when Upwork sent that) becomes the wanted job's. { url, body } or null when it cannot be
   * done (no id in the request, or a number asked for and the wanted job's number unknown).
   */
  function swapJobId(rec, target) {
    if (!rec || !target || !target.id) return null;
    const url = String(rec.url || '');
    const body = typeof rec.body === 'string' ? rec.body : '';
    // A GET request carries its variables in the address, its "~" written "%7E".
    const where = `${decodeURIComponentSafe(url)}\n${body}`;
    const ids = [...new Set((where.match(JOB_ID_ALL) || []).map((s) => s.toLowerCase()))];
    // The job's number: "~022129295397759141929" ↔ "2129295397759141929".
    const numbers = new Set(ids.map((id) => id.replace(/^~0\d/, '')).filter((n) => /^\d{6,}$/.test(n)));
    for (const m of body.matchAll(/"(?:id|uid|jobId|jobUid|openingId|openingUid|recno)"\s*:\s*"?(\d{15,22})"?/gi)) numbers.add(m[1]);
    if (!ids.length && !numbers.size) return null;
    const wantNumber = target.uid || String(target.id).replace(/^~0\d/, '');
    if (numbers.size && !/^\d{6,}$/.test(wantNumber)) return null;
    const swap = (s) => {
      let out = s;
      // "~" may be written "%7E" in an address (encodeURIComponent leaves "~" as it is).
      for (const id of ids) out = out.replace(new RegExp(escapeRe(id).replace('~', '(~|%7E)'), 'gi'), (_m, tilde) => (tilde === '~' ? target.id : `%7E${target.id.slice(1)}`));
      for (const n of numbers) out = out.replace(new RegExp(`(^|[^\\d])${n}(?!\\d)`, 'g'), `$1${wantNumber}`);
      return out;
    };
    return { ...rec, url: swap(url), body: body ? swap(body) : rec.body };
  }

  /** A short copy of an answer to keep (betaU's log of Upwork's shapes): lists cut to 3, texts to 400 signs. */
  function sample(value, depth = 0) {
    if (value === null || typeof value !== 'object') return typeof value === 'string' ? value.slice(0, 400) : value;
    if (depth > 14) return '…';
    if (Array.isArray(value)) return value.slice(0, 3).map((v) => sample(v, depth + 1)).concat(value.length > 3 ? [`… ${value.length} in all`] : []);
    const out = {};
    for (const key of Object.keys(value).slice(0, 120)) out[key] = sample(value[key], depth + 1);
    return out;
  }

  /**
   * What a recorded request is: 'search' (a list of jobs), 'details' (one job with its client),
   * 'history' (the client's past contracts, when Upwork asks them apart) or 'other'.
   */
  function kindOf(alias, json) {
    if (!json || typeof json !== 'object') return 'other';
    const named = String(alias || '');
    const details = detailsFrom(json);
    if (details && details.job.title && !/search|feed/i.test(named) && (/detail/i.test(named) || (details.job.description && (details.job.clientCountry || details.job.clientSpent !== undefined || details.reviews)))) {
      return 'details';
    }
    if (!/search|feed/i.test(named) && historyFrom(json).some((h) => h.review || h.freelancer)) return 'history';
    if (/similar|other|related|saved|recommend/i.test(named)) return 'other';
    return searchJobsFrom(json).length ? 'search' : 'other';
  }

  /**
   * 2.0.2: Upwork's search settings (userJobSearch's `requestVariables`) from a search page's address,
   * as the page itself sends them (seen 2026-12-07): amount → budget, category2_uid, subcategory2_uid,
   * t (0 hourly, 1 fixed) → jobType, q → userQuery, sort; first page of 50. The other filters in the
   * address are named after Upwork's own facets (contractor_tier → contractorTier …): sent the same
   * way, and listed in `guessed` until a live answer shows they work. { variables, guessed }.
   */
  const SURE = {
    amount: (v) => ({ budget: v.split(',').filter(Boolean) }),
    category2_uid: (v) => ({ category2Uid: v.split(',').filter(Boolean) }),
    subcategory2_uid: (v) => ({ subcategory2Uid: v.split(',').filter(Boolean) }),
    t: (v) => ({ jobType: v.split(',').map((x) => (x === '0' ? 'hourly' : x === '1' ? 'fixed' : x)).filter(Boolean) }),
    q: (v) => ({ userQuery: v }),
    sort: (v) => ({ sort: v }),
  };
  const GUESSED = {
    contractor_tier: 'contractorTier', duration_v3: 'durationV3', workload: 'workload', client_hires: 'clientHires',
    proposals: 'proposals', payment_verified: 'paymentVerified', contract_to_hire: 'contractToHire', previous_clients: 'previousClients',
  };
  const IGNORED = /^(per_page|page|nbs|jobs_feed|is_sts_vector_search_result|nav_dir|pageTitle|_modalInfo|from_recent_search)$/;
  function searchVariablesFromUrl(url) {
    const requestVariables = { highlight: true, paging: { offset: 0, count: 50 }, hiringNow: false };
    const guessed = [];
    const ignored = [];
    let u;
    try {
      u = new URL(url);
    } catch {
      return { variables: { requestVariables, includeUpworkNowJobDetails: true }, guessed, ignored };
    }
    for (const [key, raw] of u.searchParams) {
      const value = String(raw);
      if (SURE[key]) Object.assign(requestVariables, SURE[key](value));
      else if (GUESSED[key]) {
        requestVariables[GUESSED[key]] = key === 'payment_verified' ? ['verified'] : value.split(',').filter(Boolean);
        guessed.push(key);
      } else if (!IGNORED.test(key)) ignored.push(key);
    }
    if (!requestVariables.sort) requestVariables.sort = 'recency';
    return { variables: { requestVariables, includeUpworkNowJobDetails: true }, guessed, ignored };
  }

  root.BetaUApi = { aliasOf, jobIdIn, searchJobsFrom, fromSearchResult, errorsOf, detailsFrom, locationLimitOf, connectsFrom, jobNumber, emptyAtUpwork, detailsScore, historyFrom, withHistory, refsOf, refsIn, swapRefs, swapJobId, firstPage, sortOf, sample, kindOf, historyText, searchVariablesFromUrl };
})(typeof globalThis !== 'undefined' ? globalThis : self);
