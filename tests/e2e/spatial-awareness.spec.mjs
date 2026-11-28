// Spatial awareness & visual canvas snapshots: models receive rendered PNG snapshots,
// structured layout/overlap/spill diagnostics over MCP, and sandboxes grow + reflow
// siblings cleanly instead of colliding.
import { test, expect } from '@playwright/test';
import { newBoard, open, elements } from './helpers.mjs';

async function mcpCall(request, toolName, args, { agent = 'claude', task = '' } = {}) {
  const qs = new URLSearchParams({ agent, ...(task ? { task } : {}) });
  const r = await request.post(`/mcp?${qs}`, {
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  const body = await r.json();
  expect(body.result?.isError, JSON.stringify(body)).toBeFalsy();
  const content = body.result.content;
  const textPart = content.find((c) => c.type === 'text');
  const imagePart = content.find((c) => c.type === 'image');
  return { data: JSON.parse(textPart.text), image: imagePart || null, content };
}

async function session(request, board, agent, prompt) {
  const r = await request.post(`/api/tasks?board=${board}`, { data: { agent, prompt, dispatch: false } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()).id;
}

test('MCP canvas_read and canvas_snapshot return valid PNG images and layout diagnostics, and /api/snapshot serves PNG', async ({ request }, info) => {
  const board = newBoard(info);
  await mcpCall(request, 'canvas_add', {
    board,
    elements: [
      { id: 'card-a', type: 'html', x: 0, y: 0, w: 420, h: 280, text: 'Screen A', html: '<h1>A</h1>', step: 1 },
      { id: 'card-b', type: 'note', x: 160, y: 120, w: 220, h: 180, text: 'Overlapping note', step: 2 },
    ],
  });

  // 1. canvas_read over MCP includes layout diagnostics + PNG image block.
  const read = await mcpCall(request, 'canvas_read', { board });
  expect(read.data.layout.overlapCount).toBe(1);
  expect(read.data.layout.openRegions.rightOfBoard.x).toBeGreaterThan(420);
  expect(read.data.layout.asciiMap).toContain('card-a');
  expect(read.image).toBeTruthy();
  expect(read.image.mimeType).toBe('image/png');
  const readPng = Buffer.from(read.image.data, 'base64');
  expect(readPng.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  // 2. canvas_snapshot over MCP returns zoomed PNG + snapshotUrl.
  const snap = await mcpCall(request, 'canvas_snapshot', { board, ids: ['card-a', 'card-b'], width: 800, height: 500 });
  expect(snap.data.width).toBe(800);
  expect(snap.data.height).toBe(500);
  expect(snap.image?.mimeType).toBe('image/png');

  // 3. HTTP GET /api/snapshot serves the PNG directly.
  const httpSnap = await request.get(snap.data.snapshotUrl);
  expect(httpSnap.status()).toBe(200);
  expect(httpSnap.headers()['content-type']).toBe('image/png');
  const bodyBuf = await httpSnap.body();
  expect(bodyBuf.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
});

test('overlapping canvas_add warns with zoomed PNG over MCP, and agent self-corrects via suggestedOpenRegions', async ({ request }, info) => {
  const board = newBoard(info);
  await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'existing-ui', type: 'html', x: 100, y: 100, w: 440, h: 360, text: 'Existing UI', html: '<p>UI</p>' }],
  }, { agent: 'agy' });

  const collision = await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'new-card', type: 'note', x: 220, y: 180, w: 240, h: 180, text: 'Dropped blindly' }],
  }, { agent: 'claude' });
  expect(collision.data.warnings?.length).toBeGreaterThan(0);
  expect(collision.data.overlaps[0]).toMatchObject({ a: 'existing-ui', b: 'new-card' });
  expect(collision.image?.mimeType).toBe('image/png');

  const spot = collision.data.suggestedOpenRegions.rightOfBoard;
  const fixed = await mcpCall(request, 'canvas_update', {
    board,
    updates: [{ id: 'new-card', x: spot.x, y: spot.y }],
  }, { agent: 'claude' });
  expect(fixed.data.warnings).toBeUndefined();
  expect(fixed.image).toBeNull();
});

