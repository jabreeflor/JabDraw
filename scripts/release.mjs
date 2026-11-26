#!/usr/bin/env node
// Bumps the jdraw version across the npm manifests, src-tauri/tauri.conf.json,
// src-tauri/Cargo.toml, and src-tauri/Cargo.lock, commits, tags vX.Y.Z, builds
// the Apple Silicon macOS desktop app locally, signs & packages updater
// artifacts, and publishes them to GitHub Releases via `gh`.
//
// Usage:
//   npm run release -- patch           # 0.2.1 -> 0.2.2, build & publish
//   npm run release -- minor           # 0.2.1 -> 0.3.0, build & publish
//   npm run release -- major           # 0.2.1 -> 1.0.0, build & publish
//   npm run release -- 0.3.0           # explicit semver, build & publish
//   npm run release -- --publish       # build & publish the current version/tag
//   npm run release -- patch --ci      # bump, tag & push only (no local build)
//   npm run release -- patch --dry-run
//   npm run release -- patch --no-push
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  copyFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const noPush = args.includes('--no-push');
const ciOnly = args.includes('--ci');
const publishCurrent = args.includes('--publish');
const positional = args.filter((a) => !a.startsWith('--'));
const bump = positional[0];

if ((!bump && !publishCurrent) || args.includes('-h') || args.includes('--help')) {
  console.log(
    `Usage:\n` +
      `  npm run release -- <patch|minor|major|X.Y.Z> [--dry-run] [--no-push] [--ci]\n` +
      `  npm run release -- --publish [--dry-run] [--no-push]`,
  );
  process.exit(bump || publishCurrent ? 0 : 1);
}

const pkgPath = join(ROOT, 'package.json');
const npmLockPath = join(ROOT, 'package-lock.json');
const tauriPath = join(ROOT, 'src-tauri', 'tauri.conf.json');
const cargoPath = join(ROOT, 'src-tauri', 'Cargo.toml');
const lockPath = join(ROOT, 'src-tauri', 'Cargo.lock');

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const npmLock = JSON.parse(readFileSync(npmLockPath, 'utf8'));
const current = pkg.version;

