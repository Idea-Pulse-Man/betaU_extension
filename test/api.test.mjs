// node --test test/*.test.mjs   (no dependencies)
// 1.9.0: Upwork's own API answers (userJobSearch, a job's details), read into romva's fields, and
// a recorded details request made for another job. The shapes below follow Upwork's GraphQL as
// known (2026-12-07); the live ones are kept in storage.local `gqlSamples` to check against.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../lib/upwork-parse.js';
import '../lib/upwork-api.js';
import '../lib/filter.js';

const U = globalThis.BetaUApi;
const F = globalThis.BetaUFilter;

const SEARCH = {
  data: {
    search: {
      universalSearchNuxt: {
        userJobSearchV1: {
          paging: { total: 2, offset: 0, count: 10 },
          results: [
            {
              id: '2129295397759141929',
              title: '3D Model for Canon Lenses',
              description: 'Looking for someone to create a 3MF file based on a spring design.',
              ontologySkills: [{ uid: '1', prefLabel: '3D Modeling' }, { uid: '2', prefLabel: 'Autodesk Fusion 360' }],
              upworkHistoryData: {
                client: { paymentVerificationStatus: 'VERIFIED', country: 'United States', totalReviews: 12, totalFeedback: 4.91, totalSpent: { isoCurrencyCode: 'USD', amount: '15230.5' } },
              },
              jobTile: {
                job: {
                  id: '2129295397759141929',
                  ciphertext: '~022129295397759141929',
                  jobType: 'HOURLY',
                  hourlyBudgetMin: '25.0',
                  hourlyBudgetMax: '45.0',
                  contractorTier: 'IntermediateLevel',
                  publishTime: '2026-12-05T19:23:09.580Z',
                  premium: false,
                  personsToHire: 1,
                  totalApplicants: 7,
                  hourlyEngagementType: 'LESS_THAN_30',
                  hourlyEngagementDuration: { label: '1 to 3 months' },
                },
              },
            },
            {
              id: '2129295397759141000',
              title: 'Logo for a bakery',
              description: 'Fixed price logo work.',
              ontologySkills: [{ prefLabel: 'Logo Design' }],
              upworkHistoryData: { client: { paymentVerificationStatus: 'UNVERIFIED', country: 'Canada', totalReviews: 0, totalFeedback: 0, totalSpent: null } },
              jobTile: { job: { ciphertext: '~022129295397759141000', jobType: 'FIXED', fixedPriceAmount: { isoCurrencyCode: 'USD', amount: '150.0' }, contractorTier: 'EntryLevel', createTime: '2026-12-05T18:00:00.000Z', premium: true } },
            },
          ],
        },
      },
    },
  },
};

test('userJobSearch: every job with its card data', () => {
  const jobs = U.searchJobsFrom(SEARCH);
  assert.equal(jobs.length, 2);
  const [a, b] = jobs;
  assert.equal(a.upworkId, '~022129295397759141929');
  assert.equal(a.uid, '2129295397759141929');
  assert.equal(a.title, '3D Model for Canon Lenses');
  assert.deepEqual(a.skills, ['3D Modeling', 'Autodesk Fusion 360']);
  assert.equal(a.payType, 'hourly');
  assert.equal(a.hourlyMin, 25);
  assert.equal(a.hourlyMax, 45);
  assert.equal(a.experienceLevel, 'Intermediate');
  assert.equal(a.duration, '1 to 3 months');
  assert.equal(a.workload, 'Less than 30 hrs/week');
  assert.equal(a.proposals, '5 to 10');
  assert.equal(a.postedAt, '2026-12-05T19:23:09.580Z');
  assert.equal(a.clientCountry, 'United States');
  assert.equal(a.clientPaymentVerified, true);
  assert.equal(a.clientSpent, 15230.5);
  assert.equal(a.clientReviews, 12);
  assert.equal(a.clientRating, 4.91);
  assert.equal(b.payType, 'fixed');
  assert.equal(b.fixedBudget, 150);
  assert.equal(b.hourlyMin, undefined);
  assert.equal(b.clientPaymentVerified, false);
  assert.equal(b.experienceLevel, 'Entry level');
  assert.deepEqual(b.extras, { featured: true });
});

