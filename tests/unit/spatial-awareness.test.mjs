import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../lib/store.mjs';
import { GUIDE, MCP_IMAGES, runTool, toolMap } from '../../lib/tools.mjs';
import { firstPrompt, resumePrompt } from '../../lib/dispatch.mjs';
import { renderBoardSnapshot } from '../../lib/snapshot.mjs';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-spatial-'));
  const store = new Store(dir);
  return Promise.resolve()
    .then(() => fn(store, dir))
    .finally(() => {
      store.flush();
      rmSync(dir, { recursive: true, force: true });
    });
}

test('canvas_read returns layout summary, ASCII map, openRegions, and PNG snapshot via MCP_IMAGES', async () => {
  await withStore(async (store) => {
    await runTool(store, 'canvas_add', {
      board: 'demo',
      elements: [
        { id: 'n1', type: 'note', x: 0, y: 0, w: 220, h: 160, text: 'Header note', step: 'Start' },
        { id: 'n2', type: 'note', x: 320, y: 0, w: 220, h: 160, text: 'Second card', step: 1 },
        { id: 'a1', type: 'arrow', from: 'n1', to: 'n2', text: 'next' },
      ],
    }, { author: 'claude' });

    const read = await runTool(store, 'canvas_read', { board: 'demo' }, { author: 'codex' });
    assert.ok(read.layout, 'canvas_read should include layout');
    assert.equal(read.layout.overlapCount, 0);
    assert.equal(read.layout.spillCount, 0);
    assert.ok(read.layout.openRegions.rightOfBoard.x > 540);
    assert.ok(read.layout.openRegions.belowBoard.y > 160);
    assert.match(read.layout.asciiMap, /n1/);
    assert.match(read.layout.asciiMap, /n2/);

    const imgs = read[MCP_IMAGES];
    assert.ok(Array.isArray(imgs) && imgs.length === 1, 'canvas_read should attach PNG image');
    assert.equal(imgs[0].mimeType, 'image/png');
    const png = Buffer.from(imgs[0].data, 'base64');
    assert.deepEqual(png.subarray(0, 8), PNG_SIG);

    // Passing image: false skips PNG generation.
    const noImg = await runTool(store, 'canvas_read', { board: 'demo', image: false }, { author: 'codex' });
    assert.equal(noImg[MCP_IMAGES], undefined);
  });
});

test('canvas_snapshot renders board, sandbox, ids, and custom regions with valid PNG output', async () => {
  await withStore(async (store) => {
    await runTool(store, 'canvas_add', {
      board: 'snap',
      elements: [
        { id: 'f1', type: 'frame', x: 0, y: 0, w: 800, h: 500, text: 'Main screen' },
        { id: 'c1', type: 'html', x: 40, y: 60, w: 400, h: 300, text: 'Live card', html: '<p>hi</p>', step: 1 },
        { id: 'c2', type: 'ellipse', x: 500, y: 120, w: 140, h: 140, text: 'Badge', color: 'teal' },
        { id: 'd1', type: 'draw', points: [[40, 420], [300, 430], [520, 410]], color: 'blue' },
      ],
    }, { author: 'claude' });

    const whole = await runTool(store, 'canvas_snapshot', { board: 'snap', width: 900, height: 600 }, { author: 'codex' });
    assert.equal(whole.width, 900);
    assert.equal(whole.height, 600);
    assert.equal(whole.snapshotUrl, '/api/snapshot?board=snap');
    assert.equal(whole[MCP_IMAGES].length, 1);
    const png = Buffer.from(whole[MCP_IMAGES][0].data, 'base64');
    assert.deepEqual(png.subarray(0, 8), PNG_SIG);
    assert.equal(png.readUInt32BE(16), 900);
    assert.equal(png.readUInt32BE(20), 600);

    const zoomed = renderBoardSnapshot(store, 'snap', {
      region: { x: 0, y: 0, w: 500, h: 400 },
      width: 640,
      height: 480,
    });
    assert.deepEqual(zoomed.png.subarray(0, 8), PNG_SIG);
    assert.equal(zoomed.width, 640);
  });
});

