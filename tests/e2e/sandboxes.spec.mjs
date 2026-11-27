// Sandboxes: a session's own part of the canvas. Agents claim one with canvas_sandbox,
// sessions they hand work to nest inside it, only that piece of work's agents can edit it,
// and the human steps in to work there with just those agents.
import { test, expect } from '@playwright/test';
import { newBoard, open, elements } from './helpers.mjs';

async function session(request, board, agent, prompt) {
  const r = await request.post(`/api/tasks?board=${board}`, { data: { agent, prompt, dispatch: false } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()).id;
}
async function asAgent(request, name, args, agent, task) {
  return request.post(`/api/tools/${name}`, { data: args, headers: { 'x-canvas-agent': agent, ...(task ? { 'x-jdraw-task': task } : {}) } });
}
async function ok(request, name, args, agent, task) {
  const r = await asAgent(request, name, args, agent, task);
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}

test('an agent claims a sandbox once, and what it adds lands inside and grows it', async ({ request }, info) => {
  const board = newBoard(info);
  const t = await session(request, board, 'claude', 'Bump engine to 0.9');
  const sb = await ok(request, 'canvas_sandbox', { board, w: 600, h: 300 }, 'claude', t);
  expect(sb.created).toBe(true);
  expect((await ok(request, 'canvas_sandbox', { board }, 'claude', t)).sandbox).toBe(sb.sandbox);

  const notes = Array.from({ length: 4 }, (_, i) => ({ type: 'note', text: `n${i}` }));
  const { added } = await ok(request, 'canvas_add', { board, elements: notes }, 'claude', t);
  expect(added).toHaveLength(4);
  const frame = (await elements(request, board, 'frame'))[0];
  expect(frame.session).toBe(t);
  for (const a of added) {
    expect(a.x).toBeGreaterThanOrEqual(frame.x);
    expect(a.y).toBeGreaterThanOrEqual(frame.y);
    expect(a.x + a.w).toBeLessThanOrEqual(frame.x + frame.w);
    expect(a.y + a.h).toBeLessThanOrEqual(frame.y + frame.h);
  }
  expect(frame.h).toBeGreaterThan(300); // grew to fit the second row
});

test('sessions started from a sandbox nest inside it, and only that work\'s agents can edit it', async ({ request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'Lead the bump');
  const outer = await ok(request, 'canvas_sandbox', { board }, 'claude', lead);
  const sub = await ok(request, 'canvas_tag', { board, agent: 'codex', prompt: 'ECHO_MODEL jabot part' }, 'claude', lead);
  const inner = await ok(request, 'canvas_sandbox', { board }, 'codex', sub.session);
  expect(inner.x).toBeGreaterThan(outer.x);
  expect(inner.y + inner.h).toBeLessThanOrEqual(outer.y + (await elements(request, board, 'frame')).find((f) => f.id === outer.sandbox).h);

  const { added: [subNote] } = await ok(request, 'canvas_add', { board, elements: [{ type: 'note', text: 'jabot' }] }, 'codex', sub.session);
  // The lead can work in its helper's sandbox.
  await ok(request, 'canvas_update', { board, updates: [{ id: subNote.id, text: 'checked by lead' }] }, 'claude', lead);

  // Someone else's session can't add, move or delete anything inside.
  const other = await session(request, board, 'pi', 'Unrelated work');
  const add = await asAgent(request, 'canvas_add', { board, elements: [{ type: 'note', x: outer.x + 20, y: outer.y + 20, w: 50, h: 50 }] }, 'pi', other);
  expect(add.status()).toBe(400);
  expect((await add.json()).error).toMatch(/belongs to claude #1/);
  expect((await asAgent(request, 'canvas_update', { board, updates: [{ id: subNote.id, x: -5000 }] }, 'pi', other)).status()).toBe(400);
  expect((await asAgent(request, 'canvas_delete', { board, ids: [outer.sandbox] }, 'pi', other)).status()).toBe(400);
  // Nothing from the refused batch leaked onto the board.
  expect((await elements(request, board, 'note')).map((n) => n.text)).toEqual(['checked by lead']);
  // Outside the sandbox it can work as usual, and the human can edit anything.
  await ok(request, 'canvas_add', { board, elements: [{ type: 'note', x: -3000, y: -3000 }] }, 'pi', other);
  const r = await request.post(`/api/ops?board=${board}`, { data: { ops: [{ op: 'update', id: subNote.id, patch: { text: 'human edit' } }] } });
  expect(r.ok()).toBeTruthy();
});

test('from outside a sandbox shows a summary; stepping in opens its thread and Esc steps out', async ({ page, request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'Bump engine to 0.9');
  await ok(request, 'canvas_task_update', { board, status: 'running' }, 'claude', lead);
  const sb = await ok(request, 'canvas_sandbox', { board, title: 'Bump engine' }, 'claude', lead);
  const { added: [note] } = await ok(request, 'canvas_add', { board, elements: [{ type: 'note', text: 'plan' }] }, 'claude', lead);
  await ok(request, 'canvas_reply', { board, text: 'Splitting by repo' }, 'claude', lead);
  await ok(request, 'canvas_add', { board, elements: [{ type: 'note', text: 'outside', x: -2000, y: 0 }] }, 'claude');

  await open(page, board);
  const card = page.locator(`.sbcover[data-sb-id="${sb.sandbox}"] .sbcard`);
  await expect(card).toContainText('Bump engine');
  await expect(card).toContainText('working');
  await expect(card).toContainText('Splitting by repo');
  await expect(page.locator(`[data-id="${note.id}"]`)).toHaveClass(/sbx-veiled/);

  await card.click();
  await expect(page.locator('#sbbar')).toContainText('Bump engine');
  await expect(card).toHaveCount(0);
  await expect(page.locator(`[data-id="${note.id}"]`)).not.toHaveClass(/sbx-veiled|sbx-out/);
  await expect(page.locator('.el-note', { hasText: 'outside' })).toHaveClass(/sbx-out/);
  await expect(page.locator('#thread')).toBeVisible();
  await expect(page.locator('#thread')).toContainText('Splitting by repo');

  await page.locator('#stage').click({ position: { x: 700, y: 820 } });
  await page.keyboard.press('Escape');
  await expect(page.locator('#sbbar')).toHaveCount(0);
  await expect(page.locator(`.sbcover[data-sb-id="${sb.sandbox}"]`)).toHaveCount(1);
});

test('a helper waiting on you turns its parent sandbox amber', async ({ page, request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'Lead');
  await ok(request, 'canvas_task_update', { board, status: 'running' }, 'claude', lead);
  const outer = await ok(request, 'canvas_sandbox', { board }, 'claude', lead);
  const sub = await ok(request, 'canvas_tag', { board, agent: 'codex', prompt: 'ECHO_MODEL part' }, 'claude', lead);
  await ok(request, 'canvas_sandbox', { board }, 'codex', sub.session);
  await open(page, board);
  await expect(page.locator(`.sbcover[data-sb-id="${outer.sandbox}"]`)).toHaveAttribute('data-sb', 'work');
  const asked = asAgent(request, 'canvas_ask', { board, question: 'Bump tokio?', timeout_sec: 20 }, 'codex', sub.session);
  await expect(page.locator(`.sbcover[data-sb-id="${outer.sandbox}"]`)).toHaveAttribute('data-sb', 'need');
  await expect(page.locator(`.sbcover[data-sb-id="${outer.sandbox}"] .sbcard`)).toContainText('needs you');
  await request.post(`/api/tasks/${sub.session}/messages?board=${board}`, { data: { text: 'Bump it' } });
  expect((await (await asked).json()).answer).toBe('Bump it');
  await expect(page.locator(`.sbcover[data-sb-id="${outer.sandbox}"]`)).toHaveAttribute('data-sb', 'work');
});

test('when a helper\'s sandbox grows, its parent grows with it', async ({ request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'Lead');
  const outer = await ok(request, 'canvas_sandbox', { board, w: 900, h: 300 }, 'claude', lead);
  const sub = await ok(request, 'canvas_tag', { board, agent: 'codex', prompt: 'ECHO_MODEL part' }, 'claude', lead);
  await ok(request, 'canvas_sandbox', { board, w: 380, h: 300 }, 'codex', sub.session);
  await ok(request, 'canvas_add', { board, elements: Array.from({ length: 4 }, () => ({ type: 'note', w: 300, h: 200 })) }, 'codex', sub.session);
  const frames = await elements(request, board, 'frame');
  const o = frames.find((f) => f.id === outer.sandbox), i = frames.find((f) => f.id !== outer.sandbox);
  expect(i.h).toBeGreaterThan(800);
  expect(i.y + i.h).toBeLessThanOrEqual(o.y + o.h);
  // A second helper still lands beside the first, inside the parent.
  const sub2 = await ok(request, 'canvas_tag', { board, agent: 'pi', prompt: 'ECHO_MODEL other part' }, 'claude', lead);
  const s2 = await ok(request, 'canvas_sandbox', { board, w: 380, h: 300 }, 'pi', sub2.session);
  expect(s2.y).toBe(i.y);
  expect(s2.x).toBeGreaterThan(i.x + i.w);
});