test('the search page store / Find Work feed shape is read too', () => {
  const feed = { data: { mostRecentJobsFeed: { results: [{ uid: '1', ciphertext: '~01abcdef0123456789', title: 'Feed job', description: 'x', type: 2, hourlyBudget: { min: 10, max: 20 }, client: { location: { country: 'India' }, totalSpent: 100 } }] } } };
  const [job] = U.searchJobsFrom(feed);
  assert.equal(job.upworkId, '~01abcdef0123456789');
  assert.equal(job.payType, 'hourly');
  assert.equal(job.hourlyMin, 10);
  assert.equal(job.clientCountry, 'India');
});

test('a search card is checked by the filters as a full card', () => {
  const [a] = U.searchJobsFrom(SEARCH);
  const card = { ...a, id: a.upworkId, full: true };
  assert.equal(F.check(card, F.normalize({}), { card: true, full: true }), null);
});

const DETAILS = {
  data: {
    jobAuthDetails: {
      opening: {
        job: {
          ciphertext: '~022129295397759141929',
          title: '3D Model for Canon Lenses',
          description: 'Looking for someone to create a 3MF file based on a spring design. Thanks, Robert Smith',
          type: 'HOURLY',
          contractorTier: 'IntermediateLevel',
          extendedBudgetInfo: { hourlyBudgetMin: 25, hourlyBudgetMax: 45 },
          clientActivity: { totalApplicants: 7, totalInvitedToInterview: 2, invitationsSent: 3 },
          questions: [{ question: 'Have you modeled lenses before?', position: 1 }],
          qualifications: { type: 'INDEPENDENT', minJobSuccessScore: 90 },
          isPremium: false,
        },
        sandsData: { ontologySkills: [{ prefLabel: '3D Modeling' }] },
      },
      buyer: {
        info: {
          location: { country: 'United States', city: 'Austin' },
          stats: { totalAssignments: 30, totalJobsWithHires: 20, score: 4.91, feedbackCount: 12, totalCharges: { amount: 15230.5 }, hoursCount: 400 },
          jobs: { postedCount: 25 },
          company: { contractDate: '2019-03-02T00:00:00Z', name: null, profile: { industry: 'Art & Design', size: 2 } },
          avgHourlyJobsRate: { amount: 31.2 },
        },
        workHistory: [
          { jobInfo: { title: 'Lens hood model' }, contractorInfo: { contractorName: 'Ana P.' }, feedbackToClient: { comment: 'Working with Robert was great, very clear instructions.', score: 5 }, feedback: { comment: 'Ana did great.' }, startDate: '2026-01-01', endDate: '2026-02-01' },
          { jobInfo: { title: 'Mount adapter' }, contractorInfo: { contractorName: 'Li W.' }, feedbackToClient: { comment: 'Thanks Robert, great client!' } },
        ],
      },
    },
  },
};

