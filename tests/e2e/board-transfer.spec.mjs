import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { agentAdd, newBoard, open, state, TEST_PORT } from './helpers.mjs';

test('exports a board and opens an imported copy from the board picker', async ({ page, request }, info) => {
  const board = newBoard(info);
  await agentAdd(request, board, [
    { id: 'frame', type: 'frame', x: 100, y: 100, w: 800, h: 500, text: 'Design review' },
    { id: 'note', type: 'note', parent: 'frame', x: 30, y: 45, text: 'Original note' },
    { id: 'line', type: 'arrow', from: 'note', to: { x: 500, y: 300 } },
    { id: 'stroke', type: 'draw', points: [[420, 315], [540, 336]] },
    { id: 'image', type: 'image', parent: 'frame', x: 290, y: 45, path: 'tests/fixtures/dot.png' },
    { id: 'html', type: 'html', files: { 'index.html': '<p>Artifact content</p>' } },
  ], 'you');
  await request.post(`/api/boards/meta?board=${board}`, { data: { workdir: process.cwd() } });
  await request.post(`/api/tasks?board=${board}`, { data: { agent: 'codex', prompt: 'Private thread', dispatch: false } });
  await open(page, board);

  const picker = page.locator('#boardPicker');
  const downloadEvent = page.waitForEvent('download');
  await picker.selectOption({ label: 'Export current board' });
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(`${board}.jdraw.json`);
  const contents = await readFile(await download.path());
  const exported = JSON.parse(contents.toString('utf8'));
  const image = (await state(request, board)).elements.find((el) => el.id === 'image');
  const png = await readFile('tests/fixtures/dot.png');
  expect(exported.assets[image.src.slice('/assets/'.length)]).toBe(png.toString('base64'));
  expect(exported).not.toHaveProperty('meta');
  expect(exported).not.toHaveProperty('tasks');

  const chooserEvent = page.waitForEvent('filechooser');
  await picker.selectOption({ label: 'Import board…' });
  await page.getByRole('button', { name: 'Choose file…' }).click();
  await (await chooserEvent).setFiles({ name: download.suggestedFilename(), mimeType: 'application/json', buffer: contents });
  await expect(page).toHaveURL(new RegExp(`\\?board=${board}-2$`));
  await expect(page.getByText('Original note', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-id="image"] img')).toHaveJSProperty('naturalWidth', 4);
  const restored = await state(request, `${board}-2`);
  expect(restored.elements).toEqual((await state(request, board)).elements);
  expect(restored.tasks).toEqual([]);
  expect(restored.meta).toEqual({});
});

test('restores an exported image on a fresh server', async ({ request, playwright }, info) => {
  const board = newBoard(info);
  const path = 'tests/fixtures/dot.png';
  const original = await readFile(path);
  await agentAdd(request, board, [{ id: 'image', type: 'image', path }]);
  const [image] = (await state(request, board)).elements;
  expect(image.src).toMatch(/^\/assets\//);
  const exported = await request.get(`/api/boards/export?board=${board}`);
  await expect(exported).toBeOK();

  const dataDir = await mkdtemp(info.outputPath('destination-'));
  const port = TEST_PORT + 2 + info.parallelIndex;
  const destination = await playwright.request.newContext({ baseURL: `http://127.0.0.1:${port}` });
  const server = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env, JDRAW_HOST: '127.0.0.1', JDRAW_PORT: String(port), JDRAW_ARTIFACT_PORT: '0',
      JDRAW_DATA: dataDir, JDRAW_CONFIG: 'tests/fixtures/jdraw.config.json',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(server, 'close');
  try {
    let startup = '';
    server.stdout.on('data', chunk => { startup += chunk; });
    await expect.poll(() => startup).toContain(`(data: ${dataDir})`);
    expect((await destination.get(image.src)).status()).toBe(404);

    const imported = await destination.post('/api/boards/import', { data: await exported.body() });
    expect(imported.status()).toBe(201);
    expect(await imported.json()).toEqual({ board });
    const restored = await state(destination, board);
    expect(restored.elements).toEqual([expect.objectContaining({ id: 'image', type: 'image', src: image.src })]);
    const asset = await destination.get(restored.elements[0].src);
    await expect(asset).toBeOK();
    expect(await asset.body()).toEqual(original);
  } finally {
    server.kill();
    await closed;
    await destination.dispose();
  }
});

test('reports an invalid import without creating a partial board', async ({ page, request }, info) => {
  const board = newBoard(info);
  await open(page, board);
  const chooserEvent = page.waitForEvent('filechooser');
  await page.locator('#boardPicker').selectOption({ label: 'Import board…' });
  await page.getByRole('button', { name: 'Choose file…' }).click();
  await (await chooserEvent).setFiles({
    name: 'invalid.jdraw.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      format: 'jdraw-board', version: 1, name: `${board}-invalid`, assets: {},
      elements: [{ id: 'one', type: 'note', x: 0, y: 0, w: 200, h: 100 }, { id: 'two', type: 'draw' }],
    })),
  });
  await expect(page.getByText('Import failed. Board file has an invalid drawing')).toBeVisible();
  expect((await (await request.get('/api/boards')).json()).boards).not.toContain(`${board}-invalid`);
  await expect(page.locator('#boardPicker')).toHaveValue(board);
});
