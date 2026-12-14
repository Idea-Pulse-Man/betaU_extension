// node --test test/*.test.mjs   (no dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/upwork-parse.js';
import '../lib/filter.js';

const P = globalThis.BetaUParse;
const F = globalThis.BetaUFilter;
const NOW = Date.parse('2026-12-02T12:00:00Z');

const JOB = {
  title: 'Senior React Developer', description: 'Build a JavaScript app with Node.js.', skills: ['React', 'C++'],
  payType: 'hourly', hourlyMin: 20, hourlyMax: 40, duration: '3 to 6 months', workload: 'More than 30 hrs/week',
  experienceLevel: 'Expert', locationLimit: 'U.S. only', proposals: '10 to 15', connects: 16,
  postedAt: new Date(NOW - 2 * 3_600_000).toISOString(), clientCountry: 'United States', clientRating: 4.7,
  clientReviews: 20, clientSpent: 5000, clientHires: 12, clientHireRate: 60, clientPaymentVerified: true,
};
const ok = (filter, over = {}, options = {}) => F.check({ ...JOB, ...over }, filter, { now: NOW, ...options }) === null;

test('no filter: everything matches', () => {
  assert.ok(ok({}));
  assert.ok(F.check({ title: 'x' }, undefined) === null);
  assert.deepEqual(F.summary({}), []);
});

test('keywords are whole words', () => {
  assert.ok(ok({ include: 'python, react' }));
  assert.ok(ok({ include: 'node.js' }));
  assert.ok(ok({ include: 'c++' }));
  assert.ok(!ok({ include: 'java' }));
  assert.ok(!ok({ include: 'c' }));
  assert.ok(!ok({ exclude: 'REACT' }));
  assert.ok(ok({ exclude: 'java' }));
});

test('job terms', () => {
  assert.ok(ok({ minHourly: 40 }));
  assert.ok(!ok({ minHourly: 41 }));
  assert.ok(!ok({ payTypes: ['fixed'] }));
  const fixed = { payType: 'fixed', fixedBudget: 500, hourlyMin: null, hourlyMax: null };
  assert.ok(ok({ minHourly: 100, minFixed: 500 }, fixed));
  assert.ok(!ok({ minFixed: 501 }, fixed));
  assert.ok(!ok({ maxFixed: 499 }, fixed));
  const none = { hourlyMin: null, hourlyMax: null };
  assert.ok(ok({ minHourly: 50 }, none));
  assert.ok(!ok({ noPay: false }, none));
  assert.ok(!ok({ durations: ['lt1', '1to3'] }));
  assert.ok(ok({ durations: ['3to6'] }));
  assert.ok(ok({ durations: ['lt1'] }, { duration: null }));
  assert.ok(!ok({ workloads: ['lt30'] }));
  assert.ok(!ok({ levels: ['entry', 'intermediate'] }));
});

test('the client; a new client only when asked for', () => {
  assert.ok(ok({ verified: true, minRating: 4.5, minReviews: 20, minSpent: 5000, minHires: 12, minHireRate: 60 }));
  assert.ok(!ok({ verified: true }, { clientPaymentVerified: false }));
  for (const f of [{ minRating: 4.8 }, { minReviews: 21 }, { minSpent: 5001 }, { minHires: 13 }, { minHireRate: 61 }]) assert.ok(!ok(f));
  const fresh = { clientRating: null, clientReviews: null, clientSpent: null, clientHires: null, clientHireRate: null };
  assert.ok(!ok({ minSpent: 1 }, fresh));
  assert.ok(ok({ minSpent: 1, newClients: true }, { ...fresh, clientCity: 'Austin' }));
  // Only the country known: hidden unless switched off; a card is never ruled out by it.
  assert.ok(!ok({}, fresh));
  assert.ok(ok({ knownClients: false }, fresh));
  assert.ok(ok({}, fresh, { card: true }));
  assert.ok(ok({}, { ...fresh, clientCompany: 'Acme' }));
  assert.ok(ok({ minHireRate: 50 }, { clientHireRate: null }));
  assert.ok(ok({ countries: 'usa, Canada' }));
  assert.ok(!ok({ countries: 'Canada' }));
  assert.ok(!ok({ notCountries: 'US' }));
});

