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
  output.write('log noise\n{"type":"step_start","sessionID":"ses_abc"}\n{"type":"te');
  output.write('xt","part":{"text":"Hello"}}\n{"type":"tool_use","part":{"text":"hidden"}}\n');
  output.write('{"type":"text","part":{"text":"Goodbye"}}');
  assert.deepEqual(output.finish(), { text: 'Hello\nGoodbye', error: '' });
  assert.deepEqual(ids, ['ses_abc']);
});

test('connect preserves settings, supports dry-run/removal, and leaves JSONC untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'jdraw-connect-'));
  const dir = join(root, 'opencode'), file = join(dir, 'opencode.json');
  const env = { ...process.env, XDG_CONFIG_HOME: root };
  const command = resolve('bin/connect.mjs');
  const run = (...args) => execFileSync(process.execPath, [command, 'opencode', ...args], { env });
  try {
    mkdirSync(dir);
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
    writeFileSync(join(dir, 'opencode.jsonc'), '// keep my comments\n{}');
    const result = spawnSync(process.execPath, [command, 'opencode'], { env });
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(file)), original);
    assert.equal(readFileSync(join(dir, 'opencode.jsonc'), 'utf8'), '// keep my comments\n{}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
