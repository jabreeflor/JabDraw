import { test, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { newBoard, open, elements, agentAdd, agentTool, centerOf, ARTIFACT_ORIGIN } from './helpers.mjs';

const counterApp = {
  'index.html': '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1 id="n">0</h1><button id="b">+1</button><input id="t" placeholder="type"><script type="module" src="app.js"></script></body></html>',
  'style.css': 'body{font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0} h1{color:rgb(200, 0, 0)}',
  'app.js': 'let n = +localStorage.n || 0; const h = document.getElementById("n"); h.textContent = n;\n'
    + 'document.getElementById("b").onclick = () => { h.textContent = ++n; localStorage.n = n; };',
};

async function addCounter(request, board, extra = {}) {
  const [a] = await agentAdd(request, board, [{ type: 'html', id: 'app', x: 0, y: 0, w: 420, h: 300, text: 'Counter', files: counterApp, ...extra }]);
  return a;
}
const frameOf = (page, id) => page.frameLocator(`[data-id="${id}"] iframe`);

test.describe('artifacts', () => {
  test('a multi-file artifact loads its own css and js and is interactive', async ({ page, request }, info) => {
    const board = newBoard(info);
    const a = await addCounter(request, board);
    await open(page, board);
    const f = frameOf(page, a.id);
    await expect(f.locator('h1')).toHaveCSS('color', 'rgb(200, 0, 0)'); // style.css loaded
    await f.locator('#b').click();
    await f.locator('#b').click();
    await expect(f.locator('#n')).toHaveText('2'); // app.js (an ES module) ran and handles clicks
    await f.locator('#t').fill('typing works');
    await expect(f.locator('#t')).toHaveValue('typing works');

    await page.reload(); // localStorage belongs to the artifact's own origin and survives
    await expect(frameOf(page, a.id).locator('#n')).toHaveText('2');
  });

  test('moving an artifact by its header keeps its state', async ({ page, request }, info) => {
    const board = newBoard(info);
    const a = await addCounter(request, board);
    await open(page, board);
    const f = frameOf(page, a.id);
    await f.locator('#t').fill('keep me');
    const title = await page.locator(`[data-id="${a.id}"] .chrome .label`).boundingBox();
    await page.mouse.move(title.x + 10, title.y + 5);
    await page.mouse.down();
    await page.mouse.move(title.x + 210, title.y + 85, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await elements(request, board, 'html'))[0].x).toBeGreaterThan(100);
    await expect(f.locator('#t')).toHaveValue('keep me'); // not reloaded by the move
  });

  test('errors in an artifact show on it and reach agents through canvas_read', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [a] = await agentAdd(request, board, [{ type: 'html', x: 0, y: 0, w: 300, h: 200, html: '<p>broken</p><script>console.warn("careful"); missingFn()</script>' }]);
    await open(page, board);
    await expect(page.locator(`[data-id="${a.id}"] .errs`)).toHaveText('1 error');
    await expect.poll(async () => (await agentTool(request, 'canvas_read', { board, ids: [a.id] })).elements[0].console?.join('\n') || '')
      .toMatch(/error: Uncaught ReferenceError: missingFn is not defined[\s\S]*|warn: careful/);
    const log = (await agentTool(request, 'canvas_read', { board, ids: [a.id] })).elements[0].console.join('\n');
    expect(log).toContain('missingFn is not defined');
    expect(log).toContain('warn: careful');

    // Fixing it reloads the artifact and clears its errors.
    await agentTool(request, 'canvas_update', { board, updates: [{ id: a.id, html: '<p id="ok">fixed</p>' }] });
    await expect(frameOf(page, a.id).locator('#ok')).toHaveText('fixed');
    await expect(page.locator(`[data-id="${a.id}"] .errs`)).toBeHidden();
    expect((await agentTool(request, 'canvas_read', { board, ids: [a.id] })).elements[0].console).toBeUndefined();
  });

  test('an artifact runs on its own origin and cannot touch the canvas', async ({ page, request }, info) => {
    const board = newBoard(info);
    const attack = `<script>
      const tries = [
        fetch('http://localhost:4790/api/ops?board=${board}', { method: 'POST', body: JSON.stringify({ ops: [{ op: 'delete', id: 'victim' }] }) }),
        fetch('http://localhost:4790/api/ops?board=${board}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'delete', id: 'victim' }] }) }),
      ];
      Promise.allSettled(tries).then((r) => { document.body.dataset.done = r.map((x) => x.status + ':' + (x.value && x.value.status)).join(','); });
      try { parent.document.title; document.body.dataset.parent = 'readable'; } catch { document.body.dataset.parent = 'blocked'; }
    </script>`;
    await agentAdd(request, board, [{ type: 'note', id: 'victim', x: 0, y: 300, text: 'do not delete me' }]);
    const [a] = await agentAdd(request, board, [{ type: 'html', x: 0, y: 0, w: 300, h: 200, html: attack }]);
    await open(page, board);
    const body = frameOf(page, a.id).locator('body');
    await expect(body).toHaveAttribute('data-done', /.+/);
    await expect(body).toHaveAttribute('data-parent', 'blocked');
    expect(await frameOf(page, a.id).locator('body').evaluate(() => location.origin)).toBe(ARTIFACT_ORIGIN);
    expect((await elements(request, board)).some((e) => e.id === 'victim')).toBeTruthy();
  });

  test('a folder on disk is served as an artifact, without escaping the folder', async ({ page, request }, info) => {
    const board = newBoard(info);
    const dir = mkdtempSync(join(tmpdir(), 'jdraw-dir-'));
    mkdirSync(join(dir, 'js'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><body><p id="m">loading</p><script src="js/main.js"></script></body>');
    writeFileSync(join(dir, 'js', 'main.js'), 'document.getElementById("m").textContent = "from a folder"');
    const [a] = await agentAdd(request, board, [{ type: 'html', x: 0, y: 0, w: 300, h: 200, dir }]);
    await open(page, board);
    await expect(frameOf(page, a.id).locator('#m')).toHaveText('from a folder');
    const escape = await request.get(`${ARTIFACT_ORIGIN}/a/${board}/${a.id}/..%2F..%2F..%2F..%2Fetc%2Fhosts`);
    expect([403, 404]).toContain(escape.status());
  });

  test('the header renames, opens in a tab and reloads', async ({ page, request }, info) => {
    const board = newBoard(info);
    const a = await addCounter(request, board);
    await open(page, board);
    const node = page.locator(`[data-id="${a.id}"]`);
    await node.locator('.chrome .label').dblclick();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Counter v2');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await elements(request, board, 'html'))[0].text).toBe('Counter v2');

    await node.hover();
    const [popup] = await Promise.all([page.waitForEvent('popup'), node.locator('[data-ax="open"]').click()]);
    await expect(popup).toHaveURL(`${ARTIFACT_ORIGIN}/a/${board}/${a.id}/`);
    await expect(popup.locator('#b')).toBeVisible();
    await popup.close();

    const f = frameOf(page, a.id);
    await f.locator('#t').fill('gone after reload');
    await node.locator('[data-ax="reload"]').click();
    await expect(f.locator('#t')).toHaveValue('');
  });

  test('artifacts take the mouse only when it makes sense', async ({ page, request }, info) => {
    const board = newBoard(info);
    const a = await addCounter(request, board);
    await open(page, board);
    const iframe = page.locator(`[data-id="${a.id}"] iframe`);
    const pe = () => iframe.evaluate((el) => getComputedStyle(el).pointerEvents);
    expect(await pe()).toBe('auto');
    await page.keyboard.down('Space');
    expect(await pe()).toBe('none'); // panning
    await page.keyboard.up('Space');
    expect(await pe()).toBe('auto');
    await page.keyboard.press('r');
    expect(await pe()).toBe('none'); // drawing with another tool
    await page.keyboard.press('v');
    expect(await pe()).toBe('auto');
  });

  test('pinch-zooming over an artifact zooms the canvas', async ({ page, request }, info) => {
    const board = newBoard(info);
    const a = await addCounter(request, board);
    await open(page, board);
    const before = await page.locator('#zoomLabel').textContent();
    await frameOf(page, a.id).locator('body').evaluate((b) => b.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, clientX: 100, clientY: 100, bubbles: true, cancelable: true })));
    await expect(page.locator('#zoomLabel')).not.toHaveText(before);
  });

  test('video from a local file plays on the canvas', async ({ page, request }, info) => {
    const board = newBoard(info);
    const path = fileURLToPath(new URL('../fixtures/clip.mp4', import.meta.url));
    const [v] = await agentAdd(request, board, [{ type: 'video', x: 0, y: 0, w: 320, h: 180, path, loop: true, muted: true, text: 'Demo' }]);
    await open(page, board);
    const video = page.locator(`[data-id="${v.id}"] video`);
    await expect(page.locator(`[data-id="${v.id}"] .chrome .label`)).toHaveText('Demo');
    await video.evaluate((el) => el.play());
    await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeGreaterThan(0.2);
    expect(await video.evaluate((el) => el.loop && el.muted && el.controls)).toBe(true);
  });
});
