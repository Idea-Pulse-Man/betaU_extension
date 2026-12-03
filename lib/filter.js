/*
 * betaU: which Upwork jobs a watch saves (the Filters page).
 *
 *   SECTIONS          the options, as the Filters page draws them
 *   normalize(f)      a stored filter, cleaned; nothing chosen = every job
 *   check(job, f)     null when the job matches, else why not ("pays up to $20/hr")
 *   check(card, f, { card: true })   the same from a list card: only what the card states counts
 *   summary(f)        the chosen options in words
 *   searchUrl(f)      an Upwork search, newest first, with the options Upwork has itself
 *
 * What a job does not state never rules it out, except pay and the client's
 * history, which have their own switches (`noPay`, `newClients`).
 *
 * Pure functions: used by the background, the popup, the Filters page and test/filter.test.mjs.
 */
(function (root) {
  'use strict';

  const DURATIONS = [
    ['lt1', 'Less than 1 month', 'week'],
    ['1to3', '1 to 3 months', 'month'],
    ['3to6', '3 to 6 months', 'semester'],
    ['gt6', 'More than 6 months', 'ongoing'],
  ];
  const WORKLOADS = [
    ['lt30', 'Less than 30 hrs/week', 'as_needed'],
    ['gt30', 'More than 30 hrs/week', 'full_time'],
  ];
  const LEVELS = [
    ['entry', 'Entry level', '1'],
    ['intermediate', 'Intermediate', '2'],
    ['expert', 'Expert', '3'],
  ];
  const PAY_TYPES = [
    ['hourly', 'Hourly', '0'],
    ['fixed', 'Fixed price', '1'],
  ];

  // type: words (comma list), number, many (any of), choice, yes (a switch)
  const SECTIONS = [
    {
      id: 'keywords', name: 'Keywords',
      fields: [
        { key: 'include', type: 'words', label: 'Any of these words', hint: 'react, node.js, web scraping', say: 'has' },
        { key: 'exclude', type: 'words', label: 'None of these words', hint: 'wordpress, logo', say: 'without' },
      ],
    },
    {
      id: 'terms', name: 'Job terms',
      fields: [
        { key: 'payTypes', type: 'many', label: 'Pay', options: PAY_TYPES },
        { key: 'minHourly', type: 'number', label: 'Hourly: pays at least ($/hr)', say: (v) => `$${v}+/hr` },
        { key: 'minFixed', type: 'number', label: 'Fixed price: budget at least ($)', say: (v) => `fixed $${v}+` },
        { key: 'maxFixed', type: 'number', label: 'Fixed price: budget at most ($)', say: (v) => `fixed up to $${v}` },
        { key: 'noPay', type: 'yes', label: 'Also jobs that show no rate or budget', on: true, say: 'pay must be shown' },
        { key: 'durations', type: 'many', label: 'Period', options: DURATIONS },
        { key: 'workloads', type: 'many', label: 'Hours per week', options: WORKLOADS },
        { key: 'levels', type: 'many', label: 'Experience level', options: LEVELS },
      ],
    },
    {
      id: 'client', name: 'Client details',
      fields: [
        { key: 'verified', type: 'yes', label: 'Payment verified only', on: false, say: 'payment verified' },
        { key: 'minRating', type: 'number', label: 'Review score at least (0 to 5)', step: 0.1, max: 5, say: (v) => `client ${v}+ stars` },
        { key: 'minReviews', type: 'number', label: 'Reviews at least', say: (v) => `${v}+ reviews` },
        { key: 'minSpent', type: 'number', label: 'Total spent at least ($)', say: (v) => `client spent $${v}+` },
        { key: 'minHires', type: 'number', label: 'Hires at least', say: (v) => `${v}+ hires` },
        { key: 'minHireRate', type: 'number', label: 'Hire rate at least (%)', max: 100, say: (v) => `hire rate ${v}%+` },
        { key: 'newClients', type: 'yes', label: 'Also new clients (no reviews, hires or spend yet)', on: false, say: 'new clients too' },
        { key: 'countries', type: 'words', label: 'Client country: only these', hint: 'United States, Canada', say: 'client in' },
        { key: 'notCountries', type: 'words', label: 'Client country: not these', hint: 'India', say: 'client not in' },
      ],
    },
    {
      id: 'location', name: 'Freelancer location',
      fields: [
        { key: 'myCountry', type: 'text', label: 'Your Upwork account’s country', hint: 'Japan', help: 'Leaves out jobs open only to other countries, such as “U.S. only”.', say: (v) => `open to ${v}` },
      ],
    },
    {
      id: 'competition', name: 'Competition and time',
      fields: [
        { key: 'maxProposals', type: 'choice', label: 'Proposals so far', options: [['5', 'Less than 5'], ['10', 'Less than 10'], ['15', 'Less than 15'], ['20', 'Less than 20'], ['50', 'Less than 50']], say: (v) => `under ${v} proposals` },
        { key: 'postedWithin', type: 'choice', label: 'Posted in the last', options: [['1', '1 hour'], ['3', '3 hours'], ['6', '6 hours'], ['12', '12 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days']], say: (v) => `posted in the last ${v} h` },
        { key: 'maxConnects', type: 'number', label: 'Connects to apply: at most', say: (v) => `up to ${v} Connects` },
      ],
    },
  ];
  const FIELDS = SECTIONS.flatMap((section) => section.fields);

  function normalize(filter) {
    const f = filter && typeof filter === 'object' ? filter : {};
    const out = {};
    for (const field of FIELDS) {
      const value = f[field.key];
      if (field.type === 'yes') out[field.key] = typeof value === 'boolean' ? value : field.on;
      else if (field.type === 'number') {
        const n = value === '' || value === null || value === undefined ? NaN : Number(value);
        out[field.key] = Number.isFinite(n) && n > 0 ? Math.min(n, field.max ?? Infinity) : null;
      } else if (field.type === 'words') {
        const list = Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/);
        out[field.key] = [...new Set(list.map((w) => String(w).trim()).filter(Boolean))].slice(0, 100);
      } else if (field.type === 'many') {
        const known = field.options.map((o) => o[0]).filter((v) => Array.isArray(value) && value.includes(v));
        // All of them is the same as no choice.
        out[field.key] = known.length === field.options.length ? [] : known;
      } else if (field.type === 'choice') out[field.key] = field.options.some((o) => o[0] === String(value)) ? String(value) : '';
      else out[field.key] = String(value ?? '').trim();
    }
    return out;
  }

  const isSet = (field, value) =>
    field.type === 'yes' ? value !== field.on : Array.isArray(value) ? value.length > 0 : value !== null && value !== '';

  /** How many options of a section are chosen. */
  function countIn(section, filter) {
    const f = normalize(filter);
    return section.fields.filter((field) => isSet(field, f[field.key])).length;
  }

  function summary(filter) {
    const f = normalize(filter);
    return FIELDS.filter((field) => isSet(field, f[field.key])).map((field) => {
      const value = f[field.key];
      if (field.type === 'words') return `${field.say} ${value.join(' / ')}`;
      if (field.type === 'many') return value.map((v) => field.options.find((o) => o[0] === v)[1]).join(' / ');
      return typeof field.say === 'function' ? field.say(value) : field.say;
    });
  }

  // ------------------------------------------------------------------ checking a job

  const ALIASES = {
    us: 'united states', usa: 'united states', 'u.s.': 'united states', 'u.s.a.': 'united states', america: 'united states',
    'united states of america': 'united states', uk: 'united kingdom', 'u.k.': 'united kingdom', england: 'united kingdom',
    'great britain': 'united kingdom', uae: 'united arab emirates', turkiye: 'turkey', 'türkiye': 'turkey',
    'czech republic': 'czechia', holland: 'netherlands',
  };
  function country(name) {
    const n = String(name || '').trim().toLowerCase();
    return ALIASES[n] || n;
  }

  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** The word or phrase on its own: "java" is not in "JavaScript", "c" is not in "C++". */
  function hasWord(text, word) {
    const body = word.trim().split(/\s+/).map(escape).join('\\s+');
    return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}+#])`, 'iu').test(text);
  }

  const known = (value) => value !== null && value !== undefined && value !== '';
  const keyOf = (value, tests) => (known(value) ? tests.find(([, re]) => re.test(value))?.[0] : undefined);
  const durationKey = (value) => keyOf(value, [['lt1', /less than|week/i], ['gt6', /more than 6|6\+/i], ['1to3', /1 to 3/i], ['3to6', /3 to 6/i]]);
  const workloadKey = (value) => keyOf(value, [['lt30', /less than 30/i], ['gt30', /more than 30|30\+/i]]);
  const levelKey = (value) => keyOf(value, [['entry', /entry/i], ['intermediate', /intermediate/i], ['expert', /expert/i]]);

  /** The fewest proposals a tier means: "Less than 5" → 0, "10 to 15" → 10, "50+" → 50. */
  function proposalsFrom(tier) {
    if (!known(tier)) return null;
    if (/less than/i.test(tier)) return 0;
    const match = String(tier).match(/\d+/);
    return match ? Number(match[0]) : null;
  }

  function check(job, filter, { card = false, now = Date.now() } = {}) {
    const f = normalize(filter);
    const text = [job.title, job.description, ...(job.skills || [])].filter(Boolean).join('\n');

    const bad = f.exclude.find((word) => hasWord(text, word));
    if (bad) return `has “${bad}”`;
    // A card shows only the start of the description.
    if (!card && f.include.length && !f.include.some((word) => hasWord(text, word))) return 'has none of your words';

    // ---- job terms
    if (f.payTypes.length && known(job.payType) && !f.payTypes.includes(job.payType)) return job.payType === 'hourly' ? 'hourly' : 'fixed price';
    const top = job.payType === 'hourly' ? job.hourlyMax ?? job.hourlyMin : job.payType === 'fixed' ? job.fixedBudget : null;
    if (known(top)) {
      if (job.payType === 'hourly' && f.minHourly && top < f.minHourly) return `pays up to $${top}/hr`;
      if (job.payType === 'fixed' && f.minFixed && top < f.minFixed) return `budget $${top}`;
      if (job.payType === 'fixed' && f.maxFixed && top > f.maxFixed) return `budget $${top}`;
    } else if (!card && !f.noPay) return 'shows no rate or budget';
    const duration = durationKey(job.duration);
    if (f.durations.length && duration && !f.durations.includes(duration)) return job.duration;
    const workload = workloadKey(job.workload);
    if (f.workloads.length && workload && !f.workloads.includes(workload)) return job.workload;
    const level = levelKey(job.experienceLevel);
    if (f.levels.length && level && !f.levels.includes(level)) return job.experienceLevel;

    // ---- the client
    if (f.verified && job.clientPaymentVerified === false) return 'payment not verified';
    const isNew = !job.clientRating && !job.clientReviews && !job.clientSpent && !job.clientHires;
    if (!(isNew && (f.newClients || card))) {
      const least = [
        ['minRating', job.clientRating, (v) => `client ${v ?? 0} stars`],
        ['minReviews', job.clientReviews, (v) => `client has ${v ?? 0} reviews`],
        ['minSpent', job.clientSpent, (v) => `client spent $${v ?? 0}`],
        ['minHires', job.clientHires, (v) => `client has ${v ?? 0} hires`],
        ['minHireRate', job.clientHireRate, (v) => `hire rate ${v ?? 0}%`],
      ];
      for (const [key, value, why] of least) {
        if (!f[key]) continue;
        if (known(value) ? value < f[key] : isNew) return isNew ? 'a new client' : why(value);
      }
    }
    if (known(job.clientCountry)) {
      const where = country(job.clientCountry);
      if (f.countries.length && !f.countries.some((c) => country(c) === where)) return `client in ${job.clientCountry}`;
      if (f.notCountries.some((c) => country(c) === where)) return `client in ${job.clientCountry}`;
    }

    // ---- where the freelancer may be
    if (f.myCountry && known(job.locationLimit) && !/worldwide/i.test(job.locationLimit)) {
      const limit = job.locationLimit.toLowerCase().replace(/\bu\.s\.|\busa?\b/g, 'united states').replace(/\bu\.k\.|\buk\b/g, 'united kingdom');
      if (!limit.includes(country(f.myCountry))) return job.locationLimit;
    }

    // ---- competition and time
    const proposals = proposalsFrom(job.proposals);
    if (f.maxProposals && proposals !== null && proposals >= Number(f.maxProposals)) return `${job.proposals} proposals`;
    if (f.postedWithin && known(job.postedAt) && now - Date.parse(job.postedAt) > Number(f.postedWithin) * 3_600_000) return 'posted too long ago';
    if (f.maxConnects && known(job.connects) && job.connects > f.maxConnects) return `${job.connects} Connects`;
    return null;
  }

  // ------------------------------------------------------------------ the same on Upwork

  /** Upwork narrows what it can (check() still decides); options it lacks are left to check(). */
  function searchUrl(filter) {
    const f = normalize(filter);
    const p = new URLSearchParams();
    if (f.include.length) p.set('q', f.include.map((w) => (/^[\p{L}\p{N}]+$/u.test(w) ? w : `"${w.replace(/"/g, '')}"`)).join(' OR '));
    p.set('sort', 'recency');
    p.set('per_page', '50');
    const codes = (options, chosen) => options.filter((o) => chosen.includes(o[0])).map((o) => o[2]).join(',');
    if (f.payTypes.length) p.set('t', codes(PAY_TYPES, f.payTypes));
    if (f.levels.length) p.set('contractor_tier', codes(LEVELS, f.levels));
    if (f.durations.length) p.set('duration_v3', codes(DURATIONS, f.durations));
    if (f.workloads.length) p.set('workload', codes(WORKLOADS, f.workloads));
    if (f.verified) p.set('payment_verified', '1');
    if (f.maxProposals) {
      const tiers = [[5, '0-4'], [10, '5-9'], [15, '10-14'], [20, '15-19'], [50, '20-49']];
      p.set('proposals', tiers.filter(([max]) => max <= Number(f.maxProposals)).map((t) => t[1]).join(','));
    }
    return `https://www.upwork.com/nx/search/jobs/?${p}`;
  }

  root.BetaUFilter = { SECTIONS, normalize, countIn, summary, check, searchUrl };
})(typeof globalThis !== 'undefined' ? globalThis : self);
