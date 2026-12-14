// node --test test/*.test.mjs
// 2.4.0: Gemini's `{ "answer_format": { … } }` is the answer asked for, not a wrong one (ai.js unwrapAnswer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../ai.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
// From answerObject to the end of looksLikePeople.
const body = source.match(/\nfunction answerObject\(answer\) \{[\s\S]*?\nfunction looksLikePeople\(answer\) \{\n[\s\S]*?\n\}\n/);
assert.ok(body, 'the answer helpers are in ai.js');
const { unwrapAnswer, looksLikePeople } = new Function(`${body[0]}; return { unwrapAnswer, looksLikePeople };`)();

test('a wrapped answer is unwrapped and has its people; a plain one stays as it is', () => {
  const wrapped = 'Gemini said\n{ "answer_format": { "people": [{ "name": "Abby Harris" }], "poster_name": "Ab" } }';
  assert.equal(looksLikePeople(wrapped), false);
  const inner = unwrapAnswer(wrapped);
  assert.deepEqual(JSON.parse(inner), { people: [{ name: 'Abby Harris' }], poster_name: 'Ab' });
  assert.equal(looksLikePeople(inner), true);
  const plain = '{"people": []}';
  assert.equal(unwrapAnswer(plain), plain);
  assert.equal(unwrapAnswer('no json here'), 'no json here');
});
