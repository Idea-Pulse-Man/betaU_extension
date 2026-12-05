/*
 * betaU: reading an Upwork job into the fields romva keeps.
 *
 * Two sources, merged (Upwork's own page data first, the visible text to fill
 * what it lacks):
 *   - fromState(state): the job page's Nuxt state (window.__NUXT__), read in
 *     the page's own world by the background (grabState below).
 *   - fromText(text): the page's visible text ("Proposals: 10 to 15",
 *     "$45.00 - $70.00 Hourly", "Payment method verified", ...).
 *
 * Pure functions: loaded by the content script and by the background worker
 * (importScripts), and by test/parse.test.mjs in Node.
 */
(function (root) {
  'use strict';

  const JOB_ID_RE = /~0[0-9a-z]{8,40}/i;

  /** Upwork's job id (`~01…` / `~02…`) from a link or a path, or null. */
  function jobIdFrom(url) {
    if (!url) return null;
    const match = String(url).match(JOB_ID_RE);
    return match ? match[0].toLowerCase() : null;
  }

  function jobUrl(id) {
    return `https://www.upwork.com/jobs/${id}`;
  }

  const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
  const nonEmpty = (value) => (value === undefined || value === null || value === '' ? null : value);

  /** "$1,234.50" → 1234.5; "$10K" → 10000; "$1.2M" → 1200000. */
  function money(text) {
    if (text === undefined || text === null) return null;
    if (typeof text === 'number') return Number.isFinite(text) ? text : null;
    const match = String(text).replace(/,/g, '').match(/\$?\s*([\d.]+)\s*([KkMm])?/);
    if (!match) return null;
    let value = Number(match[1]);
    if (!Number.isFinite(value)) return null;
    const unit = (match[2] || '').toUpperCase();
    if (unit === 'K') value *= 1_000;
    if (unit === 'M') value *= 1_000_000;
    return Math.round(value * 100) / 100;
  }

  function int(value) {
    if (value === undefined || value === null || value === '') return null;
    const n = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n) : null;
  }

  /** Upwork's tiers for how many have applied, from an exact count. */
  function proposalsTier(count) {
    const n = int(count);
    if (n === null) return null;
    if (n < 5) return 'Less than 5';
    if (n < 10) return '5 to 10';
    if (n < 15) return '10 to 15';
    if (n < 20) return '15 to 20';
    if (n < 50) return '20 to 50';
    return '50+';
  }

  /** "3 hours ago" / "yesterday" / "2 weeks ago" → an ISO time, from `now`. */
  function postedFromAgo(text, now = Date.now()) {
    const t = clean(text).toLowerCase();
    if (!t) return null;
    if (/just now|moments? ago|seconds? ago/.test(t)) return new Date(now).toISOString();
    if (/yesterday/.test(t)) return new Date(now - 86_400_000).toISOString();
    const match = t.match(/(\d+|an?|one)\s*(minute|min|hour|day|week|month|year)s?\s*ago/);
    if (!match) return null;
    const n = /^\d+$/.test(match[1]) ? Number(match[1]) : 1;
    const unit = { minute: 60_000, min: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 2_592_000_000, year: 31_536_000_000 }[match[2]];
    return new Date(now - n * unit).toISOString();
  }

  function isoDate(value) {
    if (!value) return null;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
  }

  /** "Mon YYYY" for a client's member-since date. */
  function monthYear(value) {
    const iso = isoDate(value);
    if (!iso) return clean(value) || null;
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }

  const LEVELS = { 1: 'Entry level', 2: 'Intermediate', 3: 'Expert' };
  function experience(value) {
    if (value === undefined || value === null || value === '') return null;
    if (LEVELS[value]) return LEVELS[value];
    const t = String(value).toLowerCase();
    if (t.includes('entry')) return 'Entry level';
    if (t.includes('intermediate')) return 'Intermediate';
    if (t.includes('expert')) return 'Expert';
    return clean(String(value)) || null;
  }

  // ------------------------------------------------------------------ the page's own data

  /** The first value found at any of these dotted paths. */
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

  function skillNames(list) {
    if (!Array.isArray(list)) return [];
    return list
      .map((s) => (typeof s === 'string' ? s : pick(s, 'prefLabel', 'name', 'prettyName', 'skill.prefLabel', 'skill.name')))
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim());
  }

  /**
   * From the job page's state: `{ job, buyer, sands, ... }` as grabState found
   * it. Upwork has renamed these before, so each field tries the names known.
   */
  function fromState(state) {
    if (!state || typeof state !== 'object') return {};
    const job = state.job || state.jobDetails || state;
    const buyer = state.buyer || job.buyer || state.client || {};
    const sands = state.sands || job.sands || {};
    const activity = job.clientActivity || state.clientActivity || {};

    const typeRaw = pick(job, 'type', 'jobType', 'contractType', 'engagementType');
    let payType = null;
    const t = String(typeRaw ?? '').toLowerCase();
    if (typeRaw === 1 || t === 'fixed' || t.includes('fixed')) payType = 'fixed';
    else if (typeRaw === 2 || t === 'hourly' || t.includes('hourly')) payType = 'hourly';
    const hourlyMin = money(pick(job, 'extendedBudgetInfo.hourlyBudgetMin', 'hourlyBudgetMin', 'hourlyBudget.min', 'hourlyRate.min'));
    const hourlyMax = money(pick(job, 'extendedBudgetInfo.hourlyBudgetMax', 'hourlyBudgetMax', 'hourlyBudget.max', 'hourlyRate.max'));
    const fixed = money(pick(job, 'budget.amount', 'amount.amount', 'fixedPrice.amount', 'budget'));
    if (!payType) payType = hourlyMin || hourlyMax ? 'hourly' : fixed ? 'fixed' : null;

    const skills = [
      ...skillNames(pick(sands, 'ontologySkills', 'skills') || []),
      ...skillNames(pick(sands, 'additionalSkills') || []),
      ...skillNames(pick(job, 'skills', 'attrs', 'ontologySkills') || []),
    ];

    const postedCount = int(pick(buyer, 'jobs.postedCount', 'stats.jobsPosted', 'jobsPosted'));
    const hires = int(pick(buyer, 'stats.totalJobsWithHires', 'stats.hires', 'stats.totalAssignments', 'hires'));
    let hireRate = int(pick(buyer, 'stats.hireRate', 'hireRate'));
    if (hireRate === null && postedCount && hires !== null) hireRate = Math.min(100, Math.round((hires / postedCount) * 100));

    const verifiedRaw = pick(buyer, 'isPaymentMethodVerified', 'paymentVerificationStatus', 'paymentVerified', 'isPaymentVerified');
    const paymentVerified =
      verifiedRaw === null ? null : verifiedRaw === true || verifiedRaw === 1 || /verified/i.test(String(verifiedRaw)) && !/not/i.test(String(verifiedRaw));

    const ciphertext = jobIdFrom(pick(job, 'ciphertext', 'uid', 'id', 'jobId'));

    return {
      upworkId: ciphertext,
      title: clean(pick(job, 'title')) || null,
      description: typeof pick(job, 'description') === 'string' ? String(pick(job, 'description')).trim() : null,
      category: clean(pick(job, 'category.name', 'occupation.prefLabel', 'categoryGroup.name', 'category')) || null,
      skills: [...new Set(skills)],
      experienceLevel: experience(pick(job, 'contractorTier', 'experienceLevel', 'tier')),
      duration: clean(pick(job, 'durationLabel', 'duration.label', 'engagementDuration.label', 'duration')) || null,
      workload: clean(pick(job, 'engagement', 'workload', 'hoursPerWeek')) || null,
      postedAt: isoDate(pick(job, 'postedOn', 'publishTime', 'createdOn', 'publishedOn')),
      payType,
      hourlyMin,
      hourlyMax,
      fixedBudget: payType === 'fixed' ? fixed : null,
      proposals: proposalsTier(pick(activity, 'totalApplicants', 'applicants')) || clean(pick(job, 'proposalsTier')) || null,
      interviewing: int(pick(activity, 'totalInvitedToInterview', 'interviewing')),
      invitesSent: int(pick(activity, 'invitationsSent', 'invitesSent')),
      connects: int(pick(state, 'connects.requiredConnects', 'connectPrice', 'job.connectPrice', 'applicationContext.connectPrice')),
      clientCountry: clean(pick(buyer, 'location.country', 'country')) || null,
      clientCity: clean(pick(buyer, 'location.city', 'city')) || null,
      clientRating: (() => {
        const r = Number(pick(buyer, 'stats.score', 'rating', 'stats.rating'));
        return Number.isFinite(r) && r > 0 ? Math.round(r * 100) / 100 : null;
      })(),
      clientReviews: int(pick(buyer, 'stats.feedbackCount', 'reviews', 'stats.reviews')),
      clientSpent: money(pick(buyer, 'stats.totalCharges.amount', 'totalSpent', 'stats.totalSpent')),
      clientHires: hires,
      clientJobsPosted: postedCount,
      clientHireRate: hireRate,
      clientPaymentVerified: paymentVerified,
      clientMemberSince: monthYear(pick(buyer, 'company.contractDate', 'memberSince', 'createdOn')),
      clientAvgHourly: money(pick(buyer, 'avgHourlyJobsRate.amount', 'stats.avgHourlyJobsRate.amount', 'avgHourlyRate')),
      clientCompany: clean(pick(buyer, 'company.name', 'companyName', 'company.companyName')) || null,
      clientHours: int(pick(buyer, 'stats.hoursCount', 'hoursCount', 'stats.totalHours')),
    };
  }

  // ------------------------------------------------------------------ the client's first name

  // Capitalised words that open a sentence of a review, or follow "with", and are nobody's name.
  const NOT_NAMES = new Set(
    `he she they it this that these those there here what who which when while if as so but and or the a an my our his her its their your
    you we i us him them me one all every each some any no not very such great good nice excellent amazing awesome fantastic wonderful perfect
    best super really highly definitely overall always again also thanks thank hope looking working work worked project projects job task tasks
    client clients company team everything everyone everybody nothing anyone someone communication feedback payment payments instructions
    requirements scope deadline response experience collaboration cooperation pleasure clear quick fast easy smooth professional process
    freelancer freelancers upwork mr mrs ms miss dr sir madam dear hi hello hey happy glad had has have was is to for with from in on at by
    english american european german french spanish chinese indian google amazon shopify wordpress react python excel quickbooks facebook
    instagram monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october
    november december rating please much best regards sincerely cheers`.split(/\s+/),
  );
  const NAME = "(\\p{Lu}\\p{Ll}{1,19}(?:-\\p{Lu}\\p{Ll}{1,19})?)(?![\\p{L}])";
  const ABOUT_A_PERSON =
    /client|person|people|boss|employer|manager|mentor|leader|partner|owner|founder|guys|to work (?:with|for)|working with|professional|responsive|communicat|friendly|kind|patient|understanding|helpful|respectful|polite|supportive|\b(?:he|she|his|her)\b/i;
  // One account, two people: "Jorge and Carlos are amazing mentors".
  const PAIR = `${NAME} (?:and|&) ${NAME}`;
  /** The same ways, for two names together; the pair's verbs are plural. */
  const NAMING_PAIR = [
    [new RegExp(`(?:[Ww]orking|[Ww]orked|[Ww]ork|[Cc]ollaborating|[Cc]ollaborated|[Cc]ollaborate) (?:with|for) ${PAIR}`, 'gu'), 2],
    [new RegExp(`(?:[Tt]hanks|[Tt]hank you)(?: so much| very much| a lot)?,? ${PAIR}`, 'gu'), 2],
    [new RegExp(`(?:[Tt]hanks|[Tt]hank you) [^.!?,\\n]{1,60}, ${PAIR}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
    [new RegExp(`(?<![\\p{L}])To ${PAIR}:`, 'gu'), 3],
    [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${PAIR}`, 'gu'), 2],
    [new RegExp(`(?<![\\p{L}])${PAIR} (?:are|were|have|provide|provided|gave|give|communicate|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1],
    [new RegExp(`(?:supported|guided|helped|appreciated|managed|led|mentored) by ${PAIR}`, 'gu'), 1],
  ];
  /** "Jorge" in "Jorge and Carlos", or "Carlos" in it: a name that belongs to a pair, not alone. */
  const IN_PAIR_AFTER = /^\s*(?:and|&)\s+\p{Lu}\p{Ll}/u;
  const IN_PAIR_BEFORE = /\p{Lu}\p{Ll}+\s+(?:and|&)\s*$/u;
  /** Each way a review names the client, and how sure it makes us. */
  const NAMING = [
    [new RegExp(`(?:[Ww]orking|[Ww]orked|[Ww]ork|[Cc]ollaborating|[Cc]ollaborated|[Cc]ollaborate) (?:with|for) ${NAME}`, 'gu'), 2],
    [new RegExp(`(?:[Tt]hanks|[Tt]hank you)(?: so much| very much| a lot)?,? ${NAME}`, 'gu'), 2],
    // "Thank you so much for the opportunity, Felipe."
    [new RegExp(`(?:[Tt]hanks|[Tt]hank you) [^.!?,\\n]{1,60}, ${NAME}(?=\\s*(?:[.!,]|$))`, 'gmu'), 2],
    [new RegExp(`(?<![\\p{L}])To ${NAME}:`, 'gu'), 3],
    [new RegExp(`(?:[Rr]ecommend|[Rr]ecommended) (?:working with )?${NAME}`, 'gu'), 2],
    [new RegExp(`(?<![\\p{L}])${NAME} (?:is|was|has|provides|provided|gave|gives|communicates|communicated)(?![\\p{L}])(?=([^.!?\\n]*))`, 'gu'), 1],
    [new RegExp(`(?<![\\p{L}])${NAME}['’]s (?:communication|instructions|feedback|project|guidance|team)`, 'gu'), 1],
  ];

  /** How many of the client's people are kept: the newest ones. */
  const MAX_NAMES = 3;

  /**
   * The client's people from what freelancers wrote about them, newest first
   * (reviews come newest first), at most 3. An account can be two people
   * ("Jorge and Carlos are amazing mentors"), or change hands over the years. A
   * name counts when the reviews name it clearly (2 points: "working with Anna",
   * "Thanks Anna", or twice "Anna is…").
   */
  function namesFromReviews(reviews, freelancers = []) {
    const others = new Set(freelancers.flatMap((name) => String(name || '').toLowerCase().split(/[^\p{L}-]+/u)).filter((w) => w.length > 1));
    const ok = (name) => !NOT_NAMES.has(name.toLowerCase()) && !others.has(name.toLowerCase());
    // "Allan is one of the best clients" is a person; "Docker was installed" is not.
    const sureOf = (after, weight) => (after !== undefined && ABOUT_A_PERSON.test(after) ? 2 : weight);
    const score = new Map(); // name → points
    const newest = new Map(); // name → [review, place in it]: where it is named first
    reviews.forEach((review, index) => {
      const text = String(review || '');
      const found = new Map(); // name → { weight, at }
      const add = (name, weight, at) => {
        const was = found.get(name);
        found.set(name, { weight: Math.max(was ? was.weight : 0, weight), at: was ? Math.min(was.at, at) : at });
      };
      for (const [re, weight] of NAMING) {
        for (const match of text.matchAll(re)) {
          const name = match[1];
          if (!ok(name)) continue;
          const at = match.index + match[0].indexOf(name);
          // "Jorge" in "Jorge and Carlos": the pair's rules give both.
          if (IN_PAIR_AFTER.test(text.slice(at + name.length, at + name.length + 30)) || IN_PAIR_BEFORE.test(text.slice(Math.max(0, at - 30), at))) {
            continue;
          }
          add(name, sureOf(match[2], weight), at);
        }
      }
      for (const [re, weight] of NAMING_PAIR) {
        for (const match of text.matchAll(re)) {
          const [whole, a, b, after] = match;
          if (!ok(a) || !ok(b) || a.toLowerCase() === b.toLowerCase()) continue;
          const at = match.index + whole.indexOf(a);
          add(a, sureOf(after, weight), at);
          add(b, sureOf(after, weight), at + 1);
        }
      }
      for (const [name, { weight, at }] of found) {
        score.set(name, (score.get(name) || 0) + weight);
        if (!newest.has(name)) newest.set(name, [index, at]);
      }
    });
    return [...score]
      .filter(([, points]) => points >= 2)
      .map(([name]) => name)
      .sort((x, y) => newest.get(x)[0] - newest.get(y)[0] || newest.get(x)[1] - newest.get(y)[1])
      .slice(0, MAX_NAMES);
  }

  /** The newest of the client's people (see namesFromReviews), or null. */
  function nameFromReviews(reviews, freelancers = []) {
    return namesFromReviews(reviews, freelancers)[0] || null;
  }

  /**
   * From the visible "Client's recent history". In each entry the freelancer's
   * review of the client comes first; from "To freelancer:" on, the text is the
   * client's, about the freelancer, and is left out, with the freelancers' names.
   */
  function namesFromHistory(text) {
    const at = String(text || '').search(/recent history/i);
    if (at < 0) return [];
    const history = text.slice(at).replace(/Rating is [\d.]+ out of \d\.?/gi, ' 5.0 ');
    const freelancers = [...history.matchAll(/To freelancer:?\s*([^\n]{1,60}?)\s*(?:No feedback|Rating is|\d\.\d|\n|$)/gi)].map((m) => m[1]);
    const reviews = history
      .replace(/To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}\s*[-–]|Billed:|\n\s*View more|$)/gi, '\n')
      .split(/\n\s*[A-Z][a-z]{2} \d{4}\s*[-–][^\n]*|Billed:[^\n]*/);
    return namesFromReviews(reviews, freelancers);
  }

  function nameFromHistory(text) {
    return namesFromHistory(text)[0] || null;
  }

  // ------------------------------------------------------------------ for the quick find's question

  /** Lines as the page shows them, without empty ones and long runs of spaces. */
  const tidy = (text) => String(text || '').replace(/[ \t ]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

  /**
   * The "About the client" box as the page shows it (payment, rating, place and
   * local time, jobs posted, hire rate, open jobs, spent, hires and active,
   * average rate, hours, company size, member since), for the AI. Null: none.
   */
  function aboutClient(text) {
    const t = String(text || '');
    const at = t.search(/About the client/i);
    if (at < 0) return null;
    let part = t.slice(at).replace(/^About the client\s*/i, '');
    const end = part.search(/\n[^\n]*(?:recent history|Job link|Other open jobs by this client|Similar jobs on Upwork|Explore similar jobs)/i);
    if (end >= 0) part = part.slice(0, end);
    // Nothing of the box comes after "Member since …".
    const member = part.match(/Member since[^\n]*/i);
    if (member) part = part.slice(0, member.index + member[0].length);
    return tidy(part).slice(0, 1500) || null;
  }

  /**
   * The client's recent history as the page shows it: each past job with the
   * freelancer's review of the client, its dates and what was billed. The
   * "To freelancer:" part (the client's review of the freelancer, with the
   * freelancer's name) is left out. For the AI, which finds the client's name
   * in it. Null: none.
   */
  function clientHistory(text) {
    const t = String(text || '');
    const at = t.search(/recent history/i);
    if (at < 0) return null;
    let part = t.slice(t.lastIndexOf('\n', at) + 1);
    const end = part.search(/\n[^\n]*(?:Other open jobs by this client|Similar jobs on Upwork|Explore similar jobs|Jobs you may like|Explore Upwork opportunities)/i);
    if (end >= 0) part = part.slice(0, end);
    part = part.replace(/To freelancer:?[\s\S]*?(?=\n\s*[A-Z][a-z]{2} \d{4}\s*[-–]|Billed:|\n\s*View more|$)/gi, '\n');
    return tidy(part.replace(/Rating is ([\d.]+) out of 5\.?/gi, 'Rating $1 of 5')).slice(0, 8000) || null;
  }

  const COMPANY = "(\\p{Lu}[\\p{L}\\d&'’.-]*(?: (?:\\p{Lu}|\\d|&)[\\p{L}\\d&'’.-]*){0,4})";
  const COMPANY_SAID = [
    /(?:^|\n)\s*(?:Company|Company name|Business name)\s*:\s*([^\n]{2,60})/i,
    new RegExp(`(?:^|[.!?\\n]\\s*)At ${COMPANY}, (?:we|our)(?![\\p{L}])`, 'u'),
    new RegExp(`(?:^|[.!?\\n]\\s*)(?:We are|We're|We’re) ${COMPANY}(?:,| [-–—]) (?:an?|the)(?![\\p{L}])`, 'u'),
    new RegExp(
      `(?:^|[.!?\\n]\\s*)${COMPANY} is (?:an?|the) [^.\\n]{0,80}?(?:company|start-?up|agency|firm|brand|studio|business)(?![\\p{L}])`,
      'u',
    ),
  ];

  /** The client's company, only where the description says it outright ("At Acme, we…", "Company: Acme"). */
  function companyFromDescription(description) {
    for (const re of COMPANY_SAID) {
      const match = String(description || '').match(re);
      const name = match ? clean(match[1]).replace(/[.,;-]+$/, '') : '';
      if (name.length >= 2 && !NOT_NAMES.has(name.split(' ')[0].toLowerCase())) return name.slice(0, 60);
    }
    return null;
  }

  // ------------------------------------------------------------------ the visible text

  function first(text, re) {
    const match = text.match(re);
    return match ? match : null;
  }

  /** "United States / San Francisco 11:41 PM" under "About the client": the lines by the client's local time. */
  function clientPlace(text) {
    const at = text.search(/About the client/i);
    if (at < 0) return {};
    const lines = text.slice(at).split('\n').map(clean).filter(Boolean).slice(1, 25);
    const i = lines.findIndex((line) => /(?:^|\s)\d{1,2}:\d{2}\s*[AP]M$/i.test(line));
    if (i < 0) return {};
    const place = (line) => (line && line.length <= 60 && !/[\d$:]|payment|phone|review|rating|verified|client/i.test(line) ? line : null);
    const beside = place(lines[i].replace(/\s*\d{1,2}:\d{2}\s*[AP]M$/i, ''));
    if (beside) return { clientCity: beside, clientCountry: place(lines[i - 1]) };
    // The time on a line of its own: the city and the country above it, or the country only.
    const above = place(lines[i - 1]);
    const top = place(lines[i - 2]);
    return top && above ? { clientCity: above, clientCountry: top } : { clientCountry: above };
  }

  const COMPANY_SIZE = /^(?:individual client|(?:small|mid-?sized|medium|large|very large|enterprise) (?:company|business)\b.*|.{0,40}\([\d,]+\s*(?:[-–]\s*[\d,]+|\+)\s*(?:people|employees)\))$/i;
  const CLIENT_STAT = /[\d$%:]|verified|unverified|reviews?|rating|hire|spent|posted|open job|avg|hours|member since|activity|client/i;

  /**
   * "Sales & Marketing" over "Small company (2-9 people)" in "About the client". Either may be
   * missing. Only what the page shows: the industry is the line above the size, or (no size) the
   * last line above "Member since" that is not the client's place or numbers.
   */
  function clientCompanyFacts(text) {
    const lines = String(text || '').split('\n').map(clean).filter(Boolean);
    const start = lines.findIndex((line) => /^About the client$/i.test(line));
    if (start < 0) return {};
    const after = lines.slice(start + 1, start + 31);
    const stop = after.findIndex((line) => /^(?:Member since|Activity on this job|Client.s recent history|Job link)\b/i.test(line));
    const panel = stop < 0 ? after : after.slice(0, stop);
    const out = {};
    const size = panel.findIndex((line) => line.length <= 80 && COMPANY_SIZE.test(line));
    if (size >= 0) out.clientCompanySize = panel[size];
    else if (stop < 0 || !/^Member since/i.test(after[stop])) return out;
    // Below the place: the line with the client's local time.
    const time = panel.findIndex((line) => /(?:^|\s)\d{1,2}:\d{2}\s*[AP]M$/i.test(line));
    const at = size >= 0 ? size - 1 : panel.length - 1;
    const line = panel[at];
    if (line && time >= 0 && at > time && line.length <= 60 && !CLIENT_STAT.test(line)) out.clientIndustry = line;
    return out;
  }

  /** From the job's visible text (the page's or the details panel's `innerText`). */
  function fromText(text, now = Date.now()) {
    const t = String(text || '');
    const out = {};

    const hourly = first(t, /\$\s?([\d,.]+)\s*-\s*\$\s?([\d,.]+)\s*(?:\/hr)?\s*\n?\s*Hourly/i);
    const hourlyOne = first(t, /\$\s?([\d,.]+)\s*(?:\/hr)?\s*\n?\s*Hourly\b/i);
    const fixed = first(t, /\$\s?([\d,.]+[KkMm]?)\s*\n?\s*Fixed[- ]price/i);
    if (hourly) {
      out.payType = 'hourly';
      out.hourlyMin = money(hourly[1]);
      out.hourlyMax = money(hourly[2]);
    } else if (fixed) {
      out.payType = 'fixed';
      out.fixedBudget = money(fixed[1]);
    } else if (hourlyOne) {
      out.payType = 'hourly';
      out.hourlyMin = money(hourlyOne[1]);
    } else if (/\bHourly\b/.test(t)) {
      out.payType = 'hourly';
    } else if (/Fixed[- ]price/i.test(t)) {
      out.payType = 'fixed';
    }

    const level = first(t, /\b(Entry level|Intermediate|Expert)\b/);
    if (level) out.experienceLevel = experience(level[1]);
    const duration = first(t, /\b(Less than (?:1|one) month|1 to 3 months|3 to 6 months|More than 6 months)\b/i);
    if (duration) out.duration = duration[1];
    const workload = first(t, /\b(Less than 30 hrs\/week|More than 30 hrs\/week|30\+ hrs\/week|Hours to be determined)\b/i);
    if (workload) out.workload = workload[1];
    const location = first(t, /\b(Worldwide|U\.S\. only|Only freelancers located in [^\n]+)/i);
    const preferred = first(t, /Preferred qualifications[\s\S]{0,300}?\bLocation:\s*([^\n]+)/i);
    if (location) out.locationLimit = clean(location[1]);
    else if (preferred) out.locationLimit = clean(preferred[1]);

    const proposals = first(t, /Proposals:?\s*\n?\s*(Less than \d+|\d+ to \d+|\d+\+|\d+)/i);
    if (proposals) out.proposals = /^\d+$/.test(proposals[1]) ? proposalsTier(proposals[1]) : proposals[1];
    const interviewing = first(t, /Interviewing:?\s*\n?\s*(\d+)/i);
    if (interviewing) out.interviewing = int(interviewing[1]);
    const invites = first(t, /Invites sent:?\s*\n?\s*(\d+)/i);
    if (invites) out.invitesSent = int(invites[1]);
    const connects =
      first(t, /Send a proposal for:?\s*(\d+)\s*Connects/i) ||
      first(t, /Required Connects to submit a proposal:?\s*(\d+)/i) ||
      first(t, /(\d+)\s*(?:required\s*)?Connects\b/i);
    if (connects) out.connects = int(connects[1]);

    const posted = first(t, /Posted\s*\n?\s*((?:\d+|an?|one)\s*(?:minute|min|hour|day|week|month|year)s?\s*ago|yesterday|just now)/i);
    if (posted) out.postedAt = postedFromAgo(posted[1], now);

    if (/Payment method (?:not verified|unverified)/i.test(t)) out.clientPaymentVerified = false;
    else if (/Payment method verified/i.test(t)) out.clientPaymentVerified = true;

    // "4.87 of 223 reviews" is the exact average; the stars beside it are rounded.
    const rating = first(t, /\b([0-5](?:\.\d{1,2})?)\s*of\s*[\d,]+\s*reviews?/i) || first(t, /Rating is ([\d.]+) out of 5/i);
    if (rating) out.clientRating = Number(rating[1]);
    const reviews = first(t, /([\d.]+) of ([\d,]+) reviews?/i) || first(t, /(\d[\d,]*)\s*reviews?/i);
    if (reviews) out.clientReviews = int(reviews[2] ?? reviews[1]);
    const spent = first(t, /\$\s?([\d.,]+\s*[KkMm]?)\+?\s*total spent/i);
    if (spent) out.clientSpent = money(spent[1]);
    const hires = first(t, /(\d[\d,]*)\s*hires?\b/i);
    if (hires) out.clientHires = int(hires[1]);
    const posted2 = first(t, /(\d[\d,]*)\s*jobs? posted/i);
    if (posted2) out.clientJobsPosted = int(posted2[1]);
    const rate = first(t, /(\d{1,3})%\s*hire rate/i);
    if (rate) out.clientHireRate = int(rate[1]);
    const member = first(t, /Member since\s*\n?\s*([A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4})/);
    if (member) out.clientMemberSince = monthYear(member[1]);
    const avg = first(t, /\$\s?([\d.,]+)\s*\/\s*hr\s*avg\.? hourly rate paid/i);
    if (avg) out.clientAvgHourly = money(avg[1]);
    const hours = first(t, /avg\.? hourly rate paid\s*([\d,]+)\s*hours?\b/i);
    if (hours) out.clientHours = int(hours[1]);
    Object.assign(out, clientPlace(t), clientCompanyFacts(t));
    const names = namesFromHistory(t);
    out.clientName = names[0] || null;
    if (names.length) out.clientNames = names;

    return out;
  }

  /**
   * From a list card's text ("Hourly: $25.00 - $47.00", "Est. budget: $500", "$100K+ spent").
   * Lines of their own only, so words in the description do not count; what is not stated is left out.
   */
  function fromCard(text, now = Date.now()) {
    const t = String(text || '');
    const out = {};
    const hourly = first(t, /^\s*Hourly(?::\s*\$\s?([\d,.]+)(?:\s*-\s*\$\s?([\d,.]+))?)?\s*$/im);
    if (hourly) {
      out.payType = 'hourly';
      if (hourly[1]) out.hourlyMin = money(hourly[1]);
      if (hourly[2]) out.hourlyMax = money(hourly[2]);
    } else if (/^\s*Fixed[- ]price\b.{0,3}$/im.test(t)) {
      out.payType = 'fixed';
      const budget = first(t, /^\s*Est\. budget:?\s*\$\s?([\d,.]+[KkMm]?)\s*$/im);
      if (budget) out.fixedBudget = money(budget[1]);
    }
    const level = first(t, /^\s*(Entry level|Intermediate|Expert)\s*$/im);
    if (level) out.experienceLevel = experience(level[1]);
    const time = first(t, /^\s*Est\. time:?\s*(Less than (?:1|one) month|1 to 3 months|3 to 6 months|More than 6 months)(?:,\s*([^\n]*hrs\/week))?/im);
    if (time) {
      out.duration = time[1];
      if (time[2]) out.workload = clean(time[2]);
    }
    const posted = first(t, /^\s*Posted\s*((?:\d+|an?|one)\s*(?:second|minute|min|hour|day|week|month|year)s?\s*ago|yesterday|just now)/im);
    if (posted) out.postedAt = postedFromAgo(posted[1], now);
    if (/^\s*Payment (?:method )?(?:unverified|not verified)\s*$/im.test(t)) out.clientPaymentVerified = false;
    else if (/^\s*Payment (?:method )?verified\s*$/im.test(t)) out.clientPaymentVerified = true;
    const rating = first(t, /Rating is ([\d.]+) out of 5/i);
    if (rating && Number(rating[1]) > 0) out.clientRating = Number(rating[1]);
    const spent = first(t, /^\s*\$\s?([\d.,]+\s*[KkMm]?)\+?\s*spent\s*$/im);
    if (spent) out.clientSpent = money(spent[1]);
    const proposals = first(t, /^\s*Proposals:?\s*(Less than \d+|\d+ to \d+|\d+\+)\s*$/im);
    if (proposals) out.proposals = proposals[1];
    // For the filters only (1.6.0).
    if (/^\s*Featured\s*$/im.test(t)) out.featured = true;
    return out;
  }

  // ------------------------------------------------------------------ a search page's card data (1.7.1)

  /** "usnuxt_JobProposalTier_418.10to15" / "lessThan5" / "50plus" → "10 to 15" / "Less than 5" / "50+". */
  function tierFromCode(code) {
    const key = String(code || '').split('.').pop();
    if (!key) return null;
    if (/less\s*than\s*5|^0to[45]$/i.test(key)) return 'Less than 5';
    const range = key.match(/^(\d+)\s*to\s*(\d+)$/i);
    if (range) return `${range[1]} to ${range[2]}`;
    const plus = key.match(/^(\d+)\s*(?:plus|\+)$/i);
    if (plus) return `${plus[1]}+`;
    return null;
  }

  /**
   * One job of Upwork's search page, as the page holds it behind its card (seen live 2026-12-05:
   * `jobsSearch.jobs[]`, the JobTile's `job`): the whole description, every skill, the exact
   * posted time, pay, level, proposals and the client's numbers. What only the job (or its
   * preview) shows is not here: the client's city, hires, hire rate, reviews' text, questions.
   */
  function fromSearchJob(job) {
    if (!job || typeof job !== 'object') return {};
    const type = pick(job, 'type');
    const t = String(type ?? '').toLowerCase();
    let payType = type === 1 || t.includes('fixed') ? 'fixed' : type === 2 || t.includes('hourly') ? 'hourly' : null;
    const positive = (v) => {
      const n = money(v);
      return n && n > 0 ? n : null;
    };
    const hourlyMin = positive(pick(job, 'hourlyBudget.min', 'hourlyBudgetMin'));
    const hourlyMax = positive(pick(job, 'hourlyBudget.max', 'hourlyBudgetMax'));
    const fixed = positive(pick(job, 'amount.amount', 'budget.amount'));
    if (!payType) payType = hourlyMin || hourlyMax ? 'hourly' : fixed ? 'fixed' : null;
    const client = job.client || {};
    const engagement = String(pick(job, 'engagement') || '').split('.').pop();
    const workload = /part/i.test(engagement) ? 'Less than 30 hrs/week' : /full/i.test(engagement) ? 'More than 30 hrs/week' : null;
    const verified = pick(client, 'isPaymentVerified', 'paymentVerificationStatus');
    const rating = Number(pick(client, 'totalFeedback', 'rating'));
    const out = {
      upworkId: jobIdFrom(pick(job, 'ciphertext')),
      title: clean(pick(job, 'title')) || null,
      description: typeof job.description === 'string' ? job.description.trim() : null,
      skills: [...new Set(skillNames(pick(job, 'attrs', 'skills', 'ontologySkills') || []))],
      postedAt: isoDate(pick(job, 'publishedOn', 'renewedOn', 'createdOn')),
      payType,
      hourlyMin: payType === 'hourly' ? hourlyMin : null,
      hourlyMax: payType === 'hourly' ? hourlyMax : null,
      fixedBudget: payType === 'fixed' ? fixed : null,
      experienceLevel: experience(pick(job, 'tierText', 'contractorTier', 'tier')),
      duration: clean(pick(job, 'durationLabel')) || null,
      workload,
      proposals: tierFromCode(pick(job, 'proposalsTier')),
      clientCountry: clean(pick(client, 'location.country')) || null,
      clientPaymentVerified: verified === null ? null : verified === true || (/verified/i.test(String(verified)) && !/not|un/i.test(String(verified))),
      clientSpent: money(pick(client, 'totalSpent')),
      clientReviews: int(pick(client, 'totalReviews')),
      clientRating: Number.isFinite(rating) && rating > 0 ? Math.round(rating * 100) / 100 : null,
      freelancersToHire: int(pick(job, 'freelancersToHire')),
    };
    return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null && !(Array.isArray(v) && !v.length)));
  }

  // ------------------------------------------------------------------ for the filters only (1.6.0)

  const ENGLISH = [['native', /native/i], ['fluent', /fluent/i], ['conversational', /conversational/i], ['basic', /basic/i]];
  const ATTACHED = /\b[\w\-. ()]{1,80}\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|rtf|png|jpe?g|gif|webp|svg|zip|rar|7z|mp4|mov|mp3|wav|fig|psd|ai|sketch|json|xml|html?)\b/i;

  /**
   * What the job page shows that only betaU's filters use, never sent to romva:
   *   qualificationsRead  the page was read (a "Preferred qualifications" part or not)
   *   talent              'independent' | 'agency' | undefined (not specified)
   *   english             'basic' | 'conversational' | 'fluent' | 'native' | undefined
   *   jss                 the Job Success Score asked for (90), or undefined
   *   languages           other languages asked for
   *   prefLocation        "Location: …" in the qualifications
   *   questions           how many screening questions (0: none)
   *   attachments         how many files are attached (0: none)
   *   featured            the "Featured" badge
   */
  function extras(text) {
    const t = String(text || '');
    const out = { qualificationsRead: true, questions: 0, attachments: 0, featured: /^\s*Featured(?: job)?\s*$/im.test(t) };
    const at = t.search(/(?:Preferred )?qualifications\s*\n/i);
    const block = at >= 0 ? t.slice(at, at + 700) : '';
    if (block) {
      const talent = first(block, /Talent type:?\s*\n?\s*([^\n]+)/i);
      if (talent) {
        const v = talent[1].toLowerCase();
        // "Independent or agency" asks for neither.
        if (v.includes('independent') && !v.includes('agency')) out.talent = 'independent';
        else if (v.includes('agency') && !v.includes('independent')) out.talent = 'agency';
      }
      const english = first(block, /English(?: level)?:?\s*\n?\s*([^\n]+)/i);
      if (english) out.english = ENGLISH.find(([, re]) => re.test(english[1]))?.[0];
      const jss = first(block, /Job Success Score:?\s*\n?\s*(?:At least\s*)?(\d{2,3})\s*%/i);
      if (jss) out.jss = int(jss[1]);
      const languages = first(block, /(?:Other )?Languages?:?\s*\n?\s*([^\n]+)/i);
      if (languages) out.languages = languages[1].split(/[,;]| and /).map((l) => clean(l.replace(/\(.*?\)|:.*$/g, ''))).filter((l) => /^[A-Za-z][A-Za-z ]{1,30}$/.test(l));
      const location = first(block, /\bLocation:?\s*\n?\s*([^\n]+)/i);
      if (location) out.prefLocation = clean(location[1]);
    }
    const asked = t.search(/You will be asked to answer the following questions/i);
    if (asked >= 0) {
      const lines = t.slice(asked).split('\n').slice(1, 30);
      const numbered = lines.filter((line) => /^\s*\d{1,2}[.)]\s+\S/.test(line)).length;
      const asking = lines.filter((line) => /\?\s*$/.test(line)).length;
      out.questions = Math.max(numbered, asking, 1);
    }
    const files = t.search(/^\s*Attachments?\s*(?:\(\d+\))?\s*$/im);
    if (files >= 0) {
      const lines = t.slice(files).split('\n').slice(1, 20);
      out.attachments = lines.filter((line) => ATTACHED.test(line)).length;
    }
    return out;
  }

  /** The same from Upwork's own page data, where it has it. */
  function extrasFromState(state) {
    if (!state || typeof state !== 'object') return {};
    const job = state.job || state.jobDetails || state;
    const q = pick(job, 'qualifications') || {};
    const out = {};
    const type = String(pick(q, 'type', 'freelancerType') ?? '').toLowerCase();
    if (type.includes('independent') && !type.includes('agency')) out.talent = 'independent';
    else if (type.includes('agency') && !type.includes('independent')) out.talent = 'agency';
    const english = pick(q, 'englishProficiency', 'englishSkill', 'englishLevel');
    if (typeof english === 'string') out.english = ENGLISH.find(([, re]) => re.test(english))?.[0];
    const jss = int(pick(q, 'minJobSuccessScore', 'minJss', 'jobSuccessScore'));
    if (jss) out.jss = jss;
    const questions = pick(job, 'questions', 'screeningQuestions');
    if (Array.isArray(questions)) out.questions = questions.length;
    const attachments = pick(job, 'attachments');
    if (Array.isArray(attachments)) out.attachments = attachments.length;
    const featured = pick(job, 'isPremium', 'premium', 'isFeatured', 'featured');
    if (typeof featured === 'boolean') out.featured = featured;
    return out;
  }

  // ------------------------------------------------------------------ merge

  const FIELDS = [
    'upworkId', 'url', 'title', 'description', 'category', 'skills', 'experienceLevel', 'duration', 'workload',
    'locationLimit', 'postedAt', 'payType', 'hourlyMin', 'hourlyMax', 'fixedBudget', 'proposals', 'interviewing',
    'invitesSent', 'connects', 'clientCountry', 'clientCity', 'clientRating', 'clientReviews', 'clientSpent',
    'clientHires', 'clientJobsPosted', 'clientHireRate', 'clientPaymentVerified', 'clientMemberSince',
    'clientName', 'clientNames', 'clientCompany', 'clientAvgHourly', 'clientHours',
    'clientIndustry', 'clientCompanySize',
  ];

  /** The first source that has a field wins; skills are joined. Only known fields go to the server. */
  function merge(...sources) {
    const out = {};
    for (const field of FIELDS) {
      for (const source of sources) {
        if (!source) continue;
        const value = source[field];
        if (field === 'skills') {
          if (Array.isArray(value) && value.length) out.skills = [...new Set([...(out.skills || []), ...value])];
          continue;
        }
        if (Array.isArray(value) && !value.length) continue;
        if (value !== undefined && value !== null && value !== '' && !Number.isNaN(value)) {
          out[field] = value;
          break;
        }
      }
    }
    if (!out.skills) out.skills = [];
    const company = out.clientCompany || companyFromDescription(out.description);
    if (company) {
      out.clientCompany = company;
      // "Working with Acme was great": the company, not a person.
      const word = company.toLowerCase().split(' ')[0];
      if (out.clientNames) out.clientNames = out.clientNames.filter((name) => name.toLowerCase() !== word);
      if (out.clientName && out.clientName.toLowerCase() === word) delete out.clientName;
    }
    // The newest person first; the name and the list always agree.
    if (out.clientNames && out.clientNames.length) {
      if (out.clientName && !out.clientNames.includes(out.clientName)) out.clientNames = [out.clientName, ...out.clientNames].slice(0, MAX_NAMES);
      out.clientName = out.clientName || out.clientNames[0];
    } else {
      delete out.clientNames;
    }
    if (out.payType !== 'fixed') delete out.fixedBudget;
    if (out.payType === 'fixed') {
      delete out.hourlyMin;
      delete out.hourlyMax;
    }
    return out;
  }

  /** Which fields came out empty, for the popup's "found 21 of 28 fields". */
  function coverage(job) {
    // The list of names is the name's own detail, not a field of its own.
    const fields = FIELDS.filter((f) => f !== 'clientNames');
    const found = fields.filter((f) => f !== 'url' && f !== 'upworkId' && nonEmpty(Array.isArray(job[f]) ? (job[f].length ? 1 : null) : job[f]) !== null);
    return { found: found.length, total: fields.length - 2, missing: fields.filter((f) => f !== 'url' && f !== 'upworkId' && !found.includes(f)) };
  }

  /** What makes a job worth sending: Upwork's id, its link and a title. */
  function problem(job) {
    if (!job || !job.upworkId) return 'No Upwork job id on this page.';
    if (!job.title) return 'Could not read the job title.';
    return null;
  }

  root.BetaUParse = { jobIdFrom, jobUrl, money, int, proposalsTier, postedFromAgo, fromState, fromText, fromCard, fromSearchJob, tierFromCode, extras, extrasFromState, nameFromReviews, namesFromReviews, nameFromHistory, namesFromHistory, companyFromDescription, aboutClient, clientHistory, merge, coverage, problem, FIELDS };
})(typeof globalThis !== 'undefined' ? globalThis : self);