test('location, competition and time', () => {
  assert.ok(!ok({ myCountry: 'Japan' }));
  assert.ok(ok({ myCountry: 'USA' }));
  assert.ok(ok({ myCountry: 'Japan' }, { locationLimit: 'Worldwide' }));
  assert.ok(ok({ myCountry: 'Japan' }, { locationLimit: null }));
  assert.ok(!ok({ maxProposals: '10' }));
  assert.ok(ok({ maxProposals: '15' }));
  assert.ok(!ok({ maxProposals: '50' }, { proposals: '50+' }));
  assert.ok(!ok({ postedWithin: '1' }));
  assert.ok(ok({ postedWithin: '3' }));
  assert.ok(!ok({ maxConnects: 15 }));
});

test('a list card: read, and ruled out only by what it states', () => {
  const card = P.fromCard(`Posted 6 minutes ago
Senior Full Stack Developer (Client-Facing)
Hourly: $25.00 - $47.00
Intermediate
Est. time: More than 6 months, 30+ hrs/week
We pay Hourly for expert work. Expert needed.
Payment verified
Rating is 4.9 out of 5.
$100K+ spent
United States
Proposals: 5 to 10`, NOW);
  assert.deepEqual(card, {
    payType: 'hourly', hourlyMin: 25, hourlyMax: 47, experienceLevel: 'Intermediate', duration: 'More than 6 months',
    workload: '30+ hrs/week', postedAt: new Date(NOW - 360_000).toISOString(), clientPaymentVerified: true,
    clientRating: 4.9, clientSpent: 100000, proposals: '5 to 10',
  });
  const fixed = P.fromCard('Posted yesterday\nFix my site\nFixed price\nEntry Level\nEst. budget: $1,500.00\nPayment unverified\n$0 spent', NOW);
  assert.equal(fixed.payType, 'fixed');
  assert.equal(fixed.fixedBudget, 1500);
  assert.equal(fixed.experienceLevel, 'Entry level');
  assert.equal(fixed.clientPaymentVerified, false);

  const onCard = (f, c = card) => F.check({ title: 'T', ...c }, f, { card: true, now: NOW }) === null;
  assert.ok(!onCard({ minHourly: 50 }));
  assert.ok(!onCard({ minFixed: 2000 }, fixed));
  assert.ok(!onCard({ levels: ['expert'] }));
  // Not on the card: decided once the job is open.
  assert.ok(onCard({ include: 'python', countries: 'Canada', minHires: 5, noPay: false, newClients: false }));
  assert.ok(onCard({ minSpent: 1000, minRating: 4 }, {}));
});

test('normalize, summary and the Upwork search', () => {
  assert.deepEqual(F.normalize({ payTypes: ['hourly', 'fixed'] }).payTypes, []);
  assert.equal(F.normalize({ minRating: '9' }).minRating, 5);
  assert.equal(F.normalize({ minSpent: '' }).minSpent, null);
  assert.deepEqual(F.normalize(F.normalize({ include: 'a, b,,a' })).include, ['a', 'b']);
  assert.deepEqual(F.summary({ include: 'react', minHourly: 30, verified: true }), ['has react', '$30+/hr', 'payment verified']);
  const url = new URL(F.searchUrl({ include: 'react, web scraping', payTypes: ['hourly'], levels: ['expert'], verified: true, maxProposals: '10' }));
  assert.equal(url.pathname, '/nx/search/jobs/');
  assert.equal(url.searchParams.get('q'), 'react OR "web scraping"');
  assert.equal(url.searchParams.get('t'), '0');
  assert.equal(url.searchParams.get('proposals'), '0-4,5-9');
  assert.equal(url.searchParams.get('sort'), 'recency');
});

// ------------------------------------------------------------------ 1.6.0: the sidebar's new options

