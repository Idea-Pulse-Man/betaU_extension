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
  assert.equal(out.clientRating, 4.92);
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

const ABOUT = `About the client
Payment method verified
Rating is 4.9 out of 5.
4.9
4.87 of 1,223 reviews
United States
San Francisco 11:41 PM
631 jobs posted
51% hire rate, 1 open job
$264K total spent
510 hires, 119 active
$17.25 /hr avg hourly rate paid
7,578 hours
Member since Oct 30, 2006`;

test('the client: average, hours, place', () => {
  const out = P.fromText(ABOUT, NOW);
  assert.equal(out.clientRating, 4.87);
  assert.equal(out.clientReviews, 1223);
  assert.equal(out.clientCountry, 'United States');
  assert.equal(out.clientCity, 'San Francisco');
  assert.equal(out.clientSpent, 264000);
  assert.equal(out.clientAvgHourly, 17.25);
  assert.equal(out.clientHours, 7578);
  assert.equal(out.clientName, null);
  const split = P.fromText(ABOUT.replace('Francisco 11', 'Francisco\n11'), NOW);
  assert.equal(split.clientCity, 'San Francisco');
  assert.equal(split.clientCountry, 'United States');
  const noCity = P.fromText('About the client\nPayment method verified\nSpain\n9:05 AM\n1 job posted', NOW);
  assert.equal(noCity.clientCountry, 'Spain');
  assert.equal(noCity.clientCity, undefined);
});

test("the client's name from the freelancers' reviews, never a freelancer's", () => {
  const history = `Client's recent history (22)
Dietitians to help improve an AI model
Rating is 5 out of 5.
5.0
Was a clearly communicated project with set goals and expectations. Thank you!
To freelancer: Emily N.No feedback given
Nov 2023 - May 2025
6 hrs @ $67.01/hr
Billed: $311.20
Ecommerce website content and testing
Rating is 5 out of 5.
5.0 Allan is one of the best clients I have ever worked with. He always provides clear instructions. To Allan: I am... more
To freelancer: Junaise B.
Rating is 5 out of 5.
5.0 I have worked with Junaise for a few years. She was very versatile.
Jun 2024 - May 2025
52 hrs @ $10.00/hr
Billed: $554.24
Market research on cross-border e-commerce sellers
5.0 Allan is such a fantastic client to work with. His clear communication made everything smooth.
To freelancer: Peiting L. 5.0 Excellent sourcing agent. Will work with Peiting again.
Nov 2022 - Jan 2025
Billed: $1,359.78
Market research on international students in the US
No feedback given
To freelancer: Junzuo R. 5.0 Junzuo did a very nice job. I hope to work with her again.
Jan 2024 - Jan 2025
View more (12)`;
  assert.equal(P.nameFromHistory(history), 'Allan');
  assert.equal(P.nameFromHistory(history.replaceAll('Allan', 'This')), null);
  assert.equal(P.nameFromHistory('no reviews here'), null);
  assert.equal(P.nameFromReviews(['It was a pleasure working with José-Luis!']), 'José-Luis');
  assert.equal(P.nameFromReviews(['Docker was installed on day one.', 'Communication was easy, great client.']), null);
});

