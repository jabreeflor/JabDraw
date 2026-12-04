import { test, expect } from '@playwright/test';
import { newBoard, open } from './helpers.mjs';

test('General preferences persist, restore chat startup, and respect explicit choices', async ({ page, request }, info) => {
  const board = newBoard(info);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const task = await (await request.post(`/api/tasks?board=${board}`, { data: { mode: 'comment', prompt: 'Settings demo', by: 'you' } })).json();
  await open(page, board, { sidebar: 'sessions' });
  await page.locator('#settingsBtn').click();
  await expect(page.getByRole('tab', { name: 'General', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.locator('#defaultAgent').selectOption('codex');
  await page.getByRole('button', { name: 'Minimized More room' }).click();
  await page.locator('#previewStartup').click();
  await expect(page.locator('#startupPreview')).toContainText('Chat with codex');
  await page.getByRole('tab', { name: 'General', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#settingsList')).toBeVisible();
  await page.locator('#settingsDialog').getByRole('button', { name: 'Done' }).click();
  await page.locator('#taskList .task').filter({ hasText: 'Settings demo' }).click();
  await expect(page.locator('#thread')).toBeVisible();
  await page.reload();
  await expect(page.locator('#chatPill')).toBeVisible();
  await expect(page.locator('#thread')).toBeHidden();
  await page.locator('#chatPillExpand').click();
  await expect(page.locator('#thread')).toBeVisible();
  await page.locator('#settingsBtn').click();
  await expect(page.locator('#defaultAgent')).toHaveValue('codex');
  await page.getByRole('button', { name: 'Expanded Ready' }).click();
  await page.locator('#settingsDialog').getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(page.locator('#thread')).toBeVisible();
  await page.locator('#threadBack').click();
  await page.keyboard.press('Shift+Digit2');
  await expect(page.locator('#tagToken')).toContainText('codex');
  await page.locator('.tagagent[data-agent="claude"]').click();
  await expect(page.locator('#tagToken')).toContainText('claude');
  await expect(page.locator('#tagToken')).not.toContainText('codex');
  await page.keyboard.press('Escape');
  await page.goto(`/?board=${board}-empty`);
  await expect(page.locator('#conn')).toHaveClass(/ok/);
  await expect(page.locator('#thread')).toBeHidden();
  await expect(page.locator('#chatPill')).toBeHidden();
  expect(errors).toEqual([]);
});

test('invalid preferences recover safely', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('jdraw:preferences', '{broken'));
  await open(page, newBoard(info));
  await page.locator('#settingsBtn').click();
  await expect(page.locator('#defaultAgent')).toHaveValue('claude');
});

test('missing agents fall back without blocking new chats', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('jdraw:preferences', JSON.stringify({ defaultAgent: 'missing' })));
  await open(page, newBoard(info));
  await page.keyboard.press('Shift+Digit2');
  await expect(page.locator('#tagToken')).toContainText('claude');
});