test('parallel nested sandboxes grow and reflow siblings live in the browser with zero overlaps', async ({ page, request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', '4 open issues');
  const outer = await mcpCall(request, 'canvas_sandbox', { board, title: 'Repo issues', w: 1200, h: 800 }, { agent: 'claude', task: lead });
  const sub1 = await mcpCall(request, 'canvas_tag', { board, agent: 'claude', prompt: 'ECHO_MODEL #21 icon' }, { agent: 'claude', task: lead });
  const sub2 = await mcpCall(request, 'canvas_tag', { board, agent: 'claude', prompt: 'ECHO_MODEL #22 instance' }, { agent: 'claude', task: lead });
  const sub3 = await mcpCall(request, 'canvas_tag', { board, agent: 'claude', prompt: 'ECHO_MODEL #23 home' }, { agent: 'claude', task: lead });

  const sb1 = await mcpCall(request, 'canvas_sandbox', { board, title: '#21 Icon' }, { agent: 'claude', task: sub1.data.session });
  const sb2 = await mcpCall(request, 'canvas_sandbox', { board, title: '#22 Instance' }, { agent: 'claude', task: sub2.data.session });
  const sb3 = await mcpCall(request, 'canvas_sandbox', { board, title: '#23 Home' }, { agent: 'claude', task: sub3.data.session });

  await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'p22', type: 'note', parent: sb2.data.sandbox, x: 40, y: 70, w: 280, h: 160, text: '#22 flowchart' }],
  }, { agent: 'claude', task: sub2.data.session });
  await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'p23', type: 'note', parent: sb3.data.sandbox, x: 40, y: 70, w: 280, h: 160, text: '#23 sidebar' }],
  }, { agent: 'claude', task: sub3.data.session });

  await open(page, board);
  // Step into outer sandbox so all nested sandboxes are visible live.
  await page.locator(`.sbcover[data-sb-id="${outer.data.sandbox}"] .sbcard`).click();
  await expect(page.locator('#sbbar')).toContainText('Repo issues');

  // #21 drops a large proof sheet inside its sandbox using parent: sb1.
  const added = await mcpCall(request, 'canvas_add', {
    board,
    elements: [
      { id: 'sheet21', type: 'html', parent: sb1.data.sandbox, x: 40, y: 70, w: 960, h: 720, text: '#21 proof sheet', html: '<div style="padding:20px;font-family:sans-serif">Proof Sheet</div>' },
    ],
  }, { agent: 'claude', task: sub1.data.session });
  expect(added.data.warnings).toBeUndefined();
  expect(added.data.sandbox?.grew).toBe(true);

  const frames = await elements(request, board, 'frame');
  const fOuter = frames.find((f) => f.id === outer.data.sandbox);
  const f1 = frames.find((f) => f.id === sb1.data.sandbox);
  const f2 = frames.find((f) => f.id === sb2.data.sandbox);
  const f3 = frames.find((f) => f.id === sb3.data.sandbox);

  expect(f1.h).toBeGreaterThanOrEqual(830);
  expect(f2.y).toBeGreaterThanOrEqual(f1.y + f1.h + 60);
  expect(f3.y).toBeGreaterThanOrEqual(f2.y + f2.h + 60);
  expect(f3.y + f3.h).toBeLessThanOrEqual(fOuter.y + fOuter.h);

  const read = await mcpCall(request, 'canvas_read', { board }, { agent: 'claude', task: lead });
  expect(read.data.layout.overlapCount).toBe(0);
  expect(read.data.layout.spillCount).toBe(0);

  // Verify the live browser DOM reflects the reflowed non-overlapping sandbox cards.
  const box1 = await page.locator(`.sbcover[data-sb-id="${sb1.data.sandbox}"]`).boundingBox();
  const box2 = await page.locator(`.sbcover[data-sb-id="${sb2.data.sandbox}"]`).boundingBox();
  const box3 = await page.locator(`.sbcover[data-sb-id="${sb3.data.sandbox}"]`).boundingBox();
  expect(box1.y + box1.height).toBeLessThan(box2.y);
  expect(box2.y + box2.height).toBeLessThan(box3.y);
});

// --- keeping a session's work inside its sandbox ------------------------------------------
// Real failure (board "voice"): helpers that had claimed sandboxes still placed screenshots,
// headers and PR notes by absolute coordinates read off the board (right of everything, just
// under their sandbox), so their work landed loose outside it.

const within = (outer, r) => r.x >= outer.x && r.y >= outer.y && r.x + r.w <= outer.x + outer.w && r.y + r.h <= outer.y + outer.h;
const frameOf = async (request, board, id) => (await elements(request, board, 'frame')).find((f) => f.id === id);

