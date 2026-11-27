import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HARNESSES, harnessArgs, config, normalizeAccess } from '../../lib/dispatch.mjs';
import { openCodeConfig } from '../../lib/opencode.mjs';
import { cleanTitle, resolveTitleModel, titleArgsFor, detectCodexSmallModel, detectPiSmallModel, detectOpenCodeSmallModel } from '../../lib/naming.mjs';
import { loadSettings, saveSettings, agentAccessFor, agentAccessMap, agentModelFor, agentModelMap } from '../../lib/settings.mjs';
import { detectClaudeModels, detectCodexModels, detectPiModels, detectOpenCodeModels, parseAgyModelsOutput, modelsForHarness, isFastModel, defaultModelForHarness } from '../../lib/models.mjs';
import { Store, taskAgents, deriveTaskStatus } from '../../lib/store.mjs';
import { runTool } from '../../lib/tools.mjs';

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

test('cleanTitle strips emojis, quotes, prefixes, markdown and trailing punctuation', () => {
  assert.equal(cleanTitle('"Dock Layout Prototype."'), 'Dock Layout Prototype');
  assert.equal(cleanTitle('Title: **Sidebar Filter Fix**!\nExtra line'), 'Sidebar Filter Fix');
  assert.equal(cleanTitle('⚡ Build a short video trailer for this app ✨'), 'Build a short video trailer for this app');
  assert.equal(cleanTitle('   '), '');
});

test('default models never pick fast or title-naming models and primary agents come first', () => {
  assert.equal(Object.keys(DEFAULT_HARNESSES)[0], 'claude');
  assert.equal(isFastModel('haiku'), true);
  assert.equal(isFastModel('gpt-6-luna'), true);
  assert.equal(isFastModel('gemini-3.8-flash-low'), true);
  assert.equal(isFastModel('ollama/gemma4:e4b'), true);
  assert.equal(isFastModel('opencode/hy4-flash-free'), true);
  assert.equal(isFastModel('opus'), false);
  assert.equal(isFastModel('gpt-6.2-sol'), false);
  assert.equal(isFastModel('gemini-4-neon-high'), false);
  assert.equal(isFastModel('gpt-oss-120b-medium'), false);

  assert.equal(defaultModelForHarness('claude', { models: ['haiku', 'opus', 'sonnet'] }, 'haiku'), 'opus');
  assert.equal(defaultModelForHarness('codex', { models: ['gpt-6-luna', 'gpt-6.2-sol'] }, 'gpt-6-luna'), 'gpt-6.2-sol');
  assert.equal(defaultModelForHarness('agy', { models: ['gemini-3.8-flash-low', 'gemini-4-neon-high'] }, 'gemini-3.8-flash-low'), 'gemini-4-neon-high');
  assert.equal(defaultModelForHarness('opencode', { models: ['ollama/gemma4:e4b', 'opencode/big-pickle'] }, 'ollama/gemma4:e4b'), 'opencode/big-pickle');

  for (const agent of ['claude', 'codex', 'agy', 'pi', 'opencode']) {
    const h = DEFAULT_HARNESSES[agent];
    const titleModel = resolveTitleModel(agent, h);
    const def = defaultModelForHarness(agent, h, titleModel);
    assert.ok(!isFastModel(def), `${agent} default model "${def}" must not be a fast model`);
    assert.notEqual(def, titleModel, `${agent} default model must differ from titleModel`);
  }
});

