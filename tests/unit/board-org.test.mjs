import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../lib/store.mjs';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-org-test-'));
  const store = new Store(dir);
  return { dir, store, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('virtual folders: create, nest, rename, move, cycle guard, and safe delete promotion', () => {
  const { dir, store, cleanup } = makeStore();
  try {
    const work = store.createFolder('Work');
    const design = store.createFolder('Design', work.id);
    const mocks = store.createFolder('Mocks', design.id);
    const personal = store.createFolder('Personal');

    assert.throws(() => store.createFolder('work'), /already exists/i);
    assert.throws(() => store.moveFolder(work.id, mocks.id), /subfolder/i);
    assert.throws(() => store.moveFolder(work.id, work.id), /itself/i);

    store.createBoard('alpha', { folderId: design.id });
    store.createBoard('beta', { folderId: mocks.id });
    store.pinBoard('alpha', true);

    // .org.json must never appear as a board.
    assert.deepEqual(store.listBoards(), ['alpha', 'beta']);

    // Rename & duplicate preserve folder membership; rename preserves pin.
    store.renameBoard('alpha', 'alpha-v2');
    assert.equal(store.orgSnapshot().boardFolders['alpha-v2'], design.id);
    assert.deepEqual(store.orgSnapshot().pinned, ['alpha-v2']);

    const dup = store.duplicateBoard('alpha-v2');
    assert.equal(store.orgSnapshot().boardFolders[dup.name], design.id);

    // Rename folder.
    store.renameFolder(design.id, 'Product Design');
    assert.equal(store.folderById(design.id).name, 'Product Design');

    // Move folder into Personal.
    store.moveFolder(design.id, personal.id);
    assert.equal(store.folderById(design.id).parentId, personal.id);

    // Delete middle folder -> promotes its boards and child folder up to Personal without deleting boards.
    store.deleteFolder(design.id);
    assert.equal(store.folderById(design.id), null);
    assert.equal(store.folderById(mocks.id).parentId, personal.id);
    assert.equal(store.orgSnapshot().boardFolders['alpha-v2'], personal.id);
    assert.equal(store.orgSnapshot().boardFolders[dup.name], personal.id);
    assert.equal(store.hasBoard('alpha-v2'), true);

    // Delete board cleans up org references.
    store.deleteBoard('alpha-v2');
    assert.equal(store.orgSnapshot().boardFolders['alpha-v2'], undefined);
    assert.deepEqual(store.orgSnapshot().pinned, []);

    // Reload from disk preserves everything cleanly.
    const reloaded = new Store(dir);
    const snap = reloaded.orgSnapshot();
    assert.deepEqual(reloaded.listBoards(), [dup.name, 'beta']);
    assert.equal(snap.boardFolders[dup.name], personal.id);
    assert.equal(snap.boardFolders.beta, mocks.id);
    assert.equal(reloaded.folderById(mocks.id).parentId, personal.id);
  } finally {
    cleanup();
  }
});