test('a sandboxed agent placing work by absolute coordinates far outside its sandbox has it moved inside, layout intact', async ({ page, request }, info) => {
  const board = newBoard(info);
  const t = await session(request, board, 'claude', 'Standardize the palette');
  const sb = (await mcpCall(request, 'canvas_sandbox', { board, title: '#28 Palette', w: 800, h: 500 }, { task: t })).data;

  // With a sandbox, the layout only offers space inside it (no "right of the board").
  const read = await mcpCall(request, 'canvas_read', { board }, { task: t });
  expect(read.data.layout.openRegions.insideMySandbox.sandboxId).toBe(sb.sandbox);
  expect(read.data.layout.openRegions.rightOfBoard).toBeUndefined();
  expect(read.data.layout.openRegions.belowBoard).toBeUndefined();

  // A before/after row placed far away by absolute coordinates.
  const ox = sb.x - 2000, oy = sb.y + 3000;
  const first = await mcpCall(request, 'canvas_add', {
    board,
    elements: [
      { id: 'h-before', type: 'text', x: ox, y: oy, w: 400, h: 40, text: 'Before (origin/main)' },
      { id: 'b1', type: 'rect', x: ox, y: oy + 60, w: 260, h: 160, text: 'Before: settings' },
      { id: 'b2', type: 'rect', x: ox + 300, y: oy + 60, w: 260, h: 160, text: 'Before: onboarding' },
    ],
  }, { task: t });
  expect(first.data.relocated.map((r) => r.id).sort()).toEqual(['b1', 'b2', 'h-before']);
  expect(first.data.sandboxNote).toContain(sb.sandbox);
  const pos = Object.fromEntries(first.data.added.map((a) => [a.id, a]));
  expect(pos.b2.x - pos.b1.x).toBe(300); // relative layout kept
  expect(pos.b1.y - pos['h-before'].y).toBe(60);

  // The next batch, in the same far-away coordinate system, lands with the first one.
  const second = await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'h-after', type: 'text', x: ox, y: oy + 300, w: 400, h: 40, text: 'After (issue-28)' }],
  }, { task: t });
  expect(second.data.added[0].x).toBe(pos['h-before'].x);
  expect(second.data.added[0].y - pos['h-before'].y).toBe(300);

  // Moving something out of the sandbox keeps it inside.
  const moved = await mcpCall(request, 'canvas_update', { board, updates: [{ id: 'b1', x: sb.x + 6000, y: sb.y - 4000 }] }, { task: t });
  expect(moved.data.relocated[0].id).toBe('b1');

  const frame = await frameOf(request, board, sb.sandbox);
  const mine = (await elements(request, board)).filter((e) => ['h-before', 'b1', 'b2', 'h-after'].includes(e.id));
  expect(mine).toHaveLength(4);
  for (const e of mine) expect(within(frame, e), `${e.id} inside the sandbox`).toBe(true);
  const after = await mcpCall(request, 'canvas_read', { board }, { task: t });
  expect(after.data.layout.overlapCount).toBe(0);
  expect(after.data.layout.spillCount).toBe(0);

  // And in the live canvas, every card sits inside the sandbox.
  await open(page, board);
  const cover = await page.locator(`.sbcover[data-sb-id="${sb.sandbox}"]`).boundingBox();
  for (const id of ['h-before', 'b1', 'b2', 'h-after']) {
    const box = await page.locator(`[data-id="${id}"]`).first().boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(cover.x - 1);
    expect(box.y).toBeGreaterThanOrEqual(cover.y - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(cover.x + cover.width + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(cover.y + cover.height + 1);
  }
});

test('work placed just below its sandbox grows the sandbox to include it where the agent put it', async ({ request }, info) => {
  const board = newBoard(info);
  const t = await session(request, board, 'claude', 'Palette');
  const sb = (await mcpCall(request, 'canvas_sandbox', { board, w: 900, h: 400 }, { task: t })).data;
  const y = sb.y + sb.h + 20; // what the "voice" helper did: 20px under its sandbox
  const r = await mcpCall(request, 'canvas_add', {
    board,
    elements: [
      { id: 'row-a', type: 'rect', x: sb.x + 40, y, w: 300, h: 200 },
      { id: 'row-b', type: 'rect', x: sb.x + 380, y, w: 300, h: 200 },
    ],
  }, { task: t });
  expect(r.data.relocated).toBeUndefined(); // kept where it was put
  expect(r.data.added.map((a) => a.y)).toEqual([y, y]);
  const frame = await frameOf(request, board, sb.sandbox);
  for (const a of r.data.added) expect(within(frame, a)).toBe(true);
});

