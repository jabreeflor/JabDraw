import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd } from './helpers.mjs';

test.describe('sidebar', () => {
  test('opens and closes with its buttons and ⌘\\, and remembers its state', async ({ page }, info) => {
    const board = newBoard(info);
    await open(page, board, { sidebar: true });
    const sidebar = page.locator('#sidebar');
    await expect(sidebar).toBeInViewport();
    await expect(page.locator('#topbar .brand')).toBeHidden();

    await page.click('#sidebarClose');
    await expect(sidebar).not.toBeInViewport();
    await expect(page.locator('#topbar .brand')).toBeVisible();

    await page.click('#sidebarOpen');
    await expect(sidebar).toBeInViewport();

    await page.locator('#stage').click({ position: { x: 900, y: 400 } });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar).not.toBeInViewport();

    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(sidebar).not.toBeInViewport();
  });

  test('toggling it pans the canvas so content does not slide underneath', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, w: 200, h: 120, text: 'stay put' }], 'you');
    await open(page, board, { sidebar: true });
    const note = page.locator(`#layer [data-id="${n.id}"]`);
    const before = (await note.boundingBox()).x;
    const width = (await page.locator('#sidebar').boundingBox()).width;
    await page.click('#sidebarClose');
    await page.waitForTimeout(500);
    const after = (await note.boundingBox()).x;
    expect(before - after).toBeGreaterThan(width - 10);
  });

  test('lists boards, and switches and creates them', async ({ page, request }, info) => {
    const board = newBoard(info), other = `${board}-b`;
    await agentAdd(request, other, [{ type: 'note', x: 0, y: 0, text: 'on the other board' }], 'you');
    await open(page, board, { sidebar: true });
    await expect(page.locator(`#sbBoards li.on[data-board="${board}"]`)).toBeVisible();

    await page.click(`#sbBoards li[data-board="${other}"]`);
    await expect(page).toHaveURL(new RegExp(`board=${other}$`));
    await expect(page.locator('#sbOutline li', { hasText: 'on the other board' })).toBeVisible();

    await page.click('#sbNewBoard');
    await page.keyboard.type(`${board}-new`);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`board=${board}-new$`));
  });

  test('outlines the board, nests what is inside frames, filters, and jumps on click', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [frame] = await agentAdd(request, board, [{ type: 'frame', x: 0, y: 0, w: 400, h: 400, text: 'Login screen' }], 'you');
    const [inside, outside] = await agentAdd(request, board, [
      { type: 'note', x: 40, y: 40, w: 160, h: 100, text: 'Inside note', parent: frame.id },
      { type: 'rect', x: 3000, y: 2000, w: 200, h: 100, text: 'Far away box' },
    ], 'you');
    await open(page, board, { sidebar: true });

    const rows = page.locator('#sbOutline li');
    await expect(rows).toHaveText(['Login screen1', 'Inside note', 'Far away box']);
    await expect(page.locator(`#sbOutline li[data-id="${inside.id}"]`)).toHaveClass(/child/);

    await page.fill('#sbFilter', 'far');
    await expect(rows).toHaveText(['Far away box']);

    await page.click(`#sbOutline li[data-id="${outside.id}"]`);
    await expect(page.locator(`#sbOutline li[data-id="${outside.id}"]`)).toHaveClass(/sel/);
    await page.waitForTimeout(500);
    const box = await page.locator(`#layer [data-id="${outside.id}"]`).boundingBox();
    const sb = await page.locator('#sidebar').boundingBox();
    const vp = page.viewportSize();
    expect(box.x).toBeGreaterThan(sb.x + sb.width);
    expect(box.x + box.width).toBeLessThan(vp.width);
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThan(vp.height);
  });
});
