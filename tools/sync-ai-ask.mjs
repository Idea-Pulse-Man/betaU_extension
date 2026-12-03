// node tools/sync-ai-ask.mjs
//
// Makes lib/ai-ask.js from altv's ai-ask.js (../altv/ai-ask.js): the code that
// types a question into ChatGPT, Gemini, Claude or DeepSeek and reads the whole
// answer. betaU uses it only for a search the user starts on romva (Find
// LinkedIn, Find contact info with an AI, in a new window). Its messages get
// betaU's own names, so the two extensions never answer each other's.
// Run it again when altv's copy changes; never edit lib/ai-ask.js by hand.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = process.argv[2] ?? join(here, '..', '..', 'altv', 'ai-ask.js');
const to = join(here, '..', 'lib', 'ai-ask.js');

const RENAMES = [
  ['window.__romvaMakerAsk', 'window.__betaUAsk'],
  ["type: 'maker-answer'", "type: 'betaU:ai-answer'"],
  ["type: 'maker-error'", "type: 'betaU:ai-error'"],
  ["type: 'maker-note'", "type: 'betaU:ai-note'"],
];

let code = readFileSync(from, 'utf8').replace(/\r\n/g, '\n');
for (const [name, ours] of RENAMES) {
  if (!code.includes(name)) throw new Error(`altv's ai-ask.js has no ${name} any more: update tools/sync-ai-ask.mjs.`);
  code = code.split(name).join(ours);
}
for (const left of ['__romvaMakerAsk', "'maker-answer'", "'maker-error'", "'maker-note'"]) {
  if (code.includes(left)) throw new Error(`${left} is still in the copy.`);
}
const header = `// Made by tools/sync-ai-ask.mjs from altv's ai-ask.js: do not edit here.
// betaU: window.__betaUAsk(task) answers with 'betaU:ai-answer' / 'betaU:ai-error' / 'betaU:ai-note'.
`;
writeFileSync(to, header + code);
console.log(`lib/ai-ask.js made from ${from}`);
