import { test, expect } from '@playwright/test';
import { newBoard, open, elements, waitForElements, agentAdd, centerOf } from './helpers.mjs';

async function drag(page, from, to, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

test.describe('drawing', () => {
  test('a sticky note is created, edited and saved', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('Hello jdraw');
    await page.mouse.click(1200, 750); // click away to finish editing
    const [note] = await waitForElements(request, board, 'note');
    expect(note.text).toBe('Hello jdraw');
    expect(note.author).toBe('you');

    await page.reload();
    await expect(page.locator(`[data-id="${note.id}"] .content`)).toHaveText('Hello jdraw');
  });

  test('double-clicking a note edits it (and does not start a new text box)', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'old text' }], 'you');
    await open(page, board);
    await page.locator(`[data-id="${n.id}"]`).dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('new text');
    await page.mouse.click(1200, 800);
    await expect.poll(async () => (await elements(request, board, 'note'))[0].text).toBe('new text');
    expect(await elements(request, board)).toHaveLength(1);
  });

  test('a rectangle is drawn by dragging and resized from its handle', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await page.keyboard.press('r');
    await drag(page, { x: 400, y: 300 }, { x: 600, y: 450 });
    const [rect] = await waitForElements(request, board, 'rect');
    expect(rect.w).toBeCloseTo(200, -1);
    expect(rect.h).toBeCloseTo(150, -1);

    const handle = await page.locator('.handle.se').boundingBox();
    await drag(page, { x: handle.x + 5, y: handle.y + 5 }, { x: handle.x + 105, y: handle.y + 55 });
    await expect.poll(async () => (await elements(request, board, 'rect'))[0].w).toBeGreaterThan(280);
  });

  test('moving is undoable and redoable', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [r] = await agentAdd(request, board, [{ type: 'rect', x: 0, y: 0, w: 200, h: 120, text: 'move me' }]);
    await open(page, board);
    const c = await centerOf(page, r.id);
    await drag(page, c, { x: c.x + 150, y: c.y });
    await expect.poll(async () => (await elements(request, board, 'rect'))[0].x).toBeGreaterThan(50);
    const moved = (await elements(request, board, 'rect'))[0].x;

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await elements(request, board, 'rect'))[0].x).toBe(0);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(async () => (await elements(request, board, 'rect'))[0].x).toBe(moved);
  });

  test('an arrow drawn between two shapes is attached to both', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [a, b] = await agentAdd(request, board, [
      { type: 'rect', x: 0, y: 0, w: 160, h: 100, text: 'A' },
      { type: 'ellipse', x: 400, y: 0, w: 140, h: 140, text: 'B' },
    ]);
    await open(page, board);
    await page.keyboard.press('a');
    await drag(page, await centerOf(page, a.id), await centerOf(page, b.id));
    const [arrow] = await waitForElements(request, board, 'arrow');
    expect(arrow.from).toEqual({ id: a.id });
    expect(arrow.to).toEqual({ id: b.id });
    await expect(page.locator(`#lines g[data-id="${arrow.id}"]`)).toHaveCount(1);
  });

  test('marquee selects several things; delete and undo bring them back', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [
      { type: 'note', x: 0, y: 0, text: 'one' },
      { type: 'note', x: 260, y: 0, text: 'two' },
    ]);
    await open(page, board);
    const one = await centerOf(page, (await elements(request, board, 'note'))[0].id);
    await drag(page, { x: one.box.x - 40, y: one.box.y - 40 }, { x: one.box.x + one.box.width * 3, y: one.box.y + one.box.height + 40 });
    await expect(page.locator('.selbox')).toHaveCount(2);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await elements(request, board, 'note')).length).toBe(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await elements(request, board, 'note')).length).toBe(2);
  });

  test('the pen draws a freehand stroke', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await page.keyboard.press('p');
    await page.mouse.move(400, 400);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(400 + i * 20, 400 + Math.sin(i) * 40);
    await page.mouse.up();
    const [stroke] = await waitForElements(request, board, 'draw');
    expect(stroke.points.length).toBeGreaterThan(5);
  });

  test('moving a frame carries what is inside it', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [frame] = await agentAdd(request, board, [{ type: 'frame', id: 'f1', x: 0, y: 0, w: 600, h: 400, text: 'Screen' }]);
    await agentAdd(request, board, [{ type: 'note', id: 'inside', parent: 'f1', x: 40, y: 40, text: 'child' }]);
    await open(page, board);
    const label = await page.locator(`[data-id="${frame.id}"] > .label`).boundingBox();
    await drag(page, { x: label.x + 10, y: label.y + 5 }, { x: label.x + 210, y: label.y + 5 });
    await expect.poll(async () => (await elements(request, board)).find((e) => e.id === 'inside').x).toBeGreaterThan(100);
    const els = await elements(request, board);
    const f = els.find((e) => e.id === 'f1'), n = els.find((e) => e.id === 'inside');
    expect(n.x - f.x).toBe(40); // still 40px inside the frame
  });

  test('two open tabs stay in sync', async ({ page, context, request }, info) => {
    const board = newBoard(info);
    const other = await context.newPage();
    await open(page, board);
    await open(other, board);
    await page.keyboard.press('n');
    await page.mouse.click(600, 400);
    await page.keyboard.type('from tab one');
    await page.mouse.click(1200, 750);
    const [note] = await waitForElements(request, board, 'note');
    await expect(other.locator(`[data-id="${note.id}"] .content`)).toHaveText('from tab one');
  });

  test('agent edits glow and carry the agent badge', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'by codex' }], 'codex');
    const node = page.locator(`[data-id="${n.id}"]`);
    await expect(node).toHaveClass(/working/);
    await expect(node.locator('.badge')).toContainText('codex');
    await expect(node.locator('.badge img')).toHaveAttribute('src', '/icons/codex.svg');
  });
});
