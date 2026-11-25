import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HARNESSES, harnessArgs, config, normalizeAccess } from '../../lib/dispatch.mjs';
import { openCodeConfig } from '../../lib/opencode.mjs';

test('normalizeAccess defaults to full and preserves valid values', () => {
  assert.equal(normalizeAccess(undefined), 'full');
  assert.equal(normalizeAccess('full'), 'full');
  assert.equal(normalizeAccess('canvas'), 'canvas');
  assert.equal(normalizeAccess('invalid', 'canvas'), 'canvas');
});

test('full access mode grants shell/tool execution across all harnesses', () => {
  const claude = harnessArgs(DEFAULT_HARNESSES.claude, { access: 'full' });
  assert.ok(claude.includes('--permission-mode') && claude.includes('bypassPermissions'));
  assert.ok(!claude.includes('--disallowedTools'));

  const claudeResume = harnessArgs(DEFAULT_HARNESSES.claude, { access: 'full', resuming: true });
  assert.ok(claudeResume.includes('--resume'));
  assert.ok(claudeResume.includes('bypassPermissions'));

  const codex = harnessArgs(DEFAULT_HARNESSES.codex, { access: 'full' });
  assert.ok(codex.includes('sandbox_mode="danger-full-access"'));

  const pi = harnessArgs(DEFAULT_HARNESSES.pi, { access: 'full' });
  assert.ok(pi.some((a) => a.includes('bash') && a.includes('edit') && a.includes('write')));

  const agy = harnessArgs(DEFAULT_HARNESSES.agy, { access: 'full' });
  assert.ok(agy.includes('--dangerously-skip-permissions'));

  const oc = openCodeConfig('/usr/bin/node', '/bridge.mjs', 't-1', 'full');
  assert.deepEqual(oc.agent['jdraw-t-1'].permission, { '*': 'allow' });
});

test('canvas access mode restricts all harnesses to read-only + canvas tools', () => {
  const claude = harnessArgs(DEFAULT_HARNESSES.claude, { access: 'canvas' });
  assert.ok(claude.includes('--disallowedTools') && claude.includes('Bash'));
  assert.ok(!claude.includes('bypassPermissions'));

  const claudeResume = harnessArgs(DEFAULT_HARNESSES.claude, { access: 'canvas', resuming: true });
  assert.ok(claudeResume.includes('--resume') && claudeResume.includes('Bash'));

  const codex = harnessArgs(DEFAULT_HARNESSES.codex, { access: 'canvas' });
  assert.ok(codex.includes('sandbox_mode="read-only"'));

  const pi = harnessArgs(DEFAULT_HARNESSES.pi, { access: 'canvas' });
  assert.ok(!pi.some((a) => a.includes('bash')));

  const agy = harnessArgs(DEFAULT_HARNESSES.agy, { access: 'canvas' });
  assert.ok(agy.includes('--settings') && !agy.includes('--dangerously-skip-permissions'));
  assert.ok(agy.some((a) => a.includes('command(*)')));

  const oc = openCodeConfig('/usr/bin/node', '/bridge.mjs', 't-1', 'canvas');
  assert.equal(oc.agent['jdraw-t-1'].permission['*'], 'deny');
  assert.equal(oc.agent['jdraw-t-1'].permission['jdraw_canvas_*'], 'allow');
});

test('config reads default access from JDRAW_CONFIG and preserves custom harness overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-cfg-'));
  const file = join(dir, 'jdraw.config.json');
  const prev = process.env.JDRAW_CONFIG;
  try {
    writeFileSync(file, JSON.stringify({
      access: 'canvas',
      harnesses: { custom: { cmd: 'my-cli', args: ['run', '{prompt}'] } },
    }));
    process.env.JDRAW_CONFIG = file;
    const cfg = config();
    assert.equal(cfg.access, 'canvas');
    assert.deepEqual(harnessArgs(cfg.harnesses.custom, { access: 'canvas' }), ['run', '{prompt}']);
  } finally {
    if (prev === undefined) delete process.env.JDRAW_CONFIG;
    else process.env.JDRAW_CONFIG = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});
