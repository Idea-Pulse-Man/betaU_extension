// node --test test/*.test.mjs   (no dependencies)
// 1.9.0: Upwork's own API answers (userJobSearch, a job's details), read into romva's fields, and
// a recorded details request made for another job. The shapes below follow Upwork's GraphQL as
// known (2026-12-07); the live ones are kept in storage.local `gqlSamples` to check against.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(j.clientName, 'Robert');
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
