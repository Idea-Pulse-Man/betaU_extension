// node tools/upload.mjs [server] (or double-click upload.bat, which builds first): sends production/betaU-<version>.zip
// to romva, the same as Upwork → Tokens → Upload a new betaU (.zip) (POST /api/upwork/betau, Upwork Admin only).
// Sign-in: the first time it asks for an Upwork Admin's romva email + password (+ the authenticator code when romva
// asks for one). Only the session (refresh token) is kept, in the user's home folder (~/.betau-upload.json), never
// in the betaU folder, and never the password. Later runs renew that session; when it has ended, it asks again.
// Server: the argument, else ROMVA_URL, else https://romva.space.
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = (process.argv[2] || process.env.ROMVA_URL || 'https://romva.space').replace(/\/+$/, '');
const sessionFile = join(homedir(), '.betau-upload.json');
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const zipPath = join(root, 'production', `betaU-${version}.zip`);

const fail = (message) => {
  console.error(`\nUpload FAILED: ${message}`);
  process.exit(1);
};
if (!existsSync(zipPath)) fail(`production\\betaU-${version}.zip is not there: run build.cmd first.`);

/** One line from the keyboard; `hidden` does not show what is typed (the password). */
let rl = null;
let hiding = false;
const typed = []; // lines that came before they were asked for (piped input)
const waiting = [];
function ask(question, hidden = false) {
  if (!rl) {
    rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (text) => {
      if (!hiding) write(text);
      else if (text.includes('\n') || text.includes('\r')) write('\n');
    };
    rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : typed.push(line)));
    rl.on('close', () => {
      while (waiting.length) waiting.shift()(null);
    });
  }
  process.stdout.write(question);
  hiding = hidden;
  const answered = (line) => {
    hiding = false;
    if (line === null) fail('no answer typed.');
    return line.trim();
  };
  return typed.length ? Promise.resolve(answered(typed.shift())) : new Promise((resolve) => waiting.push((line) => resolve(answered(line))));
}

async function call(path, init = {}) {
  let res;
  try {
    res = await fetch(`${server}/api${path}`, init);
  } catch (error) {
    fail(`cannot reach ${server} (${error.cause?.code || error.message}).`);
  }
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON (a proxy page) */
  }
  return { ok: res.ok, status: res.status, body, message: body?.error?.message || body?.message || text.slice(0, 200) || res.statusText };
}

const json = (data) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });

function saveSession(refreshToken, email) {
  writeFileSync(sessionFile, JSON.stringify({ server, email, refreshToken }, null, 2));
}

/** The kept session, renewed: an access token, or null when it has ended. */
async function fromSession() {
  if (!existsSync(sessionFile)) return null;
  let saved;
  try {
    saved = JSON.parse(readFileSync(sessionFile, 'utf8'));
  } catch {
    return null;
  }
  if (saved.server !== server || !saved.refreshToken) return null;
  const res = await call('/auth/refresh', json({ refreshToken: saved.refreshToken }));
  if (!res.ok || !res.body?.accessToken) return null;
  saveSession(res.body.refreshToken, res.body.user?.email || saved.email);
  console.log(`Signed in as ${res.body.user?.email || saved.email} (kept session).`);
  return res.body.accessToken;
}

async function signIn() {
  console.log(`Sign in to ${server} with an Upwork Admin account (asked once; the password is not kept).`);
  const email = await ask('Email: ');
  const password = await ask('Password: ', true);
  let res = await call('/auth/login', json({ email, password }));
  if (res.ok && res.body?.mfa) {
    const code = await ask('Authenticator code: ');
    res = await call('/auth/login/verify', json({ challengeId: res.body.mfa.challengeId, code }));
  }
  rl?.close();
  rl = null;
  if (!res.ok || !res.body?.accessToken) fail(`sign-in refused (${res.status}): ${res.message}`);
  saveSession(res.body.refreshToken, res.body.user?.email || email);
  console.log(`Signed in as ${res.body.user?.email || email}.`);
  return res.body.accessToken;
}

let accessToken = (await fromSession()) || (await signIn());

const upload = (token) => {
  const form = new FormData();
  form.append('zip', new Blob([readFileSync(zipPath)], { type: 'application/zip' }), `betaU-${version}.zip`);
  return call('/upwork/betau', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
};

console.log(`Uploading betaU-${version}.zip to ${server} ...`);
let res = await upload(accessToken);
if (res.status === 401) {
  // The session ended between the renewal and the upload: sign in again once.
  rmSync(sessionFile, { force: true });
  accessToken = await signIn();
  res = await upload(accessToken);
}
if (res.status === 403) {
  rmSync(sessionFile, { force: true });
  fail(`this account is not an Upwork Admin (${res.message}). Run again and sign in with an Upwork Admin.`);
}
if (!res.ok) fail(`${res.status}: ${res.message}`);
const { version: up, size, uploadedAt } = res.body;
console.log(`Uploaded: betaU ${up} (${Math.round(size / 1024)} KB) at ${new Date(uploadedAt).toLocaleString()}. Users get it on the Upwork Dashboard.`);
