import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, agentTool } from './helpers.mjs';

// The minimap floats in the bottom-right of the canvas, above the zoom control. It
// draws every element and the current view; click to centre there, drag to pan.
const mm = (page) => page.locator('#minimap');
/** The view rectangle in minimap pixels: [x, y, w, h] (it can extend off the map). */
const view = async (page) => (await mm(page).getAttribute('data-vp')).split(',').map(Number);
const viewCentre = async (page) => { const [x, y, w, h] = await view(page); return { x: x + w / 2, y: y + h / 2, w, h }; };
const zoom = (page) => page.locator('#zoomLabel').textContent();

async function seedWide(request, board) {
  return agentAdd(request, board, [
    { type: 'note', x: 0, y: 0, w: 200, h: 150, text: 'left', color: 'yellow' },
    { type: 'note', x: 3000, y: 800, w: 200, h: 150, text: 'right', color: 'blue' },
    { type: 'html', x: 1400, y: 300, w: 400, h: 300, text: 'artifact', html: '<p>a</p>' },
    { type: 'text', x: 0, y: -200, text: 'A heading' },
  ], 'you');
}

test.describe('minimap', () => {
  test('is drawn bottom-right above the zoom control, sized to the board, clear of the toolbar and ctxbar', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [left] = await seedWide(request, board);
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, board);
    await expect(mm(page)).toBeVisible();
    await expect(page.locator('#minimapBtn')).toHaveAttribute('aria-pressed', 'true');

    const canvas = await mm(page).locator('canvas').boundingBox();
    // A wide board makes a wide map: full width, less than full height.
    expect(Math.round(canvas.width)).toBe(200);
    expect(canvas.height).toBeLessThan(130);
    expect(canvas.height).toBeGreaterThan(60);
    // Something is actually drawn on it.
    const inked = await page.evaluate(() => {
      const c = document.querySelector('#minimap canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n;
    });
    expect(inked).toBeGreaterThan(100);

    // Select something so the ctxbar shows too, then check nothing overlaps.
    await page.locator(`#layer [data-id="${left.id}"]`).click();
    await expect(page.locator('#ctxbar')).toBeVisible();
    const box = await mm(page).boundingBox();
    const zoomCtl = await page.locator('#zoomCtl').boundingBox();
    const overlaps = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    for (const other of ['#zoomCtl', '#toolbar', '#ctxbar']) expect(overlaps(box, await page.locator(other).boundingBox()), other).toBe(false);
    expect(box.y + box.height).toBeLessThanOrEqual(zoomCtl.y);
    expect(box.x + box.width).toBeGreaterThan(zoomCtl.x + zoomCtl.width - 2);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);

    // On a narrower window the selection bar reaches the corner, so the map steps up above it.
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect.poll(async () => overlaps(await mm(page).boundingBox(), await page.locator('#ctxbar').boundingBox())).toBe(false);
  });

  test('the view rectangle follows panning and zooming', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seedWide(request, board);
    await open(page, board);
    await page.click('#zoomIn'); await page.click('#zoomIn');
    const before = await viewCentre(page);

    // Zooming in shrinks the view rectangle.
    await page.click('#zoomIn');
    await expect.poll(async () => (await viewCentre(page)).w).toBeLessThan(before.w * 0.9);

    // Scrolling the canvas right moves it right on the map.
    const x0 = (await viewCentre(page)).x;
    await page.locator('#stage').dispatchEvent('wheel', { deltaX: 600, deltaY: 0, clientX: 700, clientY: 450 });
    await expect.poll(async () => (await viewCentre(page)).x).toBeGreaterThan(x0 + 3);
  });

  test('click centres the view there; dragging the view rectangle pans', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [left, right] = await seedWide(request, board);
    await open(page, board);
    for (let i = 0; i < 3; i++) await page.click('#zoomIn');
    const canvas = await mm(page).locator('canvas').boundingBox();
    const z = await zoom(page);

    // Click near the right-hand note: the view centres there and the note comes into sight.
    const target = { x: canvas.width - 20, y: canvas.height - 20 };
    await page.mouse.click(canvas.x + target.x, canvas.y + target.y);
    await expect.poll(async () => { const c = await viewCentre(page); return Math.hypot(c.x - target.x, c.y - target.y); }).toBeLessThan(2);
    expect(await zoom(page)).toBe(z); // panning only
    await expect(page.locator(`#layer [data-id="${right.id}"]`)).toBeInViewport();

    // Drag the view rectangle left by 60px: it moves with the pointer, from where it was grabbed.
    const c = await viewCentre(page);
    const grab = { x: canvas.x + c.x + 3, y: canvas.y + c.y + 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x - 30, grab.y, { steps: 3 });
    await page.mouse.move(grab.x - 60, grab.y - 10, { steps: 3 });
    await page.mouse.up();
    const after = await viewCentre(page);
    expect(Math.abs(after.x - (c.x - 60))).toBeLessThan(1.5);
    expect(Math.abs(after.y - (c.y - 10))).toBeLessThan(1.5);

    // Dragging the minimap never selects or moves anything on the canvas.
    await expect(page.locator('#ctxbar')).toBeHidden();
    const { elements } = await (await request.get(`/api/state?board=${board}`)).json();
    expect(elements.find((e) => e.id === left.id)).toMatchObject({ x: 0, y: 0 });
  });

  test('the map button hides and shows it, and that is remembered', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seedWide(request, board);
    await open(page, board);
    await expect(mm(page)).toBeVisible();
    await page.click('#minimapBtn');
    await expect(mm(page)).toBeHidden();
    await expect(page.locator('#minimapBtn')).toHaveAttribute('aria-pressed', 'false');
    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(page.locator('#layer .el').first()).toBeVisible();
    await expect(mm(page)).toBeHidden();
    await page.click('#minimapBtn');
    await expect(mm(page)).toBeVisible();
    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(mm(page)).toBeVisible();
  });

  test('hidden on an empty board and on narrow windows; appears as soon as there is something', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await expect(mm(page)).toBeHidden();
    await expect(page.locator('#minimapBtn')).toBeVisible();
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'first' }], 'claude');
    await expect(mm(page)).toBeVisible();

    await page.setViewportSize({ width: 700, height: 800 });
    await expect(mm(page)).toBeHidden();
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(mm(page)).toBeVisible();

    await agentTool(request, 'canvas_delete', { board, ids: [n.id] }, 'claude');
    await expect(mm(page)).toBeHidden();
  });
});
