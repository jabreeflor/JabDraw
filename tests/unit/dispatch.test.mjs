import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HARNESSES, harnessArgs, config, normalizeAccess } from '../../lib/dispatch.mjs';
import { openCodeConfig } from '../../lib/opencode.mjs';
import { cleanTitle, resolveTitleModel, titleArgsFor, detectCodexSmallModel, detectPiSmallModel, detectOpenCodeSmallModel } from '../../lib/naming.mjs';
import { loadSettings, saveSettings, agentAccessFor, agentAccessMap } from '../../lib/settings.mjs';
import { Store } from '../../lib/store.mjs';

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

test('all default harnesses configure ephemeral small-model session naming', () => {
  for (const agent of ['claude', 'codex', 'pi', 'opencode', 'agy']) {
    const h = DEFAULT_HARNESSES[agent];
    assert.ok(Array.isArray(h.titleArgs) && h.titleArgs.length > 0, `${agent} should define titleArgs`);
    const model = resolveTitleModel(agent, h);
    assert.ok(model, `${agent} should resolve a default small titleModel`);
    const filled = titleArgsFor(agent, h, { prompt: 'Name this', titleModel: model, lastFile: '/tmp/t.txt' });
    assert.ok(filled.includes('Name this'));
    assert.ok(filled.includes(model));
  }
  assert.equal(resolveTitleModel('claude', DEFAULT_HARNESSES.claude), 'haiku');
  assert.ok(DEFAULT_HARNESSES.claude.titleArgs.includes('--no-session-persistence'));
  assert.ok(DEFAULT_HARNESSES.codex.titleArgs.includes('--ephemeral'));
  assert.ok(DEFAULT_HARNESSES.pi.titleArgs.includes('--no-session'));
  assert.ok(DEFAULT_HARNESSES.pi.titleArgs.includes('--no-tools'));
  assert.ok(DEFAULT_HARNESSES.opencode.titleArgs.includes('--pure'));
  assert.equal(resolveTitleModel('agy', DEFAULT_HARNESSES.agy), 'gemini-3.8-flash-low');
  assert.ok(DEFAULT_HARNESSES.agy.titleArgs.includes('--effort'));
});

test('small-model detection reads local harness configs and respects overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-models-'));
  try {
    writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6-astra' }, { slug: 'gpt-6-luna' }] }));
    assert.equal(detectCodexSmallModel(dir), 'gpt-6-luna');

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ defaultProvider: 'google' }));
    assert.equal(detectPiSmallModel(dir), 'gemini-flash-lite-latest');

    const ocFile = join(dir, 'opencode.json');
    writeFileSync(ocFile, JSON.stringify({ model: 'anthropic/claude-sonnet', small_model: 'anthropic/claude-haiku' }));
    assert.equal(detectOpenCodeSmallModel(ocFile), 'anthropic/claude-haiku');

    assert.equal(resolveTitleModel('claude', { titleModel: 'custom-small' }), 'custom-small');
    assert.equal(resolveTitleModel('claude', { titleModel: false }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanTitle strips quotes, prefixes, markdown and trailing punctuation', () => {
  assert.equal(cleanTitle('"Dock Layout Prototype."'), 'Dock Layout Prototype');
  assert.equal(cleanTitle('Title: **Sidebar Filter Fix**!\nExtra line'), 'Sidebar Filter Fix');
  assert.equal(cleanTitle('   '), '');
});

test('Store supports leaving comments and routing them to agents', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-store-'));
  try {
    const store = new Store(dir);
    const events = [];
    store.subscribe((_board, ev) => events.push(ev));

    const comment = store.createTask('main', {
      prompt: 'Turn these notes into a clean flow diagram',
      mode: 'comment',
      anchor: { x: 120.44, y: 240.6 },
    });
    assert.equal(comment.status, 'comment');
    assert.equal(comment.dispatch, false);
    assert.equal(comment.agent, null);
    assert.deepEqual(comment.anchor, { x: 120.4, y: 240.6 });

    const routed = store.routeTask('main', comment.id, { agent: 'claude', access: 'canvas' });
    assert.equal(routed.status, 'queued');
    assert.equal(routed.dispatch, true);
    assert.equal(routed.agent, 'claude');
    assert.equal(routed.n, 1);
    assert.equal(routed.access, 'canvas');
    assert.ok(events.some((e) => e.type === 'task' && e.routed && e.task.id === comment.id));

    // Re-routing to a different agent assigns its own sequence number and clears sessionId.
    store.updateTask('main', comment.id, { sessionId: 'old-sid', runs: 1, status: 'done' });
    const rerouted = store.routeTask('main', comment.id, { agent: 'codex' });
    assert.equal(rerouted.agent, 'codex');
    assert.equal(rerouted.n, 1);
    assert.equal(rerouted.sessionId, undefined);
    assert.equal(rerouted.runs, 0);
    store.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings persist per-agent access permissions cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-settings-'));
  const file = join(dir, 'settings.json');
  try {
    assert.deepEqual(loadSettings(file), { agentAccess: {} });
    assert.equal(agentAccessFor('claude', 'full', file), 'full');

    saveSettings({ agentAccess: { claude: 'canvas', codex: 'full' } }, file);
    assert.equal(agentAccessFor('claude', 'full', file), 'canvas');
    assert.equal(agentAccessFor('codex', 'canvas', file), 'full');
    assert.deepEqual(agentAccessMap(['claude', 'codex', 'agy'], 'full', file), {
      claude: 'canvas',
      codex: 'full',
      agy: 'full',
    });

    assert.throws(() => saveSettings({ agentAccess: { claude: 'invalid' } }, file), /Invalid access mode/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