test('a job’s details: the job, the client, their history and the quick find’s text', () => {
  const d = U.detailsFrom(DETAILS);
  assert.ok(d);
  const j = d.job;
  assert.equal(j.upworkId, '~022129295397759141929');
  assert.equal(j.title, '3D Model for Canon Lenses');
  assert.equal(j.payType, 'hourly');
  assert.equal(j.hourlyMin, 25);
  assert.equal(j.interviewing, 2);
  assert.equal(j.invitesSent, 3);
  assert.equal(j.proposals, '5 to 10');
  assert.equal(j.clientCountry, 'United States');
  assert.equal(j.clientCity, 'Austin');
  assert.equal(j.clientSpent, 15230.5);
  assert.equal(j.clientHires, 20);
  assert.equal(j.clientJobsPosted, 25);
  assert.equal(j.clientRating, 4.91);
  assert.equal(j.clientReviews, 12);
  assert.equal(j.clientAvgHourly, 31.2);
  assert.equal(j.clientHours, 400);
  assert.equal(j.clientIndustry, 'Art & Design');
  assert.equal(j.clientCompanySize, '2 people');
  assert.deepEqual(j.screeningQuestions, ['Have you modeled lenses before?']);
  // 2.6.0: who the client is is read on romva, from each review and its freelancer.
  assert.equal(j.clientName, undefined);
  assert.ok(d.context.historyItems.some((h) => h.freelancer && h.review));
  assert.equal(d.extras.talent, 'independent');
  assert.equal(d.extras.jss, 90);
  assert.equal(d.extras.questions, 1);
  assert.equal(d.extras.qualificationsRead, true);
  assert.match(d.context.about, /Austin/);
  assert.match(d.context.reviews, /recent history/);
  assert.match(d.context.reviews, /To freelancer: Ana P\./);
  assert.equal(d.reviews, 2);
});

test('kindOf: a search, a job’s details, something else', () => {
  assert.equal(U.kindOf('userJobSearch', SEARCH), 'search');
  assert.equal(U.kindOf('gql-query-get-auth-job-details', DETAILS), 'details');
  assert.equal(U.kindOf('someAlias', DETAILS), 'details');
  assert.equal(U.kindOf('getUserInfo', { data: { user: { name: 'x' } } }), 'other');
  assert.equal(U.kindOf('similarJobs', SEARCH), 'other');
});

test('a details request made for another job: its id, and its number', () => {
  const rec = {
    alias: 'gql-query-get-auth-job-details',
    url: 'https://www.upwork.com/api/graphql/v1?alias=gql-query-get-auth-job-details',
    method: 'POST',
    body: JSON.stringify({ query: 'query($id: ID!) { jobAuthDetails(id: $id) { opening { job { title } } } }', variables: { id: '~022129295397759141929', isLoggedIn: true } }),
  };
  const next = U.swapJobId(rec, { id: '~021999888777666555444' });
  assert.equal(JSON.parse(next.body).variables.id, '~021999888777666555444');
  assert.equal(next.url, rec.url);
  const byNumber = { ...rec, body: JSON.stringify({ query: 'q', variables: { jobUid: '2129295397759141929' } }) };
  assert.equal(JSON.parse(U.swapJobId(byNumber, { id: '~021999888777666555444', uid: '1999888777666555444' }).body).variables.jobUid, '1999888777666555444');
  // The number from the id when the search did not give one.
  assert.equal(JSON.parse(U.swapJobId(byNumber, { id: '~021999888777666555444' }).body).variables.jobUid, '1999888777666555444');
  assert.equal(U.swapJobId({ ...rec, body: '{"variables":{}}' }, { id: '~021999888777666555444' }), null);
});

test('aliasOf and a short sample', () => {
  assert.equal(U.aliasOf('https://www.upwork.com/api/graphql/v1?alias=userJobSearch'), 'userJobSearch');
  const s = U.sample({ list: [1, 2, 3, 4, 5], text: 'x'.repeat(1000) });
  assert.deepEqual(s.list, [1, 2, 3, '… 5 in all']);
  assert.equal(s.text.length, 400);
});

