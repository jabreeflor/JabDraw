#!/usr/bin/env node
// Bumps the jdraw version across package.json, src-tauri/tauri.conf.json,
// src-tauri/Cargo.toml, and src-tauri/Cargo.lock, commits, tags vX.Y.Z, and
// pushes so GitHub Actions builds and publishes a new release.
//
// Usage:
//   npm run release -- patch       # 0.2.0 -> 0.2.1
//   npm run release -- minor       # 0.2.0 -> 0.3.0
//   npm run release -- major       # 0.2.0 -> 1.0.0
//   npm run release -- 0.3.0       # explicit semver
//   npm run release -- patch --dry-run
//   npm run release -- patch --no-push
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noPush = args.includes('--no-push');
const positional = args.filter((a) => !a.startsWith('--'));
const bump = positional[0];

if (!bump || args.includes('-h') || args.includes('--help')) {
  console.log(`Usage: npm run release -- <patch|minor|major|X.Y.Z> [--dry-run] [--no-push]`);
  process.exit(bump ? 0 : 1);
}

const pkgPath = join(ROOT, 'package.json');
const tauriPath = join(ROOT, 'src-tauri', 'tauri.conf.json');
const cargoPath = join(ROOT, 'src-tauri', 'Cargo.toml');
const lockPath = join(ROOT, 'src-tauri', 'Cargo.lock');

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const current = pkg.version;

function nextVersion(cur, spec) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(cur);
  if (!m) throw new Error(`Current version "${cur}" is not plain X.Y.Z semver`);
  let [major, minor, patch] = m.slice(1).map(Number);
  if (spec === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (spec === 'minor') return `${major}.${minor + 1}.0`;
  if (spec === 'major') return `${major + 1}.0.0`;
  const clean = spec.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Invalid version "${spec}" (use patch, minor, major, or X.Y.Z)`);
  }
  return clean;
}

const next = nextVersion(current, bump);
const tag = `v${next}`;
if (next === current) {
  console.error(`Version is already ${current}`);
  process.exit(1);
}

function git(gitArgs, opts = {}) {
  return (execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8', ...opts }) || '').trim();
}

const status = git(['status', '--porcelain']);
if (status && !dryRun) {
  console.error('Working tree has uncommitted changes. Commit or stash them before releasing:\n' + status);
  process.exit(1);
}

const existingTag = git(['tag', '-l', tag]);
if (existingTag) {
  console.error(`Git tag ${tag} already exists locally.`);
  process.exit(1);
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
console.log(`Release: ${current} → ${next} (tag ${tag}, branch ${branch})`);
if (dryRun) {
  console.log('[dry-run] Would update: package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, src-tauri/Cargo.lock');
  console.log(`[dry-run] Would commit "Release ${tag}", tag ${tag}${noPush ? '' : `, and push ${branch} + ${tag} to origin`}`);
  process.exit(0);
}

// 1. package.json
pkg.version = next;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

// 2. src-tauri/tauri.conf.json
const tauriConf = JSON.parse(readFileSync(tauriPath, 'utf8'));
tauriConf.version = next;
writeFileSync(tauriPath, JSON.stringify(tauriConf, null, 2) + '\n');

// 3. src-tauri/Cargo.toml
const cargoToml = readFileSync(cargoPath, 'utf8');
const updatedCargo = cargoToml.replace(
  /(\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
  `$1${next}$2`,
);
if (updatedCargo === cargoToml) throw new Error('Could not update version in src-tauri/Cargo.toml');
writeFileSync(cargoPath, updatedCargo);

// 4. src-tauri/Cargo.lock (update jdraw-desktop package entry if present)
const filesToStage = ['package.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml'];
if (existsSync(lockPath)) {
  const lock = readFileSync(lockPath, 'utf8');
  const updatedLock = lock.replace(
    /(\[\[package\]\]\nname = "jdraw-desktop"\nversion = ")[^"]+(")/,
    `$1${next}$2`,
  );
  if (updatedLock !== lock) {
    writeFileSync(lockPath, updatedLock);
    filesToStage.push('src-tauri/Cargo.lock');
  }
}

git(['add', ...filesToStage]);
git(['commit', '-m', `Release ${tag}`]);
git(['tag', '-a', tag, '-m', `Release ${tag}`]);
console.log(`✓ Committed and tagged ${tag}`);

if (!noPush) {
  git(['push', 'origin', branch], { stdio: 'inherit' });
  git(['push', 'origin', tag], { stdio: 'inherit' });
  const remote = git(['remote', 'get-url', 'origin']);
  const slug = remote.match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1];
  console.log(`✓ Pushed ${branch} and ${tag}`);
  if (slug) console.log(`→ Watch build: https://github.com/${slug}/actions`);
} else {
  console.log(`Skipped push (--no-push). Push when ready: git push origin ${branch} && git push origin ${tag}`);
}
