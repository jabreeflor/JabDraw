import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd } from './helpers.mjs';

const selection = (page) => page.evaluate(() => document.getSelection().toString());

async function seed(request, board) {
  await agentAdd(request, board, [
    { id: 'sandbox', type: 'frame', sandbox: true, text: 'Sandbox selection regression', x: 0, y: 0, w: 650, h: 400 },
    { id: 'note', type: 'note', text: 'Editable and copyable text', x: 760, y: 0, w: 260, h: 180 },
    { id: 'preview', type: 'html', text: 'Interactive preview', x: 760, y: 260, w: 260, h: 160, html: '<p>Preview text remains selectable</p><input value="Editable preview">' },
  ], 'you');
}

test('canvas drags do not select summary text and stale canvas ranges clear', async ({ page, request }, info) => {
  const board = newBoard(info);
  await seed(request, board);
  await open(page, board);
  const title = page.locator('.sbx-title');
  await expect(title).toBeVisible();
  const b = await title.boundingBox();
  // Shift bypasses Step in and starts a canvas marquee across summary text.
  await page.keyboard.down('Shift');
  await page.mouse.move(b.x + 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 2, b.y + b.height / 2, { steps: 20 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  expect(await selection(page)).toBe('');

  // Recover a range already left behind by a previous gesture/editor.
  await title.evaluate((n) => document.getSelection().selectAllChildren(n));
  await page.keyboard.press('Escape');
  expect(await selection(page)).toBe('');
  await title.evaluate((n) => document.getSelection().selectAllChildren(n));
  await page.locator('#stage').click({ position: { x: 1000, y: 750 } });
  expect(await selection(page)).toBe('');
  await title.evaluate((n) => document.getSelection().selectAllChildren(n));
  await page.keyboard.press('Escape');
  expect(await selection(page)).toBe('');
});

test('canvas editing and embedded text keep native selection', async ({ page, request }, info) => {
  const board = newBoard(info);
  await seed(request, board);
  await open(page, board);
  const note = page.locator('[data-id="note"] .content');
  await note.dblclick();
  await expect(note).toHaveAttribute('contenteditable', 'plaintext-only');
  expect(await selection(page)).toBe('Editable and copyable text');
  await page.keyboard.insertText('Changed note text');
  await page.keyboard.press('ControlOrMeta+a');
  expect(await selection(page)).toBe('Changed note text');
  await page.keyboard.press('Escape');
  const preview = page.frameLocator('[data-id="preview"] iframe');
  await preview.locator('p').dblclick();
  expect(await preview.locator('p').evaluate(() => window.getSelection().toString())).not.toBe('');
  await preview.locator('input').fill('Still editable');
  await expect(preview.locator('input')).toHaveValue('Still editable');
});