test('parent: sandboxId with explicit x/y grows sandbox, reflows siblings cleanly, and avoids overlaps', async () => {
  await withStore(async (store) => {
    const lead = store.createTask('voice', { agent: 'claude', prompt: 'Coordinate 3 issues', dispatch: false });
    const outer = await runTool(store, 'canvas_sandbox', { board: 'voice', title: 'Lead', w: 1200, h: 800 }, { author: 'claude', task: lead.id });
    const t1 = store.createTask('voice', { agent: 'claude', prompt: '#21 icon', parentTask: lead.id, dispatch: false });
    const t2 = store.createTask('voice', { agent: 'claude', prompt: '#22 instance', parentTask: lead.id, dispatch: false });
    const t3 = store.createTask('voice', { agent: 'claude', prompt: '#23 home', parentTask: lead.id, dispatch: false });

    const sb1 = await runTool(store, 'canvas_sandbox', { board: 'voice', title: '#21 Icon' }, { author: 'claude', task: t1.id });
    const sb2 = await runTool(store, 'canvas_sandbox', { board: 'voice', title: '#22 Instance' }, { author: 'claude', task: t2.id });
    const sb3 = await runTool(store, 'canvas_sandbox', { board: 'voice', title: '#23 Home' }, { author: 'claude', task: t3.id });

    // Place content inside #22 and #23 first.
    await runTool(store, 'canvas_add', {
      board: 'voice',
      elements: [
        { id: 'n22', type: 'note', parent: sb2.sandbox, x: 40, y: 70, w: 300, h: 180, text: '#22 plan' },
        { id: 'd22', type: 'draw', points: [[sb2.x + 60, sb2.y + 300], [sb2.x + 260, sb2.y + 300]] },
      ],
    }, { author: 'claude', task: t2.id });
    await runTool(store, 'canvas_add', {
      board: 'voice',
      elements: [{ id: 'n23', type: 'note', parent: sb3.sandbox, x: 40, y: 70, w: 300, h: 180, text: '#23 plan' }],
    }, { author: 'claude', task: t3.id });

    // Now #21 adds a huge artifact using parent: sb1 (like the real voice.json failure!).
    const addBig = await runTool(store, 'canvas_add', {
      board: 'voice',
      elements: [
        { id: 'sheet21', type: 'html', parent: sb1.sandbox, x: 600, y: 50, w: 820, h: 1080, text: 'Proof sheet', html: '<p>icons</p>' },
      ],
    }, { author: 'claude', task: t1.id });

    assert.equal(addBig.warnings, undefined, 'Reflowed sandbox add should have zero warnings');
    assert.ok(addBig.sandbox?.grew, 'Should report that sandbox grew');

    const b = store.board('voice');
    const fOuter = b.elements.get(outer.sandbox);
    const f1 = b.elements.get(sb1.sandbox);
    const f2 = b.elements.get(sb2.sandbox);
    const f3 = b.elements.get(sb3.sandbox);
    const sheet = b.elements.get('sheet21');
    const n22 = b.elements.get('n22');
    const d22 = b.elements.get('d22');
    const n23 = b.elements.get('n23');

    // #21 grew to contain sheet21.
    assert.ok(sheet.x + sheet.w <= f1.x + f1.w);
    assert.ok(sheet.y + sheet.h <= f1.y + f1.h);
    // #22 and #23 shifted cleanly below #21 along with all their children (including draw points!).
    assert.ok(f2.y >= f1.y + f1.h + 60, `#22 y=${f2.y} should be >= #21 bottom+60=${f1.y + f1.h + 60}`);
    assert.ok(f3.y >= f2.y + f2.h + 60, `#23 y=${f3.y} should be >= #22 bottom+60=${f2.y + f2.h + 60}`);
    assert.ok(n22.y >= f2.y && n22.y + n22.h <= f2.y + f2.h, 'n22 should move with #22');
    assert.ok(d22.points[0][1] >= f2.y && d22.points[0][1] <= f2.y + f2.h, 'draw stroke should move with #22');
    assert.ok(n23.y >= f3.y && n23.y + n23.h <= f3.y + f3.h, 'n23 should move with #23');
    // Outer sandbox grew to contain all three child sandboxes.
    assert.ok(f1.x + f1.w <= fOuter.x + fOuter.w);
    assert.ok(f3.y + f3.h <= fOuter.y + fOuter.h);

    const read = await runTool(store, 'canvas_read', { board: 'voice' }, { author: 'claude', task: t1.id });
    assert.equal(read.layout.overlapCount, 0);
    assert.equal(read.layout.spillCount, 0);
    assert.equal(read.layout.mySandbox.id, sb1.sandbox);
  });
});

test('side-by-side sibling sandboxes shift right cleanly when left sibling grows wider', async () => {
  await withStore(async (store) => {
    const lead = store.createTask('row', { agent: 'claude', prompt: 'Row lead', dispatch: false });
    const outer = await runTool(store, 'canvas_sandbox', { board: 'row', w: 1200, h: 500 }, { author: 'claude', task: lead.id });
    const t1 = store.createTask('row', { agent: 'codex', prompt: 'Left', parentTask: lead.id, dispatch: false });
    const t2 = store.createTask('row', { agent: 'pi', prompt: 'Right', parentTask: lead.id, dispatch: false });

    const left = await runTool(store, 'canvas_sandbox', { board: 'row', w: 400, h: 320 }, { author: 'codex', task: t1.id });
    const right = await runTool(store, 'canvas_sandbox', { board: 'row', w: 400, h: 320 }, { author: 'pi', task: t2.id });
    assert.equal(left.y, right.y);
    assert.ok(right.x > left.x + left.w);

    await runTool(store, 'canvas_add', {
      board: 'row',
      elements: [{ id: 'r-note', type: 'note', parent: right.sandbox, x: 40, y: 70, w: 200, h: 140, text: 'right child' }],
    }, { author: 'pi', task: t2.id });

    // Left sandbox adds a wide artifact -> grows wider -> right sandbox shifts right!
    await runTool(store, 'canvas_add', {
      board: 'row',
      elements: [{ id: 'l-wide', type: 'html', parent: left.sandbox, x: 40, y: 70, w: 720, h: 200, html: '<p>wide</p>' }],
    }, { author: 'codex', task: t1.id });

    const b = store.board('row');
    const fL = b.elements.get(left.sandbox);
    const fR = b.elements.get(right.sandbox);
    const fO = b.elements.get(outer.sandbox);
    const rNote = b.elements.get('r-note');

    assert.ok(fR.x >= fL.x + fL.w + 40, 'Right sibling should shift right to keep gap');
    assert.ok(rNote.x >= fR.x && rNote.x + rNote.w <= fR.x + fR.w, 'Right child should shift with its sandbox');
    assert.ok(fR.x + fR.w <= fO.x + fO.w, 'Outer sandbox should widen to enclose shifted right sibling');
  });
});

