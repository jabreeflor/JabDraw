import { test, expect } from '@playwright/test';
import { newBoard, open, session } from './helpers.mjs';

test('OpenCode appears in the picker, replies and resumes its native session', async ({ page, request }, info) => {
  const board = newBoard(info);
  await open(page, board);
  await page.keyboard.press('@');
  await expect(page.locator('.tagagent', { hasText: 'opencode' })).toBeVisible();
  const r = await request.post(`/api/tasks?board=${board}`, { data: { agent: 'opencode', prompt: 'Hello' } });
  const task = await r.json();
  await expect.poll(async () => (await session(request, board, task.id)).status).toBe('done');
  const first = await session(request, board, task.id);
  expect(first.sessionId).toBe(`ses_${task.id}`);
  expect(first.messages.at(-1).text).toBe('OpenCode answered');
  await request.post(`/api/tasks/${task.id}/messages?board=${board}`, { data: { text: 'Continue please' } });
  await expect.poll(async () => (await session(request, board, task.id)).runs).toBe(2);
  await expect.poll(async () => (await session(request, board, task.id)).status).toBe('done');
  expect((await session(request, board, task.id)).messages.at(-1).text).toBe(`Resumed ${first.sessionId}`);
});

test('OpenCode JSON errors fail the session even with a zero exit code', async ({ request }, info) => {
  const board = newBoard(info);
  const r = await request.post(`/api/tasks?board=${board}`, { data: { agent: 'opencode', prompt: 'FAIL' } });
  const task = await r.json();
  await expect.poll(async () => (await session(request, board, task.id)).status).toBe('failed');
  expect((await session(request, board, task.id)).messages.at(-1).text).toContain('Provider unavailable');
});

test('OpenCode respects full vs canvas access modes', async ({ request }, info) => {
  const board = newBoard(info);
  const full = await (await request.post(`/api/tasks?board=${board}`, { data: { agent: 'opencode', prompt: 'PERM' } })).json();
  const canvas = await (await request.post(`/api/tasks?board=${board}`, { data: { agent: 'opencode', prompt: 'PERM', access: 'canvas' } })).json();
  await expect.poll(async () => (await session(request, board, full.id)).status).toBe('done');
  await expect.poll(async () => (await session(request, board, canvas.id)).status).toBe('done');
  expect((await session(request, board, full.id)).messages.at(-1).text).toBe('perm:allow');
  expect((await session(request, board, canvas.id)).messages.at(-1).text).toBe('perm:deny');
});
