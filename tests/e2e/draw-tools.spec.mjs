import { test, expect } from '@playwright/test';
import { newBoard, open, elements, waitForElements, agentAdd } from './helpers.mjs';

async function drag(page, from, to, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

test.describe('tldraw-style draw tools', () => {
  test('D shortcut opens draw tool & floating style panel; draws organic colored/sized/dashed/filled strokes and dots', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);

    // D activates draw tool and opens the floating style panel
    await page.keyboard.press('d');
    await expect(page.locator('#toolbar [data-tool="pen"]')).toHaveClass(/on/);
    await expect(page.locator('#drawPanel')).toBeVisible();
    await expect(page.locator('#dpTitle')).toHaveText('Draw');

    // Pick blue color, L size, and draw a freehand curve
    await page.locator('#dpColors [data-draw-color="blue"]').click();
    await page.locator('#dpSize [data-draw-size="l"]').click();
    await page.mouse.move(320, 260);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(320 + i * 18, 260 + Math.sin(i * 0.6) * 45);
    }
    await page.mouse.up();

    const [curve] = await waitForElements(request, board, 'draw', 1);
    expect(curve.color).toBe('blue');
    expect(curve.size).toBe('l');
    expect(curve.dash).toBe('draw');
    const curveG = page.locator(`#lines g[data-id="${curve.id}"]`);
    await expect(curveG.locator('path.vis-outline')).toHaveCount(1);

    // Single click leaves a clean ink dot (does not spawn text on rapid double-click)
    await page.mouse.click(260, 260);
    const afterDot = await waitForElements(request, board, 'draw', 2);
    expect(afterDot).toHaveLength(2);
    expect(await elements(request, board, 'text')).toHaveLength(0);

    // Switch to dashed style & red color, draw a stroke
    await page.locator('#dpColors [data-draw-color="red"]').click();
    await page.locator('#dpDash [data-draw-dash="dashed"]').click();
    await drag(page, { x: 320, y: 380 }, { x: 540, y: 380 }, 10);
    const afterDashed = await waitForElements(request, board, 'draw', 3);
    const dashed = afterDashed.find((e) => e.dash === 'dashed');
    expect(dashed.color).toBe('red');
    await expect(page.locator(`#lines g[data-id="${dashed.id}"] path.vis`)).toHaveAttribute('stroke-dasharray', /\d/);

    // Switch to semi fill & green color and draw a closed loop
    await page.locator('#dpDash [data-draw-dash="draw"]').click();
    await page.locator('#dpColors [data-draw-color="green"]').click();
    await page.locator('#dpFill [data-draw-fill="semi"]').click();
    await page.mouse.move(660, 240);
    await page.mouse.down();
    await page.mouse.move(780, 240, { steps: 6 });
    await page.mouse.move(780, 360, { steps: 6 });
    await page.mouse.move(660, 360, { steps: 6 });
    await page.mouse.move(664, 244, { steps: 6 });
    await page.mouse.up();

    const afterLoop = await waitForElements(request, board, 'draw', 4);
    const loop = afterLoop.find((e) => e.fill === 'semi');
    expect(loop.closed).toBe(true);
    await expect(page.locator(`#lines g[data-id="${loop.id}"] path.draw-fill`)).toHaveCount(1);

    // Survives reload with exact styles intact
    await page.reload();
    await expect(page.locator(`#lines g[data-id="${loop.id}"] path.draw-fill`)).toHaveCount(1);
    await expect(page.locator(`#lines g[data-id="${curve.id}"] path.vis-outline`)).toHaveCount(1);
  });

  test('Shift+drag draws straight lines and Shift+click chains connected straight segments', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await page.keyboard.press('d');

    // Shift+drag straight horizontal line
    await page.keyboard.down('Shift');
    await drag(page, { x: 300, y: 300 }, { x: 520, y: 300 }, 8);
    // Shift+click connects from end of first stroke down to (520, 440)
    await page.mouse.click(520, 440);
    await page.keyboard.up('Shift');

    const strokes = await waitForElements(request, board, 'draw', 2);
    const [first, second] = strokes.sort((a, b) => a.createdAt - b.createdAt);
    // First stroke is collinear along y
    const y0 = first.points[0][1];
    for (const p of first.points) expect(Math.abs(p[1] - y0)).toBeLessThan(1.5);
    // Second stroke starts right where the first ended
    const firstEnd = first.points.at(-1);
    expect(Math.hypot(second.points[0][0] - firstEnd[0], second.points[0][1] - firstEnd[1])).toBeLessThan(2);
    expect(Math.abs(second.points.at(-1)[1] - second.points[0][1])).toBeGreaterThan(100);
  });

  test('highlighter tool (K) draws translucent wide strokes with dedicated style memory', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);

    await page.keyboard.press('k');
    await expect(page.locator('#toolbar [data-tool="highlight"]')).toHaveClass(/on/);
    await expect(page.locator('#dpTitle')).toHaveText('Highlight');
    await expect(page.locator('#drawPanel [data-dp-sec="fill"]')).toBeHidden();
    await expect(page.locator('#drawPanel [data-dp-sec="dash"]')).toBeHidden();

    await page.locator('#dpColors [data-draw-color="yellow"]').click();
    await page.locator('#dpSize [data-draw-size="l"]').click();
    await drag(page, { x: 340, y: 320 }, { x: 620, y: 320 }, 10);

    const [hl] = await waitForElements(request, board, 'draw', 1);
    expect(hl.brush).toBe('highlight');
    expect(hl.color).toBe('yellow');
    expect(hl.size).toBe('l');
    expect(hl.opacity).toBeCloseTo(0.42, 1);
    const g = page.locator(`#lines g[data-id="${hl.id}"]`);
    await expect(g).toHaveClass(/is-highlight/);
    await expect(g.locator('path.vis')).toHaveAttribute('stroke-width', '30');
  });

  test('eraser tool (E) sweeps across strokes with preview and erases in a single undoable batch', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);

    // Draw two parallel strokes
    await page.keyboard.press('d');
    await drag(page, { x: 350, y: 260 }, { x: 550, y: 260 }, 8);
    await drag(page, { x: 350, y: 340 }, { x: 550, y: 340 }, 8);
    const strokes = await waitForElements(request, board, 'draw', 2);

    // Switch to Eraser (E) and sweep vertically across both strokes
    await page.keyboard.press('e');
    await expect(page.locator('#toolbar [data-tool="eraser"]')).toHaveClass(/on/);
    await expect(page.locator('#drawPanel')).toBeHidden();

    await page.mouse.move(450, 220);
    await page.mouse.down();
    await page.mouse.move(450, 390, { steps: 10 });
    // Both strokes show dimmed preview while sweeping
    for (const s of strokes) {
      await expect(page.locator(`#lines g[data-id="${s.id}"]`)).toHaveClass(/erasing/);
    }
    await page.mouse.up();

    await expect.poll(async () => (await elements(request, board, 'draw')).length).toBe(0);

    // Single undo brings BOTH erased strokes back
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await elements(request, board, 'draw')).length).toBe(2);
  });

  test('selecting a drawing shows style panel for live restyling and supports corner handle resizing', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [d] = await agentAdd(request, board, [{
      type: 'draw',
      points: [[0, 0], [160, 0], [160, 100], [0, 100], [4, 4]],
      color: 'black',
      size: 'm',
      dash: 'draw',
    }], 'you');
    await open(page, board);

    // Click the stroke to select it
    const g = page.locator(`#lines g[data-id="${d.id}"]`);
    const box = await g.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 4);

    await expect(page.locator('#drawPanel')).toBeVisible();
    await expect(page.locator('#dpTitle')).toHaveText('Drawing');
    await expect(page.locator('.handle.se')).toBeVisible();

    // Restyle via panel: purple + XL + dotted + semi fill
    await page.locator('#dpColors [data-draw-color="purple"]').click();
    await page.locator('#dpSize [data-draw-size="xl"]').click();
    await page.locator('#dpDash [data-draw-dash="dotted"]').click();
    await page.locator('#dpFill [data-draw-fill="semi"]').click();

    await expect.poll(async () => {
      const [cur] = await elements(request, board, 'draw');
      return `${cur.color}:${cur.size}:${cur.dash}:${cur.fill}:${!!cur.closed}`;
    }).toBe('purple:xl:dotted:semi:true');

    // Resize via SE corner handle
    const handle = await page.locator('.handle.se').boundingBox();
    await drag(page, { x: handle.x + 5, y: handle.y + 5 }, { x: handle.x + 125, y: handle.y + 65 }, 8);

    await expect.poll(async () => {
      const [cur] = await elements(request, board, 'draw');
      const xs = cur.points.map((p) => p[0]);
      return Math.max(...xs) - Math.min(...xs);
    }).toBeGreaterThan(240);
  });
});
