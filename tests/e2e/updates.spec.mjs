import { test, expect } from '@playwright/test';
import { newBoard, open } from './helpers.mjs';

test('desktop rail shows the changelog above Help and updates directly from one click', async ({ page }, info) => {
  await page.addInitScript(() => {
    window.__JDRAW_DESKTOP_VERSION__ = '0.2.1';
    window.updateCalls = [];
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.updateCalls.push([command, args]);
      if (command === 'check_update') {
        return {
          version: '0.2.2',
          available: true,
          changelog: '## What’s new\n- Share boards with **portable files**\n- <script>unsafe()</script>',
          releaseUrl: 'https://github.com/jabreeflor/jdraw/releases/tag/v0.2.2',
        };
      }
      return true;
    } };
  });
  await open(page, newBoard(info));
  const update = page.locator('#rail').getByRole('button', { name: 'Update to v0.2.2 and restart' });
  await expect(update).toBeVisible();
  await expect(page.locator('#appChangelogButton + #helpBtn')).toBeVisible();
  const changelog = page.getByRole('button', { name: 'Changelog' });
  await changelog.click();
  const panel = page.getByRole('region', { name: 'Changelog' });
  await expect(panel.getByText('Installed version v0.2.1')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'v0.2.2' })).toBeVisible();
  await expect(panel.locator('#appUpdateNotes')).toContainText('Share boards with portable files');
  await expect(panel.locator('#appUpdateNotes')).toContainText('<script>unsafe()</script>');
  await expect(panel.locator('#appUpdateNotes script')).toHaveCount(0);
  await changelog.click();
  await expect(panel).toBeHidden();
  await update.evaluate((button) => button.click());
  expect(await page.evaluate(() => window.updateCalls.length)).toBe(1);
  await update.click();
  await expect(page.getByRole('button', { name: 'Restarting jdraw…' })).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => window.updateCalls.slice(1))).toEqual([['install_update', { version: '0.2.2' }]]);
});

test('current desktop releases show changelogs without an install action', async ({ page }, info) => {
  await page.addInitScript(() => {
    window.__JDRAW_DESKTOP_VERSION__ = '0.2.1';
    window.__TAURI_INTERNALS__ = { invoke: async () => ({
      version: '0.2.1', available: false, changelog: 'Updated canvas tools.',
    }) };
  });
  await open(page, newBoard(info));
  await page.getByRole('button', { name: 'Changelog' }).click();
  const panel = page.getByRole('region', { name: 'Changelog' });
  await expect(panel.getByText('You’re up to date.')).toBeVisible();
  await expect(panel.getByText('Updated canvas tools.')).toBeVisible();
  await expect(page.locator('#appUpdateButton')).toBeHidden();
});

test('browser canvases omit the desktop update control', async ({ page }, info) => {
  await open(page, newBoard(info));
  await expect(page.locator('#appUpdateButton')).toBeHidden();
  await expect(page.locator('#appChangelogButton')).toBeHidden();
});