// jobAuthDetails as Upwork's web app is publicly known to ask it: the title and id under `opening.info`,
// the skills in `opening.sandsData`, the questions and qualifications next to `opening`, no history.
const AUTH_DETAILS = {
  data: {
    jobAuthDetails: {
      hiddenReason: null,
      opening: {
        postedOn: '2026-12-05T19:23:09.580Z',
        workload: 'Less than 30 hrs/week',
        contractorTier: 'ExpertLevel',
        description: 'We need a Shopify expert. Best, Dana',
        info: { ciphertext: '~021999888777666555444', id: '1999888777666555444', type: 'FIXED', title: 'Shopify store fixes', premium: true },
        sandsData: { ontologySkills: [{ prefLabel: 'Shopify' }], additionalSkills: [{ prefLabel: 'Liquid' }] },
        budget: { amount: 400, currencyCode: 'USD' },
        engagementDuration: { label: 'Less than 1 month' },
        clientActivity: { totalApplicants: 22, totalInvitedToInterview: 1, invitationsSent: 0 },
        category: { name: 'Ecommerce Development' },
      },
      qualifications: { type: 'AGENCY', englishProficiency: 'FLUENT' },
      questions: [{ question: 'Your best Shopify store?', position: 0 }],
      buyer: {
        isPaymentMethodVerified: true,
        location: { country: 'Germany', city: 'Berlin' },
        stats: { totalJobsWithHires: 4, score: 5, feedbackCount: 3, totalCharges: { amount: 2200 } },
        jobs: { postedCount: 6 },
        company: { companyId: '1554433221100998877', contractDate: '2021-05-15T12:00:00Z', profile: { industry: 'Retail', size: 'Small company (2-9 people)' } },
      },
    },
  },
};

const HISTORY = {
  data: {
    clientWorkHistory: {
      items: [
        { jobInfo: { title: 'Theme tweak' }, contractorInfo: { contractorName: 'Sam K.' }, feedbackToClient: { comment: 'Thanks Dana, great to work with!' } },
        { jobInfo: { title: 'App setup' }, contractorInfo: { contractorName: 'Ivo M.' }, feedbackToClient: { comment: 'Working with Dana was a pleasure.' } },
      ],
    },
  },
};

test('jobAuthDetails with the title and id under opening.info', () => {
  const d = U.detailsFrom(AUTH_DETAILS);
  assert.ok(d, 'read');
  const j = d.job;
  assert.equal(j.upworkId, '~021999888777666555444');
  assert.equal(j.title, 'Shopify store fixes');
  assert.equal(j.payType, 'fixed');
  assert.equal(j.fixedBudget, 400);
  assert.equal(j.experienceLevel, 'Expert');
  assert.equal(j.duration, 'Less than 1 month');
  assert.equal(j.workload, 'Less than 30 hrs/week');
  assert.equal(j.proposals, '20 to 50');
  assert.equal(j.category, 'Ecommerce Development');
  assert.deepEqual(j.skills.sort(), ['Liquid', 'Shopify']);
  assert.equal(j.clientCity, 'Berlin');
  assert.equal(j.clientPaymentVerified, true);
  assert.equal(j.clientJobsPosted, 6);
  assert.equal(j.clientHireRate, 67);
  assert.equal(j.clientMemberSince, 'May 2021');
  assert.deepEqual(j.screeningQuestions, ['Your best Shopify store?']);
  assert.equal(d.extras.talent, 'agency');
  assert.equal(d.extras.english, 'fluent');
  assert.equal(d.extras.featured, true);
  assert.equal(d.reviews, 0);
  assert.equal(U.kindOf('gql-query-get-auth-job-details', AUTH_DETAILS), 'details');
});