test("the client's people: the newest 3, newest first", () => {
  const jorge =
    'Jorge and Carlos are amazing mentors. They give clear directions and are always open to questions. ' +
    'I felt supported and appreciated by Jorge and Carlos throughout the process.';
  // Two people on one account: both, as written.
  assert.deepEqual(P.namesFromReviews([jorge]), ['Jorge', 'Carlos']);
  assert.equal(P.nameFromReviews([jorge]), 'Jorge');
  assert.deepEqual(P.namesFromReviews(['Thank you Jorge & Carlos!', 'Great working with Carlos and Jorge.']), ['Jorge', 'Carlos']);
  // Reviews come newest first: the newest person first, then the older ones.
  assert.deepEqual(P.namesFromReviews(['Great working with Anna.', 'Great working with Mark.']), ['Anna', 'Mark']);
  assert.deepEqual(
    P.namesFromReviews(['Thanks Eva!', 'Working with Tom was great.', 'Thanks Anna.', 'Thank you Mark.', 'Thanks Eva, again.']),
    ['Eva', 'Tom', 'Anna'],
  );
  // Named once, weakly ("Mark was…" with nothing about a person): not counted.
  assert.deepEqual(P.namesFromReviews(['Working with Anna was great.', 'Mark was there.']), ['Anna']);
  // Not people.
  assert.deepEqual(P.namesFromReviews(['Docker and Kubernetes are installed.']), []);
  assert.deepEqual(P.namesFromReviews(['Worked with Python and Django.']), []);
  // In the page's history: newest entry first; the freelancers' own names are left out.
  const history = `Client's recent history (2)
Website design
Rating is 5.0 out of 5.
5.0 Jan 2026 - Feb 2026
${jorge}
To freelancer: Maria L. 5.0 Maria was great.
Billed: $500.00
Logo design
5.0 Mar 2025 - Apr 2025
It was a pleasure working with Sofia!
To freelancer: Leo K. 5.0 Thanks Leo.`;
  assert.deepEqual(P.namesFromHistory(history), ['Jorge', 'Carlos', 'Sofia']);
  assert.equal(P.nameFromHistory(history), 'Jorge');
  const job = P.merge({ title: 'A' }, P.fromText(history));
  assert.equal(job.clientName, 'Jorge');
  assert.deepEqual(job.clientNames, ['Jorge', 'Carlos', 'Sofia']);
  // No names: no list.
  assert.equal(P.merge({ title: 'A' }, { clientNames: [] }).clientNames, undefined);
});

test('the company, only where the description says it', () => {
  assert.equal(P.companyFromDescription('Hello.\nCompany: Acme Robotics LLC\nWe build.'), 'Acme Robotics LLC');
  assert.equal(P.companyFromDescription('At Blue Fern, we sell plants.'), 'Blue Fern');
  assert.equal(P.companyFromDescription("We're Nordix, a small team."), 'Nordix');
  assert.equal(P.companyFromDescription('Intro.\nNordix Labs is a fast growing startup in Oslo.'), 'Nordix Labs');
  assert.equal(P.companyFromDescription('We are looking for a developer. This is a small business. Our company is new.'), null);
  const job = P.merge({ title: 'A', description: 'At Acme, we build.' }, { clientName: 'Acme' });
  assert.equal(job.clientCompany, 'Acme');
  assert.equal(job.clientName, undefined);
});

test('reads the client’s industry and company size, when the page shows them', () => {
  const panel = (...lines) =>
    ['About the client', 'Payment method verified', 'Phone number verified', 'Rating is 5 out of 5.', '5.0', '5.00 of 11 reviews', 'CAN', 'Toronto 3:16 AM',
      '21 jobs posted', '58% hire rate, 2 open jobs', '$15K total spent', '12 hires, 1 active', ...lines, 'Member since Nov 8, 2022', 'Activity on this job'].join('\n');
  const read = (text) => {
    const { clientIndustry = null, clientCompanySize = null } = P.fromText(text);
    return [clientIndustry, clientCompanySize];
  };
  assert.deepEqual(read(panel('Sales & Marketing', 'Small company (2-9 people)')), ['Sales & Marketing', 'Small company (2-9 people)']);
  assert.deepEqual(read(panel('Tech & IT', 'Large company (1,000+ people)')), ['Tech & IT', 'Large company (1,000+ people)']);
  assert.deepEqual(read(panel('Individual client')), [null, 'Individual client']);
  assert.deepEqual(read(panel('Health & Fitness')), ['Health & Fitness', null]);
  assert.deepEqual(read(panel()), [null, null]);
  // A new client: the place is not an industry.
  assert.deepEqual(read('About the client\nPayment method not verified\nCanada\nToronto\n3:16 AM\nMember since Nov 8, 2022'), [null, null]);
  // The description's own words do not count.
  assert.deepEqual(read('We are a small company (2-9 people)\n' + panel()), [null, null]);
  const job = P.merge({ upworkId: '~01abcdefgh', title: 'x' }, P.fromText(panel('Sales & Marketing', 'Small company (2-9 people)')));
  assert.equal(job.clientIndustry, 'Sales & Marketing');
  assert.equal(job.clientCompanySize, 'Small company (2-9 people)');
});

