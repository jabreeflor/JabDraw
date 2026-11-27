import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, session, docLines } from './helpers.mjs';

// The sidebar is an icon rail docked on the left (always visible) plus a panel
// beside it that shows one section at a time: Boards, Layers or Sessions.
const railBtn = (page, s) => page.locator(`#rail [data-section="${s}"]`);
const pane = (page, s) => page.locator(`#sidebar [data-pane="${s}"]`);

test.describe('sidebar rail', () => {
  test('the rail is always there; icons open, switch and collapse the panel', async ({ page }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const sidebar = page.locator('#sidebar');
    await expect(page.locator('#rail')).toBeVisible();
    await expect(sidebar).toBeHidden();
    for (const s of ['boards', 'layers', 'sessions']) await expect(railBtn(page, s)).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#helpBtn')).toBeVisible();

    await railBtn(page, 'layers').click();
    await expect(sidebar).toBeVisible();
    await expect(page.locator('#sbTitle')).toHaveText('Layers');
    await expect(pane(page, 'layers')).toBeVisible();
    await expect(pane(page, 'boards')).toBeHidden();
    await expect(railBtn(page, 'layers')).toHaveAttribute('aria-pressed', 'true');
    await expect(railBtn(page, 'layers')).toHaveClass(/\bon\b/);

    // Another icon switches section without collapsing.
    await railBtn(page, 'boards').click();
    await expect(page.locator('#sbTitle')).toHaveText('Boards');
    await expect(pane(page, 'boards')).toBeVisible();
    await expect(pane(page, 'layers')).toBeHidden();
    await expect(railBtn(page, 'layers')).toHaveAttribute('aria-pressed', 'false');
    await expect(railBtn(page, 'boards')).toHaveAttribute('aria-pressed', 'true');

    // The active icon again collapses it back to the rail.
    await railBtn(page, 'boards').click();
    await expect(sidebar).toBeHidden();
    await expect(railBtn(page, 'boards')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#rail')).toBeVisible();

    // So does the panel's collapse button.
    await railBtn(page, 'sessions').click();
    await expect(pane(page, 'sessions')).toBeVisible();
    await page.click('#sidebarClose');
    await expect(sidebar).toBeHidden();
  });

  test('⌘\\ collapses the panel and reopens the last section; the state survives a reload', async ({ page }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const sidebar = page.locator('#sidebar');
    await railBtn(page, 'boards').click();
    await expect(sidebar).toBeVisible();

    await page.locator('#stage').click({ position: { x: 900, y: 400 } });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar).toBeVisible();
    await expect(page.locator('#sbTitle')).toHaveText('Boards');

    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(sidebar).toBeVisible();
    await expect(railBtn(page, 'boards')).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar).toBeHidden();
    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(sidebar).toBeHidden();
    // ...and ⌘\ still remembers which section was last open.
    await page.locator('#stage').click({ position: { x: 900, y: 400 } });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(page.locator('#sbTitle')).toHaveText('Boards');
  });

  test('opening and collapsing pans the canvas so content never hides under the rail or panel', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, w: 200, h: 120, text: 'stay put' }], 'you');
    await open(page, board, { sidebar: true });
    const note = page.locator(`#layer [data-id="${n.id}"]`);
    const sb = await page.locator('#sidebar').boundingBox();
    const before = (await note.boundingBox()).x;
    expect(before).toBeGreaterThan(sb.x + sb.width);

    await page.click('#sidebarClose');
    await page.waitForTimeout(500);
    const after = (await note.boundingBox()).x;
    expect(before - after).toBeGreaterThan(sb.width - 10);

    // Fit-to-content keeps everything clear of the rail.
    await page.locator('#stage').click({ position: { x: 900, y: 400 } });
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(500);
    const rail = await page.locator('#rail').boundingBox();
    expect((await note.boundingBox()).x).toBeGreaterThan(rail.x + rail.width);

    // Switching sections keeps the canvas where it is.
    await railBtn(page, 'layers').click();
    await page.waitForTimeout(500);
    const x1 = (await note.boundingBox()).x;
    await railBtn(page, 'sessions').click();
    await page.waitForTimeout(500);
    expect(Math.abs((await note.boundingBox()).x - x1)).toBeLessThan(1);
  });

  test('the board picker in the top-left moves aside for the rail and the panel', async ({ page }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const brand = page.locator('#topbar .brand');
    const rail = await page.locator('#rail').boundingBox();
    await expect(brand).toBeVisible();
    expect((await brand.boundingBox()).x).toBeGreaterThanOrEqual(rail.x + rail.width);
    await railBtn(page, 'layers').click();
    await page.waitForTimeout(400);
    const sb = await page.locator('#sidebar').boundingBox();
    expect((await brand.boundingBox()).x).toBeGreaterThanOrEqual(sb.x + sb.width);
  });

  test('Boards lists, switches and creates boards', async ({ page, request }, info) => {
    const board = newBoard(info), other = `${board}-b`;
    await agentAdd(request, other, [{ type: 'note', x: 0, y: 0, text: 'on the other board' }], 'you');
    await open(page, board, { sidebar: 'boards' });
    await expect(page.locator(`#sbBoards li.on[data-board="${board}"]`)).toBeVisible();

    await page.click(`#sbBoards li[data-board="${other}"]`);
    await expect(page).toHaveURL(new RegExp(`board=${other}$`));
    await expect(page.locator(`#sbBoards li.on[data-board="${other}"]`)).toBeVisible();
    await railBtn(page, 'layers').click();
    await expect(page.locator('#sbOutline .dl', { hasText: 'on the other board' })).toBeVisible();

    await railBtn(page, 'boards').click();
    await page.click('#sbNewBoard');
    await page.keyboard.type(`${board}-new`);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`board=${board}-new$`));
  });

  test('Layers reads the board as a doc: frames are sections; it filters and jumps on click', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [frame] = await agentAdd(request, board, [{ type: 'frame', x: 0, y: 0, w: 400, h: 400, text: 'Login screen' }], 'you');
    const [inside, outside] = await agentAdd(request, board, [
      { type: 'note', x: 40, y: 40, w: 160, h: 100, text: 'Inside note', parent: frame.id },
      { type: 'rect', x: 3000, y: 2000, w: 200, h: 100, text: 'Far away box' },
    ], 'you');
    await open(page, board, { sidebar: 'layers' });

    await expect.poll(() => docLines(page)).toEqual(['Login screen', 'Inside note', 'Far away box']);
    await expect(page.locator('#sbCount')).toHaveText('3');
    await expect(page.locator(`#sbOutline .dl[data-id="${frame.id}"]`)).toHaveClass(/doc-h/);
    await expect(page.locator(`#sbOutline .dl[data-id="${inside.id}"]`)).toHaveClass(/doc-li/);

    await page.fill('#sbFilter', 'far');
    await expect.poll(() => docLines(page)).toEqual(['Far away box']);

    await page.click(`#sbOutline .dl[data-id="${outside.id}"]`);
    await expect(page.locator(`#sbOutline .dl[data-id="${outside.id}"]`)).toHaveClass(/sel/);
    await page.waitForTimeout(500);
    const box = await page.locator(`#layer [data-id="${outside.id}"]`).boundingBox();
    const sb = await page.locator('#sidebar').boundingBox();
    const vp = page.viewportSize();
    expect(box.x).toBeGreaterThan(sb.x + sb.width);
    expect(box.x + box.width).toBeLessThan(vp.width);
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThan(vp.height);
  });

  test('the Layers icon shows how many filters are on, even when collapsed', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'a note' }, { type: 'rect', x: 300, y: 0, text: 'a box' }], 'you');
    await open(page, board, { sidebar: 'layers' });
    const badge = page.locator('#railLayersN');
    await expect(badge).toBeHidden();
    await page.click('#sbFiltersBtn');
    await page.click('#sbFilters [data-f="type:notes"]');
    await expect(badge).toHaveText('1');
    await page.click('#sbFilters [data-f="type:shapes"]');
    await expect(badge).toHaveText('2');

    await page.click('#sidebarClose');
    await expect(badge).toBeVisible();
    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(badge).toHaveText('2');

    await railBtn(page, 'layers').click();
    await page.click('#sbClear');
    await expect(badge).toBeHidden();
  });

  test('Sessions holds the agent sessions, activity and threads, with a badge on its icon', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'pick a colour' }], 'you');
    await open(page, board);
    // There is one place for sessions: the rail, not the toolbar.
    await expect(page.locator('#toolbar #feedBtn')).toHaveCount(0);
    await expect(page.locator('#feed')).toHaveCount(0);

    const badge = page.locator('#taskCount');
    await expect(badge).toBeHidden();
    const r = await request.post(`/api/tasks?board=${board}`, { data: { agent: 'codex', prompt: 'ASK me which colour', targets: [target.id] } });
    expect(r.ok()).toBeTruthy();
    const { id } = await r.json();
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('1');
    await expect(badge).toHaveClass(/alert/); // it needs you

    await railBtn(page, 'sessions').click();
    await expect(page.locator('#sbTitle')).toHaveText('Sessions');
    await expect(page.locator('#feedMain')).toBeVisible();
    await expect(page.locator('#feedList')).toBeVisible();
    await page.locator('#taskList li', { hasText: 'Ask me which colour' }).click();
    await expect(page.locator('#thread')).toBeVisible();
    // Sessions list stays visible in the left sidebar while chat opens in the right-hand window.
    await expect(page.locator('#feedMain')).toBeVisible();
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Answer Ask me which colour/);

    // Collapsing the left sidebar keeps the standalone chat window open; closing chat hides it cleanly.
    await page.click('#sidebarClose');
    await expect(page.locator('#thread')).toBeVisible();
    await page.click('#threadBack');
    await expect(page.locator('#thread')).toBeHidden();

    // A session pill on the canvas opens the standalone chat window directly.
    await page.locator(`[data-id="${target.id}"] .taskpill`).click();
    await expect(page.locator('#thread')).toBeVisible();
    await expect(page.locator('#threadWho')).toContainText('Ask me which colour');
    await page.locator('#threadInput').fill('teal');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await session(request, board, id))?.status).toBe('done');
    await expect(badge).toBeHidden();
  });
});
