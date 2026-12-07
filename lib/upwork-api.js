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

  /** The part of a details answer that holds the job: { base, job } or null. */
  function detailsRoot(json) {
    const queue = [[json, 0]];
    const visited = new Set();
    let loose = null;
    while (queue.length) {
      const [node, depth] = queue.shift();
      if (!isObj(node) || visited.has(node) || depth > 10) continue;
      visited.add(node);
      const job = pick(node, 'opening.job') || (isObj(node.job) ? node.job : null) || (isObj(node.opening) && (node.opening.description || node.opening.title) ? node.opening : null);
      if (job && (typeof job.description === 'string' || typeof (job.title ?? pick(job, 'info.title')) === 'string')) {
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

  /** Each entry of the client's history: { title, review (the freelancer's, about the client), freelancer, score, from, to }. */
  function historyOf(base, json) {
    const list = pick(base, 'buyer.workHistory', 'workHistory') || findKey(json, 'workHistory') || [];
    if (!Array.isArray(list)) return [];
    return list.filter(isObj).map((e) => ({
      title: clean(pick(e, 'jobInfo.title', 'title', 'jobTitle')) || '',
      review: clean(pick(e, 'feedbackToClient.comment', 'feedbackToClient.feedback', 'freelancerFeedback.comment', 'feedbackToBuyer.comment')) || '',
      freelancer: clean(pick(e, 'contractorInfo.contractorName', 'contractorInfo.name', 'freelancer.name', 'contractorName')) || '',
      score: Number(pick(e, 'feedbackToClient.score', 'freelancerFeedback.score')) || null,
      toFreelancer: clean(pick(e, 'feedback.comment', 'clientFeedback.comment')) || '',
      from: clean(String(pick(e, 'startDate') || '')),
      to: clean(String(pick(e, 'endDate') || '')),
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

  /**
   * One job's details answer → { job: romva's fields, context: { about, reviews }, extras } or null.
   * The job sits under `opening.job` (jobAuthDetails) or `job`, the client under `buyer` (its
   * `info` brought up), the client's history under `workHistory`.
   */
  function detailsFrom(json) {
    const found = detailsRoot(json);
    if (!found) return null;
    const { base } = found;
    const opening = isObj(base.opening) ? base.opening : {};
    const job = { ...opening, ...found.job, clientActivity: found.job.clientActivity || opening.clientActivity || base.clientActivity || findKey(json, 'clientActivity') };
    if (!job.ciphertext) job.ciphertext = jobIdIn(found.job) || jobIdIn(opening) || jobIdIn(base) || null;
    const buyer = buyerOf(base, json);
    const state = { job, buyer, sands: base.sands || opening.sands || findKey(json, 'sands') || {}, connects: base.connects, applicationContext: base.applicationContext };
    const fields = P.fromState(state);
    // userJobSearch-like names the state reader does not know.
    const more = fromSearchResult({ ...found.job, title: found.job.title || fields.title, ciphertext: fields.upworkId || job.ciphertext });
    const out = Object.fromEntries(Object.entries({ ...(more || {}), ...fields }).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
    delete out.uid;
    delete out.extras;
    if (more?.skills?.length || fields.skills?.length) out.skills = [...new Set([...(fields.skills || []), ...(more?.skills || [])])];
    const industry = clean(pick(buyer, 'company.profile.industry', 'company.industry', 'industry'));
    const size = clean(String(pick(buyer, 'company.profile.size', 'company.size', 'companySize') ?? ''));
    if (industry) out.clientIndustry = industry;
    if (size) out.clientCompanySize = /^\d+$/.test(size) ? `${size} people` : size;
    const questions = P.questionsFromState(state);
    if (questions) out.screeningQuestions = questions;
    const history = historyOf(base, json);
    const reviews = history.map((h) => h.review).filter(Boolean);
    const names = P.namesFromReviews(reviews, history.map((h) => h.freelancer));
    if (names.length) {
      out.clientNames = names;
      out.clientName = names[0];
    }
    const extras = { ...P.extrasFromState(state) };
    if (isObj(job.qualifications)) extras.qualificationsRead = true;
    return { job: out, context: { about: aboutText(out), reviews: historyText(history) }, extras, reviews: history.length };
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
    const where = `${url}\n${body}`;
    const ids = [...new Set((where.match(JOB_ID_ALL) || []).map((s) => s.toLowerCase()))];
    // The job's number: "~022129295397759141929" ↔ "2129295397759141929".
    const numbers = new Set(ids.map((id) => id.replace(/^~0\d/, '')).filter((n) => /^\d{6,}$/.test(n)));
    for (const m of body.matchAll(/"(?:id|uid|jobId|jobUid|openingId|openingUid|recno)"\s*:\s*"?(\d{15,22})"?/gi)) numbers.add(m[1]);
    if (!ids.length && !numbers.size) return null;
    const wantNumber = target.uid || String(target.id).replace(/^~0\d/, '');
    if (numbers.size && !/^\d{6,}$/.test(wantNumber)) return null;
    const swap = (s) => {
      let out = s;
      for (const id of ids) out = out.replace(new RegExp(id.replace(/[~]/g, '\\~'), 'gi'), target.id);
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

  /** What a recorded request is: 'search' (a list of jobs), 'details' (one job with its client) or 'other'. */
  function kindOf(alias, json) {
    if (!json || typeof json !== 'object') return 'other';
    const named = String(alias || '');
    const details = detailsFrom(json);
    if (details && details.job.title && (/detail/i.test(named) || (details.job.description && (details.job.clientCountry || details.job.clientSpent !== undefined || details.reviews)))) {
      if (!/search|feed/i.test(named)) return 'details';
    }
    if (/similar|other|related|saved|recommend/i.test(named)) return 'other';
    return searchJobsFrom(json).length ? 'search' : 'other';
  }

  root.BetaUApi = { aliasOf, jobIdIn, searchJobsFrom, fromSearchResult, errorsOf, detailsFrom, swapJobId, sample, kindOf, historyText };
})(typeof globalThis !== 'undefined' ? globalThis : self);
