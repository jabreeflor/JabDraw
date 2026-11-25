import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { openCodeOutput } from '../../lib/opencode.mjs';

test('JSON events survive split chunks and ignore tool output', () => {
  const ids = [];
  const output = openCodeOutput((id) => ids.push(id));
  output.write('null\ntrue\n42\n"noise"\n[]\nlog noise\n{"type":"step_start","sessionID":"ses_abc"}\n{"type":"te');
  output.write('xt","part":{"text":"Hello"}}\n{"type":"tool_use","part":{"text":"hidden"}}\n');
  output.write('{"type":"text","part":{"text":"Goodbye"}}');
  assert.deepEqual(output.finish(), { text: 'Hello\nGoodbye', error: '' });
  assert.deepEqual(ids, ['ses_abc']);
});

test('connect preserves settings, supports dry-run/removal, and leaves JSONC untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'jdraw-connect-'));
  const dir = join(root, 'opencode'), file = join(dir, 'opencode.json');
  const env = { ...process.env, XDG_CONFIG_HOME: root, PATH: `${root}/bin:${process.env.PATH}` };
  const command = resolve('bin/connect.mjs');
  const run = (...args) => execFileSync(process.execPath, [command, 'opencode', ...args], { env });
  try {
    mkdirSync(dir);
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, 'bin', 'opencode'), `#!${process.execPath}\nconsole.log(process.env.TEST_OPENCODE_VERSION || '1.18.11');\n`, { mode: 0o755 });
    const original = { model: 'provider/model', mcp: { other: { type: 'remote', url: 'https://example.com/mcp' } } };
    writeFileSync(file, JSON.stringify(original));
    run('--dry-run');
    assert.deepEqual(JSON.parse(readFileSync(file)), original);
    run();
    const connected = JSON.parse(readFileSync(file));
    assert.equal(connected.mcp.jdraw.command.at(-1), 'opencode');
    assert.deepEqual(connected.mcp.other, original.mcp.other);
    assert.equal(connected.model, original.model);
    run('--remove');
    assert.deepEqual(JSON.parse(readFileSync(file)), original);
    const unsupported = spawnSync(process.execPath, [command, 'opencode'], { env: { ...env, TEST_OPENCODE_VERSION: '2.0.0' } });
    assert.equal(unsupported.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(file)), original);
    for (const mcp of [null, false, 0, '', [], 'invalid']) {
      const invalid = JSON.stringify({ model: 'keep', mcp });
      writeFileSync(file, invalid);
      assert.equal(spawnSync(process.execPath, [command, 'opencode'], { env }).status, 1);
      assert.equal(readFileSync(file, 'utf8'), invalid);
    }
    writeFileSync(file, JSON.stringify(original));
    writeFileSync(join(dir, 'opencode.jsonc'), '// keep my comments\n{}');
    const result = spawnSync(process.execPath, [command, 'opencode'], { env });
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(file)), original);
    assert.equal(readFileSync(join(dir, 'opencode.jsonc'), 'utf8'), '// keep my comments\n{}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('task agent permissions do not inherit an existing permissive jdraw agent', {
  skip: spawnSync('opencode', ['--version'], { encoding: 'utf8' }).stdout?.trim().startsWith('1.') ? false : 'requires OpenCode 1.x',
}, async () => {
  const { openCodeConfig } = await import('../../lib/opencode.mjs');
  const root = mkdtempSync(join(tmpdir(), 'jdraw-permissions-'));
  try {
    const file = join(root, 'opencode.json');
    writeFileSync(file, JSON.stringify({ agent: { jdraw: { permission: { '*': 'allow', bash: 'allow', edit: 'allow' } } } }));
    const canvasConfig = openCodeConfig(process.execPath, resolve('bin/jdraw-mcp.mjs'), 'regression', 'canvas');
    const agent = JSON.parse(execFileSync('opencode', ['debug', 'agent', 'jdraw-regression'], {
      cwd: root,
      env: { ...process.env, OPENCODE_CONFIG: file, OPENCODE_CONFIG_CONTENT: JSON.stringify(canvasConfig) },
      encoding: 'utf8', timeout: 30000,
    }));
    for (const tool of ['bash', 'edit', 'write', 'task']) assert.equal(agent.tools[tool], false, tool);
    for (const tool of ['read', 'glob', 'grep']) assert.equal(agent.tools[tool], true, tool);

    const fullConfig = openCodeConfig(process.execPath, resolve('bin/jdraw-mcp.mjs'), 'fullrun', 'full');
    const fullAgent = JSON.parse(execFileSync('opencode', ['debug', 'agent', 'jdraw-fullrun'], {
      cwd: root,
      env: { ...process.env, OPENCODE_CONFIG: file, OPENCODE_CONFIG_CONTENT: JSON.stringify(fullConfig) },
      encoding: 'utf8', timeout: 30000,
    }));
    for (const tool of ['bash', 'edit', 'write', 'read', 'glob', 'grep']) assert.equal(fullAgent.tools[tool], true, tool);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
