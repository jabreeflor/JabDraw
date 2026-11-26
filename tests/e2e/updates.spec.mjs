import { test, expect } from '@playwright/test';
import { newBoard, open } from './helpers.mjs';

test('desktop update badge shows release notes and downloads only when clicked', async ({ page }, info) => {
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
      return false;
    } };
  });
  await open(page, newBoard(info));
  await page.getByRole('button', { name: 'Update to v0.2.2' }).click();
  const dialog = page.getByRole('dialog', { name: 'App updates' });
  await expect(dialog.getByText('Installed version v0.2.1')).toBeVisible();
  await expect(dialog.getByText('Changelog for v0.2.2')).toBeVisible();
  await expect(dialog.locator('#appUpdateNotes')).toContainText('Share boards with portable files');
  await expect(dialog.locator('#appUpdateNotes')).toContainText('<script>unsafe()</script>');
  await expect(dialog.locator('#appUpdateNotes script')).toHaveCount(0);
  expect(await page.evaluate(() => window.updateCalls.length)).toBe(1);
  await dialog.getByRole('button', { name: 'Download Update' }).click();
  await expect(dialog.getByText('Update postponed.')).toBeVisible();
  expect(await page.evaluate(() => window.updateCalls[1])).toEqual(['install_update', { version: '0.2.2' }]);
});

test('current desktop releases show changelogs without an install action', async ({ page }, info) => {
  await page.addInitScript(() => {
    window.__JDRAW_DESKTOP_VERSION__ = '0.2.1';
    window.__TAURI_INTERNALS__ = { invoke: async () => ({
      version: '0.2.1', available: false, changelog: 'Updated canvas tools.',
    }) };
  });
  await open(page, newBoard(info));
  await page.getByRole('button', { name: 'v0.2.1' }).click();
  const dialog = page.getByRole('dialog', { name: 'App updates' });
  await expect(dialog.getByText('You’re up to date.')).toBeVisible();
  await expect(dialog.getByText('Updated canvas tools.')).toBeVisible();
  await expect(dialog.locator('#appUpdateInstall')).toBeHidden();
});

test('browser canvases omit the desktop update control', async ({ page }, info) => {
  await open(page, newBoard(info));
  await expect(page.locator('#appUpdateButton')).toBeHidden();
});
