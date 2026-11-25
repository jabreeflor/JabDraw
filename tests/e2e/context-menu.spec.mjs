import { test, expect } from '@playwright/test';
import { newBoard, open, elements, waitForElements, agentAdd, centerOf, session } from './helpers.mjs';

async function drag(page, from, to, steps = 10) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

test.describe('context menus', () => {
  test.afterEach(async ({ request }, info) => {
    const board = info.annotations.find((a) => a.type === 'board')?.description;
    if (!board) return;
    for (const t of await session(request, board)) {
      if (['queued', 'running', 'waiting'].includes(t.status)) {
        await request.post(`/api/tasks/${t.id}/cancel?board=${board}`);
      }
    }
  });

  test('right-clicking empty canvas offers quick-add, edit, view and dismisses cleanly', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const menu = page.locator('#ctxMenu');

    // Right-click empty canvas -> add sticky note at cursor and type right away.
    await page.mouse.click(520, 320, { button: 'right' });
    await expect(menu).toBeVisible();
    await menu.locator('[data-act="add-note"]').click();
    await expect(menu).toBeHidden();
    await page.keyboard.type('Quick note');
    await page.mouse.click(1150, 700);
    const [note] = await waitForElements(request, board, 'note');
    expect(note.text).toBe('Quick note');

    // Hover "Add shape" submenu -> add rectangle.
    await page.mouse.click(760, 360, { button: 'right' });
    await menu.locator('[data-act="add-shape"]').hover();
    const sub = page.locator('#ctxSubmenu');
    await expect(sub).toBeVisible();
    await sub.locator('[data-act="add-rect"]').click();
    const [rect] = await waitForElements(request, board, 'rect');
    expect(rect.w).toBe(200);

    // Undo and redo from the context menu.
    await page.mouse.click(200, 200, { button: 'right' });
    await menu.locator('[data-act="undo"]').click();
    await expect.poll(async () => (await elements(request, board, 'rect')).length).toBe(0);

    await page.mouse.click(200, 200, { button: 'right' });
    await menu.locator('[data-act="redo"]').click();
    await expect.poll(async () => (await elements(request, board, 'rect')).length).toBe(1);

    // Select all & toggle minimap.
    await page.mouse.click(200, 200, { button: 'right' });
    await menu.locator('[data-act="select-all"]').click();
    await expect(page.locator('.selbox')).toHaveCount(2);

    await expect(page.locator('#minimap')).toBeVisible();
    await page.mouse.click(200, 200, { button: 'right' });
    await menu.locator('[data-act="toggle-minimap"]').click();
    await expect(page.locator('#minimap')).toBeHidden();

    // Escape closes the menu without clearing the current selection.
    await page.mouse.click(200, 200, { button: 'right' });
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(page.locator('.selbox')).toHaveCount(2);
  });

  test('right-clicking an element offers copy, paste at cursor, duplicate, z-order and delete', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [a, b] = await agentAdd(request, board, [
      { type: 'note', x: 0, y: 0, text: 'Alpha' },
      { type: 'note', x: 300, y: 0, text: 'Beta' },
    ], 'you');
    await open(page, board);
    const menu = page.locator('#ctxMenu');

    // Right-clicking an unselected element selects it and opens element actions.
    const ca = await centerOf(page, a.id);
    await page.mouse.click(ca.x, ca.y, { button: 'right' });
    await expect(menu).toBeVisible();
    await expect(menu.locator('[data-act="edit"]')).toBeVisible();

    // Duplicate creates a second copy.
    await menu.locator('[data-act="dup"]').click();
    await waitForElements(request, board, 'note', 3);

    // Copy + Paste here pastes at the clicked spot (using local clipboard fallback or system clipboard).
    const cb = await centerOf(page, b.id);
    await page.mouse.click(cb.x, cb.y, { button: 'right' });
    await menu.locator('[data-act="copy"]').click();

    await page.mouse.click(900, 520, { button: 'right' });
    await menu.locator('[data-act="paste"]').click();
    await waitForElements(request, board, 'note', 4);

    // Bring to front & send to back update z-order (click Alpha's exposed top-left corner, since its duplicate is offset +24,+24).
    await page.mouse.click(ca.box.x + 10, ca.box.y + 10, { button: 'right' });
    await menu.locator('[data-act="back"]').click();
    await expect.poll(async () => {
      const els = await elements(request, board, 'note');
      const alpha = els.find((e) => e.id === a.id);
      return alpha.z < Math.min(...els.filter((e) => e.id !== a.id).map((e) => e.z));
    }).toBe(true);

    // Delete removes the element.
    await page.mouse.click(ca.box.x + 10, ca.box.y + 10, { button: 'right' });
    await menu.locator('[data-act="del"]').click();
    await expect.poll(async () => (await elements(request, board, 'note')).some((e) => e.id === a.id)).toBe(false);
  });

  test('highlighting multiple elements and right-clicking tags an agent with all of them in context', async ({ page, request }, info) => {
    const board = newBoard(info);
    info.annotations.push({ type: 'board', description: board });
    const [n1, n2] = await agentAdd(request, board, [
      { type: 'note', x: 0, y: 0, w: 200, h: 140, text: 'Idea one' },
      { type: 'note', x: 280, y: 0, w: 200, h: 140, text: 'Idea two' },
    ], 'you');
    await open(page, board);

    const c1 = await centerOf(page, n1.id);
    const c2 = await centerOf(page, n2.id);
    // Marquee-highlight both notes.
    await drag(page, { x: c1.box.x - 40, y: c1.box.y - 40 }, { x: c2.box.x + c2.box.width + 40, y: c2.box.y + c2.box.height + 40 });
    await expect(page.locator('.selbox')).toHaveCount(2);

    // Right-click in the gap between the two highlighted notes -> keeps selection & opens selection menu!
    const midX = (c1.box.x + c1.box.width + c2.box.x) / 2;
    const midY = c1.y;
    await page.mouse.click(midX, midY, { button: 'right' });
    const menu = page.locator('#ctxMenu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.ctx-head')).toHaveText('2 elements selected');
    await expect(menu.locator('[data-act="tag"]')).toContainText('Tag agent (2 selected)');

    // Hover "Tag agent" to pick a specific agent (@codex) directly.
    await menu.locator('[data-act="tag"]').hover();
    const sub = page.locator('#ctxSubmenu');
    await expect(sub).toBeVisible();
    await sub.locator('[data-act="tag-codex"]').click();

    await expect(page.locator('#tagDialog')).toBeVisible();
    await expect(page.locator('#tagTargets')).toHaveText('On 2 selected elements');
    await expect(page.locator('.tagagent.on')).toContainText('codex');

    await page.locator('#tagPrompt').fill('Add a note summarizing both');
    await page.locator('#tagSend').click();

    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [task] = await session(request, board);
    expect(task.agent).toBe('codex');
    expect(new Set(task.targets)).toEqual(new Set([n1.id, n2.id]));
  });

  test('Boards sidebar and canvas Board menu can duplicate, rename, clear and delete boards', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Original note' }], 'you');
    await open(page, board, { sidebar: 'boards' });

    const menu = page.locator('#ctxMenu');
    const row = (name) => page.locator(`#sbBoards li[data-board="${name}"]`);
    await expect(row(board)).toBeVisible();

    // 1. Duplicate board from Boards sidebar right-click.
    await row(board).click({ button: 'right' });
    await expect(menu).toBeVisible();
    await menu.locator('[data-act="board-duplicate"]').click();
    const copyName = `${board}-copy`;
    await expect(row(copyName)).toBeVisible();
    const copyEls = await elements(request, copyName, 'note');
    expect(copyEls).toHaveLength(1);
    expect(copyEls[0].text).toBe('Original note');

    // 2. Rename the duplicated board from Boards sidebar right-click.
    const renamed = `${board}-renamed`;
    await row(copyName).click({ button: 'right' });
    await menu.locator('[data-act="board-rename"]').click();
    await expect(page.locator('#boardPromptDialog')).toBeVisible();
    await page.locator('#boardPromptInput').fill(renamed);
    await page.locator('#boardPromptOk').click();
    await expect(row(renamed)).toBeVisible();
    await expect(row(copyName)).toHaveCount(0);

    // 3. Clear the non-current renamed board from Boards sidebar right-click.
    await row(renamed).click({ button: 'right' });
    await menu.locator('[data-act="board-clear"]').click();
    await expect(page.locator('#confirmDialog')).toBeVisible();
    await page.locator('#confirmOk').click();
    await expect.poll(async () => (await elements(request, renamed)).length).toBe(0);

    // 4. Delete the renamed board from Boards sidebar right-click.
    await row(renamed).click({ button: 'right' });
    await menu.locator('[data-act="board-delete"]').click();
    await expect(page.locator('#confirmDialog')).toBeVisible();
    await page.locator('#confirmOk').click();
    await expect(row(renamed)).toHaveCount(0);

    // 5. Clear the current board from canvas right-click -> Board submenu, and verify ⌘Z undoes it!
    await page.mouse.click(1180, 620, { button: 'right' });
    await menu.locator('[data-act="board-menu"]').hover();
    const sub = page.locator('#ctxSubmenu');
    await expect(sub).toBeVisible();
    await sub.locator('[data-act="board-clear"]').click();
    await expect(page.locator('#confirmDialog')).toBeVisible();
    await page.locator('#confirmOk').click();
    await expect.poll(async () => (await elements(request, board)).length).toBe(0);

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await elements(request, board)).length).toBe(1);
  });
});