test('a client history asked apart: learned by the ids it carries, made for the next job’s client', () => {
  assert.equal(U.kindOf('gql-query-get-client-work-history', HISTORY), 'history');
  const refs = U.refsOf(AUTH_DETAILS);
  assert.equal(refs['job.id'], '~021999888777666555444');
  assert.equal(refs['buyer.company.companyId'], '1554433221100998877');
  const rec = { url: 'https://www.upwork.com/api/graphql/v1?alias=gql-query-get-client-work-history', method: 'POST', body: '{"variables":{"companyId":"1554433221100998877","offset":0}}' };
  const used = U.refsIn(rec, refs);
  assert.deepEqual(used, { 'buyer.company.companyId': '1554433221100998877' });
  // Another job, another client.
  const other = structuredClone(DETAILS);
  other.data.jobAuthDetails.buyer.info.company.companyId = '1777777777777777777';
  const next = U.swapRefs(rec, used, U.refsOf(other));
  assert.match(next.body, /1777777777777777777/);
  assert.equal(U.swapRefs(rec, used, {}), null);
  // Its reviews go to romva, which reads the client's name from them (2.6.0).
  const d = U.withHistory(U.detailsFrom(AUTH_DETAILS), U.historyFrom(HISTORY));
  assert.equal(d.reviews, 2);
  assert.equal(d.job.clientName, undefined);
  assert.ok(d.context.historyItems.some((h) => /Dana/.test(h.review)));
  assert.match(d.context.reviews, /To freelancer: Sam K\./);
});

test('the search asked from its first page with 50 jobs; its order read', () => {
  const rec = { body: JSON.stringify({ query: 'q', variables: { requestVariables: { userQuery: '3d', sort: 'relevance+desc', paging: { offset: 20, count: 10 } } } }) };
  const first = JSON.parse(U.firstPage(rec).body).variables.requestVariables.paging;
  assert.deepEqual(first, { offset: 0, count: 50 });
  assert.equal(U.sortOf(rec), 'relevance+desc');
  assert.equal(U.firstPage({ body: 'not json' }).body, 'not json');
});

test('a GET details request with its id written %7E in the address', () => {
  const rec = { url: 'https://www.upwork.com/api/graphql/v1?alias=jobDetails&variables=%7B%22id%22%3A%22%7E022129295397759141929%22%7D', method: 'GET', body: null };
  const next = U.swapJobId(rec, { id: '~021999888777666555444' });
  assert.match(decodeURIComponent(next.url), /~021999888777666555444/);
  assert.doesNotMatch(decodeURIComponent(next.url), /2129295397759141929/);
});

// 2.0.2: betaU's own search, its settings from the search page's address, as the page sent them (HAR, 2026-12-07).
test('search settings from a search page address match what Upwork’s page sends', () => {
  const { variables, guessed, ignored } = U.searchVariablesFromUrl(
    'https://www.upwork.com/nx/search/jobs/?amount=500-999,1000-4999,5000-&category2_uid=531770282580668419,531770282580668418&jobs_feed=all-jobs&per_page=50&q=%2F&sort=recency&subcategory2_uid=1356688560628174848,531770282601639948&t=0,1',
  );
  assert.deepEqual(variables, {
    requestVariables: {
      highlight: true, paging: { offset: 0, count: 50 }, hiringNow: false,
      budget: ['500-999', '1000-4999', '5000-'], category2Uid: ['531770282580668419', '531770282580668418'], userQuery: '/', sort: 'recency',
      subcategory2Uid: ['1356688560628174848', '531770282601639948'], jobType: ['hourly', 'fixed'],
    },
    includeUpworkNowJobDetails: true,
  });
  assert.deepEqual(guessed, []);
  assert.deepEqual(ignored, []);
  const more = U.searchVariablesFromUrl('https://www.upwork.com/nx/search/jobs/?contractor_tier=2,3&payment_verified=1&location=Americas');
  assert.deepEqual(more.variables.requestVariables.contractorTier, ['2', '3']);
  assert.deepEqual(more.guessed, ['contractor_tier', 'payment_verified']);
  assert.deepEqual(more.ignored, ['location']);
});

