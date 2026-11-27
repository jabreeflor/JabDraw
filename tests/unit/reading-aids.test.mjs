import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../lib/store.mjs';
import { GUIDE, runTool, toolMap } from '../../lib/tools.mjs';
import { firstPrompt } from '../../lib/dispatch.mjs';
import { exportBoard, importBoardFile } from '../../lib/board-transfer.mjs';

test('Store normalizes arrow style fields and element step badges on add and update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-reading-'));
  try {
    const store = new Store(dir);
    store.apply('main', [
      { op: 'add', element: { id: 'n1', type: 'note', x: 0, y: 0, text: 'Entry', step: 'Start' } },
      { op: 'add', element: { id: 'n2', type: 'note', x: 360, y: 0, text: 'Next', step: '2' } },
      { op: 'add', element: { id: 'a1', type: 'arrow', from: 'n1', to: 'n2', text: 'continues', curve: 45, dashed: true, strokeWidth: 3, startHead: true, step: 99 } },
    ], { author: 'claude' });

    const b = store.board('main');
    assert.equal(b.elements.get('n1').step, 'Start');
    assert.equal(b.elements.get('n2').step, 2);
    const arrow = b.elements.get('a1');
    assert.equal(arrow.curve, 45);
    assert.equal(arrow.dashed, true);
    assert.equal(arrow.strokeWidth, 3);
    assert.equal(arrow.startHead, true);
    assert.equal(arrow.step, undefined);

    // Updating and clearing via null removes fields cleanly.
    store.apply('main', [
      { op: 'update', id: 'n1', patch: { step: null } },
      { op: 'update', id: 'a1', patch: { curve: 9999, dashed: false, endHead: false } },
    ], { author: 'claude' });
    assert.equal(b.elements.get('n1').step, undefined);
    assert.equal(b.elements.get('a1').curve, 600);
    assert.equal(b.elements.get('a1').dashed, undefined);
    assert.equal(b.elements.get('a1').endHead, false);
    store.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canvas_tour persists walkthroughs, emits SSE events, reads back, and survives export/import', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-tour-'));
  try {
    const store = new Store(dir);
    const events = [];
    store.subscribe((_board, ev) => events.push(ev));

    await runTool(store, 'canvas_add', {
      board: 'demo',
      elements: [
        { id: 's1', type: 'note', x: 0, y: 0, text: 'Step one', step: 1 },
        { id: 's2', type: 'note', x: 340, y: 0, text: 'Step two', step: 2 },
      ],
    }, { author: 'claude' });

    const res = await runTool(store, 'canvas_tour', {
      board: 'demo',
      title: 'Architecture Walkthrough',
      start: true,
      steps: [
        { id: 's1', title: 'Start here', caption: 'This explains the entry point.' },
        { ids: ['s2', 'missing-id'], title: 'Then read this', caption: 'Follow-up details.' },
      ],
    }, { author: 'claude' });

    assert.equal(res.ok, true);
    assert.equal(res.tour.title, 'Architecture Walkthrough');
    assert.equal(res.tour.author, 'claude');
    assert.deepEqual(res.tour.steps.map((s) => s.ids), [['s1'], ['s2']]);
    assert.ok(events.some((e) => e.type === 'tour' && e.start === true && e.tour.steps.length === 2));

    const read = await runTool(store, 'canvas_read', { board: 'demo' }, { author: 'codex' });
    assert.equal(read.tour.title, 'Architecture Walkthrough');
    assert.equal(read.tour.steps.length, 2);

    // Persists across Store reload.
    store.flush();
    const reloaded = new Store(dir);
    assert.equal(reloaded.board('demo').tour.title, 'Architecture Walkthrough');

    // Preserved across duplicate and export/import.
    const dup = reloaded.duplicateBoard('demo', 'demo-copy');
    assert.equal(dup.tour.title, 'Architecture Walkthrough');

    const { body } = exportBoard(reloaded.board('demo'));
    const imported = importBoardFile(JSON.parse(body));
    assert.equal(imported.tour.title, 'Architecture Walkthrough');
    const impBoard = reloaded.importBoard(imported.name, imported.elements, imported.tour);
    assert.equal(impBoard.tour.steps.length, 2);

    // Clearing removes the tour.
    const cleared = await runTool(reloaded, 'canvas_tour', { board: 'demo', clear: true }, { author: 'claude' });
    assert.equal(cleared.tour, null);
    assert.equal(reloaded.board('demo').tour, null);
    reloaded.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('agent GUIDE, elementSchema, and dispatch prompt include reading-aid guidance', () => {
  assert.match(GUIDE, /Making boards easy to read/i);
  assert.match(GUIDE, /canvas_tour/);
  assert.match(GUIDE, /step/i);
  assert.match(GUIDE, /curve/);

  const addProps = toolMap.get('canvas_add').inputSchema.properties.elements.items.properties;
  for (const key of ['step', 'curve', 'dashed', 'strokeWidth', 'startHead', 'endHead']) {
    assert.ok(addProps[key], `elementSchema should expose "${key}"`);
  }
  assert.ok(toolMap.has('canvas_tour'), 'canvas_tour tool should be registered');

  const dir = mkdtempSync(join(tmpdir(), 'jdraw-prompt-'));
  const store = new Store(dir);
  try {
    const task = store.createTask('main', { agent: 'claude', prompt: 'Map out the auth flow' });
    const prompt = firstPrompt(store, 'main', task, 4747, dir, 'full');
    assert.match(prompt, /labeled arrows/i);
    assert.match(prompt, /step/i);
    assert.match(prompt, /canvas_tour/);
  } finally {
    store.flush();
    rmSync(dir, { recursive: true, force: true });
  }
});