test('parent without x/y auto-places without overlapping, and partial overlap into another sandbox is refused', async () => {
  await withStore(async (store) => {
    await runTool(store, 'canvas_add', {
      board: 'auto',
      elements: [{ id: 'fr', type: 'frame', x: 0, y: 0, w: 900, h: 600, text: 'Board Frame' }],
    }, { author: 'claude' });

    const { added } = await runTool(store, 'canvas_add', {
      board: 'auto',
      elements: [
        { id: 'a', type: 'note', parent: 'fr', text: 'First' },
        { id: 'b', type: 'note', parent: 'fr', text: 'Second' },
        { id: 'c', type: 'note', parent: 'fr', text: 'Third' },
      ],
    }, { author: 'claude' });
    assert.notEqual(added[0].x, added[1].x);
    const read = await runTool(store, 'canvas_read', { board: 'auto', image: false }, { author: 'claude' });
    assert.equal(read.layout.overlapCount, 0);

    // Partial overlap into another session's sandbox is refused.
    const t1 = store.createTask('auto', { agent: 'claude', prompt: 'Owner', dispatch: false });
    const t2 = store.createTask('auto', { agent: 'codex', prompt: 'Intruder', dispatch: false });
    const sb = await runTool(store, 'canvas_sandbox', { board: 'auto', w: 500, h: 400 }, { author: 'claude', task: t1.id });
    await assert.rejects(
      () => runTool(store, 'canvas_add', {
        board: 'auto',
        elements: [{ type: 'note', x: sb.x - 100, y: sb.y + 40, w: 200, h: 150, text: 'Partial intrusion' }],
      }, { author: 'codex', task: t2.id }),
      /belongs to claude #1/,
    );
  });
});

test('canvas_add and canvas_update report overlap warnings with zoomed PNG snapshot and clear after fix', async () => {
  await withStore(async (store) => {
    await runTool(store, 'canvas_add', {
      board: 'collide',
      elements: [{ id: 'base', type: 'html', x: 100, y: 100, w: 400, h: 300, html: '<p>existing</p>' }],
    }, { author: 'agy' });

    const bad = await runTool(store, 'canvas_add', {
      board: 'collide',
      elements: [{ id: 'drop', type: 'note', x: 200, y: 150, w: 220, h: 180, text: 'Dropped right on top!' }],
    }, { author: 'claude' });

    assert.ok(Array.isArray(bad.warnings) && bad.warnings.length > 0, 'Should warn about overlap');
    assert.equal(bad.overlaps.length, 1);
    assert.equal(bad.overlaps[0].a, 'base');
    assert.equal(bad.overlaps[0].b, 'drop');
    assert.ok(bad.suggestedOpenRegions.rightOfBoard.x > 500);
    assert.ok(bad[MCP_IMAGES]?.length === 1, 'Should attach zoomed collision PNG');

    // Moving to suggested open space clears warnings.
    const fixed = await runTool(store, 'canvas_update', {
      board: 'collide',
      updates: [{ id: 'drop', x: bad.suggestedOpenRegions.rightOfBoard.x, y: bad.suggestedOpenRegions.rightOfBoard.y }],
    }, { author: 'claude' });
    assert.equal(fixed.warnings, undefined);
    assert.equal(fixed[MCP_IMAGES], undefined);
  });
});

test('GUIDE, tool schemas, and dispatch prompts document visual snapshots and spatial awareness', async () => {
  assert.ok(toolMap.has('canvas_snapshot'));
  assert.match(GUIDE, /canvas_snapshot/);
  assert.match(GUIDE, /openRegions/);
  assert.match(GUIDE, /PNG snapshot/i);

  await withStore(async (store, dir) => {
    const t = store.createTask('main', { agent: 'claude', prompt: 'Design the flow', dispatch: false });
    const p1 = firstPrompt(store, 'main', t, 4747, dir, 'full');
    const p2 = resumePrompt(store, 'main', t, [{ from: 'you', text: 'Looks good, add step 2' }]);
    assert.match(p1, /canvas_snapshot/);
    assert.match(p1, /openRegions/);
    assert.match(p2, /canvas_snapshot/);
  });
});
