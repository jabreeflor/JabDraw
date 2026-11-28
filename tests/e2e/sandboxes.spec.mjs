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
  const outer = await ok(request, 'canvas_sandbox', { board, w: 1100, h: 300 }, 'claude', lead);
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

test('helper sandboxes keep clear space around them, also after one grows into the other', async ({ request }, info) => {
  const board = newBoard(info);
  const lead = await session(request, board, 'claude', 'Lead');
  const outer = await ok(request, 'canvas_sandbox', { board, w: 900, h: 600 }, 'claude', lead);
  const subA = await ok(request, 'canvas_tag', { board, agent: 'codex', prompt: 'ECHO_MODEL copy' }, 'claude', lead);
  const subB = await ok(request, 'canvas_tag', { board, agent: 'pi', prompt: 'ECHO_MODEL screens' }, 'claude', lead);
  const a = await ok(request, 'canvas_sandbox', { board }, 'codex', subA.session);
  await ok(request, 'canvas_sandbox', { board }, 'pi', subB.session);
  // Room above the first helper for its title, under the lead's.
  expect(a.y - outer.y).toBeGreaterThanOrEqual(100);
  expect(a.x - outer.x).toBeGreaterThanOrEqual(60);
  // Helper A puts a note right at its bottom edge: it grows and pushes B down, keeping the gap.
  await ok(request, 'canvas_add', { board, elements: [{ type: 'note', id: 'deep', parent: a.sandbox, x: 60, y: a.h - 60, w: 240, h: 160 }] }, 'codex', subA.session);
  const frames = await elements(request, board, 'frame');
  const o = frames.find((f) => f.id === outer.sandbox);
  const [fa, fb] = frames.filter((f) => f.id !== outer.sandbox).sort((p, q) => p.y - q.y);
  const note = (await elements(request, board, 'note')).find((n) => n.id === 'deep');
  expect(fa.y + fa.h - (note.y + note.h)).toBeGreaterThanOrEqual(60); // padding under the content
  expect(fb.y - (fa.y + fa.h)).toBeGreaterThanOrEqual(100); // gap between the helpers
  expect(o.y + o.h - (fb.y + fb.h)).toBeGreaterThanOrEqual(60); // the lead still wraps both with room
});

test('human draws an unassigned sandbox by hand, agents are blocked until assigned, then assigns from inside', async ({ page, request }, info) => {
  const board = newBoard(info);
  await open(page, board);

  // Pick Sandbox tool with S and drag a box on the canvas.
  await page.keyboard.press('s');
  await expect(page.locator('#toolbar [data-tool="sandbox"]')).toHaveClass(/on/);
  await page.mouse.move(320, 220);
  await page.mouse.down();
  await page.mouse.move(760, 520, { steps: 6 });
  await page.mouse.up();

  await expect(page.locator('#sandboxDialog')).toBeVisible();
  await page.locator('#sbTitleInput').fill('Auth redesign');
  await page.locator('#sbDlgSubmit').click();
  await expect(page.locator('#sandboxDialog')).toBeHidden();

  const frames = await elements(request, board, 'frame');
  expect(frames).toHaveLength(1);
  const sb = frames[0];
  expect(sb.sandbox).toBe(true);
  expect(sb.session).toBeUndefined();
  expect(sb.text).toBe('Auth redesign');

  // Unassigned human sandbox shows summary card with "unassigned" and refuses stray agents.
  const card = page.locator(`.sbcover[data-sb-id="${sb.id}"] .sbcard`);
  await expect(card).toContainText('Auth redesign');
  await expect(card).toContainText('unassigned');
  await expect(card.locator('.sbx-assign')).toBeVisible();

  const stray = await session(request, board, 'pi', 'Unrelated work');
  const blockedAdd = await asAgent(request, 'canvas_add', {
    board,
    elements: [{ type: 'note', x: sb.x + 20, y: sb.y + 20, w: 60, h: 60 }],
  }, 'pi', stray);
  expect(blockedAdd.status()).toBe(400);
  expect((await blockedAdd.json()).error).toMatch(/reserved by the human/);
  expect((await asAgent(request, 'canvas_delete', { board, ids: [sb.id] }, 'pi', stray)).status()).toBe(400);

  // Step in, then assign an agent from the sandbox bar.
  await card.locator('.sbx-enter').click();
  await expect(page.locator('#sbbar')).toContainText('Auth redesign');
  await expect(page.locator('#sbbar .sbx-assign-bar')).toBeVisible();
  await page.locator('#sbbar .sbx-assign-bar').click();

  await expect(page.locator('#sandboxDialog')).toBeVisible();
  await page.locator('#sbAgentPicker [data-agent="codex"]').click();
  await page.locator('#sbPrompt').fill('ECHO_MODEL Build the login card');
  await page.locator('#sbDlgSubmit').click();
  await expect(page.locator('#sandboxDialog')).toBeHidden();

  // The frame is now owned by the new session, and canvas_sandbox returns it idempotently.
  const updated = (await elements(request, board, 'frame'))[0];
  expect(updated.session).toBeTruthy();
  const claimed = await ok(request, 'canvas_sandbox', { board }, 'codex', updated.session);
  expect(claimed.sandbox).toBe(sb.id);
  expect(claimed.created).toBe(false);
  const { added: [note] } = await ok(request, 'canvas_add', { board, elements: [{ type: 'note', text: 'login' }] }, 'codex', updated.session);
  expect(note.x).toBeGreaterThanOrEqual(updated.x);
  expect(note.y).toBeGreaterThanOrEqual(updated.y);
});

