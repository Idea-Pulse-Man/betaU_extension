// node --test test/*.test.mjs   (no dependencies)
// 1.7.1: the search page's own data behind a card (the job below is the one the user read live
// from Upwork's search page on 2026-12-05), and the filters run on it before anything is opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/upwork-parse.js';
import '../lib/filter.js';

const P = globalThis.BetaUParse;
const F = globalThis.BetaUFilter;
const NOW = Date.parse('2026-12-05T19:30:00Z');

const LIVE = {
  uid: '2129295397759141929',
  ciphertext: '~022129295397759141929',
  title: '3D Model for Canon Lenses',
  description:
    'Looking for someone to create a 3MF file based on a spring design that works best for my needs. I have tried a few different approaches already, and the spring version seems most promising. The model is needed for the Canon 400mm f/2.8 and 600mm f/4, both version II. Please let me know if you need additional details or files to complete the work.',
  createdOn: '2026-12-05T19:22:38.317Z',
  publishedOn: '2026-12-05T19:23:09.580Z',
  renewedOn: null,
  type: 2,
  durationLabel: 'Less than 1 month',
  engagement: 'usnuxt_Engagement_421.partTime',
  amount: { amount: 0 },
  client: { location: { country: 'Canada' }, isPaymentVerified: false, totalSpent: '0.0', totalReviews: 0, totalFeedback: 0, hasFinancialPrivacy: false },
  clientRelation: null,
  freelancersToHire: 1,
  enterpriseJob: false,
  tierText: 'jsn_Intermediate_206',
  isApplied: false,
  proposalsTier: 'usnuxt_JobProposalTier_418.10to15',
  premium: false,
  attrs: [
    { uid: '1052162208781094920', prefLabel: 'Autodesk 3ds Max', prettyName: 'Autodesk 3ds Max' },
    { uid: '1052162208781094919', prefLabel: 'Blender', prettyName: 'Blender' },
    { uid: '1031626786457763840', prefLabel: '3D Modeling', prettyName: '3D Modeling' },
    { uid: '1031626786432598016', prefLabel: '3D Design', prettyName: '3D Design' },
  ],
  hourlyBudget: { min: 18, max: 35 },
  weeklyBudget: { amount: 0 },
  hiringNow: false,
};

test("a search page's job: everything its card holds", () => {
  const j = P.fromSearchJob(LIVE);
  assert.equal(j.upworkId, '~022129295397759141929');
  assert.equal(j.title, '3D Model for Canon Lenses');
  assert.match(j.description, /complete the work\.$/);
  assert.deepEqual(j.skills, ['Autodesk 3ds Max', 'Blender', '3D Modeling', '3D Design']);
  assert.equal(j.postedAt, '2026-12-05T19:23:09.580Z');
  assert.equal(j.payType, 'hourly');
  assert.equal(j.hourlyMin, 18);
  assert.equal(j.hourlyMax, 35);
  assert.equal(j.fixedBudget, undefined);
  assert.equal(j.experienceLevel, 'Intermediate');
  assert.equal(j.duration, 'Less than 1 month');
  assert.equal(j.workload, 'Less than 30 hrs/week');
  assert.equal(j.proposals, '10 to 15');
  assert.equal(j.clientCountry, 'Canada');
  assert.equal(j.clientPaymentVerified, false);
  assert.equal(j.clientSpent, 0);
  assert.equal(j.clientReviews, 0);
  assert.equal(j.clientRating, undefined);
  assert.equal(j.freelancersToHire, 1);
});

test('fixed price, and the proposal tiers', () => {
  const j = P.fromSearchJob({ ...LIVE, type: 1, hourlyBudget: { min: 0, max: 0 }, amount: { amount: 300 }, engagement: null });
  assert.equal(j.payType, 'fixed');
  assert.equal(j.fixedBudget, 300);
  assert.equal(j.hourlyMin, undefined);
  assert.equal(j.workload, undefined);
  assert.equal(P.tierFromCode('usnuxt_JobProposalTier_418.lessThan5'), 'Less than 5');
  assert.equal(P.tierFromCode('x.5to10'), '5 to 10');
  assert.equal(P.tierFromCode('x.50plus'), '50+');
  assert.equal(P.tierFromCode(''), null);
  assert.deepEqual(P.fromSearchJob(null), {});
});

test('the filters on a card with its data: words in the whole description count', () => {
  const card = { title: '3D Model for Canon Lenses', ...P.fromSearchJob(LIVE) };
  const onCard = (f, full) => F.check(card, f, { card: true, full, now: NOW });
  // "Canon 400mm" is only far down the description: the card's text alone cannot rule on it.
  assert.equal(onCard({ include: ['react'] }, false), null);
  assert.equal(onCard({ include: ['react'] }, true), 'has none of your words');
  assert.equal(onCard({ include: ['400mm'] }, true), null);
  assert.equal(onCard({ excludeOn: true, exclude: ['3MF'] }, true), 'has “3MF”');
  assert.equal(onCard({ maxDesc: 100 }, false), null);
  assert.match(onCard({ maxDesc: 100 }, true), /description \d+ characters/);
  assert.equal(onCard({ verified: true }, true), 'payment not verified');
  assert.equal(onCard({ minHourly: 40 }, true), 'pays $35/hr');
  assert.equal(onCard({ maxProposals: '10' }, true), '10 to 15 proposals');
  assert.equal(onCard({ countries: ['Canada'] }, true), null);
  // No rate at all: known from the data, so a filter that wants a rate rules it out.
  const noRate = { ...card, hourlyMin: undefined, hourlyMax: undefined };
  assert.equal(F.check(noRate, { noPay: false }, { card: true, full: false, now: NOW }), null);
  assert.equal(F.check(noRate, { noPay: false }, { card: true, full: true, now: NOW }), 'shows no rate or budget');
  // What only the job page shows (the client rank, the freelancer location) still waits for it.
  assert.equal(onCard({ ranks: ['excellent'] }, true), null);
  assert.equal(onCard({ noLocation: false }, true), null);
});
