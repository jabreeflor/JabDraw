import { test, expect } from '@playwright/test';
import { newBoard, open } from './helpers.mjs';

const NOTES = [
  '<!-- Release notes generated using configuration in .github/release.yml -->',
  "## What's Changed",
  '* Share boards with **portable files** by @someone in https://github.com/jabreeflor/jdraw/pull/10',
  '* Run `jdraw` from the bundled CLI',
  '* <script>unsafe()</script>',
  '**Full Changelog**: https://github.com/jabreeflor/jdraw/compare/v0.2.1...v0.2.2',
].join('\n');

/** Fakes the Tauri bridge. `ready` says whether the background download finishes. */
function fakeDesktop(page, { latest = '0.2.2', downloads = true } = {}) {
  return page.addInitScript(({ latest, downloads, notes }) => {
    window.__JDRAW_DESKTOP_VERSION__ = '0.2.1';
    window.updateCalls = [];
    let ready = false;
    const status = () => ({
      version: latest, available: latest !== '0.2.1', ready, changelog: notes,
      releaseUrl: `https://github.com/jabreeflor/jdraw/releases/tag/v${latest}`,
    });
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      window.updateCalls.push([command, args]);
      if (command === 'check_update') return status();
      if (command === 'download_update') {
        if (!downloads) throw 'Install jdraw.app from a release to enable in-app updates.';
        ready = true;
        return status();
      }
      return true;
    } };
  }, { latest, downloads, notes: NOTES });
}

test('updates download in the background, then one Update pill click restarts into them', async ({ page }, info) => {
  await fakeDesktop(page);
  await open(page, newBoard(info));
  const update = page.locator('#topbar').getByRole('button', { name: 'Update' });
  await expect(update).toBeVisible();
  await expect(update).toHaveAttribute('data-state', 'ready');
  await expect(update).toHaveAttribute('data-tip', 'Restart to update to v0.2.2');
  expect(await page.evaluate(() => window.updateCalls.map(([c]) => c))).toEqual(['check_update', 'download_update']);
  // "What's new" sits directly above Help and carries a dot while an update waits.
  await expect(page.locator('#appChangelogButton + #helpBtn')).toBeVisible();
  await expect(page.locator('#appChangelogButton .rail-dot')).toBeVisible();

  // Synthetic clicks can't restart the app.
  await update.evaluate((button) => button.click());
  expect(await page.evaluate(() => window.updateCalls.length)).toBe(2);

  await update.click();
  await expect(page.locator('#appUpdateButton')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#topbar').getByRole('button', { name: 'Restarting…' })).toBeDisabled();
  expect(await page.evaluate(() => window.updateCalls.slice(2))).toEqual([['install_update', { version: '0.2.2' }]]);
});

test('What’s new renders release notes safely and offers a restart', async ({ page }, info) => {
  await fakeDesktop(page);
  await open(page, newBoard(info));
  await expect(page.locator('#appUpdateButton')).toBeVisible();
  await page.getByRole('button', { name: 'What’s new' }).click();
  const dialog = page.getByRole('dialog', { name: 'What’s new in jdraw' });
  await expect(dialog.getByText('v0.2.2 · you have v0.2.1')).toBeVisible();
  await expect(dialog.getByText('v0.2.2 is ready to install')).toBeVisible();
  const notes = dialog.locator('#appUpdateNotes');
  await expect(notes.locator('h5')).toHaveText("What's Changed");
  await expect(notes.locator('li strong')).toHaveText('portable files');
  await expect(notes.locator('li code')).toHaveText('jdraw');
  await expect(notes.getByRole('link', { name: '#10' })).toHaveAttribute('href', 'https://github.com/jabreeflor/jdraw/pull/10');
  await expect(notes.getByRole('link', { name: 'v0.2.1...v0.2.2' })).toBeVisible();
  await expect(notes).toContainText('<script>unsafe()</script>');
  await expect(notes.locator('script')).toHaveCount(0);
  await expect(notes).not.toContainText('Release notes generated');
  await dialog.getByRole('button', { name: 'Restart now' }).click();
  expect(await page.evaluate(() => window.updateCalls.at(-1))).toEqual(['install_update', { version: '0.2.2' }]);
});

test('a failed background download still offers the Update pill', async ({ page }, info) => {
  await fakeDesktop(page, { downloads: false });
  await open(page, newBoard(info));
  const update = page.locator('#topbar').getByRole('button', { name: 'Update' });
  await expect(update).toBeVisible();
  await expect(update).toHaveAttribute('data-state', 'available');
  await expect(update).toHaveAttribute('data-tip', 'Update to v0.2.2 and restart');
  await page.getByRole('button', { name: 'What’s new' }).click();
  await expect(page.getByText('Install jdraw.app from a release')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Update & restart' })).toBeVisible();
});

test('current desktop releases show their notes without an install action', async ({ page }, info) => {
  await fakeDesktop(page, { latest: '0.2.1' });
  await open(page, newBoard(info));
  await page.getByRole('button', { name: 'What’s new' }).click();
  const dialog = page.getByRole('dialog', { name: 'What’s new in jdraw' });
  await expect(dialog.getByText('jdraw is up to date')).toBeVisible();
  await expect(dialog.getByText('v0.2.1 · installed')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Restart now' })).toBeHidden();
  await expect(page.locator('#appUpdateButton')).toBeHidden();
  await expect(page.locator('#appChangelogButton .rail-dot')).toBeHidden();
});

test('the native menu opens What’s new and checks again', async ({ page }, info) => {
  await fakeDesktop(page, { latest: '0.2.1' });
  await open(page, newBoard(info));
  await expect.poll(() => page.evaluate(() => window.updateCalls.length)).toBe(1);
  await page.evaluate(() => dispatchEvent(new Event('jdraw:check-updates')));
  await expect(page.getByRole('dialog', { name: 'What’s new in jdraw' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.updateCalls.length)).toBe(2);
});

test('after an update, a toast links to what changed', async ({ page }, info) => {
  await fakeDesktop(page, { latest: '0.2.1' });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded-version')) {
      sessionStorage.setItem('seeded-version', '1');
      localStorage.setItem('jdraw:seen-version', '0.2.0');
    }
  });
  await open(page, newBoard(info));
  await page.locator('#toast').getByText('Updated to jdraw v0.2.1').click();
  await expect(page.getByRole('dialog', { name: 'What’s new in jdraw' })).toBeVisible();
});

test('browser canvases omit the desktop update controls', async ({ page }, info) => {
  await open(page, newBoard(info));
  await expect(page.locator('#appUpdateButton')).toBeHidden();
  await expect(page.locator('#appChangelogButton')).toBeHidden();
});
