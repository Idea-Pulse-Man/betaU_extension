// node tools/upload.mjs [server] (or double-click upload.bat, which builds first): sends production/betaU-<version>.zip
// to romva, the same as Upwork → Tokens → Upload a new betaU (.zip) (POST /api/upwork/betau).
// Sign-in: an Upwork token (rmu_…) of an Upwork Admin, made on romva Upwork → Tokens. A user's token is refused
// (romva checks the owner is still an Upwork Admin on every upload). Asked the first time, then kept in the user's
// home folder (~/.betau-upload.json), never in the betaU folder; a revoked or expired token is forgotten and asked again.
// BETAU_UPLOAD_TOKEN instead of asking. Server: the argument, else ROMVA_URL, else https://romva.space.
// It never calls process.exit: on Windows, exiting right after the token prompt closed the console input crashed
// node ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)"), and upload.bat then read a wrong exit code.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = (process.argv[2] || process.env.ROMVA_URL || 'https://romva.space').replace(/\/+$/, '');
const tokenFile = join(homedir(), '.betau-upload.json');

class Failure extends Error {}
const fail = (message) => {
  throw new Failure(message);
};

/** The kept token for this server, or null. */
function keptToken() {
  try {
    const saved = JSON.parse(readFileSync(tokenFile, 'utf8'));
    return saved.server === server && typeof saved.token === 'string' && saved.token.startsWith('rmu_') ? saved.token : null;
  } catch {
    return null;
  }
}

/** The token typed in (not shown on screen). */
function askToken() {
  return new Promise((resolve) => {
    console.log(`Paste an Upwork Admin's Upwork token for ${server} (romva → Upwork → Tokens, made for an Upwork Admin).`);
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    const write = rl._writeToOutput.bind(rl);
    let asked = false;
    rl._writeToOutput = (text) => {
      if (!asked || text.includes('\n') || text.includes('\r')) write(asked ? '\n' : text);
    };
    let answer = null;
    rl.on('line', (line) => {
      answer = line.trim();
      rl.close();
    });
    rl.on('close', () => resolve(answer));
    write('Token: ');
    asked = true;
  });
}

async function main() {
  const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const zipPath = join(root, 'production', `betaU-${version}.zip`);
  if (!existsSync(zipPath)) fail(`production\\betaU-${version}.zip is not there: run build.cmd first.`);

  const fromEnv = process.env.BETAU_UPLOAD_TOKEN?.trim();
  let token = fromEnv || keptToken();
  const typed = !token;
  if (typed) token = await askToken();
  if (!token) fail('no token typed.');
  if (!token.startsWith('rmu_')) fail('that is not an Upwork token (it starts with rmu_).');

  const form = new FormData();
  form.append('zip', new Blob([readFileSync(zipPath)], { type: 'application/zip' }), `betaU-${version}.zip`);
  console.log(`Uploading betaU-${version}.zip to ${server} ...`);
  let res;
  try {
    res = await fetch(`${server}/api/upwork/betau`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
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
  const message = body?.error?.message || body?.message || text.slice(0, 200) || res.statusText;
  // romva before the upload-by-token change answers this for every token: the token is fine, keep it.
  if (res.status === 403 && /save Upwork jobs/.test(message)) {
    if (typed) writeFileSync(tokenFile, JSON.stringify({ server, token }, null, 2));
    fail('romva on the server is older than this upload (it lets tokens only save jobs).\nRun C:\\romva\\update.bat on the VPS, then upload.bat again (the token is kept).');
  }
  if (res.status === 401 || res.status === 403) {
    if (!fromEnv) rmSync(tokenFile, { force: true });
    fail(`${message}\nRun again and paste a working Upwork Admin token.`);
  }
  if (!res.ok) fail(`${res.status}: ${message}`);
  if (typed) writeFileSync(tokenFile, JSON.stringify({ server, token }, null, 2));
  console.log(`Uploaded: betaU ${body.version} (${Math.round(body.size / 1024)} KB) at ${new Date(body.uploadedAt).toLocaleString()}. Users get it on the Upwork Dashboard.`);
}

main().catch((error) => {
  console.error(error instanceof Failure ? `\nUpload FAILED: ${error.message}` : error);
  process.exitCode = 1;
});