test('app UI files contain zero emoji characters', () => {
  const emojiRe = /\p{Extended_Pictographic}/u;
  for (const file of ['public/index.html', 'public/app.js', 'public/style.css', 'desktop/index.html']) {
    const text = readFileSync(file, 'utf8');
    assert.equal(emojiRe.test(text), false, `${file} should not contain emoji characters`);
  }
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

test('settings persist per-agent access permissions and default models cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-settings-'));
  const file = join(dir, 'settings.json');
  try {
    assert.deepEqual(loadSettings(file), { agentAccess: {}, agentModels: {} });
    assert.equal(agentAccessFor('claude', 'full', file), 'full');
    assert.equal(agentModelFor('claude', '', file), '');

    saveSettings({ agentAccess: { claude: 'canvas', codex: 'full' }, agentModels: { claude: 'sonnet', codex: 'gpt-6.2-sol' } }, file);
    assert.equal(agentAccessFor('claude', 'full', file), 'canvas');
    assert.equal(agentAccessFor('codex', 'canvas', file), 'full');
    assert.equal(agentModelFor('claude', '', file), 'sonnet');
    assert.equal(agentModelFor('codex', '', file), 'gpt-6.2-sol');
    assert.equal(agentModelFor('agy', 'gemini-4-neon-high', file), 'gemini-4-neon-high');
    assert.deepEqual(agentAccessMap(['claude', 'codex', 'agy'], 'full', file), {
      claude: 'canvas',
      codex: 'full',
      agy: 'full',
    });
    assert.deepEqual(agentModelMap(['claude', 'codex', 'agy'], { agy: 'gemini-4-neon-high' }, file), {
      claude: 'sonnet',
      codex: 'gpt-6.2-sol',
      agy: 'gemini-4-neon-high',
    });

    // Clearing a default model back to empty resets it to harness default without touching permissions.
    saveSettings({ agentModels: { claude: '' } }, file);
    assert.equal(agentModelFor('claude', '', file), '');
    assert.equal(agentAccessFor('claude', 'full', file), 'canvas');

    assert.throws(() => saveSettings({ agentAccess: { claude: 'invalid' } }, file), /Invalid access mode/);
    assert.throws(() => saveSettings({ agentModels: { claude: 'bad\nmodel' } }, file), /Invalid model/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('harnessArgs omits model flag when unset and injects selected model across all harnesses', () => {
  for (const [agent, flag] of [['claude', '--model'], ['codex', '-m'], ['pi', '--model'], ['opencode', '-m'], ['agy', '--model']]) {
    const h = DEFAULT_HARNESSES[agent];
    const noModel = harnessArgs(h, { access: 'full' });
    assert.ok(!noModel.includes(flag), `${agent} should omit ${flag} when no model is chosen`);
    assert.ok(!noModel.includes('{model}'), `${agent} should not leave {model} placeholder`);

    const withModel = harnessArgs(h, { access: 'full', model: 'my-model' });
    const idx = withModel.indexOf(flag);
    assert.ok(idx >= 0 && withModel[idx + 1] === 'my-model', `${agent} should pass ${flag} my-model`);

    const resumed = harnessArgs(h, { access: 'canvas', resuming: true, model: 'my-model' });
    const rIdx = resumed.indexOf(flag);
    assert.ok(rIdx >= 0 && resumed[rIdx + 1] === 'my-model', `${agent} resume should pass ${flag} my-model`);
  }

  // Custom harness with modelFlag fallback.
  const custom = { cmd: 'my-cli', args: ['run', '{prompt}'], modelFlag: '--model' };
  assert.deepEqual(harnessArgs(custom, { model: 'fast-1' }), ['run', '--model', 'fast-1', '{prompt}']);
  assert.deepEqual(harnessArgs(custom, { model: '' }), ['run', '{prompt}']);
});

test('model discovery reads local harness caches and respects config overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-model-list-'));
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ model: 'opus', defaultProvider: 'opencode-go', defaultModel: 'kimi-k3' }));
    const claude = detectClaudeModels(dir);
    assert.ok(claude.some((m) => m.id === 'opus') && claude.some((m) => m.id === 'sonnet'));

    writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({
      models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' },
        { slug: 'codex-auto-review', display_name: 'Review', visibility: 'list' },
        { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hide' },
      ],
    }));
    const codex = detectCodexModels(dir);
    assert.deepEqual(codex, [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }]);

    writeFileSync(join(dir, 'models-store.json'), JSON.stringify({
      'opencode-go': { models: [{ id: 'kimi-k3', name: 'Kimi K3' }, { id: 'glm-5.3', name: 'GLM 5.3' }] },
      google: { models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
    }));
    const pi = detectPiModels(dir);
    assert.equal(pi[0].id, 'opencode-go/kimi-k3');
    assert.ok(pi.some((m) => m.id === 'google/gemini-4-neon'));

    const ocFile = join(dir, 'opencode.json');
    writeFileSync(ocFile, JSON.stringify({ model: 'ollama/gemma4:e4b', provider: { ollama: { models: { 'gemma4:e4b': { name: 'gemma4:e4b' } } } } }));
    const oc = detectOpenCodeModels(ocFile);
    assert.equal(oc[0].id, 'ollama/gemma4:e4b');

    const agy = parseAgyModelsOutput('Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n');
    assert.deepEqual(agy, [
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
    ]);

    const overridden = modelsForHarness('claude', { models: ['custom-a', { id: 'custom-b', label: 'Custom B' }], defaultModel: 'custom-c' });
    assert.deepEqual(overridden, [
      { id: 'custom-c', label: 'custom-c' },
      { id: 'custom-a', label: 'custom-a' },
      { id: 'custom-b', label: 'Custom B' },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Store records explicit per-session and routed model overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-store-model-'));
  try {
    const store = new Store(dir);
    const t = store.createTask('main', { agent: 'claude', prompt: 'Hello', model: 'sonnet' });
    assert.equal(t.model, 'sonnet');
    const explicitDefault = store.createTask('main', { agent: 'claude', prompt: 'Default run', model: '' });
    assert.equal(explicitDefault.model, '');

    const c = store.createTask('main', { prompt: 'Route me', mode: 'comment' });
    const r = store.routeTask('main', c.id, { agent: 'codex', model: 'gpt-6.2-sol' });
    assert.equal(r.model, 'gpt-6.2-sol');
    const r2 = store.routeTask('main', c.id, { agent: 'agy' });
    assert.equal(r2.model, undefined);
    store.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Store supports multi-agent collaborative threads, per-agent delivery, and inviting agents mid-thread', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-multi-agent-'));
  try {
    const store = new Store(dir);
    // 1. Create a shared multi-agent comment with per-agent models.
    const c = store.createTask('main', {
      agents: ['claude', 'codex', 'agy'],
      prompt: '@claude @codex @agy design the sandbox together',
      mode: 'comment',
      models: { claude: 'opus', codex: 'gpt-6.2-sol' },
    });
    assert.equal(c.status, 'comment');
    assert.deepEqual(taskAgents(c), ['claude', 'codex', 'agy']);
    assert.equal(c.participants.claude.model, 'opus');
    assert.equal(c.participants.codex.model, 'gpt-6.2-sol');
    assert.equal(c.participants.agy.status, 'comment');

    // 2. Route the comment to all three agents together.
    const routed = store.routeTask('main', c.id, {
      agents: ['claude', 'codex', 'agy'],
      models: { claude: 'sonnet', codex: 'gpt-6-astra', agy: 'gemini-4-neon-high' },
    });
    assert.equal(routed.status, 'queued');
    assert.equal(routed.participants.claude.status, 'queued');
    assert.equal(routed.participants.codex.status, 'queued');
    assert.equal(routed.participants.agy.status, 'queued');
    assert.equal(routed.participants.agy.model, 'gemini-4-neon-high');

    // 3. Aggregate status derives cleanly from participants (waiting > running > queued > done).
    store.updateParticipant('main', c.id, 'claude', { status: 'running', sessionId: 'sid-c', runs: 1 });
    store.updateParticipant('main', c.id, 'codex', { status: 'running', sessionId: 'sid-x', runs: 1 });
    store.updateParticipant('main', c.id, 'agy', { status: 'done', sessionId: 'sid-a', runs: 1 });
    assert.equal(store.board('main').tasks.get(c.id).status, 'running');
    store.updateParticipant('main', c.id, 'codex', { status: 'waiting' });
    assert.equal(store.board('main').tasks.get(c.id).status, 'waiting');
    store.updateParticipant('main', c.id, 'codex', { status: 'done' });
    store.updateParticipant('main', c.id, 'claude', { status: 'done' });
    assert.equal(deriveTaskStatus(store.board('main').tasks.get(c.id)), 'done');

    // 4. Per-agent message delivery: claude posts a message -> codex & agy each see it independently as peerMessages.
    store.markDelivered('main', c.id, 'claude');
    store.markDelivered('main', c.id, 'codex');
    store.markDelivered('main', c.id, 'agy');
    store.addMessage('main', c.id, { from: 'claude', text: 'I built the frame layout' });
    const codexRead = await runTool(store, 'canvas_read', { board: 'main' }, { author: 'codex', task: c.id });
    assert.deepEqual(codexRead.peerMessages, [{ from: 'claude', text: 'I built the frame layout' }]);
    assert.equal(codexRead.humanMessages, undefined);
    // Reading again for codex returns no duplicate peerMessages, while agy still receives it!
    const codexRead2 = await runTool(store, 'canvas_read', { board: 'main' }, { author: 'codex', task: c.id });
    assert.equal(codexRead2.peerMessages, undefined);
    const agyRead = await runTool(store, 'canvas_read', { board: 'main' }, { author: 'agy', task: c.id });
    assert.deepEqual(agyRead.peerMessages, [{ from: 'claude', text: 'I built the frame layout' }]);

    // 5. Inviting a 4th agent (pi) mid-thread preserves existing participants' sessionIds and runs.
    const added = store.routeTask('main', c.id, { agents: ['pi'], add: true });
    assert.deepEqual(taskAgents(added), ['claude', 'codex', 'agy', 'pi']);
    assert.equal(added.participants.claude.sessionId, 'sid-c');
    assert.equal(added.participants.claude.runs, 1);
    assert.equal(added.participants.claude.status, 'done');
    assert.equal(added.participants.pi.status, 'queued');
    assert.equal(added.status, 'queued');

    // 6. canvas_tag supports starting a multi-agent collaborative thread directly.
    const tagRes = await runTool(store, 'canvas_tag', { board: 'main', agents: ['claude', 'codex'], prompt: 'Pair on pricing' }, { author: 'agy' });
    assert.deepEqual(tagRes.agents, ['claude', 'codex']);
    assert.equal(tagRes.name, 'claude + codex');
    store.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
