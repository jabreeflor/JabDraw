import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { newBoard, open, elements, waitForElements, agentAdd, centerOf, paste } from './helpers.mjs';

const fixture = (name, type) => ({ name, type, b64: readFileSync(new URL(`../fixtures/${name}`, import.meta.url)).toString('base64') });

test.describe('pasting', () => {
  test('plain text becomes a sticky note', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { text: 'An idea from my clipboard' });
    const [note] = await waitForElements(request, board, 'note');
    expect(note.text).toBe('An idea from my clipboard');
    await expect(page.locator(`[data-id="${note.id}"] .content`)).toHaveText('An idea from my clipboard');
  });

  test('a link becomes a live embed', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { text: 'http://localhost:4790/api/boards' });
    const [embed] = await waitForElements(request, board, 'embed');
    expect(embed.url).toBe('http://localhost:4790/api/boards');
    await expect(page.locator(`[data-id="${embed.id}"] iframe`)).toHaveAttribute('src', embed.url);
    await expect(page.frameLocator(`[data-id="${embed.id}"] iframe`).locator('body')).toContainText('boards');
  });

  test('YouTube, Vimeo and Loom links are turned into their embed form', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    for (const link of ['https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'https://youtu.be/aqz-KE-bpKQ', 'https://vimeo.com/76979871', 'https://www.loom.com/share/abc123']) {
      await paste(page, { text: link });
    }
    const urls = (await waitForElements(request, board, 'embed', 4)).map((e) => e.url).sort();
    expect(urls).toEqual([
      'https://player.vimeo.com/video/76979871',
      'https://www.loom.com/embed/abc123',
      'https://www.youtube.com/embed/aqz-KE-bpKQ',
      'https://www.youtube.com/embed/aqz-KE-bpKQ',
    ]);
  });

  test('a link to a video file becomes a video player', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { text: 'https://example.com/demo.mp4' });
    const [video] = await waitForElements(request, board, 'video');
    expect(video.src).toBe('https://example.com/demo.mp4');
    expect(video.controls).toBe(true);
  });

  test('HTML becomes a running artifact', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { text: '<div id="hi" style="font:20px system-ui">Pasted <b>live</b> HTML</div><script>document.getElementById("hi").dataset.ran = "yes"</script>' });
    const [art] = await waitForElements(request, board, 'html');
    const frame = page.frameLocator(`[data-id="${art.id}"] iframe`);
    await expect(frame.locator('#hi')).toHaveText('Pasted live HTML');
    await expect(frame.locator('#hi')).toHaveAttribute('data-ran', 'yes'); // its script ran
  });

  test('an image file becomes an image, stored as an asset', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { files: [fixture('dot.png', 'image/png')] });
    const [img] = await waitForElements(request, board, 'image');
    expect(img.src).toMatch(/^\/assets\/[0-9a-f]{16}\.png$/);
    await expect.poll(() => page.locator(`[data-id="${img.id}"] img`).evaluate((i) => i.naturalWidth)).toBe(4);
  });

  test('a video file becomes a playable video sized from the file', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await paste(page, { files: [fixture('clip.mp4', 'video/mp4')] });
    const [video] = await waitForElements(request, board, 'video');
    expect(video.src).toMatch(/^\/assets\/.*\.mp4$/);
    expect([video.w, video.h]).toEqual([320, 180]);
    const v = page.locator(`[data-id="${video.id}"] video`);
    await expect.poll(() => v.evaluate((el) => el.readyState)).toBeGreaterThanOrEqual(1);
    expect(await v.evaluate((el) => el.controls)).toBe(true);
    // Seeking needs byte ranges.
    const r = await request.get(video.src, { headers: { Range: 'bytes=0-99' } });
    expect(r.status()).toBe(206);
  });

  test('dropping an image puts it where it was dropped', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    const png = fixture('dot.png', 'image/png');
    await page.evaluate(async (f) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      document.getElementById('stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    }, png);
    const [img] = await waitForElements(request, board, 'image');
    const c = await centerOf(page, img.id);
    expect(Math.abs(c.x - 300)).toBeLessThan(4);
    expect(Math.abs(c.y - 300)).toBeLessThan(4);
  });

  test('copy and paste duplicates elements, offset from the originals', async ({ page, request }, info) => {
    const board = newBoard(info);
    const [n] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'copy me' }], 'you');
    await open(page, board);
    await page.locator(`[data-id="${n.id}"]`).click();
    const copied = await page.evaluate(() => {
      const dt = new DataTransfer();
      window.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return dt.getData('text/plain');
    });
    expect(copied.startsWith('jdraw-elements:')).toBeTruthy();
    await paste(page, { text: copied });
    const notes = await waitForElements(request, board, 'note', 2);
    const copy = notes.find((x) => x.id !== n.id);
    expect(copy.text).toBe('copy me');
    expect([copy.x, copy.y]).toEqual([32, 32]);
  });

  test('pasting while editing a note does not add anything to the canvas', async ({ page, request }, info) => {
    const board = newBoard(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('editing');
    await page.evaluate(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'should not become a note');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await page.mouse.click(1200, 800);
    await waitForElements(request, board, 'note');
    await page.waitForTimeout(300);
    expect((await elements(request, board, 'note')).map((x) => x.text)).toEqual(['editing']);
  });
});