test('keywords: where to search, exclude switch, advanced query', () => {
  assert.ok(ok({ include: 'react', includeIn: ['title'] }));
  assert.ok(!ok({ include: 'node.js', includeIn: ['title'] }));
  assert.ok(ok({ include: 'node.js', includeIn: ['description'] }));
  // Before 1.6.0 words to exclude had no switch: still on.
  assert.ok(!ok({ exclude: 'react' }));
  assert.ok(ok({ exclude: 'react', excludeOn: false }));
  assert.ok(ok({ exclude: 'react', excludeOn: true, excludeIn: ['description'] }));
  assert.ok(ok({ advanced: true, query: '(react OR vue) AND NOT wordpress' }));
  assert.ok(!ok({ advanced: true, query: 'react AND NOT node.js' }));
  assert.ok(ok({ advanced: true, query: '"javascript app"' }));
  assert.ok(ok({ advanced: true, query: 'java*' }));
  assert.ok(!ok({ advanced: true, query: 'python' }));
  assert.ok(ok({ advanced: true, query: 'react python' }) === false);
  // A bad query is not used.
  assert.ok(F.queryError('(react OR'));
  assert.equal(F.queryError('(react OR vue'), 'A bracket is not closed.');
  assert.ok(F.queryError('"react'));
  assert.ok(F.queryError('react AND'));
  assert.equal(F.queryError('react OR vue'), null);
  assert.ok(ok({ advanced: true, query: '(python' }));
  // The words are not used while the query is on.
  assert.ok(ok({ advanced: true, include: 'python' }));
});

test('job terms: max rate, lower value, placeholders, Connects', () => {
  assert.ok(!ok({ maxHourly: 30 }));
  assert.ok(ok({ maxHourly: 30, lowerRange: true }));
  assert.ok(!ok({ minHourly: 30, lowerRange: true }));
  const placeholder = { payType: 'fixed', fixedBudget: 5, hourlyMin: null, hourlyMax: null };
  assert.ok(!ok({ minFixed: 100 }, placeholder));
  assert.ok(ok({ minFixed: 100, placeholder: false }, placeholder));
  assert.ok(!ok({ placeholder: false, noPay: false }, placeholder));
  assert.ok(ok({ minConnects: 10, maxConnects: 16 }));
  assert.ok(!ok({ minConnects: 17 }));
});

test('client rank, average rate paid, registration date', () => {
  assert.deepEqual(F.clientScore(JOB), { score: 75, rank: 'good' });
  assert.deepEqual(F.clientScore({ title: 'x' }), { score: null, rank: null });
  assert.equal(F.clientScore({ clientPaymentVerified: false, clientSpent: 0, clientHires: 0 }).rank, 'risky');
  assert.ok(ok({ ranks: ['good', 'excellent'] }));
  assert.ok(!ok({ ranks: ['excellent'] }));
  // Not on a card: too little to rank.
  assert.ok(F.check({ title: 'T', clientPaymentVerified: false }, { ranks: ['excellent'] }, { card: true }) === null);
  assert.ok(ok({ minAvgHourly: 20 }, { clientAvgHourly: 25 }));
  assert.ok(!ok({ minAvgHourly: 30 }, { clientAvgHourly: 25 }));
  assert.ok(ok({ minAvgHourly: 30 }));
  const since = { clientMemberSince: 'Mar 2020' };
  assert.ok(ok({ memberMode: 'more', memberMonths: 12 }, since));
  assert.ok(!ok({ memberMode: 'less', memberMonths: 12 }, since));
  assert.ok(ok({ memberMode: 'dates', memberFrom: '2020-01-01', memberTo: '2020-12-31' }, since));
  assert.ok(!ok({ memberMode: 'dates', memberFrom: '2021-01-01' }, since));
});

test('freelancer location: U.S./U.K. only, location qualifications', () => {
  assert.ok(!ok({ usJobs: 'exclude' }));
  assert.ok(ok({ usJobs: 'only' }));
  assert.ok(!ok({ usJobs: 'only' }, { locationLimit: 'Worldwide' }));
  assert.ok(ok({ ukJobs: 'exclude' }));
  assert.ok(!ok({ ukJobs: 'only' }));
  assert.ok(ok({ prefLocations: 'United States, Canada' }));
  assert.ok(!ok({ prefLocations: 'Canada' }));
  assert.ok(!ok({ avoidLocations: 'USA' }));
  assert.ok(ok({ prefLocations: 'Canada' }, { locationLimit: 'Worldwide' }));
  assert.ok(!ok({ noLocation: false }, { locationLimit: 'Worldwide' }));
  assert.ok(ok({ noLocation: false }));
});

