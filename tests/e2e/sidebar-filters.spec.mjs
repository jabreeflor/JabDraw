import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, agentTool } from './helpers.mjs';

// A small board with a bit of everything, made by three different authors.
async function seed(request, board) {
  const [frame] = await agentAdd(request, board, [{ type: 'frame', x: 0, y: 0, w: 600, h: 400, text: 'Checkout' }], 'you');
  const mine = await agentAdd(request, board, [
    { type: 'note', x: 40, y: 60, w: 160, h: 100, text: 'Pay button', parent: frame.id, color: 'yellow' },
    { type: 'rect', x: 1000, y: 0, w: 200, h: 100, text: 'Cart box' },
  ], 'you');
  const claudes = await agentAdd(request, board, [
    { type: 'note', x: 1000, y: 300, w: 160, h: 100, text: 'Claude idea', color: 'pink' },
    { type: 'text', x: 1000, y: 600, text: 'Claude heading' },
  ], 'claude');
  const codexes = await agentAdd(request, board, [
    { type: 'html', x: 1400, y: 0, w: 300, h: 200, text: 'Codex demo', html: '<p>hi</p>' },
    { type: 'arrow', from: mine[1].id, to: claudes[0].id },
  ], 'codex');
  return { frame, mine, claudes, codexes };
}

const rows = (page) => page.locator('#sbOutline li');
const chip = (page, key) => page.locator(`#sbFilters [data-f="${key}"]`);