test('the client’s name after a longer thank you', () => {
  const name = (review) =>
    P.fromText(
      ['Client’s recent history (2)', 'Canoevents and Machika', 'Rating is 5 out of 5.', '5.0', review, 'To freelancer: Neha S.', 'Rating is 5 out of 5.', '5.0',
        'Great job neha, understood the outcome and completed', 'Oct 2018 - Jan 2019', '33 hrs @ $15.00/hr', 'Billed: $490.00'].join('\n'),
    ).clientName ?? null;
  assert.equal(name('Thank you so much for the opportunity, Felipe. It was wonderful working with you.'), 'Felipe');
  assert.equal(name('Thanks for everything, Maria!'), 'Maria');
  assert.equal(name('Thanks again for the work, Felipe'), 'Felipe');
  assert.equal(name('Thank you so much for the opportunity. It was wonderful.'), null);
  assert.equal(name('Thanks for the project, Looking forward to more.'), null);
  assert.equal(name('Thanks for the great job, Neha.'), null);
});

test('the client’s box and recent history, as shown, for the quick find’s question', () => {
  const page = [
    'Send a proposal for: 16 Connects',
    'About the client',
    'Payment method verified',
    'Rating is 5.0 out of 5.',
    '5.0',
    '4.99 of 5 reviews',
    'United States',
    'Jacksonville 10:00 PM',
    '19 jobs posted',
    '90% hire rate, 2 open jobs',
    '$23K total spent',
    '21 hires, 8 active',
    '$17.56 /hr avg hourly rate paid',
    '1,294 hours',
    'Mid-sized company (10-99 people)',
    'Member since Mar 9, 2020',
    'Job link',
    'https://www.upwork.com/jobs/~01abc',
    'Client’s recent history (5)',
    'Landing page',
    'Rating is 5 out of 5.',
    '5.0',
    'Working with Anna was great.',
    'To freelancer: Bob S.',
    'Rating is 5 out of 5.',
    'Great work, Bob.',
    'Mar 2025 - Apr 2025',
    'Billed: $500.00',
    'Other open jobs by this Client (2)',
    'Logo design',
  ].join('\n');
  const about = P.aboutClient(page);
  assert.ok(about.startsWith('Payment method verified'));
  assert.ok(about.includes('Jacksonville 10:00 PM'));
  assert.ok(about.includes('90% hire rate, 2 open jobs'));
  assert.ok(about.includes('21 hires, 8 active'));
  assert.ok(about.endsWith('Member since Mar 9, 2020'));
  assert.ok(!about.includes('Job link'));
  const history = P.clientHistory(page);
  assert.ok(history.startsWith('Client’s recent history (5)'));
  assert.ok(history.includes('Working with Anna was great.'));
  assert.ok(history.includes('Rating 5 of 5'));
  assert.ok(history.includes('Mar 2025 - Apr 2025'));
  // The client's review of the freelancer, and the freelancer's name, are left out.
  assert.ok(!history.includes('To freelancer'));
  assert.ok(!history.includes('Bob'));
  assert.ok(!history.includes('Other open jobs'));
  // The page's other layout: "To freelancer:" on the review's own line.
  const inline = P.clientHistory(`Client's recent history (2)
Ecommerce website content
5.0 Allan is one of the best clients I have ever worked with.
To freelancer: Junaise B.
Rating is 5 out of 5.
5.0 I have worked with Junaise for a few years.
Jun 2024 - May 2025
Billed: $554.24
Market research
5.0 Allan is such a fantastic client.
To freelancer: Peiting L. 5.0 Excellent sourcing agent.
Nov 2022 - Jan 2025`);
  assert.ok(inline.includes('Allan is one of the best clients'));
  assert.ok(inline.includes('Allan is such a fantastic client.'));
  assert.ok(!/Junaise|Peiting|To freelancer|sourcing agent/.test(inline));
  assert.equal(P.aboutClient('no box'), null);
  assert.equal(P.clientHistory('no reviews'), null);
});