function nextVersion(cur, spec) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(cur);
  if (!m) throw new Error(`Current version "${cur}" is not plain X.Y.Z semver`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (spec === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (spec === 'minor') return `${major}.${minor + 1}.0`;
  if (spec === 'major') return `${major + 1}.0.0`;
  const clean = spec.replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Invalid version "${spec}" (use patch, minor, major, or X.Y.Z)`);
  }
  return clean;
}

function run(cmd, cmdArgs, opts = {}) {
  return (execFileSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', ...opts }) || '').trim();
}

function git(gitArgs, opts = {}) {
  return run('git', gitArgs, opts);
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

const next = publishCurrent ? current : nextVersion(current, bump);
const tag = `v${next}`;

if (!publishCurrent && next === current) {
  console.error(`Version is already ${current}`);
  process.exit(1);
}

const status = git(['status', '--porcelain']);
if (status && !dryRun) {
  console.error(
    'Working tree has uncommitted changes. Commit or stash them before releasing:\n' + status,
  );
  process.exit(1);
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);

if (!publishCurrent) {
  const existingTag = git(['tag', '-l', tag]);
  if (existingTag) {
    console.error(`Git tag ${tag} already exists locally.`);
    process.exit(1);
  }
  console.log(`Release: ${current} → ${next} (tag ${tag}, branch ${branch})`);
} else {
  const tauriVer = JSON.parse(readFileSync(tauriPath, 'utf8')).version;
  const cargoVer = readFileSync(cargoPath, 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (tauriVer !== next || cargoVer !== next || npmLock.version !== next || npmLock.packages[''].version !== next) {
    console.error('Version mismatch between the npm and desktop manifests.');
    process.exit(1);
  }
  if (git(['tag', '-l', tag]) && git(['rev-parse', `${tag}^{commit}`]) !== git(['rev-parse', 'HEAD'])) {
    console.error(`${tag} points to a different commit. Check out that tag or bump the version for this commit.`);
    process.exit(1);
  }
  console.log(`Publish current release: ${tag} (branch ${branch})`);
}

if (dryRun) {
  if (!publishCurrent) {
    console.log(
      '[dry-run] Would update package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml, src-tauri/Cargo.lock',
    );
    console.log(`[dry-run] Would commit "Release ${tag}" and tag ${tag}`);
  }
  if (!ciOnly) {
    console.log(
      '[dry-run] Would run cargo tauri build, ad-hoc sign jdraw.app, package jdraw-darwin-aarch64.app.tar.gz + .dmg + latest.json + SHA256SUMS.txt',
    );
  }
  if (!noPush) {
    console.log(
      `[dry-run] Would push ${branch} + ${tag}${ciOnly ? '' : ` and upload assets to GitHub Release ${tag}`}`,
    );
  }
  process.exit(0);
}

if (!publishCurrent) {
  // 1. package.json
  pkg.version = next;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  npmLock.version = next;
  npmLock.packages[''].version = next;
  writeFileSync(npmLockPath, JSON.stringify(npmLock, null, 2) + '\n');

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

  // 4. src-tauri/Cargo.lock
  const filesToStage = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml'];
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
} else if (!git(['tag', '-l', tag])) {
  git(['tag', '-a', tag, '-m', `Release ${tag}`]);
  console.log(`✓ Created tag ${tag}`);
}

if (ciOnly) {
  if (!noPush) {
    git(['push', 'origin', branch], { stdio: 'inherit' });
    git(['push', 'origin', tag], { stdio: 'inherit' });
    console.log(`✓ Pushed ${branch} and ${tag}`);
  }
  process.exit(0);
}

// Local macOS Apple Silicon build + ad-hoc sign + package + GitHub Release upload.
const hostTriple = run('rustc', ['--print', 'host-tuple']);
if (hostTriple !== 'aarch64-apple-darwin') {
  throw new Error(
    `Local release build expects Apple Silicon macOS (aarch64-apple-darwin), got ${hostTriple}`,
  );
}

console.log('→ Building desktop app (cargo tauri build)…');
run('cargo', ['tauri', 'build'], { stdio: 'inherit' });

const bundleDir = join(ROOT, 'src-tauri', 'target', 'release', 'bundle');
const macosDir = join(bundleDir, 'macos');
const appPath = join(macosDir, 'jdraw.app');
if (!existsSync(appPath)) throw new Error(`Expected app bundle at ${appPath}`);

const dmgDir = join(bundleDir, 'dmg');
const dmgFile = existsSync(dmgDir)
  ? readdirSync(dmgDir).find((f) => f.endsWith('.dmg'))
  : null;
if (!dmgFile) throw new Error(`Expected .dmg in ${dmgDir}`);

console.log('→ Ad-hoc signing jdraw.app…');
run('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
run('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });

const outDir = mkdtempSync(join(tmpdir(), `jdraw-release-${next}-`));
try {
  const tarball = 'jdraw-darwin-aarch64.app.tar.gz';
  const tarballPath = join(outDir, tarball);
  console.log(`→ Packaging ${tarball}…`);
  run('tar', ['-czf', tarballPath, '-C', macosDir, 'jdraw.app'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });

  const dmgDest = join(outDir, dmgFile);
  copyFileSync(join(dmgDir, dmgFile), dmgDest);

  const tarSha = sha256File(tarballPath);
  const dmgSha = sha256File(dmgDest);
  const sumsPath = join(outDir, 'SHA256SUMS.txt');
  writeFileSync(sumsPath, `${tarSha}  ${tarball}\n${dmgSha}  ${dmgFile}\n`);

  const manifest = {
    version: next,
    tag,
    pub_date: new Date().toISOString(),
    platforms: {
      'darwin-aarch64': {
        asset: tarball,
        sha256: tarSha,
      },
    },
  };
  const manifestPath = join(outDir, 'latest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const assets = [tarballPath, dmgDest, manifestPath, sumsPath];
  console.log(`✓ Packaged release artifacts for ${tag} (sha256: ${tarSha.slice(0, 12)}…)`);

  if (noPush) {
    console.log(`Skipped push & upload (--no-push). Built app: ${appPath}`);
    process.exit(0);
  }

  console.log(`→ Pushing ${branch} and ${tag}…`);
  git(['push', 'origin', branch], { stdio: 'inherit' });
  git(['push', 'origin', tag], { stdio: 'inherit' });

  let existsRemote = false;
  try {
    run('gh', ['release', 'view', tag], { stdio: 'ignore' });
    existsRemote = true;
  } catch {
    existsRemote = false;
  }

  if (existsRemote) {
    console.log(`→ Updating existing GitHub Release ${tag}…`);
    run('gh', ['release', 'upload', tag, ...assets, '--clobber'], { stdio: 'inherit' });
  } else {
    console.log(`→ Creating GitHub Release ${tag}…`);
    run(
      'gh',
      ['release', 'create', tag, ...assets, '--title', `jdraw ${tag}`, '--generate-notes', '--verify-tag'],
      { stdio: 'inherit' },
    );
  }

  const url = run('gh', ['release', 'view', tag, '--json', 'url', '--jq', '.url']);
  console.log(`✓ Published ${tag}: ${url}`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
