// node tools/build.mjs (or double-click build.cmd): the release in production/, made fresh each time:
//   production/betaU/                 the built extension, for chrome://extensions → Load unpacked
//   production/betaU-<version>.zip    the zip an Upwork Admin uploads on romva (Upwork → Tokens), PLAN.md section 3 C
// Only the extension's own files: the manifest, the scripts, the pages, their styles and the icons (no tests,
// tools, notes or .git). The scripts lose their comments and spacing (esbuild, whitespace and syntax only: every name
// stays, so scripts that share names across files and the functions run in the page keep working). Without esbuild
// (offline), the scripts are copied as they are, and it says so.
import { execFileSync, execSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const own = (dir, test) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter(test).map((name) => (dir === '.' ? name : `${dir}/${name}`)) : []);
const scripts = [...own('.', (n) => n.endsWith('.js')), ...own('lib', (n) => n.endsWith('.js'))];
const others = ['manifest.json', ...own('.', (n) => /\.(?:html|css)$/.test(n)), ...own('icons', (n) => n.endsWith('.png'))];

// The scripts, made smaller into a scratch folder.
const out = mkdtempSync(join(tmpdir(), 'betau-build-'));
let minified = true;
try {
  // One command line (npx is a .cmd on Windows, so it needs a shell; a line, not an argument list, avoids Node's
  // DEP0190 warning). Every part is this folder's own file names or the scratch folder, quoted.
  const args = ['--yes', 'esbuild@0.24.2', ...scripts, `--outdir=${out}`, '--outbase=.', '--minify-whitespace', '--minify-syntax', '--legal-comments=none', '--charset=utf8', '--log-level=warning'];
  // npx itself unquoted: a quoted "npx" makes npx.cmd look for npm inside this folder.
  execSync(`npx ${args.map((a) => `"${a}"`).join(' ')}`, { cwd: root, stdio: 'inherit' });
} catch {
  minified = false;
  console.warn('esbuild could not run: the scripts are copied as they are.');
}
const files = new Map();
for (const path of scripts) {
  const made = join(out, path);
  const body = minified && existsSync(made) ? readFileSync(made) : readFileSync(join(root, path));
  // Each must still be a script Chrome can run.
  const check = join(out, `check-${path.replace(/\//g, '_')}`);
  writeFileSync(check, body);
  execFileSync(process.execPath, ['--check', check]);
  files.set(path, body);
}
for (const path of others) files.set(path, readFileSync(join(root, path)));
rmSync(out, { recursive: true, force: true });

// A plain zip (deflate), written here: no package needed.
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const locals = [];
const centrals = [];
let offset = 0;
for (const [path, body] of files) {
  const name = Buffer.from(path, 'utf8');
  const packed = deflateRawSync(body, { level: 9 });
  const crc = crc32(body);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0800, 6); // UTF-8 names
  head.writeUInt16LE(8, 8); // deflate
  head.writeUInt32LE(crc, 14);
  head.writeUInt32LE(packed.length, 18);
  head.writeUInt32LE(body.length, 22);
  head.writeUInt16LE(name.length, 26);
  locals.push(head, name, packed);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, name);
  offset += head.length + name.length + packed.length;
}
const directory = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.size, 8);
end.writeUInt16LE(files.size, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const production = join(root, 'production');
rmSync(production, { recursive: true, force: true });
const unpacked = join(production, 'betaU');
for (const [path, body] of files) {
  mkdirSync(dirname(join(unpacked, path)), { recursive: true });
  writeFileSync(join(unpacked, path), body);
}
const zipPath = join(production, `betaU-${version}.zip`);
writeFileSync(zipPath, Buffer.concat([...locals, directory, end]));
const before = scripts.reduce((sum, path) => sum + readFileSync(join(root, path)).length, 0);
const after = scripts.reduce((sum, path) => sum + files.get(path).length, 0);
console.log(`${relative(root, zipPath)}: ${files.size} files, scripts ${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB${minified ? '' : ' (not made smaller)'}.`);
console.log(`${relative(root, unpacked)}: the same files unpacked (chrome://extensions → Load unpacked).`);
console.log('Upload the zip on romva: Upwork → Tokens → betaU → Upload a new betaU (.zip).');