test('qualifications, featured, questions, attachments, categories, description length', () => {
  const read = { qualificationsRead: true, talent: 'independent', english: 'fluent', jss: 90, languages: ['Spanish'], questions: 2, attachments: 0, featured: false };
  const withX = (x) => ({ extras: { ...read, ...x } });
  assert.ok(ok({ talent: ['independent'] }, withX({})));
  assert.ok(!ok({ talent: ['agency'] }, withX({})));
  assert.ok(ok({ talent: ['none'] }, withX({ talent: undefined })));
  assert.ok(!ok({ english: ['native'] }, withX({})));
  assert.ok(ok({ jss: '80' }, withX({})));
  assert.ok(!ok({ jss: 'no90' }, withX({})));
  assert.ok(ok({ jss: 'no90' }, withX({ jss: 80 })));
  assert.ok(!ok({ jss: '90' }, withX({ jss: undefined })));
  assert.ok(!ok({ avoidLanguages: 'spanish' }, withX({})));
  assert.ok(!ok({ prefLanguages: 'French' }, withX({})));
  // Not read (a card): never ruled out by them.
  assert.ok(ok({ talent: ['agency'], english: ['native'], jss: '90' }));
  assert.ok(!ok({ questions: 'without' }, withX({})));
  assert.ok(ok({ questions: 'with' }, withX({})));
  assert.ok(!ok({ attachments: 'only' }, withX({})));
  assert.ok(ok({ attachments: 'hide' }, withX({})));
  assert.ok(!ok({ featured: 'only' }, withX({})));
  assert.ok(!ok({ featured: 'hide' }, { featured: true }));
  assert.ok(F.check({ title: 'T' }, { featured: 'only' }, { card: true }) === null);
  assert.ok(ok({ categories: 'Web Development' }, { category: 'Web Development' }));
  assert.ok(!ok({ categories: 'Mobile Development' }, { category: 'Web Development' }));
  assert.ok(!ok({ notCategories: 'web development' }, { category: 'Web Development' }));
  assert.ok(ok({ minDesc: 10, maxDesc: 100 }));
  assert.ok(!ok({ minDesc: 100 }));
});

test('counts and summary follow what is shown', () => {
  const keywords = F.SECTIONS.find((s) => s.id === 'keywords');
  assert.equal(F.countIn(keywords, { advanced: true }), 0);
  assert.equal(F.countIn(keywords, { advanced: true, query: 'react', include: 'vue' }), 1);
  assert.equal(F.countIn(keywords, { exclude: 'php' }), 1);
  const location = F.SECTIONS.find((s) => s.id === 'location');
  assert.equal(F.countIn(location, {}), 0);
  assert.equal(F.countIn(location, { usJobs: 'only' }), 1);
  assert.deepEqual(F.summary({ ranks: ['good', 'excellent'], usJobs: 'exclude', jss: 'no90' }), ['client good / excellent', 'U.S.-only jobs: exclude', 'no JSS 90%+ jobs']);
  assert.equal(new URL(F.searchUrl({ advanced: true, query: 'react AND NOT php' })).searchParams.get('q'), 'react AND NOT php');
});

// 2.0.1: "Web, Mobile & Software Dev" was saved cut at its comma, and a chosen category did not take in
// its subcategories (Upwork labels a job "Mobile Development"), so such jobs were skipped.
test('a category with a comma is kept whole, and takes in its subcategories', () => {
  const f = F.normalize({ categories: ['Web', 'Mobile & Software Dev', 'NFT', 'AR/VR & Game Art'] });
  assert.deepEqual(f.categories, ['Web, Mobile & Software Dev', 'NFT, AR/VR & Game Art']);
  const job = (category) => ({ title: 't', description: 'd', category });
  assert.equal(F.check(job('Mobile Development'), f), null);
  assert.equal(F.check(job('Scripts & Utilities'), f), null);
  assert.equal(F.check(job('ERP/CRM Software'), f), 'ERP/CRM Software');
  // Excluding a category excludes its subcategories too.
  const not = F.normalize({ notCategories: ['IT & Networking'] });
  assert.equal(F.check(job('ERP/CRM Software'), not), 'ERP/CRM Software');
  assert.equal(F.check(job('Web Development'), not), null);
});