// 2.0.9: jobAuthDetails as the live job preview got it (HAR, 2026-12-07; betaU's DETAILS query):
// the job under `opening.job` (its title under `info`), qualifications and questions next to it,
// the client under `buyer.info`, a new hourly job with no activity counted yet.
const LIVE_DETAILS = {
  data: {
    jobAuthDetails: {
      opening: {
        job: {
          postedOn: '2026-12-07T20:51:11.883Z',
          workload: 'Less than 30 hrs/week',
          contractorTier: 'IntermediateLevel',
          description: 'I need a freelancer to keep my Drupal site secure.',
          info: { ciphertext: '~022130042460360763660', id: '2130042460360763660', type: 'HOURLY', title: 'Drupal Security Maintenance', hideBudget: false, premium: false },
          category: { name: 'Web Development' },
          budget: { amount: 0, currencyCode: 'USD' },
          engagementDuration: { label: 'More than 6 months', weeks: 30 },
          extendedBudgetInfo: { hourlyBudgetMin: 11, hourlyBudgetMax: 22, hourlyBudgetType: 'DEFAULT' },
          clientActivity: { lastBuyerActivity: null, totalApplicants: null, totalHired: null, totalInvitedToInterview: null, unansweredInvites: null, invitationsSent: null, numberOfPositionsToHire: 1 },
        },
        qualifications: { countries: null, regions: null, states: null, timezones: null, location: null, locations: null, type: 'ANY', localMarket: true, prefEnglishSkill: 'ANY' },
        questions: [],
      },
      buyer: {
        isPaymentMethodVerified: true,
        info: {
          location: { city: 'Austin', country: 'USA' },
          stats: { totalAssignments: 2, hoursCount: 159.17, feedbackCount: 0, score: 0, totalJobsWithHires: 1, totalCharges: { amount: 11316.2 } },
          company: { name: null, companyId: '1925643714262965300', contractDate: '2025-05-22T00:00:00.000Z', profile: { industry: 'Education', size: 10 } },
          jobs: { openCount: 1, postedCount: 1 },
          avgHourlyJobsRate: { amount: 67.95 },
        },
        workHistory: [{ status: 'ACTIVE', jobInfo: { title: 'Site care' }, contractorInfo: { contractorName: 'Ana P.' }, feedbackToClient: null }],
      },
      workLocation: { onSiteCity: null, onSiteCountry: null, onSiteType: null },
    },
  },
};

test('the live jobAuthDetails shape: location, hourly range, client box; what Upwork left empty', () => {
  const j = U.detailsFrom(LIVE_DETAILS).job;
  assert.equal(j.title, 'Drupal Security Maintenance');
  assert.equal(j.payType, 'hourly');
  assert.equal(j.hourlyMin, 11);
  assert.equal(j.hourlyMax, 22);
  assert.equal(j.locationLimit, 'Worldwide');
  assert.equal(j.clientCity, 'Austin');
  assert.equal(j.clientAvgHourly, 67.95);
  assert.equal(j.clientJobsPosted, 1);
  assert.deepEqual(U.emptyAtUpwork(LIVE_DETAILS).sort(), ['clientCompany', 'clientName', 'clientRating', 'fixedBudget', 'interviewing', 'invitesSent'].sort());
  // No rate range set: Upwork has none.
  const noRate = structuredClone(LIVE_DETAILS);
  noRate.data.jobAuthDetails.opening.job.extendedBudgetInfo = { hourlyBudgetMin: null, hourlyBudgetMax: null };
  assert.ok(U.emptyAtUpwork(noRate).includes('hourlyMin'));
});

test('where the freelancer must be, from the qualifications', () => {
  assert.equal(U.locationLimitOf({ countries: ['United States'] }), 'U.S. only');
  assert.equal(U.locationLimitOf({ countries: ['USA'], location: { country: 'USA' } }), 'U.S. only');
  assert.equal(U.locationLimitOf({ countries: ['Canada', 'United Kingdom'] }), 'Only freelancers located in Canada, United Kingdom');
  assert.equal(U.locationLimitOf({ regions: ['Europe'] }), 'Only freelancers located in Europe');
  assert.equal(U.locationLimitOf({ countries: null, locations: [{ id: '123', type: 'COUNTRY' }] }), null);
  assert.equal(U.locationLimitOf(null), null);
  assert.equal(U.locationLimitOf({ countries: null }, { onSiteCity: 'Austin', onSiteState: 'TX', onSiteCountry: 'USA' }), 'Only freelancers located in Austin, TX, USA');
});