// ------------------------------------------------------------------ 1.6.0: read for the filters only

test('extras: qualifications, screening questions, attachments, featured', () => {
  const page = `Senior React Developer
Featured
Build a dashboard.
Attachments
brief-v2.pdf (1.2 MB)
mockups.zip (8 MB)
Preferred qualifications
Talent type: Independent
Job Success Score: At least 90%
English level: Fluent
Location: United States
Languages: Spanish, Portuguese
You will be asked to answer the following questions when submitting a proposal:
1. Describe your recent experience with similar projects
2. Do you have React Native experience?
Activity on this job`;
  assert.deepEqual(P.extras(page), {
    qualificationsRead: true, questions: 2, attachments: 2, featured: true,
    talent: 'independent', jss: 90, english: 'fluent', languages: ['Spanish', 'Portuguese'], prefLocation: 'United States',
  });
  // 1.8.5: the questions themselves, for romva's proposal step 2.
  assert.deepEqual(P.screeningQuestions(page), ['Describe your recent experience with similar projects', 'Do you have React Native experience?']);
  assert.deepEqual(P.screeningQuestions('Build a site.\nHourly\nActivity on this job'), []);
  // As Chrome's innerText draws a list: no numbers, a blank line, then the next part.
  assert.deepEqual(
    P.screeningQuestions('You will be asked to answer the following questions when submitting a proposal:\n\nWhat is your rate?\nCan you start Monday?\n\nSkills and Expertise\nReact'),
    ['What is your rate?', 'Can you start Monday?'],
  );
  assert.deepEqual(
    P.questionsFromState({ job: { questions: [{ question: 'Second?', position: 2 }, { question: 'First?', position: 1 }] } }),
    ['First?', 'Second?'],
  );
  assert.equal(P.questionsFromState({ job: {} }), null);
  // Merged: the first list with questions; a read with none says "none".
  assert.deepEqual(P.merge({ title: 'T', screeningQuestions: [] }, { screeningQuestions: ['Q?'] }).screeningQuestions, ['Q?']);
  assert.deepEqual(P.merge({ title: 'T', screeningQuestions: [] }).screeningQuestions, []);
  assert.equal(P.merge({ title: 'T' }).screeningQuestions, undefined);
  const plain = P.extras('Build a site.\nHourly\nActivity on this job');
  assert.deepEqual(plain, { qualificationsRead: true, questions: 0, attachments: 0, featured: false });
  assert.equal(P.extras('Preferred qualifications\nTalent type: Independent or agency\n').talent, undefined);
  assert.equal(P.extras('Preferred qualifications\nEnglish level: Native or bilingual\n').english, 'native');
  assert.deepEqual(
    P.extrasFromState({ job: { qualifications: { type: 'AGENCY', englishProficiency: 'CONVERSATIONAL', minJobSuccessScore: 80 }, questions: [{}, {}, {}], attachments: [], isPremium: true } }),
    { talent: 'agency', english: 'conversational', jss: 80, questions: 3, attachments: 0, featured: true },
  );
  assert.equal(P.fromCard('Featured\nPosted 2 hours ago\nFix my site').featured, true);
  // Never sent to romva: not one of the fields it keeps.
  assert.ok(!P.FIELDS.includes('extras'));
});

