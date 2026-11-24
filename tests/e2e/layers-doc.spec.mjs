import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, docLines } from './helpers.mjs';

// Layers reads the board as a document: the big text at the top is the title and the
// text under it a lede; stacks of things become sections (top item = heading, the rest
// bullets); frames are sections holding what's inside them; artifacts and labelled
// arrows are lines of their own. Top to bottom by rows, left to right within a row.
async function seed(request, board) {
  const [title, lede] = await agentAdd(request, board, [
    { type: 'text', x: 0, y: 0, w: 700, text: 'Plan for Q4', fontSize: 40 },
    { type: 'text', x: 0, y: 70, w: 700, text: 'Ship the thing', fontSize: 18 },
  ], 'you');
  // A row of cards at slightly different heights, a stack under the first one.
  const [alpha, beta, gamma, a1, a2, demo] = await agentAdd(request, board, [
    { type: 'note', x: 0, y: 200, w: 200, h: 120, color: 'yellow', text: 'Alpha\nfirst idea body' },
    { type: 'note', x: 300, y: 215, w: 200, h: 120, color: 'blue', text: 'Beta' },
    { type: 'note', x: 600, y: 190, w: 200, h: 120, color: 'green', text: 'Gamma' },
    { type: 'note', x: 0, y: 340, w: 200, h: 100, text: 'Alpha one\ndetail' },
    { type: 'note', x: 0, y: 460, w: 200, h: 100, text: 'Alpha two' },
    { type: 'html', x: 900, y: 200, w: 300, h: 200, text: 'Demo app', html: '<p>demo</p>' },
  ], 'you');
  const [frame] = await agentAdd(request, board, [{ type: 'frame', x: 0, y: 800, w: 500, h: 300, text: 'Screens' }], 'you');
  const [login, later, labelled, bare] = await agentAdd(request, board, [
    { type: 'note', x: 40, y: 60, w: 160, h: 100, text: 'Login', parent: frame.id },
    { type: 'text', x: 0, y: 1300, text: 'Notes for later', fontSize: 24 },
    { type: 'arrow', from: beta.id, to: gamma.id, text: 'leads to' },
    { type: 'arrow', from: alpha.id, to: frame.id },
  ], 'you');
  return { title, lede, alpha, beta, gamma, a1, a2, demo, frame, login, later, labelled, bare };
}
const line = (page, id) => page.locator(`#sbOutline .dl[data-id="${id}"]`);

