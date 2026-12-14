/*
 * betaU: which Upwork jobs a watch saves (the filter sidebar of the dashboard, 1.6.0).
 *
 *   SECTIONS          the options, as the sidebar draws them (like Vollna's filters)
 *   normalize(f)      a stored filter, cleaned; nothing chosen = every job
 *   check(job, f)     null when the job matches, else why not ("pays up to $20/hr")
 *   check(card, f, { card: true })   the same from a list card: only what the card states counts
 *   check(card, f, { card: true, full: true })   a card with the search page's data (1.7.1)
 *   summary(f)        the chosen options in words
 *   searchUrl(f)      an Upwork search, newest first, with the options Upwork has itself
 *   clientScore(job)  betaU's client rank: { score 0–100, rank } from what the job shows (RANK_HELP says how)
 *   queryError(q)     why an advanced search query cannot be used, or null
 *
 * What a job does not state never rules it out, except where a switch says so
 * ("Hide projects without budget", new clients, "Include projects without
 * preferred freelancer location", and the "only …" choices).
 *
 * No AI: text rules only. Pure functions: used by the background, the dashboard
 * and test/filter.test.mjs.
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
  const PARTS = [
    ['title', 'Title'],
    ['description', 'Description'],
    ['skills', 'Skills'],
  ];
  const RANKS = [
    ['risky', 'Risky'],
    ['medium', 'Medium'],
    ['good', 'Good'],
    ['excellent', 'Excellent'],
  ];
  const ONLY = [
    ['include', 'Include'],
    ['exclude', 'Exclude'],
    ['only', 'Only'],
  ];

  /**
   * Upwork's categories, each with its subcategories (the names Upwork shows on a job: a job is
   * labelled with its subcategory). 2.0.1: choosing a category takes in all of its subcategories.
   */
  const CATEGORY_GROUPS = {
    'Accounting & Consulting': ['Accounting & Bookkeeping', 'Financial Planning', 'Management Consulting & Analysis', 'Personal & Professional Coaching', 'Recruiting & Human Resources'],
    'Admin Support': ['Data Entry & Transcription Services', 'Market Research & Product Reviews', 'Project Management', 'Virtual Assistance'],
    'Customer Service': ['Community Management & Tagging', 'Customer Service & Tech Support'],
    'Data Science & Analytics': ['AI & Machine Learning', 'Data Analysis & Testing', 'Data Extraction/ETL', 'Data Mining & Management'],
    'Design & Creative': ['Art & Illustration', 'Audio & Music Production', 'Branding & Logo Design', 'NFT, AR/VR & Game Art', 'Graphic, Editorial & Presentation Design', 'Performing Arts', 'Photography', 'Product Design', 'Video & Animation'],
    'Engineering & Architecture': ['3D Modeling & CAD', 'Building & Landscape Architecture', 'Chemical Engineering', 'Civil & Structural Engineering', 'Contract Manufacturing', 'Electrical & Electronic Engineering', 'Energy & Mechanical Engineering', 'Interior & Trade Show Design', 'Physical Sciences'],
    'IT & Networking': ['Database Management & Administration', 'DevOps & Solution Architecture', 'ERP/CRM Software', 'Information Security & Compliance', 'Network & System Administration'],
    Legal: ['Corporate & Contract Law', 'Finance & Tax Law', 'International & Immigration Law', 'Public Law'],
    'Sales & Marketing': ['Digital Marketing', 'Lead Generation & Telemarketing', 'Marketing, PR & Brand Strategy'],
    Translation: ['Language Tutoring & Interpretation', 'Translation & Localization Services'],
    'Web, Mobile & Software Dev': ['AI Apps & Integration', 'Blockchain, NFT & Cryptocurrency', 'Desktop Application Development', 'Ecommerce Development', 'Game Design & Development', 'Mobile Development', 'Product Management & Scrum', 'QA Testing', 'Scripts & Utilities', 'Web & Mobile Design', 'Web Development'],
    Writing: ['Content Writing', 'Editing & Proofreading Services', 'Professional & Business Writing', 'Sales & Marketing Copywriting'],
  };
  const CATEGORIES = Object.entries(CATEGORY_GROUPS).flatMap(([group, subs]) => [group, ...subs]);

  /** Chosen categories with their subcategories, lower case: "Web, Mobile & Software Dev" takes in "Mobile Development". */
  function categoryNames(list) {
    const out = new Set();
    for (const c of list) {
      const name = String(c).toLowerCase();
      out.add(name);
      const group = Object.keys(CATEGORY_GROUPS).find((g) => g.toLowerCase() === name);
      if (group) for (const sub of CATEGORY_GROUPS[group]) out.add(sub.toLowerCase());
    }
    return out;
  }

  /**
   * Names from a list (categories, countries, languages) kept whole: some have a comma of their own
   * ("Web, Mobile & Software Dev"). Pieces next to each other that make a known name are joined again.
   */
  function joinKnown(pieces, names) {
    const known = new Map(names.map((n) => [n.toLowerCase(), n]));
    const out = [];
    for (let i = 0; i < pieces.length; i += 1) {
      let hit = null;
      for (let j = Math.min(pieces.length, i + 4); j > i + 1 && !hit; j -= 1) {
        const joined = pieces.slice(i, j).map((p) => String(p).trim()).join(', ').toLowerCase();
        if (known.has(joined)) hit = [known.get(joined), j];
      }
      if (hit) {
        out.push(hit[0]);
        i = hit[1] - 1;
      } else out.push(pieces[i]);
    }
    return out;
  }

  const COUNTRIES = [
    'United States', 'Canada', 'United Kingdom', 'Australia', 'New Zealand', 'Ireland', 'Germany', 'France', 'Netherlands',
    'Belgium', 'Switzerland', 'Austria', 'Sweden', 'Norway', 'Denmark', 'Finland', 'Iceland', 'Spain', 'Portugal', 'Italy',
    'Poland', 'Czechia', 'Romania', 'Ukraine', 'Greece', 'Turkey', 'Israel', 'United Arab Emirates', 'Saudi Arabia',
    'Qatar', 'Egypt', 'South Africa', 'Nigeria', 'Kenya', 'India', 'Pakistan', 'Bangladesh', 'Sri Lanka', 'Nepal',
    'China', 'Hong Kong', 'Taiwan', 'Japan', 'South Korea', 'Singapore', 'Malaysia', 'Indonesia', 'Thailand', 'Vietnam',
    'Philippines', 'Mexico', 'Brazil', 'Argentina', 'Chile', 'Colombia', 'Peru',
  ];
  const LANGUAGES = [
    'English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Dutch', 'Russian', 'Ukrainian', 'Polish', 'Turkish',
    'Arabic', 'Hebrew', 'Hindi', 'Urdu', 'Bengali', 'Chinese', 'Japanese', 'Korean', 'Vietnamese', 'Thai', 'Indonesian',
  ];

  /*
   * Field types: words (a list, chips), number, many (any of), choice, yes (a switch), text, date.
   * `range` groups a min and a max on one line; `when` / `unless` shows a field only with another one on / off;
   * `ui` marks a switch that only opens other fields (not counted, not in the summary);
   * `invert` shows a switch the other way round ("Hide projects without budget" is noPay off).
   */
  const SECTIONS = [
    {
      id: 'keywords', name: 'Keywords', icon: '#',
      fields: [
        { key: 'advanced', type: 'yes', label: 'Advanced search mode', on: false, ui: true },
        { key: 'include', type: 'words', label: 'Search keywords or phrases', hint: 'react, node.js, web scraping', say: 'has', unless: 'advanced' },
        { key: 'query', type: 'text', label: 'Search query', hint: '(react OR vue) AND NOT wordpress', when: 'advanced', say: (v) => `query: ${v}`,
          help: 'AND, OR, NOT, "exact phrase", ( ), word* (any ending). Words side by side mean AND.' },
        { key: 'includeIn', type: 'many', label: 'Search in', options: PARTS, say: (v) => `searched in ${v}` },
        { key: 'excludeOn', type: 'yes', label: 'Set exclude keywords', on: false, ui: true },
        { key: 'exclude', type: 'words', label: 'Exclude keywords', hint: 'wordpress, logo', say: 'without', when: 'excludeOn', bad: true },
        { key: 'excludeIn', type: 'many', label: 'Exclude in', options: PARTS, when: 'excludeOn', say: (v) => `excluded in ${v}` },
      ],
    },
    {
      id: 'terms', name: 'Job terms', icon: '$',
      fields: [
        { key: 'payTypes', type: 'many', label: 'Pay', options: PAY_TYPES },
        { key: 'minHourly', type: 'number', label: 'Hourly rate ($/hr)', range: 'min', say: (v) => `$${v}+/hr` },
        { key: 'maxHourly', type: 'number', label: 'Hourly rate ($/hr)', range: 'max', say: (v) => `up to $${v}/hr` },
        { key: 'minFixed', type: 'number', label: 'Fixed price budget ($)', range: 'min', say: (v) => `fixed $${v}+` },
        { key: 'maxFixed', type: 'number', label: 'Fixed price budget ($)', range: 'max', say: (v) => `fixed up to $${v}` },
        { key: 'noPay', type: 'yes', label: 'Hide projects without budget', on: true, invert: true, say: 'budget shown' },
        { key: 'placeholder', type: 'yes', label: 'Include placeholder budgets', on: true, say: 'no placeholder budgets',
          help: 'A fixed budget of $5 or less, or an hourly rate of $5 or less. Off: such a job counts as one without budget.' },
        { key: 'lowerRange', type: 'yes', label: 'Filter by lower range value', on: false, say: 'by the lower rate',
          help: 'An hourly range ($20–$40) is checked by its lower rate. Off: by its upper rate.' },
        { key: 'minConnects', type: 'number', label: 'Required Connects', range: 'min', say: (v) => `${v}+ Connects` },
        { key: 'maxConnects', type: 'number', label: 'Required Connects', range: 'max', say: (v) => `up to ${v} Connects` },
      ],
    },
    {
      id: 'client', name: 'Client details', icon: '◉',
      fields: [
        { key: 'ranks', type: 'many', label: 'Client rank', options: RANKS, info: 'rank', say: (v) => `client ${v}` },
        { key: 'verified', type: 'yes', label: 'Payment method verified', on: false, say: 'payment verified' },
        { key: 'minSpent', type: 'number', label: 'Total spent at least ($)', say: (v) => `client spent $${v}+` },
        { key: 'minHires', type: 'number', label: 'Hires at least', say: (v) => `${v}+ hires` },
        { key: 'minRating', type: 'number', label: 'Rating at least (0 to 5)', step: 0.1, max: 5, say: (v) => `client ${v}+ stars` },
        { key: 'minReviews', type: 'number', label: 'Reviews at least', say: (v) => `${v}+ reviews` },
        { key: 'minHireRate', type: 'number', label: 'Hire rate at least (%)', max: 100, say: (v) => `hire rate ${v}%+` },
        { key: 'minAvgHourly', type: 'number', label: 'AVG hourly rate paid ($/hr)', range: 'min', say: (v) => `pays others $${v}+/hr` },
        { key: 'maxAvgHourly', type: 'number', label: 'AVG hourly rate paid ($/hr)', range: 'max', say: (v) => `pays others up to $${v}/hr` },
        { key: 'newClients', type: 'yes', label: 'Also new clients (no reviews, hires or spend yet)', on: false, say: 'new clients too' },
        { key: 'knownClients', type: 'yes', label: 'Hide clients known only by their country', on: true, say: 'clients known only by their country too',
          help: 'No reviews, and nothing but the country: no city, no company (Individual or none) and no name. Checked on the job page.' },
        { key: 'countries', type: 'words', label: 'Preferred client locations', hint: 'United States, Canada', list: 'countries', say: 'client in' },
        { key: 'notCountries', type: 'words', label: 'Avoid clients from', hint: 'India', list: 'countries', say: 'client not in', bad: true },
      ],
    },
    {
      id: 'location', name: 'Freelancer location', icon: '⌖',
      fields: [
        { key: 'usJobs', type: 'choice', label: 'Jobs for freelancers in the U.S.', options: ONLY, seg: true, def: 'include', say: (v) => `U.S.-only jobs: ${v}` },
        { key: 'ukJobs', type: 'choice', label: 'Jobs for freelancers in the U.K.', options: ONLY, seg: true, def: 'include', say: (v) => `U.K.-only jobs: ${v}` },
        { key: 'prefLocations', type: 'words', label: 'Preferred location qualifications', hint: 'Europe, Canada', list: 'countries', say: 'for freelancers in' },
        { key: 'avoidLocations', type: 'words', label: 'Avoid location qualifications', hint: 'United States', list: 'countries', say: 'not for freelancers in', bad: true },
        { key: 'noLocation', type: 'yes', label: 'Include projects without preferred freelancer location', on: true, say: 'location required' },
        { key: 'myCountry', type: 'text', label: 'Your Upwork account’s country', hint: 'Japan', help: 'Leaves out jobs open only to other countries, such as “U.S. only”.', say: (v) => `open to ${v}` },
      ],
    },
    {
      id: 'qualifications', name: 'Freelancer qualifications', icon: '☰',
      fields: [
        { key: 'talent', type: 'many', label: 'Talent type', options: [['none', 'Not specified'], ['independent', 'Independent only'], ['agency', 'Agency only']], say: (v) => `talent ${v}` },
        { key: 'english', type: 'many', label: 'English level', options: [['none', 'Not specified'], ['basic', 'Basic'], ['conversational', 'Conversational'], ['fluent', 'Fluent'], ['native', 'Native']], say: (v) => `English ${v}` },
        { key: 'jss', type: 'choice', label: 'Job Success Score', seg: true,
          options: [['80', '≥80%'], ['90', '≥90%'], ['no90', 'Exclude if 90%+ required'], ['no80', 'Exclude if 80%+ required']],
          say: (v) => ({ 80: 'JSS 80%+ asked', 90: 'JSS 90%+ asked', no90: 'no JSS 90%+ jobs', no80: 'no JSS 80%+ jobs' })[v] },
        { key: 'prefLanguages', type: 'words', label: 'Preferred language qualifications', hint: 'Spanish', list: 'languages', say: 'language' },
        { key: 'avoidLanguages', type: 'words', label: 'Avoid language qualifications', hint: 'German', list: 'languages', say: 'no language', bad: true },
      ],
    },
    {
      id: 'prefs', name: 'Advanced job preferences', icon: '⚙',
      fields: [
        { key: 'featured', type: 'choice', label: 'Featured (Premium) project', seg: true, options: [['only', 'Only featured'], ['hide', 'Hide featured']], say: (v) => (v === 'only' ? 'featured only' : 'not featured') },
        { key: 'levels', type: 'many', label: 'Experience level', options: LEVELS },
        { key: 'durations', type: 'many', label: 'Project length', options: DURATIONS },
        { key: 'workloads', type: 'many', label: 'Hours per week', options: WORKLOADS },
        { key: 'questions', type: 'choice', label: 'Screening questions', seg: true, options: [['with', 'With questions'], ['without', 'Without questions']], say: (v) => `${v} screening questions` },
        { key: 'attachments', type: 'choice', label: 'Job attachments', seg: true, options: [['only', 'Only with'], ['hide', 'Hide with']], say: (v) => (v === 'only' ? 'with attachments' : 'no attachments') },
      ],
    },
    {
      id: 'categories', name: 'Categories', icon: '⊞',
      fields: [
        { key: 'categories', type: 'words', label: 'Upwork categories to include', hint: 'Web Development', list: 'categories', say: 'in' },
        { key: 'notCategories', type: 'words', label: 'Upwork categories to exclude', hint: 'Video & Animation', list: 'categories', say: 'not in', bad: true },
      ],
    },
    {
      id: 'advanced', name: 'Advanced filters', icon: '≡',
      fields: [
        { key: 'minDesc', type: 'number', label: 'Description length (characters)', range: 'min', say: (v) => `description ${v}+ characters` },
        { key: 'maxDesc', type: 'number', label: 'Description length (characters)', range: 'max', say: (v) => `description up to ${v} characters` },
        { key: 'memberMode', type: 'choice', label: 'Client registration date', seg: true, options: [['more', 'More than'], ['less', 'Less than'], ['dates', 'Specific dates']], ui: true },
        { key: 'memberMonths', type: 'number', label: 'Months ago', when: 'memberMode', unlessValue: ['memberMode', 'dates'],
          say: (v, f) => `client joined ${f.memberMode === 'more' ? 'over' : 'under'} ${v} months ago` },
        { key: 'memberFrom', type: 'date', label: 'Joined from', whenValue: ['memberMode', 'dates'], say: (v) => `client joined from ${v}` },
        { key: 'memberTo', type: 'date', label: 'Joined to', whenValue: ['memberMode', 'dates'], say: (v) => `client joined by ${v}` },
      ],
    },
    {
      id: 'competition', name: 'Competition and time', icon: '◷',
      fields: [
        { key: 'maxProposals', type: 'choice', label: 'Proposals so far', options: [['5', 'Less than 5'], ['10', 'Less than 10'], ['15', 'Less than 15'], ['20', 'Less than 20'], ['50', 'Less than 50']], say: (v) => `under ${v} proposals` },
        { key: 'postedWithin', type: 'choice', label: 'Posted in the last', options: [['1', '1 hour'], ['3', '3 hours'], ['6', '6 hours'], ['12', '12 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days']], say: (v) => `posted in the last ${v} h` },
      ],
    },
  ];
  const FIELDS = SECTIONS.flatMap((section) => section.fields);
  const LISTS = { countries: COUNTRIES, categories: CATEGORIES, languages: LANGUAGES };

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
        let list = (Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/)).map((w) => String(w).trim()).filter(Boolean);
        // 2.0.1: a name with a comma of its own ("Web, Mobile & Software Dev") saved cut in two is joined again.
        if (field.list) list = joinKnown(list, LISTS[field.list]);
        out[field.key] = [...new Set(list)].slice(0, 100);
      } else if (field.type === 'many') {
        const known = field.options.map((o) => o[0]).filter((v) => Array.isArray(value) && value.includes(v));
        // All of them is the same as no choice.
        out[field.key] = known.length === field.options.length ? [] : known;
      } else if (field.type === 'choice') {
        out[field.key] = field.options.some((o) => o[0] === String(value)) ? String(value) : field.def ?? '';
      } else if (field.type === 'date') out[field.key] = /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) ? String(value) : '';
      else out[field.key] = String(value ?? '').trim().slice(0, 500);
    }
    // Filters from before 1.6.0 had no switch: words to exclude were always on.
    if (typeof f.excludeOn !== 'boolean') out.excludeOn = out.exclude.length > 0;
    if (typeof f.advanced !== 'boolean') out.advanced = false;
    return out;
  }

  /** Whether a field is shown (and so counts) with the other choices as they are. */
  function shown(field, f) {
    if (field.when && !f[field.when]) return false;
    if (field.unless && f[field.unless]) return false;
    if (field.whenValue && f[field.whenValue[0]] !== field.whenValue[1]) return false;
    if (field.unlessValue && f[field.unlessValue[0]] === field.unlessValue[1]) return false;
    return true;
  }

  const isSet = (field, value) =>
    field.type === 'yes' ? value !== field.on
      : field.type === 'choice' ? value !== (field.def ?? '')
        : Array.isArray(value) ? value.length > 0 : value !== null && value !== '';

  /** The fields that are chosen: shown, set, and not a switch that only opens others. */
  const chosen = (fields, f) => fields.filter((field) => !field.ui && shown(field, f) && isSet(field, f[field.key]));

  /** How many options of a section are chosen. */
  function countIn(section, filter) {
    return chosen(section.fields, normalize(filter)).length;
  }

  const sayValue = (field, value) => value.map((v) => field.options.find((o) => o[0] === v)[1]).join(' / ');

  function summary(filter) {
    const f = normalize(filter);
    return chosen(FIELDS, f).map((field) => {
      const value = f[field.key];
      if (field.type === 'words') return `${field.say} ${value.join(' / ')}`;
      // A list of choices is said with its names ("client good / excellent"); one choice by its value.
      if (typeof field.say === 'function') return field.say(field.type === 'many' ? sayValue(field, value).toLowerCase() : value, f);
      if (field.type === 'many') return sayValue(field, value);
      return field.say;
    });
  }

  // ------------------------------------------------------------------ words and the advanced query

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
  /** The word or phrase on its own: "java" is not in "JavaScript", "c" is not in "C++". `word*`: any ending. */
  function hasWord(text, word) {
    const w = word.trim();
    const prefix = w.endsWith('*');
    const body = (prefix ? w.slice(0, -1) : w).trim().split(/\s+/).map(escape).join('\\s+');
    if (!body) return false;
    const end = prefix ? '' : '(?![\\p{L}\\p{N}+#])';
    return new RegExp(`(?<![\\p{L}\\p{N}])${body}${end}`, 'iu').test(text);
  }

  /** The query's parts: ( ) "phrase" AND OR NOT and words. */
  function tokens(query) {
    const out = [];
    const re = /\s*(?:(\()|(\))|"([^"]*)"|([^\s()"]+))/gy;
    let m;
    let at = 0;
    while (at < query.length && (m = re.exec(query))) {
      at = re.lastIndex;
      if (m[1]) out.push({ t: '(' });
      else if (m[2]) out.push({ t: ')' });
      else if (m[3] !== undefined) out.push({ t: 'term', v: m[3] });
      else if (/^(AND|OR|NOT)$/.test(m[4])) out.push({ t: m[4] });
      else out.push({ t: 'term', v: m[4] });
    }
    if (query.slice(at).trim()) throw new Error('A quote is not closed.');
    return out;
  }

  /** The query as a tree; throws with what is wrong. */
  function parseQuery(query) {
    const list = tokens(String(query || ''));
    let i = 0;
    const peek = () => list[i];
    function or() {
      let node = and();
      while (peek()?.t === 'OR') {
        i += 1;
        node = { op: 'or', a: node, b: and() };
      }
      return node;
    }
    function and() {
      let node = not();
      while (peek() && (peek().t === 'AND' || peek().t === 'NOT' || peek().t === 'term' || peek().t === '(')) {
        if (peek().t === 'AND') i += 1;
        node = { op: 'and', a: node, b: not() };
      }
      return node;
    }
    function not() {
      if (peek()?.t === 'NOT') {
        i += 1;
        return { op: 'not', a: not() };
      }
      return primary();
    }
    function primary() {
      const tok = list[i++];
      if (!tok) throw new Error('The query ends too early.');
      if (tok.t === '(') {
        const node = or();
        if (list[i++]?.t !== ')') throw new Error('A bracket is not closed.');
        return node;
      }
      if (tok.t === 'term' && tok.v.trim()) return { op: 'term', v: tok.v };
      throw new Error(`“${tok.t === 'term' ? '""' : tok.t}” is not where it can be.`);
    }
    if (!list.length) return null;
    const tree = or();
    if (i < list.length) throw new Error(`“${list[i].t === 'term' ? list[i].v : list[i].t}” is not where it can be.`);
    return tree;
  }

  function queryError(query) {
    try {
      parseQuery(query);
      return null;
    } catch (error) {
      return error.message;
    }
  }

  function matchTree(node, text) {
    if (!node) return true;
    if (node.op === 'term') return hasWord(text, node.v);
    if (node.op === 'not') return !matchTree(node.a, text);
    if (node.op === 'and') return matchTree(node.a, text) && matchTree(node.b, text);
    return matchTree(node.a, text) || matchTree(node.b, text);
  }

  // ------------------------------------------------------------------ the client's rank

  /** Points for each thing the job shows about the client; the rank is the share of the points it could have had. */
  const SCORE_PARTS = [
    ['payment verified', 20, (j) => (j.clientPaymentVerified === null || j.clientPaymentVerified === undefined ? null : j.clientPaymentVerified ? 20 : 0)],
    ['total spent', 20, (j) => (known(j.clientSpent) ? (j.clientSpent >= 100_000 ? 20 : j.clientSpent >= 10_000 ? 15 : j.clientSpent >= 1_000 ? 10 : j.clientSpent > 0 ? 5 : 0) : null)],
    ['hires', 15, (j) => (known(j.clientHires) ? (j.clientHires >= 20 ? 15 : j.clientHires >= 5 ? 10 : j.clientHires >= 1 ? 5 : 0) : null)],
    ['hire rate', 15, (j) => (known(j.clientHireRate) ? (j.clientHireRate >= 75 ? 15 : j.clientHireRate >= 50 ? 10 : j.clientHireRate >= 25 ? 5 : 0) : null)],
    ['rating', 20, (j) => (known(j.clientRating) && j.clientRating > 0 ? (j.clientRating >= 4.8 ? 20 : j.clientRating >= 4.5 ? 15 : j.clientRating >= 4 ? 10 : j.clientRating >= 3 ? 5 : 0) : null)],
    ['reviews', 10, (j) => (known(j.clientReviews) ? (j.clientReviews >= 20 ? 10 : j.clientReviews >= 5 ? 7 : j.clientReviews >= 1 ? 4 : 0) : null)],
  ];
  const RANK_FROM = [['excellent', 80], ['good', 60], ['medium', 40], ['risky', 0]];
  const RANK_HELP = [
    'betaU’s own score, 0 to 100, from what the job shows about the client:',
    'payment verified 20 · total spent up to 20 ($1+ 5, $1K+ 10, $10K+ 15, $100K+ 20) · hires up to 15 (1+ 5, 5+ 10, 20+ 15)',
    '· hire rate up to 15 (25%+ 5, 50%+ 10, 75%+ 15) · rating up to 20 (3+ 5, 4+ 10, 4.5+ 15, 4.8+ 20) · reviews up to 10 (1+ 4, 5+ 7, 20+ 10).',
    'Only what is shown counts: the score is the share of those points. Excellent 80+, Good 60+, Medium 40+, Risky below 40.',
    'A list card shows too little: the rank is checked on the job page.',
  ].join(' ');

  function clientScore(job) {
    let got = 0;
    let could = 0;
    for (const [, max, points] of SCORE_PARTS) {
      const p = points(job);
      if (p === null) continue;
      got += p;
      could += max;
    }
    if (!could) return { score: null, rank: null };
    const score = Math.round((got / could) * 100);
    return { score, rank: RANK_FROM.find(([, from]) => score >= from)[0] };
  }

  // ------------------------------------------------------------------ checking a job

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

  /** "Mar 2020" / "Mar 9, 2020" → a time, or null. */
  function joined(value) {
    if (!known(value)) return null;
    const t = String(value).trim();
    const at = Date.parse(/^[A-Za-z]{3,9}\s+\d{4}$/.test(t) ? t.replace(/\s+/, ' 1, ') : t);
    return Number.isFinite(at) ? at : null;
  }

  const US = /\bu\.?s\.?a?\b|united states|america/i;
  const UK = /\bu\.?k\.?\b|united kingdom|england|britain/i;
  const plain = (s) => String(s).toLowerCase().replace(/\bu\.s\.a?\.?|\busa?\b/g, 'united states').replace(/\bu\.k\.|\buk\b/g, 'united kingdom');

  /**
   * `card`: a list card, only what it states counts. `full` (1.7.1): that card came with the search
   * page's own data for the job (the whole description, every skill, the pay as Upwork has it), so
   * the words, the description's length and a missing rate are checked on it too.
   */
  function check(job, filter, { card = false, full = false, now = Date.now() } = {}) {
    const whole = !card || full;
    const f = normalize(filter);
    const x = job.extras || {};
    const parts = {
      title: job.title || '',
      description: job.description || '',
      skills: (job.skills || []).join('\n'),
    };
    const textIn = (chosenParts) => (chosenParts.length ? chosenParts : PARTS.map((p) => p[0])).map((p) => parts[p]).filter(Boolean).join('\n');

    // ---- keywords
    if (f.excludeOn) {
      const bad = f.exclude.find((word) => hasWord(textIn(f.excludeIn), word));
      if (bad) return `has “${bad}”`;
    }
    // A card shows only the start of the description: words are checked on the job page (or the card's data).
    if (whole) {
      const text = textIn(f.includeIn);
      if (f.advanced) {
        if (f.query && !queryError(f.query) && !matchTree(parseQuery(f.query), text)) return 'does not fit your search query';
      } else if (f.include.length && !f.include.some((word) => hasWord(text, word))) return 'has none of your words';
    }

    // ---- job terms
    if (f.payTypes.length && known(job.payType) && !f.payTypes.includes(job.payType)) return job.payType === 'hourly' ? 'hourly' : 'fixed price';
    const hourlyAt = f.lowerRange ? job.hourlyMin ?? job.hourlyMax : job.hourlyMax ?? job.hourlyMin;
    let pay = job.payType === 'hourly' ? hourlyAt : job.payType === 'fixed' ? job.fixedBudget : null;
    // $5 or less: a placeholder, not a budget (when they are not wanted).
    const top = job.payType === 'hourly' ? job.hourlyMax ?? job.hourlyMin : pay;
    if (!f.placeholder && known(top) && top <= 5) pay = null;
    if (known(pay)) {
      if (job.payType === 'hourly' && f.minHourly && pay < f.minHourly) return `pays $${pay}/hr`;
      if (job.payType === 'hourly' && f.maxHourly && pay > f.maxHourly) return `pays $${pay}/hr`;
      if (job.payType === 'fixed' && f.minFixed && pay < f.minFixed) return `budget $${pay}`;
      if (job.payType === 'fixed' && f.maxFixed && pay > f.maxFixed) return `budget $${pay}`;
    } else if (whole && !f.noPay) return known(top) ? `a placeholder budget ($${top})` : 'shows no rate or budget';
    if (known(job.connects)) {
      if (f.maxConnects && job.connects > f.maxConnects) return `${job.connects} Connects`;
      if (f.minConnects && job.connects < f.minConnects) return `${job.connects} Connects`;
    }

    // ---- advanced job preferences
    const duration = durationKey(job.duration);
    if (f.durations.length && duration && !f.durations.includes(duration)) return job.duration;
    const workload = workloadKey(job.workload);
    if (f.workloads.length && workload && !f.workloads.includes(workload)) return job.workload;
    const level = levelKey(job.experienceLevel);
    if (f.levels.length && level && !f.levels.includes(level)) return job.experienceLevel;
    const featured = x.featured ?? job.featured;
    if (f.featured === 'only' && (featured === false || (!card && !featured))) return 'not featured';
    if (f.featured === 'hide' && featured) return 'a featured job';
    if (known(x.questions)) {
      if (f.questions === 'with' && !x.questions) return 'no screening questions';
      if (f.questions === 'without' && x.questions) return `${x.questions} screening question${x.questions === 1 ? '' : 's'}`;
    }
    if (known(x.attachments)) {
      if (f.attachments === 'only' && !x.attachments) return 'no attachments';
      if (f.attachments === 'hide' && x.attachments) return 'has attachments';
    }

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
      if (!card && f.ranks.length) {
        const { score, rank } = clientScore(job);
        if (rank && !f.ranks.includes(rank)) return `client rank ${rank} (${score})`;
      }
    }
    // 2.3.2: no reviews and only the country (no city, company or name): nobody to write to. A card never shows these.
    const named = (job.clientNames || []).length || known(job.clientName);
    if (!card && f.knownClients && known(job.clientCountry) && !job.clientReviews && !known(job.clientCity) && !known(job.clientCompany) && !named) {
      return 'client known only by their country (no reviews, city, company or name)';
    }
    if (known(job.clientAvgHourly)) {
      if (f.minAvgHourly && job.clientAvgHourly < f.minAvgHourly) return `client pays others $${job.clientAvgHourly}/hr`;
      if (f.maxAvgHourly && job.clientAvgHourly > f.maxAvgHourly) return `client pays others $${job.clientAvgHourly}/hr`;
    }
    if (known(job.clientCountry)) {
      const where = country(job.clientCountry);
      if (f.countries.length && !f.countries.some((c) => country(c) === where)) return `client in ${job.clientCountry}`;
      if (f.notCountries.some((c) => country(c) === where)) return `client in ${job.clientCountry}`;
    }
    const since = joined(job.clientMemberSince);
    if (since !== null && f.memberMode) {
      const months = (now - since) / (30.44 * 86_400_000);
      if (f.memberMode === 'more' && f.memberMonths && months < f.memberMonths) return `client joined ${job.clientMemberSince}`;
      if (f.memberMode === 'less' && f.memberMonths && months > f.memberMonths) return `client joined ${job.clientMemberSince}`;
      if (f.memberMode === 'dates') {
        // A month is all that is known: the whole month counts.
        const end = since + 31 * 86_400_000;
        if (f.memberFrom && end < Date.parse(f.memberFrom)) return `client joined ${job.clientMemberSince}`;
        if (f.memberTo && since > Date.parse(f.memberTo) + 86_400_000) return `client joined ${job.clientMemberSince}`;
      }
    }

    // ---- where the freelancer may be
    const location = x.prefLocation || job.locationLimit;
    const open = !known(location) || /worldwide|anywhere/i.test(location);
    if (known(location)) {
      for (const [key, re, name] of [['usJobs', US, 'U.S.'], ['ukJobs', UK, 'U.K.']]) {
        const forThem = !open && re.test(location);
        if (f[key] === 'exclude' && forThem) return `for freelancers in the ${name}`;
        if (f[key] === 'only' && !forThem) return open ? `open worldwide, not only the ${name}` : location;
      }
    }
    if (!open) {
      const where = plain(location);
      if (f.prefLocations.length && !f.prefLocations.some((l) => where.includes(plain(country(l))))) return location;
      const avoid = f.avoidLocations.find((l) => where.includes(plain(country(l))));
      if (avoid) return location;
      if (f.myCountry && !where.includes(plain(country(f.myCountry)))) return location;
    } else if (!card && !f.noLocation) return 'no preferred freelancer location';

    // ---- qualifications (job page only)
    if (x.qualificationsRead) {
      const talent = x.talent || 'none';
      if (f.talent.length && !f.talent.includes(talent)) return talent === 'none' ? 'talent type not specified' : `${talent} talent`;
      const english = x.english || 'none';
      if (f.english.length && !f.english.includes(english)) return english === 'none' ? 'English level not specified' : `English ${english}`;
      const jss = x.jss ?? null;
      if (f.jss === '80' && !(jss >= 80)) return jss ? `JSS ${jss}% asked` : 'no JSS asked';
      if (f.jss === '90' && !(jss >= 90)) return jss ? `JSS ${jss}% asked` : 'no JSS asked';
      if (f.jss === 'no90' && jss >= 90) return `JSS ${jss}%+ required`;
      if (f.jss === 'no80' && jss >= 80) return `JSS ${jss}%+ required`;
      const languages = (x.languages || []).map((l) => l.toLowerCase());
      if (languages.length && f.prefLanguages.length && !f.prefLanguages.some((l) => languages.some((have) => have.includes(l.toLowerCase())))) return `language ${x.languages.join(', ')}`;
      const avoidLanguage = f.avoidLanguages.find((l) => languages.some((have) => have.includes(l.toLowerCase())));
      if (avoidLanguage) return `language ${avoidLanguage}`;
    }

    // ---- categories
    if (known(job.category)) {
      const cat = job.category.toLowerCase();
      // 2.0.1: a chosen category takes in its subcategories (Upwork labels a job with its subcategory).
      const isIn = (list) => {
        const names = categoryNames(list);
        return names.has(cat) || [...names].some((c) => cat.includes(c));
      };
      if (f.categories.length && !isIn(f.categories)) return job.category;
      if (isIn(f.notCategories)) return job.category;
    }

    // ---- advanced filters (the whole description: the job page, or the card's data)
    if (whole && known(job.description)) {
      const length = job.description.length;
      if (f.minDesc && length < f.minDesc) return `description ${length} characters`;
      if (f.maxDesc && length > f.maxDesc) return `description ${length} characters`;
    }

    // ---- competition and time
    const proposals = proposalsFrom(job.proposals);
    if (f.maxProposals && proposals !== null && proposals >= Number(f.maxProposals)) return `${job.proposals} proposals`;
    if (f.postedWithin && known(job.postedAt) && now - Date.parse(job.postedAt) > Number(f.postedWithin) * 3_600_000) return 'posted too long ago';
    return null;
  }

  // ------------------------------------------------------------------ the same on Upwork

  /** Upwork narrows what it can (check() still decides); options it lacks are left to check(). */
  function searchUrl(filter) {
    const f = normalize(filter);
    const p = new URLSearchParams();
    if (f.advanced && f.query && !queryError(f.query)) p.set('q', f.query);
    else if (!f.advanced && f.include.length) p.set('q', f.include.map((w) => (/^[\p{L}\p{N}]+$/u.test(w) ? w : `"${w.replace(/"/g, '')}"`)).join(' OR '));
    p.set('sort', 'recency');
    p.set('per_page', '50');
    const codes = (options, chosenOnes) => options.filter((o) => chosenOnes.includes(o[0])).map((o) => o[2]).join(',');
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

  root.BetaUFilter = { SECTIONS, LISTS, CATEGORY_GROUPS, joinKnown, RANK_HELP, normalize, shown, countIn, summary, check, searchUrl, clientScore, queryError };
})(typeof globalThis !== 'undefined' ? globalThis : self);
