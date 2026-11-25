#!/usr/bin/env node
// Downloads an official, self-contained Node binary for the desktop app to bundle
// as a Tauri sidecar (src-tauri/binaries/node-<target-triple>). Homebrew's node
// links against Homebrew dylibs, so it can't be copied into an .app.
// Pin a version with JDRAW_NODE_VERSION=v24.11.0; default is the latest LTS.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, copyFileSync, chmodSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src-tauri', 'binaries');
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || execFileSync('rustc', ['--print', 'host-tuple']).toString().trim();
const map = {
  'aarch64-apple-darwin': 'darwin-arm64', 'x86_64-apple-darwin': 'darwin-x64',
  'x86_64-unknown-linux-gnu': 'linux-x64', 'aarch64-unknown-linux-gnu': 'linux-arm64',
  'x86_64-pc-windows-msvc': 'win-x64', 'aarch64-pc-windows-msvc': 'win-arm64',
};
const plat = map[triple];
if (!plat) throw new Error(`No Node build known for ${triple}`);
const win = plat.startsWith('win');
const dest = join(OUT, `node-${triple}${win ? '.exe' : ''}`);
const stamp = `${dest}.version`;

let version = process.env.JDRAW_NODE_VERSION;
if (!version) {
  const index = await (await fetch('https://nodejs.org/dist/index.json')).json();
  version = index.find((r) => r.lts).version;
}
if (existsSync(dest) && existsSync(stamp) && readFileSync(stamp, 'utf8') === version) {
  console.log(`node ${version} already in ${dest}`);
  process.exit(0);
}

const base = `node-${version}-${plat}`;
const file = win ? `${base}.zip` : `${base}.tar.gz`;
const url = `https://nodejs.org/dist/${version}/${file}`;
console.log(`downloading ${url}`);
const res = await fetch(url);
if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
const buf = Buffer.from(await res.arrayBuffer());

// Check the download against the release's published SHA-256 sums.
const sums = await (await fetch(`https://nodejs.org/dist/${version}/SHASUMS256.txt`)).text();
const want = sums.split('\n').find((l) => l.endsWith(`  ${file}`))?.split(' ')[0];
const got = (await import('node:crypto')).createHash('sha256').update(buf).digest('hex');
if (!want || want !== got) throw new Error(`checksum mismatch for ${file}`);

const tmp = mkdtempSync(join(tmpdir(), 'jdraw-node-'));
try {
  const archive = join(tmp, file);
  writeFileSync(archive, buf);
  const inner = win ? `${base}/node.exe` : `${base}/bin/node`;
  if (win) execFileSync('tar', ['-xf', archive, '-C', tmp, inner]);
  else execFileSync('tar', ['-xzf', archive, '-C', tmp, inner]);
  mkdirSync(OUT, { recursive: true });
  copyFileSync(join(tmp, inner), dest);
  chmodSync(dest, 0o755);
  writeFileSync(stamp, version);
  console.log(`node ${version} → ${dest}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