test('a helper session gets its own sandbox inside its lead\'s on its first add', async ({ request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'voice: 4 issues, one agent each');
  const outer = (await mcpCall(request, 'canvas_sandbox', { board }, { task: lead })).data;
  const sub = (await mcpCall(request, 'canvas_tag', { board, agent: 'claude', prompt: 'ECHO_MODEL #22 single instance' }, { task: lead })).data.session;

  // The helper never calls canvas_sandbox and places its plan at absolute coordinates.
  const r = await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'plan22', type: 'note', x: outer.x + 5000, y: outer.y, text: 'Plan (#22)' }],
  }, { task: sub });
  expect(r.data.sandboxClaimed?.id).toBeTruthy();
  const frames = await elements(request, board, 'frame');
  const inner = frames.find((f) => f.id === r.data.sandboxClaimed.id);
  const outerNow = frames.find((f) => f.id === outer.sandbox);
  expect(inner.session).toBe(sub);
  expect(within(outerNow, inner)).toBe(true);
  expect(within(inner, r.data.added[0])).toBe(true);
});

test('when a sandbox grows, each sibling sandbox keeps its own elements and none end up overlapping', async ({ request }, info) => {
  // Same shapes as the "voice" board: before, pushing #23 down picked up #22's notes that had
  // just been pushed into #23's old spot, so #23 and #28 ended up on top of each other and
  // helpers' adds were refused as "inside someone else's sandbox".
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'voice issues');
  await mcpCall(request, 'canvas_sandbox', { board }, { task: lead });
  const subs = [];
  for (const [title, w, h] of [['#21 Icon', 600, 440], ['#22 Single instance', 600, 440], ['#23 Home', 600, 530], ['#28 Palette', 1260, 1610]]) {
    const task = (await mcpCall(request, 'canvas_tag', { board, agent: 'claude', prompt: `ECHO_MODEL ${title}` }, { task: lead })).data.session;
    const sb = (await mcpCall(request, 'canvas_sandbox', { board, title, w, h }, { task })).data;
    subs.push({ task, sb: sb.sandbox, title });
  }
  const [s21, s22, s23, s28] = subs;
  await mcpCall(request, 'canvas_add', {
    board,
    elements: [
      { id: 'i22-plan', type: 'note', parent: s22.sb, x: 20, y: 40, w: 360, h: 260 },
      { id: 'i22-pr', type: 'note', parent: s22.sb, x: 940, y: 40, w: 220, h: 140 },
    ],
  }, { task: s22.task });
  await mcpCall(request, 'canvas_add', { board, elements: [{ id: 'i23-plan', type: 'note', parent: s23.sb, x: 40, y: 70 }] }, { task: s23.task });
  await mcpCall(request, 'canvas_add', { board, elements: [{ id: 'i28-plan', type: 'note', parent: s28.sb, x: 40, y: 70 }] }, { task: s28.task });
  // #21 drops its proof sheet: its sandbox grows and pushes the other three down.
  await mcpCall(request, 'canvas_add', {
    board,
    elements: [{ id: 'i21-sheet', type: 'html', parent: s21.sb, x: 600, y: 50, w: 820, h: 1080, html: '<p>proof sheet</p>' }],
  }, { task: s21.task });

  const all = await elements(request, board);
  const byId = new Map(all.map((e) => [e.id, e]));
  const owner = { 'i21-sheet': s21, 'i22-plan': s22, 'i22-pr': s22, 'i23-plan': s23, 'i28-plan': s28 };
  for (const [id, s] of Object.entries(owner)) expect(within(byId.get(s.sb), byId.get(id)), `${id} stays in ${s.title}`).toBe(true);
  const boxes = subs.map((s) => byId.get(s.sb));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, c] = [boxes[i], boxes[j]];
      const hit = a.x < c.x + c.w && a.x + a.w > c.x && a.y < c.y + c.h && a.y + a.h > c.y;
      expect(hit, `${subs[i].title} and ${subs[j].title} do not overlap`).toBe(false);
    }
  }
  // So the helpers can keep working: nothing of theirs sits in someone else's sandbox.
  await mcpCall(request, 'canvas_add', { board, elements: [{ type: 'note', parent: s23.sb, x: 40, y: 320, text: 'more #23' }] }, { task: s23.task });
  const read = await mcpCall(request, 'canvas_read', { board }, { task: lead });
  expect(read.data.layout.overlapCount).toBe(0);
  expect(read.data.layout.spillCount).toBe(0);
});
