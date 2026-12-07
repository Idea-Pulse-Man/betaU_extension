// node --test test/*.test.mjs
// A watch's job is skipped when the quick find found nothing about the client (ai.js foundNothing, 1.6.6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../ai.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
// From "Individual" (NOT_A_COMPANY, 1.8.7) to the end of foundNothing.
const body = source.match(/\nconst NOT_A_COMPANY =[\s\S]*?\nfunction foundNothing\(answer, job\) \{\n[\s\S]*?\n\}\n/);
assert.ok(body, 'foundNothing is in ai.js');
const { foundNothing, pageKnowsNobody } = new Function(`${body[0]}; return { foundNothing, pageKnowsNobody };`)();

const answer = (over) =>
  JSON.stringify({
    client_name: '',
    poster_name: '',
    client_city: '',
    client_country: '',
    company: { name: '', website: '', linkedin: { value: '', source: '' }, email: { value: '', source: '' }, phone: { value: '', source: '' }, more_emails: [], more_phones: [] },
    people: [],
    ...over,
  });

test('only a city and country: nothing found', () => {
  assert.equal(foundNothing(answer({ client_city: 'Atlanta', client_country: 'United States' }), {}), true);
  assert.equal(foundNothing('```json\n' + answer({ client_country: 'US', client_name: 'Unknown' }) + '\n```', {}), true);
});

test('no JSON at all: nothing found', () => {
  assert.equal(foundNothing('Sorry, I could not find anything.', {}), true);
  assert.equal(foundNothing('', {}), true);
});

test('a name, company, website, detail or person: found', () => {
  assert.equal(foundNothing(answer({ poster_name: 'Brian' }), {}), false);
  assert.equal(foundNothing(answer({ company: { name: 'Miestro' } }), {}), false);
  assert.equal(foundNothing(answer({ company: { website: 'https://miestro.com' } }), {}), false);
  assert.equal(foundNothing(answer({ company: { phone: { value: '+1 404 620 2452', source: 'https://x.com' } } }), {}), false);
  assert.equal(foundNothing(answer({ people: [{ name: 'Justin Burns', role: 'founder' }] }), {}), false);
});

test('a client name or company betaU read on the page: found', () => {
  assert.equal(foundNothing(answer({}), { clientName: 'Brian' }), false);
  assert.equal(foundNothing('no json', { clientCompany: 'Miestro' }), false);
});

test('1.8.7: "Individual" is no company, on the page or in the answer', () => {
  assert.equal(pageKnowsNobody({ clientCompany: 'Individual', clientCountry: 'Ireland' }), true);
  assert.equal(pageKnowsNobody({ clientCompany: 'Individual client' }), true);
  assert.equal(pageKnowsNobody({ clientCompany: 'Zyntra' }), false);
  assert.equal(pageKnowsNobody({ clientName: 'Mike', clientCompany: 'Individual' }), false);
  assert.equal(foundNothing(answer({ client_country: 'Ireland' }), { clientCompany: 'Individual' }), true);
  assert.equal(foundNothing(answer({ company: { name: 'Individual' } }), {}), true);
  assert.equal(foundNothing(answer({ company: { name: 'Zyntra' } }), { clientCompany: 'Individual' }), false);
});

test('1.8.8: a company size is no company', () => {
  assert.equal(pageKnowsNobody({ clientCompany: 'Small company' }), true);
  assert.equal(pageKnowsNobody({ clientCompany: 'Large company (1,000+ people)' }), true);
  assert.equal(foundNothing(answer({ company: { name: 'Small company' } }), {}), true);
});
