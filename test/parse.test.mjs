// node --test test/   (no dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/upwork-parse.js';

const P = globalThis.BetaUParse;
const NOW = Date.parse('2026-12-02T12:00:00Z');

test('job ids from links', () => {
  assert.equal(P.jobIdFrom('https://www.upwork.com/jobs/~021234567890abcdef12'), '~021234567890abcdef12');
  assert.equal(P.jobIdFrom('/jobs/React-developer_~01ABCDEF1234567890/?referrer=x'), '~01abcdef1234567890');
  assert.equal(P.jobIdFrom('/nx/find-work/details/~0212345678901234'), '~0212345678901234');
  assert.equal(P.jobIdFrom('https://www.upwork.com/nx/find-work/'), null);
});

test('money and tiers', () => {
  assert.equal(P.money('$1,234.50'), 1234.5);
  assert.equal(P.money('$10K'), 10000);
  assert.equal(P.money('$1.5M'), 1500000);
  assert.equal(P.proposalsTier(3), 'Less than 5');
  assert.equal(P.proposalsTier(12), '10 to 15');
  assert.equal(P.proposalsTier(80), '50+');
});

test('the visible text of an hourly job', () => {
  const text = `Senior React Developer
Posted 3 hours ago
Worldwide
Summary
We need a React developer.
$45.00 - $70.00
Hourly
Intermediate
I am looking for a mix of experience and value
1 to 3 months
Project Length
Less than 30 hrs/week
Activity on this job
Proposals: 10 to 15
Interviewing: 2
Invites sent: 4
Send a proposal for: 16 Connects
About the client
Payment method verified
Rating is 4.9 out of 5.
4.92 of 37 reviews
United States
$85K total spent
42 hires, 3 active
61 jobs posted
69% hire rate, 2 open jobs
Member since Mar 4, 2019`;
  const out = P.fromText(text, NOW);
  assert.equal(out.payType, 'hourly');
  assert.equal(out.hourlyMin, 45);
  assert.equal(out.hourlyMax, 70);
  assert.equal(out.experienceLevel, 'Intermediate');
  assert.equal(out.duration, '1 to 3 months');
  assert.equal(out.workload, 'Less than 30 hrs/week');
  assert.equal(out.locationLimit, 'Worldwide');
  assert.equal(out.proposals, '10 to 15');
  assert.equal(out.interviewing, 2);
  assert.equal(out.invitesSent, 4);
  assert.equal(out.connects, 16);
  assert.equal(out.postedAt, new Date(NOW - 3 * 3_600_000).toISOString());
  assert.equal(out.clientPaymentVerified, true);
  assert.equal(out.clientRating, 4.9);
  assert.equal(out.clientReviews, 37);
  assert.equal(out.clientSpent, 85000);
  assert.equal(out.clientHires, 42);
  assert.equal(out.clientJobsPosted, 61);
  assert.equal(out.clientHireRate, 69);
  assert.equal(out.clientMemberSince, 'Mar 2019');
});

test('the visible text of a fixed-price job with an unverified client', () => {
  const out = P.fromText('$500\nFixed-price\nEntry level\nPayment method not verified\nProposals: Less than 5', NOW);
  assert.equal(out.payType, 'fixed');
  assert.equal(out.fixedBudget, 500);
  assert.equal(out.experienceLevel, 'Entry level');
  assert.equal(out.clientPaymentVerified, false);
  assert.equal(out.proposals, 'Less than 5');
});

test("the page's own data", () => {
  const out = P.fromState({
    job: {
      ciphertext: '~021111222233334444',
      title: 'Build a dashboard',
      description: 'Line one\nLine two',
      type: 2,
      extendedBudgetInfo: { hourlyBudgetMin: 30, hourlyBudgetMax: 55 },
      contractorTier: 3,
      durationLabel: '3 to 6 months',
      engagement: 'More than 30 hrs/week',
      postedOn: '2026-12-01T10:00:00.000Z',
      category: { name: 'Web Development' },
      clientActivity: { totalApplicants: 17, totalInvitedToInterview: 1, invitationsSent: 2 },
    },
    buyer: {
      location: { country: 'Canada', city: 'Toronto' },
      stats: { score: 4.87, feedbackCount: 12, totalCharges: { amount: 23000 }, totalJobsWithHires: 9 },
      jobs: { postedCount: 12 },
      isPaymentMethodVerified: true,
      company: { contractDate: '2020-01-15T00:00:00.000Z' },
    },
    sands: { ontologySkills: [{ prefLabel: 'React' }, { name: 'TypeScript' }], additionalSkills: [{ prefLabel: 'Node.js' }] },
  });
  assert.equal(out.upworkId, '~021111222233334444');
  assert.equal(out.payType, 'hourly');
  assert.equal(out.hourlyMin, 30);
  assert.equal(out.hourlyMax, 55);
  assert.equal(out.experienceLevel, 'Expert');
  assert.equal(out.proposals, '15 to 20');
  assert.deepEqual(out.skills, ['React', 'TypeScript', 'Node.js']);
  assert.equal(out.clientCountry, 'Canada');
  assert.equal(out.clientHireRate, 75);
  assert.equal(out.clientPaymentVerified, true);
  assert.equal(out.clientMemberSince, 'Jan 2020');
});

test('merge: the first source wins, skills are joined, fixed drops hourly', () => {
  const job = P.merge(
    { upworkId: '~01aaaaaaaaaa', title: 'A', payType: 'fixed', fixedBudget: 300, skills: ['React'], clientCountry: null },
    { title: 'B', hourlyMin: 10, skills: ['React', 'CSS'], clientCountry: 'Spain', extra: 'dropped' },
  );
  assert.equal(job.title, 'A');
  assert.equal(job.fixedBudget, 300);
  assert.equal(job.hourlyMin, undefined);
  assert.deepEqual(job.skills, ['React', 'CSS']);
  assert.equal(job.clientCountry, 'Spain');
  assert.equal(job.extra, undefined);
  assert.equal(P.problem(job), null);
  assert.equal(P.problem({ title: 'x' }), 'No Upwork job id on this page.');
});
