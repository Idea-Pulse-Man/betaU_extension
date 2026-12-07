// Cases from the study log of 2026-12-07 (jobs where an AI found the client's company or
// name in the job's own text, and betaU's rules did not). Excerpts of the real descriptions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../lib/upwork-parse.js';

const P = globalThis.BetaUParse;

test('study 12-07: the company the job names', () => {
  const cases = [
    ['About Shoperator\nShoperator turns a Shopify merchant\'s own AI (Claude, ChatGPT) into a trained employee for their store.', 'Shoperator'],
    ['PLEASE READ FIRST: This is a low-level build.\n\nProject Overview:\nWe are a Canadian B2B fintech infrastructure company (1554772 B.C. Ltd.) building a lightweight SDK.', '1554772 B.C. Ltd.'],
    ['Summary\n\nMachinery Hunters vende maquinaria pesada usada desde EE.UU. a clientes en México.', 'Machinery Hunters'],
    ['Summary\n\nBuild a downloadable iOS and Android app for Colombianos Londres, published on the App Store and Google Play.', 'Colombianos Londres'],
    ['Apps Built With AI (https://appsbuiltwithai.com/) builds web and mobile apps fast with modern AI coding tools.', 'Apps Built With AI'],
    ['Hello, my name is Nick Bawadi owner of MVP Home Inspections LLC. I have been in business here for over 10 years.', 'MVP Home Inspections LLC'],
    ['Summary\n\nWe need a freelancer to improve our website content.\n\n（Webmaster / SEO / GEO / Google Ads） \nRGPM 誠徵具備技術背景的獨立數位行銷專才', 'RGPM'],
    ['Zenyorim is first and foremost a podcast dedicated to providing its listeners with in-depth knowledge.', 'Zenyorim'],
    ['We are looking for a senior UI/UX designer to elevate our existing mobile-first AI-powered services marketplace, PickPro UAE, and its integrated AI assistant (Genie).', 'PickPro UAE'],
    ['I am looking for a creative designer to develop a 2027 Small Business Promotional Calendar for JoNorm Business Solutions.\n\nThis product will be sold through my website.', 'JoNorm Business Solutions'],
    ['Summary\n\nModFX Media runs paid media for telehealth, GLP-1, and peptide brands.', 'ModFX Media'],
    ["We're launching Hey Eeze (heyeeze.com), an AI family assistant for iPhone.", 'Hey Eeze'],
    ["I'm looking for a designer to create an original logo and basic visual identity for Heavy Music Index (HMI), a heavy-music review platform.", 'Heavy Music Index'],
    ['Summary\n\nStedastra is a privacy-first platform that helps people find the right therapist.', 'Stedastra'],
    ['Summary\n\nWe need a designer to create high-quality product images for SOUR ENERGY products for Amazon and Shopify.', 'SOUR ENERGY'],
    ['**AI Software Developper — Pridola**\n\nWe’re looking for a hands-on AI expert.', 'Pridola'],
    ["I'm looking for an experienced full-stack developer to help build and launch **LaundryOS**, a software platform.\n\nI'm the founder of LaundryOS and will be directly involved.", 'LaundryOS'],
    ['WattStar Electric is a 7-person residential electrical contractor in Wilmington, NC.', 'WattStar Electric'],
    ['My new website is focused on predictions.\n\nWebsite: This is brand new and not completely finished. [Predictandwarn.ai]Predictandwarn.ai\n\nCMS: WordPress', 'Predictandwarn.ai'],
  ];
  for (const [text, company] of cases) assert.equal(P.companyFromDescription(text), company, text.slice(0, 60));
});

test('study 12-07: the poster who signs or names themself', () => {
  assert.deepEqual(P.namesFromDescription('Hello, my name is Nick Bawadi owner of MVP Home Inspections LLC.'), ['Nick Bawadi']);
  assert.deepEqual(P.namesFromDescription('CMS: WordPress\n\nThanks!\n\nLee Cleveland'), ['Lee Cleveland']);
  assert.deepEqual(P.namesFromDescription('Ideally, a long-term collaboration.\n\nWarm regards,\nOleg'), ['Oleg']);
  // 2026-12-07: "Thanks / Eyal S." — the last name's initial is left off.
  assert.deepEqual(P.namesFromDescription("I'd like to build a woocommerce website.\nPlease message me\n\nThanks\nEyal S."), ['Eyal']);
  assert.deepEqual(P.namesFromDescription('Thanks\nEyal S'), ['Eyal']);
  // Nobody signed.
  assert.deepEqual(P.namesFromDescription('Please send over your thoughts.\n\nLet me know, thanks.'), []);
  assert.deepEqual(P.namesFromDescription('Thanks!\n\nThe Acme Team'), []);
  assert.deepEqual(P.namesFromDescription('Best regards,\nShopify Experts'), []);
});

test('study 12-07: the poster comes first, before names from the reviews', () => {
  const job = P.merge(
    { title: 'Update a WordPress site', description: 'Hello, my name is Nick Bawadi owner of MVP Home Inspections LLC.' },
    { clientName: 'Sara', clientNames: ['Sara', 'Nick'] },
  );
  assert.equal(job.clientName, 'Nick Bawadi');
  assert.deepEqual(job.clientNames, ['Nick Bawadi', 'Sara']);
  assert.equal(job.clientCompany, 'MVP Home Inspections LLC');
});

test('study 12-07: no company where the job names only tools, places or kinds of people', () => {
  const none = [
    'We need product images for Amazon and Shopify.',
    'Build an app for Small Business Owners, with bookings.',
    'Senior React Developer — Remote',
    'Full-Stack Developer — Long-Term',
    'We are looking for a developer. This is a small business. Our company is new.',
    'Python is a great language for this kind of product.',
    'Shopify is the platform we use for our store.',
    'Integrate with Stripe (https://stripe.com) for payments.',
    'Google Ads runs our campaigns today.',
    'About the role\nThe role is remote.',
    'Build a website for Acme, our client.',
  ];
  for (const text of none) assert.equal(P.companyFromDescription(text), null, text);
});

test('1.8.7: Upwork\'s "Individual" is not sent as the company', () => {
  const job = P.merge({ title: 'Woocommerce website', description: 'Hello!', clientCompany: 'Individual', clientCountry: 'Ireland' });
  assert.equal(job.clientCompany, undefined);
  assert.equal(P.merge({ title: 'X', description: 'Y', clientCompany: 'Zyntra' }).clientCompany, 'Zyntra');
});

test('1.8.8: Upwork\'s company size is not sent as the company', () => {
  assert.equal(P.merge({ title: 'X', description: 'Y', clientCompany: 'Small company' }).clientCompany, undefined);
  assert.equal(P.merge({ title: 'X', description: 'Y', clientCompany: 'Mid-sized company (10-99 people)' }).clientCompany, undefined);
  assert.equal(P.merge({ title: 'X', description: 'Y', clientCompany: 'Small Batch Coffee' }).clientCompany, 'Small Batch Coffee');
});
