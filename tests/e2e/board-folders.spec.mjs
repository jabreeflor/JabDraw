import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd } from './helpers.mjs';

test.describe('board organization', () => {
  test('nested folders: create, move boards via DnD and menu, collapse, rename, and safe delete', async ({ page, request }, info) => {
    const b1 = newBoard(info);
    const b2 = `${b1}-two`;
    const b3 = `${b1}-three`;
    await agentAdd(request, b1, [{ type: 'note', x: 0, y: 0, text: 'Board 1' }], 'you');
    await agentAdd(request, b2, [{ type: 'note', x: 0, y: 0, text: 'Board 2' }], 'you');
    await open(page, b1, { sidebar: 'boards' });

    const folderName = `Work-${b1}`;
    const subName = `Sub-${b1}`;
    const renamedFolder = `Projects-${b1}`;

    // 1. Create a top-level folder via header button.
    await page.click('#sbNewFolder');
    const folderInput = page.locator('#sbBoards li.newfolder input');
    await expect(folderInput).toBeVisible();
    await folderInput.fill(folderName);
    await folderInput.press('Enter');

    const folderRow = (name) => page.locator('#sbBoards li[data-folder]', { hasText: name });
    await expect(folderRow(folderName)).toBeVisible();

    // 2. Create a nested subfolder via folder context menu.
    await folderRow(folderName).click({ button: 'right' });
    await page.locator('#ctxMenu [data-act="folder-new-sub"]').click();
    await expect(page.locator('#boardPromptDialog')).toBeVisible();
    await page.locator('#boardPromptInput').fill(subName);
    await page.locator('#boardPromptOk').click();
    await expect(folderRow(subName)).toBeVisible();

    // 3. Drag b2 into the subfolder.
    const b2Row = page.locator(`#sbBoards li[data-board="${b2}"]`);
    await b2Row.dragTo(folderRow(subName));
    await expect(folderRow(subName).locator('.meta')).toHaveText('1');
    await expect(folderRow(folderName).locator('.meta')).toHaveText('1');

    // 4. Move b1 into Work via right-click "Move to folder" submenu.
    await page.locator(`#sbBoards li[data-board="${b1}"]`).click({ button: 'right' });
    await page.locator('#ctxMenu [data-act="board-move"]').hover();
    const sub = page.locator('#ctxSubmenu');
    await expect(sub).toBeVisible();
    await sub.locator('.ctx-item', { hasText: folderName }).first().click();
    await expect(folderRow(folderName).locator('.meta')).toHaveText('2');

    // Topbar picker groups boards into optgroups by folder path.
    await expect(page.locator(`#boardPicker optgroup[label="${folderName}"] option[value="${b1}"]`)).toHaveCount(1);
    await expect(page.locator(`#boardPicker optgroup[label="${folderName} / ${subName}"] option[value="${b2}"]`)).toHaveCount(1);

    // 5. Collapse subfolder -> b2 hides, survives reload!
    await folderRow(subName).click();
    await expect(b2Row).toBeHidden();
    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(folderRow(subName)).toBeVisible();
    await expect(b2Row).toBeHidden();
    // Expand subfolder again -> b2 reappears.
    await folderRow(subName).click();
    await expect(b2Row).toBeVisible();

    // 6. Create a new board directly inside the subfolder via its hover "+" button.
    await folderRow(subName).hover();
    await folderRow(subName).locator('[data-folder-new-board]').click();
    const newBoardIn = page.locator('#sbBoards li.newboard input');
    await expect(newBoardIn).toBeVisible();
    await newBoardIn.fill(b3);
    await newBoardIn.press('Enter');
    await expect(page).toHaveURL(new RegExp(`\\?board=${b3}$`));
    await expect(page.locator(`#sbBoards li.on[data-board="${b3}"]`)).toBeVisible();
    await expect(folderRow(subName).locator('.meta')).toHaveText('2');

    // 7. Rename top-level folder.
    await folderRow(folderName).click({ button: 'right' });
    await page.locator('#ctxMenu [data-act="folder-rename"]').click();
    await page.locator('#boardPromptInput').fill(renamedFolder);
    await page.locator('#boardPromptOk').click();
    await expect(folderRow(renamedFolder)).toBeVisible();
    await expect(folderRow(folderName)).toHaveCount(0);

    // 8. Delete subfolder -> its boards (b2, b3) stay intact and move up into Projects.
    await folderRow(subName).click({ button: 'right' });
    await page.locator('#ctxMenu [data-act="folder-delete"]').click();
    await expect(page.locator('#confirmDialog')).toBeVisible();
    await page.locator('#confirmOk').click();
    await expect(folderRow(subName)).toHaveCount(0);
    await expect(page.locator(`#sbBoards li[data-board="${b2}"]`)).toBeVisible();
    await expect(page.locator(`#sbBoards li[data-board="${b3}"]`)).toBeVisible();
    await expect(folderRow(renamedFolder).locator('.meta')).toHaveText('3');

    // Clean up parent folder too.
    await folderRow(renamedFolder).click({ button: 'right' });
    await page.locator('#ctxMenu [data-act="folder-delete"]').click();
    await page.locator('#confirmOk').click();
    await expect(folderRow(renamedFolder)).toHaveCount(0);
    await expect(page.locator(`#sbBoards li[data-board="${b1}"]`)).toBeVisible();
  });

  test('pinning, searching, and sorting boards work and persist', async ({ page, request }, info) => {
    const base = newBoard(info);
    const bAlpha = `${base}-aaa`;
    const bZeta = `${base}-zzz`;
    await agentAdd(request, bAlpha, [{ type: 'note', x: 0, y: 0, text: 'Alpha' }], 'you');
    await page.waitForTimeout(30);
    await agentAdd(request, bZeta, [{ type: 'note', x: 0, y: 0, text: 'Zeta' }], 'you');
    await open(page, bAlpha, { sidebar: 'boards' });

    // 1. Pin bZeta via hover pin button -> appears in Pinned section and survives reload.
    // Other workers create boards concurrently. Keep this row under the pointer.
    await page.fill('#sbBoardFilter', bZeta);
    const zRow = page.locator(`#sbBoards li[data-board="${bZeta}"]`);
    await zRow.hover();
    await zRow.locator('[data-pin-board]').click();
    await page.fill('#sbBoardFilter', '');
    await expect(page.locator('#sbPinnedWrap')).toBeVisible();
    await expect(page.locator(`#sbPinned li[data-board="${bZeta}"]`)).toBeVisible();

    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(page.locator(`#sbPinned li[data-board="${bZeta}"]`)).toBeVisible();

    // 2. Search filters boards and hides Pinned section to avoid duplicates.
    await page.fill('#sbBoardFilter', `${base}-zzz`);
    await expect(page.locator('#sbPinnedWrap')).toBeHidden();
    await expect(page.locator(`#sbBoards li[data-board="${bZeta}"]`)).toBeVisible();
    await expect(page.locator(`#sbBoards li[data-board="${bAlpha}"]`)).toHaveCount(0);

    // Search with no match shows empty message and Clear button.
    await page.fill('#sbBoardFilter', 'definitely-no-such-board-xyz');
    await expect(page.locator('#sbBoards li.sb-empty')).toBeVisible();
    await page.locator('#sbBoards [data-clear-bfilter]').click();
    await expect(page.locator('#sbBoardFilter')).toHaveValue('');
    await expect(page.locator(`#sbBoards li[data-board="${bAlpha}"]`)).toBeVisible();

    // 3. Sort toggle: A–Z has aaa before zzz; Recent puts zzz before aaa (since zzz was edited later).
    const order = () => page.$$eval('#sbBoards li[data-board]', (els) => els.map((e) => e.dataset.board));
    let list = await order();
    expect(list.indexOf(bAlpha)).toBeLessThan(list.indexOf(bZeta));

    await page.click('#sbBoardSort');
    await expect(page.locator('#sbBoardSort')).toHaveAttribute('data-sort', 'recent');
    list = await order();
    expect(list.indexOf(bZeta)).toBeLessThan(list.indexOf(bAlpha));

    // Switch back to alpha and unpin bZeta.
    await page.click('#sbBoardSort');
    await expect(page.locator('#sbBoardSort')).toHaveAttribute('data-sort', 'alpha');
    await page.locator(`#sbPinned li[data-board="${bZeta}"] [data-pin-board]`).click();
    await expect(page.locator('#sbPinnedWrap')).toBeHidden();
  });
});
