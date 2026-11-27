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