test('human converts an existing frame with notes into a sandbox and nests a child sandbox inside it', async ({ page, request }, info) => {
  const board = newBoard(info);
  // Create a plain frame with a note inside via human ops.
  const frameId = 'f-plain';
  const noteId = 'n-inside';
  await request.post(`/api/ops?board=${board}`, {
    data: {
      ops: [
        { op: 'add', element: { id: frameId, type: 'frame', x: 100, y: 100, w: 900, h: 600, color: 'white', text: 'Checkout', z: 0 } },
        { op: 'add', element: { id: noteId, type: 'note', x: 160, y: 180, w: 200, h: 140, color: 'yellow', text: 'Cart items', z: 1 } },
      ],
    },
  });

  await open(page, board);
  // Select the frame via its label and click "Sandbox" in the selection bar.
  await page.locator(`[data-id="${frameId}"] > .label`).click();
  await expect(page.locator('#ctxbar [data-act="sandbox"]')).toBeVisible();
  await page.locator('#ctxbar [data-act="sandbox"]').click();

  await expect(page.locator('#sandboxDialog')).toBeVisible();
  await expect(page.locator('#sbDlgInside')).toContainText('Includes 1 element inside');
  await page.locator('#sbAgentPicker [data-agent="claude"]').click();
  await page.locator('#sbPrompt').fill('ECHO_MODEL Redesign checkout');
  await page.locator('#sbDlgSubmit').click();
  await expect(page.locator('#sandboxDialog')).toBeHidden();

  const frames = await elements(request, board, 'frame');
  const outer = frames.find((f) => f.id === frameId);
  expect(outer.sandbox).toBe(true);
  expect(outer.session).toBeTruthy();

  // Verify the note inside became a target of the new session.
  const tasksRes = await (await request.get(`/api/tasks?board=${board}`)).json();
  const leadTask = tasksRes.tasks.find((t) => t.id === outer.session);
  expect(leadTask.targets).toContain(noteId);

  // Creating a sandbox inside the outer sandbox via API automatically sets parentTask.
  const childRes = await request.post(`/api/sandboxes?board=${board}`, {
    data: { x: 420, y: 180, w: 420, h: 320, title: 'Payment step', agent: 'codex', prompt: 'ECHO_MODEL Handle cards', dispatch: false },
  });
  expect(childRes.ok(), await childRes.text()).toBeTruthy();
  const child = await childRes.json();
  expect(child.task.parentTask).toBe(outer.session);
  expect(child.frame.session).toBe(child.task.id);
});
