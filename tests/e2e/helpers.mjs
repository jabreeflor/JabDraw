// Shared helpers: each test gets its own board so tests never see each other's work.
import { expect } from '@playwright/test';

export const TEST_PORT = Number(process.env.JDRAW_TEST_PORT || 4790);
export const BASE = `http://localhost:${TEST_PORT}`;
export const ARTIFACT_ORIGIN = `http://localhost:${TEST_PORT + 1}`;

export function newBoard(testInfo) {
  return `t${testInfo.workerIndex}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Opens the canvas on a board and waits for it to be live. The icon rail is always
 *  there; its panel starts collapsed so canvas tests have the most room. Pass
 *  { sidebar: true } to open the Layers section, or a section name ('boards',
 *  'layers', 'sessions') to open that one. */
export async function open(page, board, { sidebar = false } = {}) {
  const section = sidebar === true ? 'layers' : sidebar || '0';
  // Seed the sidebar state once per page, so reloads keep whatever the test changed.
  await page.addInitScript((v) => {
    if (sessionStorage.getItem('jdraw:test-seeded')) return;
    sessionStorage.setItem('jdraw:test-seeded', '1');
    localStorage.setItem('jdraw:sidebar', v);
    if (v !== '0') localStorage.setItem('jdraw:sidebar-last', v);
  }, section);
  await page.goto(`/?board=${board}`);
  await expect(page.locator('#conn.ok')).toBeVisible();
}

export async function state(request, board) {
  return (await request.get(`/api/state?board=${board}`)).json();
}
export async function elements(request, board, type) {
  const { elements } = await state(request, board);
  return type ? elements.filter((e) => e.type === type) : elements;
}
/** Polls until the board has `count` elements of a type, and returns them. */
export async function waitForElements(request, board, type, count = 1) {
  let found = [];
  await expect.poll(async () => (found = await elements(request, board, type)).length, { message: `${count} ${type} element(s)` }).toBeGreaterThanOrEqual(count);
  return found;
}

/** Runs an agent tool as `agent`, the way MCP/CLI agents do. */
export async function agentTool(request, name, args, agent = 'claude') {
  const r = await request.post(`/api/tools/${name}`, { data: args, headers: { 'x-canvas-agent': agent } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
export async function agentAdd(request, board, els, agent = 'claude') {
  return (await agentTool(request, 'canvas_add', { board, elements: els }, agent)).added;
}

/** Screen centre of an element. */
export async function centerOf(page, id) {
  const box = await page.locator(`[data-id="${id}"]`).first().boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

/** Fits the view to everything (⇧1) and lets the camera settle. */
export async function fit(page) {
  await page.locator('#stage').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('Shift+Digit1');
  await page.waitForTimeout(500);
}

/** Fires a real paste event with text or files, as the browser does for ⌘V. */
export async function paste(page, { text, files = [] }) {
  await page.evaluate(async ({ text, files }) => {
    const dt = new DataTransfer();
    if (text) dt.setData('text/plain', text);
    for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  }, { text, files });
}

export async function session(request, board, id) {
  const { tasks } = await (await request.get(`/api/tasks?board=${board}`)).json();
  return id ? tasks.find((t) => t.id === id) : tasks;
}

/** The Layers doc, line by line: each line's bold/first text, with "~" in front
 *  of lines kept only as dimmed context for what matches under them. */
export function docLines(page) {
  return page.$$eval('#sbOutline .dl', (els) => els.map((e) => (e.classList.contains('ctx') ? '~' : '')
    + (e.querySelector('b') || e.querySelector('.tx') || e).textContent.replace(/\s+/g, ' ').trim()));
}
