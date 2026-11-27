import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../lib/store.mjs';
import { runTool, GUIDE } from '../../lib/tools.mjs';
import { firstPrompt, resumePrompt } from '../../lib/dispatch.mjs';
import { listTranscripts, buildTranscriptPromptContext } from '../../lib/transcripts.mjs';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'jdraw-transcripts-'));
  const store = new Store(dir);
  return { dir, store, cleanup: () => { store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}

test('canvas_read and canvas_transcripts expose all sessions, comments, resolved threads, raw logs, and cross-board search', async () => {
  const { dir, store, cleanup } = makeStore();
  try {
    store.apply('design', [
      { op: 'add', element: { id: 'dock-1', type: 'frame', x: 0, y: 0, w: 600, h: 120, text: 'Bottom Dock' } },
      { op: 'add', element: { id: 'nav-1', type: 'note', x: 700, y: 0, text: 'Sidebar Navigation' } },
    ], { author: 'you' });

    const s1 = store.createTask('design', { agent: 'claude', prompt: 'Should the dock sit at the bottom or left?', targets: ['dock-1'] });
    store.addMessage('design', s1.id, { from: 'claude', text: 'Bottom dock preserves horizontal canvas space and matches macOS expectations.', final: true });
    store.updateTask('design', s1.id, { status: 'done', title: 'Dock Placement Rationale', endedAt: Date.now() });

    const c1 = store.createTask('design', { prompt: 'Use Patrick Hand only on canvas elements, never on UI chrome', mode: 'comment', targets: ['nav-1'] });
    store.updateTask('design', c1.id, { resolved: true });

    // Write a raw run log containing an implementation rationale not repeated in the final message.
    mkdirSync(join(dir, 'tasks'), { recursive: true });
    writeFileSync(join(dir, 'tasks', `${s1.id}.log`), '===== run 1\nChecked layout constraints: minimum viewport width 960px requires bottom dock.\n');

    // Add a transcript on a second board.
    const other = store.createTask('mobile', { agent: 'codex', prompt: 'Why did we pick pill tabs on mobile?' });
    store.addMessage('mobile', other.id, { from: 'codex', text: 'Pill tabs avoid thumb reach issues on 390px screens.', final: true });
    store.updateTask('mobile', other.id, { status: 'done', title: 'Mobile Pill Tabs' });

    // 1. canvas_read includes board transcripts automatically.
    const read = await runTool(store, 'canvas_read', { board: 'design' }, { author: 'codex' });
    assert.equal(read.transcriptCount, 2);
    assert.equal(read.transcripts.length, 2);
    assert.ok(read.transcripts.some((t) => t.id === s1.id && t.session === 'claude #1' && t.hasLog === true));
    assert.ok(read.transcripts.some((t) => t.id === c1.id && t.session === 'comment' && t.resolved === true));

    // Targeted canvas_read filters transcripts to requested element while keeping total transcriptCount.
    const targeted = await runTool(store, 'canvas_read', { board: 'design', ids: ['dock-1'] }, { author: 'codex' });
    assert.equal(targeted.transcriptCount, 2);
    assert.deepEqual(targeted.transcripts.map((t) => t.id), [s1.id]);

    // 2. canvas_transcripts searches across messages AND raw run logs.
    const byLogTerm = await runTool(store, 'canvas_transcripts', { board: 'design', query: '960px', includeLogs: true }, { author: 'agy' });
    assert.equal(byLogTerm.count, 1);
    assert.equal(byLogTerm.transcripts[0].id, s1.id);
    assert.match(byLogTerm.transcripts[0].log, /960px/);

    // Filter by agent="comment" and elementId.
    const commentsOnly = await runTool(store, 'canvas_transcripts', { board: 'design', agent: 'comment' }, { author: 'agy' });
    assert.deepEqual(commentsOnly.transcripts.map((t) => t.id), [c1.id]);

    const byElement = await runTool(store, 'canvas_transcripts', { board: 'design', elementId: 'nav-1' }, { author: 'agy' });
    assert.deepEqual(byElement.transcripts.map((t) => t.id), [c1.id]);

    // 3. Cross-board search via allBoards: true.
    const cross = await runTool(store, 'canvas_transcripts', { allBoards: true, query: 'thumb reach' }, { author: 'claude' });
    assert.equal(cross.count, 1);
    assert.equal(cross.transcripts[0].board, 'mobile');
    assert.equal(cross.transcripts[0].id, other.id);

    // 4. canvas_thread returns clean comment label and optional raw run log.
    const commentThread = await runTool(store, 'canvas_thread', { board: 'design', id: c1.id }, { author: 'claude' });
    assert.equal(commentThread.session, 'comment');
    assert.equal(commentThread.resolved, true);
    assert.equal(commentThread.thread.length, 1);

    const withLog = await runTool(store, 'canvas_thread', { board: 'design', id: s1.id, includeLog: true }, { author: 'claude' });
    assert.equal(withLog.hasLog, true);
    assert.match(withLog.log, /960px/);
    assert.equal(withLog.targets[0].id, 'dock-1');

    // 5. GUIDE instructs agents about transcript context.
    assert.match(GUIDE, /canvas_transcripts/);
    assert.match(GUIDE, /design decision/i);
  } finally {
    cleanup();
  }
});

test('firstPrompt and resumePrompt inject prior board transcripts and preserve full routed-thread history', () => {
  const { store, cleanup } = makeStore();
  try {
    store.apply('main', [
      { op: 'add', element: { id: 'card-a', type: 'note', x: 0, y: 0, text: 'Pricing Card' } },
      { op: 'add', element: { id: 'card-b', type: 'note', x: 300, y: 0, text: 'Footer' } },
    ], { author: 'you' });

    const t1 = store.createTask('main', { agent: 'claude', prompt: 'Pick the pricing card accent color', targets: ['card-a'] });
    store.addMessage('main', t1.id, { from: 'claude', text: 'Decided on teal because blue collided with selection rings.', final: true });
    store.updateTask('main', t1.id, { status: 'done', endedAt: 1000 });
    t1.updatedAt = 1000;
    t1.messages.forEach((m) => { m.ts = 1000; });

    const t2 = store.createTask('main', { agent: 'pi', prompt: 'Keep footer minimal', targets: ['card-b'] });
    store.addMessage('main', t2.id, { from: 'pi', text: 'Removed secondary links from footer.', final: true });
    store.updateTask('main', t2.id, { status: 'done', endedAt: 2000 });
    t2.updatedAt = 2000;
    t2.messages.forEach((m) => { m.ts = 2000; });

    // New codex session targeting card-a should receive t1 prioritized before t2 in firstPrompt.
    const t3 = store.createTask('main', { agent: 'codex', prompt: 'Why is the pricing card teal?', targets: ['card-a'] });
    const prompt = firstPrompt(store, 'main', t3, 4747, '/tmp', 'full');
    assert.match(prompt, /Prior agent transcripts on board "main"/);
    assert.match(prompt, /Decided on teal because blue collided with selection rings/);
    assert.ok(prompt.indexOf('claude #1') < prompt.indexOf('pi #1'), 'overlapping target transcript should appear first');

    // Routing t1 from claude to agy preserves claude's earlier reply in the routed task conversation.
    const routed = store.routeTask('main', t1.id, { agent: 'agy', prompt: 'Now apply that teal accent to the CTA button too' });
    const routedPrompt = firstPrompt(store, 'main', routed, 4747, '/tmp', 'full');
    assert.match(routedPrompt, /claude: Decided on teal because blue collided with selection rings/);
    assert.match(routedPrompt, /you: Now apply that teal accent to the CTA button too/);

    // Resuming t1 (endedAt 1000) after t2 (ts 2000) injects t2 as an update from other agent transcripts.
    t1.endedAt = 1000;
    const resumed = resumePrompt(store, 'main', t1, [{ text: 'What changed in the footer?' }]);
    assert.match(resumed, /Updates from other agent transcripts on board "main"/);
    assert.match(resumed, /Removed secondary links from footer/);

    // Budget enforcement falls back to compact index entries instead of dropping older threads silently.
    const tight = buildTranscriptPromptContext(store, 'main', t3, { maxChars: 240 });
    assert.match(tight, /canvas_thread/);
    assert.equal(listTranscripts(store, { board: 'main' }).total, 3);
  } finally {
    cleanup();
  }
});