test.describe('sidebar filters', () => {
  test('type chips show what is on the board with counts, and combine as OR', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await open(page, board, { sidebar: true });

    await expect(page.locator('#sbFilters')).toBeHidden();
    await page.click('#sbFiltersBtn');
    await expect(page.locator('#sbFilters')).toBeVisible();
    await expect(page.locator('#sbFiltersBtn')).toHaveAttribute('aria-expanded', 'true');

    // Only groups present on the board appear: no Media chip here.
    await expect(chip(page, 'type:notes')).toContainText('Notes2');
    await expect(chip(page, 'type:shapes')).toContainText('Shapes1');
    await expect(chip(page, 'type:artifacts')).toContainText('Artifacts1');
    await expect(chip(page, 'type:lines')).toContainText('Lines1');
    await expect(chip(page, 'type:media')).toHaveCount(0);

    await chip(page, 'type:notes').click();
    await expect(chip(page, 'type:notes')).toHaveAttribute('aria-pressed', 'true');
    // The frame stays as dimmed context above the note inside it.
    await expect(rows(page)).toHaveText(['Checkout1', 'Pay button', 'Claude idea']);
    await expect(page.locator('#sbOutline li.ctx')).toHaveText('Checkout1');
    await expect(page.locator('#sbFilter')).toHaveValue('');
    await expect(page.locator('#sbFiltersN')).toHaveText('1');
    await expect(page.locator('#sbShown')).toHaveText('2 of 6 shown');

    await chip(page, 'type:shapes').click();
    await expect(rows(page)).toHaveText(['Checkout1', 'Pay button', 'Cart box', 'Claude idea']);
    await expect(page.locator('#sbFiltersN')).toHaveText('2');
  });

  test('Lines reveals arrows that are normally hidden from the outline', async ({ page, request }, info) => {
    const board = newBoard(info);
    const { codexes } = await seed(request, board);
    await open(page, board, { sidebar: true });
    await expect(page.locator(`#sbOutline li[data-id="${codexes[1].id}"]`)).toHaveCount(0);
    await page.click('#sbFiltersBtn');
    await chip(page, 'type:lines').click();
    await expect(rows(page)).toHaveText(['Arrow']);
    await page.click(`#sbOutline li[data-id="${codexes[1].id}"]`);
    await expect(page.locator(`#sbOutline li[data-id="${codexes[1].id}"]`)).toHaveClass(/sel/);
  });

  test('author chips filter by who made it, and AND with type and text', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await open(page, board, { sidebar: true });
    await page.click('#sbFiltersBtn');

    // You first, then by count; avatars use the agent's look.
    await expect(page.locator('#sbFilters [data-f^="author:"] .nm')).toHaveText(['You', 'claude', 'codex']);
    await expect(page.locator('#sbFilters [data-f^="author:"] .n')).toHaveText(['3', '2', '1']);
    await expect(chip(page, 'author:claude').locator('.av-claude')).toBeVisible();

    await chip(page, 'author:claude').click();
    await expect(rows(page)).toHaveText(['Claude idea', 'Claude heading']);

    await chip(page, 'type:notes').click();
    await expect(rows(page)).toHaveText(['Claude idea']);

    await chip(page, 'author:codex').click();
    await chip(page, 'type:notes').click();
    await expect(rows(page)).toHaveText(['Codex demo', 'Claude idea', 'Claude heading']);

    await page.fill('#sbFilter', 'heading');
    await expect(rows(page)).toHaveText(['Claude heading']);
    await expect(page.locator('#sbShown')).toHaveText('1 of 6 shown');
  });

  test('Selected and Agent edits quick toggles', async ({ page, request }, info) => {
    const board = newBoard(info);
    const { mine, claudes } = await seed(request, board);
    await open(page, board, { sidebar: true });
    await page.click('#sbFiltersBtn');

    await page.click(`#sbOutline li[data-id="${mine[1].id}"]`);
    await chip(page, 'sel').click();
    await expect(rows(page)).toHaveText(['Cart box']);
    await expect(chip(page, 'sel')).toContainText('Selected1');
    await chip(page, 'sel').click();

    // Agent edits: what agents made or changed recently, not what you made.
    await chip(page, 'recent').click();
    await expect(rows(page)).toHaveText(['Codex demo', 'Claude idea', 'Claude heading']);
    // An agent changing your box puts it on the list; you editing an agent's note takes it off.
    await agentTool(request, 'canvas_update', { board, updates: [{ id: mine[1].id, color: 'blue' }] }, 'claude');
    await agentTool(request, 'canvas_update', { board, updates: [{ id: claudes[0].id, text: 'My idea now' }] }, 'you');
    await expect(rows(page)).toHaveText(['Cart box', 'Codex demo', 'Claude heading']);
    await expect(chip(page, 'recent')).toContainText('Agent edits3');
  });

  test('empty state, clear, and remembering chips per board', async ({ page, request }, info) => {
    const board = newBoard(info), other = `${board}-b`;
    await seed(request, board);
    await agentAdd(request, other, [{ type: 'note', x: 0, y: 0, text: 'other board note' }], 'you');
    await open(page, board, { sidebar: true });
    await page.click('#sbFiltersBtn');

    await chip(page, 'author:codex').click();
    await page.fill('#sbFilter', 'zzz');
    await expect(rows(page)).toHaveText(['Nothing matches these filters.']);
    // Tucked away, the status line still says which filters are on.
    await page.click('#sbFiltersBtn');
    await expect(page.locator('#sbShown')).toHaveText('0 of 6 · codex');
    await page.click('#sbClear');
    await expect(page.locator('#sbFilter')).toHaveValue('');
    await expect(rows(page)).toHaveCount(6);
    await expect(page.locator('#sbActive')).toBeHidden();
    await expect(page.locator('#sbFiltersN')).toHaveText('');

    // Chips and the panel's open state survive a reload; the text filter does not.
    await page.click('#sbFiltersBtn');
    await chip(page, 'type:notes').click();
    await page.click('#sbFiltersBtn');
    await page.fill('#sbFilter', 'pay');
    await page.reload();
    await expect(page.locator('#sbConn.ok')).toBeVisible();
    await expect(page.locator('#sbFilters')).toBeHidden();
    await expect(page.locator('#sbFilter')).toHaveValue('');
    await expect(page.locator('#sbFiltersN')).toHaveText('1');
    await page.click('#sbFiltersBtn');
    await expect(chip(page, 'type:notes')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows(page)).toHaveText(['Checkout1', 'Pay button', 'Claude idea']);

    // The status line's Clear resets them.
    await page.click('#sbClear');
    await expect(rows(page)).toHaveCount(6);
    await chip(page, 'type:notes').click();

    // Another board has its own filters.
    await page.click(`#sbBoards li[data-board="${other}"]`);
    await expect(page).toHaveURL(new RegExp(`board=${other}$`));
    await expect(rows(page)).toHaveText(['other board note']);
    await expect(page.locator('#sbFilters')).toBeHidden();
    await expect(page.locator('#sbFiltersN')).toHaveText('');
  });
});
