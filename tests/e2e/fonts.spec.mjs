import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, agentTool, elements } from './helpers.mjs';

// Canvas text is hand-drawn by default (self-hosted Patrick Hand), each element can
// switch to sans / serif / mono from the selection bar, and the UI chrome stays sans.
const family = (page, sel) => page.locator(sel).first().evaluate((n) => getComputedStyle(n).fontFamily);
const isDraw = (f) => /Patrick Hand/.test(f);

async function seed(request, board) {
  return agentAdd(request, board, [
    { type: 'note', id: 'n1', x: 0, y: 0, text: 'A sticky note', color: 'yellow' },
    { type: 'text', id: 't1', x: 0, y: -120, text: 'A heading' },
    { type: 'rect', id: 'r1', x: 300, y: 0, text: 'A shape' },
    { type: 'frame', id: 'f1', x: -100, y: 300, w: 600, h: 300, text: 'A frame' },
    { type: 'arrow', id: 'a1', from: 'n1', to: 'r1', text: 'an arrow' },
    { type: 'html', id: 'h1', x: 700, y: 0, w: 300, h: 200, text: 'An artifact', html: '<p>hi</p>' },
  ], 'you');
}

test.describe('fonts', () => {
  test('the bundled hand-drawn font loads and is the default for canvas text', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await open(page, board);
    await expect(page.locator('.el[data-id="n1"]')).toBeVisible();
    // It is really downloaded from /fonts (no CDN) and ready to draw.
    await expect.poll(() => page.evaluate(async () => {
      await document.fonts.ready;
      return document.fonts.check('16px "Patrick Hand"') && [...document.fonts].some((f) => f.family.includes('Patrick Hand') && f.status === 'loaded');
    })).toBe(true);
    const res = await request.get('/fonts/PatrickHand-Regular-latin.woff2');
    expect(res.ok()).toBe(true);
    expect((await res.body()).subarray(0, 4).toString('latin1')).toBe('wOF2');
    expect((await request.get('/fonts/OFL.txt')).ok()).toBe(true);
    // Vietnamese letters come from Patrick Hand too, not a mid-word fallback to sans.
    expect(await page.evaluate(async () => (await document.fonts.load('16px "Patrick Hand"', 'Tiếng Việt')).some((f) => f.unicodeRange.includes('1EA0')))).toBe(true);

    for (const sel of ['.el[data-id="n1"] .content', '.el[data-id="t1"] .content', '.el[data-id="r1"] .content', '.el[data-id="f1"] > .label', '#lines g[data-id="a1"] text']) {
      expect(isDraw(await family(page, sel)), sel).toBe(true);
    }
    // The text is actually rendered with it, not a fallback.
    expect(await page.evaluate(() => document.fonts.check('16px "Patrick Hand"', 'A sticky note'))).toBe(true);
    // Artifacts are untouched.
    expect(isDraw(await family(page, '.el[data-id="h1"] .chrome .label'))).toBe(false);

    // In-place editing keeps the same font.
    await page.locator('.el[data-id="n1"]').dblclick();
    await expect(page.locator('.el[data-id="n1"] .content[contenteditable="plaintext-only"]')).toBeVisible();
    expect(isDraw(await family(page, '.el[data-id="n1"] .content'))).toBe(true);
    await page.keyboard.press('Escape');
  });

  test('the selection bar picks a font per element, synced and kept across reloads', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await open(page, board);
    await page.locator('.el[data-id="n1"]').click();
    const pick = page.locator('#fontpick');
    await expect(pick).toBeVisible();
    await expect(pick.locator('[data-font="draw"]')).toHaveAttribute('aria-pressed', 'true');

    await pick.locator('[data-font="mono"]').click();
    await expect(pick.locator('[data-font="mono"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.el[data-id="n1"]')).toHaveAttribute('data-font', 'mono');
    expect(await family(page, '.el[data-id="n1"] .content')).toMatch(/monospace/);
    await expect.poll(async () => (await elements(request, board)).find((e) => e.id === 'n1').font).toBe('mono');

    await page.reload();
    await expect(page.locator('#conn.ok')).toBeVisible();
    await expect(page.locator('.el[data-id="n1"]')).toHaveAttribute('data-font', 'mono');
    expect(await family(page, '.el[data-id="n1"] .content')).toMatch(/monospace/);

    // Back to Draw clears the field (missing means draw).
    await page.locator('.el[data-id="n1"]').click();
    await page.locator('#fontpick [data-font="draw"]').click();
    await expect(page.locator('.el[data-id="n1"]')).not.toHaveAttribute('data-font', /.*/);
    await expect.poll(async () => (await elements(request, board)).find((e) => e.id === 'n1').font ?? null).toBe(null);
    expect(isDraw(await family(page, '.el[data-id="n1"] .content'))).toBe(true);

    // Only text-bearing selections show the picker.
    await page.keyboard.press('Escape');
    await page.locator('.el[data-id="h1"] .chrome .label').click();
    await expect(page.locator('#ctxbar')).toBeVisible();
    await expect(pick).toBeHidden();
  });

  test('agents set font through the tools API, and it shows live', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await agentAdd(request, board, [
      { type: 'note', id: 'code', x: 0, y: 0, text: 'const x = 1', font: 'mono' },
      { type: 'text', id: 'quote', x: 0, y: 260, text: 'A quote', font: 'serif' },
      { type: 'rect', id: 'box', x: 300, y: 0, text: 'Box' },
      { type: 'arrow', id: 'ar', from: 'code', to: 'box', text: 'label', font: 'sans' },
    ]);
    await expect(page.locator('.el[data-id="code"]')).toHaveAttribute('data-font', 'mono');
    expect(await family(page, '.el[data-id="code"] .content')).toMatch(/monospace/);
    expect(await family(page, '.el[data-id="quote"] .content')).toMatch(/serif/);
    expect(isDraw(await family(page, '.el[data-id="quote"] .content'))).toBe(false);
    expect(isDraw(await family(page, '#lines g[data-id="ar"] text'))).toBe(false);

    await agentTool(request, 'canvas_update', { board, updates: [{ id: 'box', font: 'sans' }, { id: 'code', font: null }] });
    await expect(page.locator('.el[data-id="box"]')).toHaveAttribute('data-font', 'sans');
    await expect(page.locator('.el[data-id="code"]')).not.toHaveAttribute('data-font', /.*/);
    const read = await agentTool(request, 'canvas_read', { board });
    expect(read.elements.find((e) => e.id === 'box').font).toBe('sans');
    expect(read.elements.find((e) => e.id === 'code').font).toBeUndefined();
    // The field is documented for agents.
    const { guide, tools } = await (await request.get('/api/tools')).json();
    expect(guide).toContain('font: "draw" | "sans" | "serif" | "mono"');
    expect(tools.find((t) => t.name === 'canvas_add').inputSchema.properties.elements.items.properties.font.enum).toEqual(['draw', 'sans', 'serif', 'mono']);
  });

  test('UI chrome is not handwritten', async ({ page, request }, info) => {
    const board = newBoard(info);
    await seed(request, board);
    await open(page, board, { sidebar: 'layers' });
    await page.locator('.el[data-id="n1"]').click();
    await expect(page.locator('#ctxbar')).toBeVisible();
    for (const sel of ['body', '#toolbar', '#ctxbar [data-act="dup"]', '#topbar', '.sidebar', '.sb-doc', '#zoomLabel']) {
      const f = await family(page, sel);
      expect(isDraw(f), `${sel}: ${f}`).toBe(false);
    }
  });
});