test.describe('Layers as a doc', () => {
  test('title, lede, sections, bullets, lines and frames, in reading order', async ({ page, request }, info) => {
    const board = newBoard(info);
    const e = await seed(request, board);
    await open(page, board, { sidebar: 'layers' });

    await expect.poll(() => docLines(page)).toEqual([
      'Plan for Q4', 'Ship the thing',
      'Alpha', 'Alpha one', 'Alpha two', 'Beta', 'Gamma', 'Demo app',
      'Beta → Gamma leads to',
      'Screens', 'Login',
      'Notes for later',
    ]);
    await expect(line(page, e.title.id)).toHaveClass(/doc-title/);
    await expect(line(page, e.lede.id)).toHaveClass(/doc-lede/);
    // A stack's top item is a heading with its colour and the rest of its text...
    await expect(line(page, e.alpha.id)).toHaveClass(/doc-h/);
    await expect(line(page, e.alpha.id).locator('.sw')).toBeVisible();
    await expect(line(page, e.alpha.id).locator('p')).toHaveText('first idea body');
    // ...and what's stacked under it are bullets: bold first line, muted rest.
    await expect(line(page, e.a1.id)).toHaveClass(/doc-li/);
    await expect(line(page, e.a1.id).locator('.rest')).toHaveText('detail');
    await expect(page.locator('#sbOutline .doc-sec').filter({ has: page.locator(`.dl[data-id="${e.alpha.id}"]`) }).locator('li')).toHaveCount(2);
    // Artifacts are lines with their type icon; frames are sections with what's inside.
    await expect(line(page, e.demo.id)).toHaveClass(/doc-line/);
    await expect(line(page, e.demo.id).locator('svg')).toBeVisible();
    await expect(line(page, e.frame.id)).toHaveClass(/doc-h/);
    await expect(line(page, e.login.id)).toHaveClass(/doc-li/);
    await expect(line(page, e.later.id)).toHaveClass(/doc-h-text/);
    // The unlabelled arrow is left out.
    await expect(line(page, e.bare.id)).toHaveCount(0);

    // It follows the board live: a note dropped under Gamma becomes its bullet.
    const [g1] = await agentAdd(request, board, [{ type: 'note', x: 600, y: 330, w: 200, h: 100, text: 'Gamma one' }], 'claude');
    await expect(line(page, g1.id)).toHaveClass(/doc-li/);
    await expect(page.locator('#sbOutline .doc-sec').filter({ has: page.locator(`.dl[data-id="${e.gamma.id}"]`) }).locator('li')).toHaveText(['Gamma one']);
  });

  test('clicking a line selects and flies to it; hovering outlines it on the canvas and minimap', async ({ page, request }, info) => {
    const board = newBoard(info);
    const e = await seed(request, board);
    const [far] = await agentAdd(request, board, [{ type: 'rect', x: 5000, y: 3000, w: 200, h: 100, text: 'Way out' }], 'you');
    await open(page, board, { sidebar: 'layers' });

    // Hover: an outline over the element on the canvas, and on the minimap.
    await line(page, e.a1.id).hover();
    await expect(line(page, e.a1.id)).toHaveClass(/hover/);
    const hb = page.locator('#hoverbox');
    await expect(hb).toBeVisible();
    const [hbBox, elBox] = [await hb.boundingBox(), await page.locator(`#layer [data-id="${e.a1.id}"]`).boundingBox()];
    for (const k of ['x', 'y', 'width', 'height']) expect(Math.abs(hbBox[k] - elBox[k])).toBeLessThan(2);
    await expect(page.locator('#minimap')).toHaveAttribute('data-hover', e.a1.id);
    await page.mouse.move(900, 450);
    await expect(hb).toBeHidden();
    await expect(page.locator('#minimap')).toHaveAttribute('data-hover', '');

    // Click: selects it and brings it into view, clear of the panel.
    await line(page, far.id).click();
    await expect(line(page, far.id)).toHaveClass(/sel/);
    await expect(page.locator('#ctxbar')).toBeVisible();
    await page.waitForTimeout(500);
    const box = await page.locator(`#layer [data-id="${far.id}"]`).boundingBox();
    const sb = await page.locator('#sidebar').boundingBox();
    const vp = page.viewportSize();
    expect(box.x).toBeGreaterThan(sb.x + sb.width);
    expect(box.x + box.width).toBeLessThan(vp.width);
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThan(vp.height);

    // Selecting on the canvas highlights the line in the doc.
    // Fit everything in view (the doc panel stays open), then click Beta on the canvas.
    await page.locator('#stage').click({ position: { x: 1300, y: 120 } });
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(500);
    await page.locator(`#layer [data-id="${e.beta.id}"]`).click();
    await expect(line(page, e.beta.id)).toHaveClass(/sel/);
    await expect(line(page, far.id)).not.toHaveClass(/sel/);
  });

  test('filters hide lines that do not match and keep their section heading, dimmed', async ({ page, request }, info) => {
    const board = newBoard(info);
    const e = await seed(request, board);
    await open(page, board, { sidebar: 'layers' });

    await page.fill('#sbFilter', 'one');
    await expect.poll(() => docLines(page)).toEqual(['~Alpha', 'Alpha one']);
    await expect(line(page, e.alpha.id)).toHaveClass(/ctx/);
    await expect(page.locator('#sbShown')).toHaveText('1 of 12 shown');

    await page.fill('#sbFilter', 'login');
    await expect.poll(() => docLines(page)).toEqual(['~Screens', 'Login']);

    await page.fill('#sbFilter', '');
    await page.click('#sbFiltersBtn');
    await page.click('#sbFilters [data-f="type:artifacts"]');
    await expect.poll(() => docLines(page)).toEqual(['Demo app']);
    await page.click('#sbFilters [data-f="type:text"]');
    await expect.poll(() => docLines(page)).toEqual(['Plan for Q4', 'Ship the thing', 'Demo app', 'Notes for later']);

    await page.fill('#sbFilter', 'zzz');
    await expect(page.locator('#sbOutline .empty')).toHaveText('Nothing matches these filters.');
    await page.click('#sbClear');
    await expect.poll(async () => (await docLines(page)).length).toBe(12);
  });

  test('Copy as Markdown copies the doc', async ({ page, context, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, board, { sidebar: 'layers' });
    await expect(page.locator('#sbCopyMd')).toBeVisible();

    await page.click('#sbCopyMd');
    await expect(page.locator('#toast')).toHaveText('Copied as Markdown');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe([
      '# Plan for Q4', '', 'Ship the thing', '',
      '## Alpha', '', 'first idea body', '',
      '- **Alpha one** detail', '- **Alpha two**', '',
      '## Beta', '', '## Gamma', '',
      '- Demo app (Artifact)', '- Beta → Gamma: leads to', '',
      '## Screens', '', '- **Login**', '',
      '## Notes for later', '',
    ].join('\n'));

    // With filters on it copies what the filters show.
    await page.fill('#sbFilter', 'alpha');
    await page.click('#sbCopyMd');
    await expect(page.locator('#toast')).toHaveText(/what the filters show/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('## Alpha\n\nfirst idea body\n\n- **Alpha one** detail\n- **Alpha two**\n');

    // The button only belongs to Layers.
    await page.click('#rail [data-section="boards"]');
    await expect(page.locator('#sbCopyMd')).toBeHidden();
  });
});