test('the Connects price, from the page’s own connects query', () => {
  const answer = { data: { pricingJobPost: { price: 20, context: 'OTHER', auctionPrice: -1 }, connectsSummary: { connectsBalance: 0 } } };
  assert.equal(U.connectsFrom(answer), 20);
  assert.equal(U.connectsFrom({ data: { pricingJobPost: null } }), null);
  assert.equal(U.jobNumber('~022130042460360763660'), '2130042460360763660');
});

test("the API's history: Copy reviews gets the freelancers' reviews of the client, never the client's own (2.3.1)", () => {
  const history = structuredClone(HISTORY);
  history.data.clientWorkHistory.items[0].feedback = { comment: 'Sam was quick and careful.', score: 5 };
  history.data.clientWorkHistory.items[0].feedbackToClient.score = 5;
  history.data.clientWorkHistory.items[0].startDate = '2025-03-01';
  history.data.clientWorkHistory.items[0].endDate = '2025-04-10';
  const d = U.withHistory(U.detailsFrom(AUTH_DETAILS), U.historyFrom(history));
  assert.equal(
    d.context.freelancerReviews,
    'Freelancers’ reviews of the client (2)\n\nTheme tweak · Mar 2025 - Apr 2025\nFrom Sam K. · Rating 5 of 5\nThanks Dana, great to work with!\n\nApp setup\nFrom Ivo M.\nWorking with Dana was a pleasure.',
  );
  assert.ok(!/quick and careful/.test(d.context.freelancerReviews));
  // 3.1.3: both reviews, marked apart.
  assert.deepEqual(d.context.pastJobs[0], {
    title: 'Theme tweak', dates: 'Mar 2025 - Apr 2025', freelancer: 'Sam K.',
    byFreelancer: { rating: 5, review: 'Thanks Dana, great to work with!' }, byClient: { rating: 5, review: 'Sam was quick and careful.' },
  });
  // No freelancer wrote one: nothing to copy.
  const none = structuredClone(HISTORY);
  for (const item of none.data.clientWorkHistory.items) delete item.feedbackToClient;
  assert.equal(U.withHistory(U.detailsFrom(AUTH_DETAILS), U.historyFrom(none)).context.freelancerReviews, null);
});

test("Cloudflare's check on an API request stops at once: no other sign-in is tried (3.0.5)", async () => {
  const src = readFileSync(new URL('../gql.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const code = src.match(/async function upworkCallInPage[\s\S]*?\n}\n/)[0];
  const own = [1, 2, 3].map((n) => ({ label: `sign-in ${n}`, auth: `bearer ${n}`, tenant: null }));
  const ask = async (answer) => {
    let asked = 0;
    const fetch = async () => ((asked += 1), answer());
    const call = new Function('window', 'document', 'fetch', `${code}; return upworkCallInPage;`)({}, { cookie: '' }, fetch);
    return { out: await call({ alias: 'userJobSearch', body: {}, want: 'search', own }), asked: () => asked };
  };
  // Upwork's own check page: its mark is at the very end, after 340,000 characters of fonts.
  const page = `<html><head><title>Challenge - Upwork</title><style>${'A'.repeat(340_000)}</style><script src="/cdn-cgi/challenge-platform/x"></script></html>`;
  for (const answer of [() => new Response(page, { status: 403 }), () => new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } })]) {
    const r = await ask(answer);
    assert.equal(r.out.cloudflare, true);
    assert.equal(r.asked(), 1);
  }
  // A sign-in Upwork itself refuses: the others are still tried.
  const refused = await ask(() => new Response('{"errors":[{"message":"no scopes"}]}', { status: 200 }));
  assert.equal(refused.out.cloudflare, undefined);
  assert.equal(refused.asked(), 3);
});