test("Copy reviews: the freelancers' reviews of the client, never the client's own of them (2.3.1)", () => {
  // One line each, dates after the reviews.
  const a = P.freelancerReviews(`Client's recent history (4)
Dietitians to help improve an AI model
Rating is 5 out of 5.
5.0
Was a clearly communicated project with set goals and expectations. Thank you!
To freelancer: Emily N.No feedback given
Nov 2023 - May 2025
6 hrs @ $67.01/hr
Billed: $311.20
Ecommerce website content and testing
Rating is 5 out of 5.
5.0 Allan is one of the best clients I have ever worked with.
To freelancer: Junaise B.
Rating is 5 out of 5.
5.0 I have worked with Junaise for a few years. She was very versatile.
Jun 2024 - May 2025
52 hrs @ $10.00/hr
Billed: $554.24
Logo for a bakery
No feedback given
To freelancer: Tom R. 5.0 Lovely logo, thanks Tom.
Feb 2024 - Mar 2024
Billed: $90.00
Market research on cross-border e-commerce sellers
4.5 Allan is such a fantastic client to work with.
To freelancer: Peiting L. 4.5 Excellent sourcing agent. Will work with Peiting again.
Nov 2022 - Jan 2025
Billed: $1,359.78
View more (12)
Other open jobs by this Client (2)
Logo design`);
  assert.deepEqual(a, [
    { title: 'Dietitians to help improve an AI model', dates: 'Nov 2023 - May 2025', freelancer: 'Emily N.', rating: '5', review: 'Was a clearly communicated project with set goals and expectations. Thank you!' },
    { title: 'Ecommerce website content and testing', dates: 'Jun 2024 - May 2025', freelancer: 'Junaise B.', rating: '5', review: 'Allan is one of the best clients I have ever worked with.' },
    { title: 'Market research on cross-border e-commerce sellers', dates: 'Nov 2022 - Jan 2025', freelancer: 'Peiting L.', rating: '4.5', review: 'Allan is such a fantastic client to work with.' },
  ]);
  const text = P.freelancerReviewsText(a);
  assert.ok(text.startsWith('Freelancers’ reviews of the client (3)'));
  assert.ok(text.includes('Ecommerce website content and testing · Jun 2024 - May 2025\nFrom Junaise B. · Rating 5 of 5\nAllan is one of the best clients'));
  // The client's own reviews of their freelancers are never in it.
  assert.ok(!/versatile|Excellent sourcing|Lovely logo|bakery/.test(text));

  // Dates before the review, "To freelancer:" on its own line, a review cut by "... more".
  const b = P.freelancerReviews(`Client’s recent history (2)
Landing page
Rating is 5 out of 5.
5.0 Jan 2026 - Feb 2026
Working with Anna was great. She knew... more
To freelancer: Bob S.
Rating is 5 out of 5.
Great work, Bob. Would hire... more
Billed: $500.00
Logo design
5.0 Mar 2025 - Apr 2025
It was a pleasure working with Sofia!
To freelancer: Leo K. 5.0 Thanks Leo.`);
  assert.deepEqual(b, [
    { title: 'Landing page', dates: 'Jan 2026 - Feb 2026', freelancer: 'Bob S.', rating: '5', review: 'Working with Anna was great. She knew…' },
    { title: 'Logo design', dates: 'Mar 2025 - Apr 2025', freelancer: 'Leo K.', rating: '5.0', review: 'It was a pleasure working with Sofia!' },
  ]);
  assert.deepEqual(P.freelancerReviews('no history'), []);
  assert.equal(P.freelancerReviewsText([]), null);
  // The AI's history keeps the freelancers' reviews only, as before (1.5.1).
  assert.ok(!P.clientHistory(`Client's recent history (1)\nA\n5.0 Thanks Anna.\nTo freelancer: Bob S. 5.0 Great, Bob.\nJan 2026 - Feb 2026`).includes('Bob'));
});

test('2.3.0: Upwork’s id of the client’s account goes to romva, never as a missing field', () => {
  const P = globalThis.BetaUParse;
  const state = { job: { ciphertext: '~021234567890123456', title: 'React app' }, buyer: { company: { companyId: '1424578901234567890', name: 'Tasty Apps' }, location: { country: 'United States' } } };
  assert.equal(P.fromState(state).clientUpworkId, '1424578901234567890');
  // The GraphQL shape: a number, under buyer.info (brought up by upwork-api.js) or plain.
  assert.equal(P.fromState({ job: state.job, buyer: { companyId: 1424578901234 } }).clientUpworkId, '1424578901234');
  assert.equal(P.fromState({ job: state.job, buyer: {} }).clientUpworkId, null);
  const merged = P.merge(P.fromState(state), { url: 'https://www.upwork.com/jobs/~021234567890123456' });
  assert.equal(merged.clientUpworkId, '1424578901234567890');
  assert.ok(!P.coverage(merged).missing.includes('clientUpworkId'));
});
