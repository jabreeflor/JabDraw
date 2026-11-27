// Agent sessions and their conversation threads. The "agents" here are
// tests/fixtures/fake-agent.mjs, launched by jdraw the way it launches Claude, Codex and Pi.
import { test, expect } from '@playwright/test';
import { newBoard, open, elements, waitForElements, agentAdd, session } from './helpers.mjs';

async function start(request, board, agent, prompt, targets = []) {
  const r = await request.post(`/api/tasks?board=${board}`, { data: { agent, prompt, targets } });
  expect(r.ok(), await r.text()).toBeTruthy();
  return r.json();
}
const status = async (request, board, id) => (await session(request, board, id))?.status;
const thread = (page) => page.locator('#threadMsgs');
const agentSaid = (page) => page.locator('#threadMsgs .msg.ai:not(.typing) .bubble');

test.afterEach(async ({ request }, info) => {
  // Stop anything a test left running.
  const board = info.annotations.find((a) => a.type === 'board')?.description;
  if (!board) return;
  for (const t of await session(request, board)) if (['queued', 'running', 'waiting'].includes(t.status)) await request.post(`/api/tasks/${t.id}/cancel?board=${board}`);
});
function boardFor(info) { const b = newBoard(info); info.annotations.push({ type: 'board', description: b }); return b; }

test.describe('threads', () => {
  test('tagging an agent from the canvas starts a session you can watch', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Dock idea' }], 'you');
    await open(page, board);
    await page.locator(`[data-id="${target.id}"]`).click();
    await page.keyboard.press('Shift+Digit2'); // @
    await expect(page.locator('#tagDialog')).toBeVisible();
    await expect(page.locator('#tagTargets')).toContainText('Dock idea');
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await page.locator('#tagPrompt').fill('Add a note next to this');
    await page.locator('#tagSend').click();

    // The thread opens, the tagged note glows and shows who is on it.
    await expect(page.locator('#threadWho')).toContainText('claude #1');
    await expect(page.locator(`[data-id="${target.id}"]`)).toHaveClass(/working/);
    await expect(page.locator(`[data-id="${target.id}"] .taskpill`)).toContainText('claude #1 · working');
    await expect(page.locator('#agents')).toContainText('1 working');
    await expect(page.locator('#agents .agent[data-agent="claude"]')).toContainText('1');
    await expect(page.locator('#agents .agent[data-agent="claude"] .av-claude img')).toBeVisible();
    await expect(thread(page).locator('.typing')).toBeVisible();

    // The agent's work lands on the canvas and its final message in the thread.
    const notes = await waitForElements(request, board, 'note', 2);
    expect(notes.find((n) => n.text === 'fake note').author).toBe('claude');
    await expect(agentSaid(page).last()).toContainText('Added fake note');
    await expect(page.locator('#threadWho .status')).toHaveText('done');
    await expect(page.locator(`[data-id="${target.id}"]`)).not.toHaveClass(/working/, { timeout: 12_000 });
  });

  test('an agent can stop and ask; you answer from the pill', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'pick a colour' }], 'you');
    await open(page, board);
    const s = await start(request, board, 'codex', 'ASK me which colour', [target.id]);
    const pill = page.locator(`[data-id="${target.id}"] .taskpill`);
    await expect(pill).toContainText('codex #1 · needs you');
    await expect(page.locator('#taskCount')).toHaveClass(/alert/);
    await pill.click();
    await expect(agentSaid(page).last()).toHaveText('Which colour?');
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Answer codex #1/);
    await page.locator('#threadInput').fill('teal');
    await page.keyboard.press('Enter');

    await expect.poll(async () => (await elements(request, board, 'note')).find((n) => n.text === 'asked note')?.color).toBe('teal');
    await expect(agentSaid(page).last()).toHaveText('Made it teal');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
  });

  test('a message sent while the agent works reaches it mid-run', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const s = await start(request, board, 'pi', 'SLOW job');
    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'pi #1' }).click();
    await expect(agentSaid(page).first()).toHaveText('working on it');
    await page.locator('#threadInput').fill('use blue instead');
    await page.keyboard.press('Enter');
    await expect(agentSaid(page).filter({ hasText: 'heard:' })).toHaveText('heard: use blue instead');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
    expect((await session(request, board, s.id)).runs).toBe(1); // same run, not a restart
  });

  test('replying to a finished session resumes the same harness session', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const s = await start(request, board, 'claude', 'Add a note');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
    const first = await session(request, board, s.id);
    expect(first.sessionId).toMatch(/^[0-9a-f-]{36}$/);

    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'claude #1' }).click();
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Reply to continue claude #1/);
    await page.locator('#threadInput').fill('one more thing');
    await page.keyboard.press('Enter');
    await expect(agentSaid(page).last()).toHaveText(`resumed ${first.sessionId}: one more thing`);
    const after = await session(request, board, s.id);
    expect(after.runs).toBe(2);
    expect(after.sessionId).toBe(first.sessionId);
  });

  test('the tag dialog defaults to full access and lets you pick canvas-only', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('Shift+Digit2');
    await expect(page.locator('#tagAccess')).toBeVisible();
    await expect(page.locator('#tagAccess')).toHaveValue('full');
    await page.locator('#tagAccess').selectOption('canvas');
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await page.locator('#tagPrompt').fill('Add a note');
    await page.locator('#tagSend').click();
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [s] = await session(request, board);
    expect(s.access).toBe('canvas');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
  });

  test('the tag dialog can continue an existing session instead of starting one', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const s = await start(request, board, 'claude', 'Add a note');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
    await page.keyboard.press('Shift+Digit2');
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await page.locator('#tagSession').selectOption(s.id);
    await expect(page.locator('#tagAccessRow')).toBeHidden();
    await page.locator('#tagPrompt').fill('and make it bigger');
    await page.locator('#tagSend').click();
    await expect(agentSaid(page).last()).toContainText('resumed');
    expect((await session(request, board)).length).toBe(1); // no new session
  });

  test('a harness runs several sessions at once, up to the limit, and queues the rest', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await start(request, board, 'claude', `HANG ${i}`)).id);
    await expect.poll(async () => (await session(request, board)).filter((t) => t.status === 'running').length).toBe(3);
    expect((await session(request, board)).filter((t) => t.status === 'queued').length).toBe(1);
    await expect(page.locator('#agents')).toContainText('4 working');
    await expect(page.locator('#agents .agent[data-agent="claude"]')).toContainText('4');
    expect((await session(request, board)).map((t) => t.n).sort()).toEqual([1, 2, 3, 4]);

    // Stopping one lets the queued one start.
    const running = (await session(request, board)).find((t) => t.status === 'running');
    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: `claude #${running.n}` }).click();
    await page.locator('#threadStop').click();
    await expect(page.locator('#threadWho .status')).toHaveText('stopped');
    await expect(page.locator('#threadMsgs .msg.system').last()).toContainText('Stopped by you');
    await expect.poll(async () => (await session(request, board)).filter((t) => t.status === 'running').length).toBe(3);
    expect((await session(request, board)).filter((t) => t.status === 'queued').length).toBe(0);
  });

  test('writing @pi in a note starts a session on that note', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('@pi tidy this up');
    await page.mouse.click(1200, 800);
    const [note] = await waitForElements(request, board, 'note');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [s] = await session(request, board);
    expect(s.agent).toBe('pi');
    expect(s.targets).toEqual([note.id]);
    expect(s.messages[0].text).toBe('@pi tidy this up');
  });

  test('typing @ prefills matching agents with keyboard and starts work right away', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('@c');

    const menu = page.locator('#mentionMenu');
    await expect(menu).toBeVisible();
    // Prefix matches come first: claude, codex, then substring opencode.
    await expect(menu.locator('.mention-item .m-name')).toHaveText(['@claude', '@codex', '@opencode']);
    await expect(menu.locator('.mention-item').first()).toHaveAttribute('aria-selected', 'true');

    // ArrowDown to codex, Enter prefills "@codex " and closes the menu without leaving edit mode.
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator('.mention-item').nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await expect(page.locator('#mentionChip')).toContainText('Start codex');

    await page.keyboard.type('build a prototype');
    await page.keyboard.press('ControlOrMeta+Enter');

    const [note] = await waitForElements(request, board, 'note');
    expect(note.text).toBe('@codex build a prototype');
    await expect(page.locator(`[data-id="${note.id}"] .mention`)).toHaveText('@codex');
    await expect(page.locator(`[data-id="${note.id}"]`)).toHaveClass(/working/);
    await expect(page.locator(`[data-id="${note.id}"] .taskpill`)).toContainText('codex #1');

    // Agent actually ran and landed work on the canvas right away.
    const notes = await waitForElements(request, board, 'note', 2);
    expect(notes.find((n) => n.text === 'fake note').author).toBe('codex');
    const [s] = await session(request, board);
    expect(s.agent).toBe('codex');
    expect(s.targets).toEqual([note.id]);
    expect(s.messages[0].text).toBe('@codex build a prototype');
  });

  test('clicking a prefill agent in a text element and clicking Start launches it immediately', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('t');
    await page.mouse.click(500, 300);
    await page.keyboard.type('Hey @');

    const menu = page.locator('#mentionMenu');
    await expect(menu).toBeVisible();
    await menu.locator('.mention-item[data-agent="claude"]').click();
    await expect(menu).toBeHidden();

    // Editor kept focus so continuing to type appends after "@claude ".
    await page.keyboard.type('sketch this');
    const chip = page.locator('#mentionChip');
    await expect(chip).toContainText('Start claude');
    await chip.click();

    const [txt] = await waitForElements(request, board, 'text');
    expect(txt.text).toBe('Hey @claude sketch this');
    const notes = await waitForElements(request, board, 'note', 1);
    expect(notes[0].author).toBe('claude');
    const [s] = await session(request, board);
    expect(s.agent).toBe('claude');
    expect(s.targets).toEqual([txt.id]);
  });

  test('Tab prefills, Escape dismisses only the menu, and emails do not trigger mentions', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('contact test@claude.com and @p');

    const menu = page.locator('#mentionMenu');
    await expect(menu).toBeVisible();
    // Escape dismisses only the popup while keeping edit mode active.
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.keyboard.type('i');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden();
    await page.keyboard.type('check this');
    await page.mouse.click(1200, 800);

    const [note] = await waitForElements(request, board, 'note');
    expect(note.text).toBe('contact test@claude.com and @pi check this');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const sessions = await session(request, board);
    expect(sessions.map((s) => s.agent)).toEqual(['pi']); // email @claude did not trigger
  });

  test('a failed run says why, and sessions can be deleted', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const s = await start(request, board, 'codex', 'FAIL please');
    await expect.poll(() => status(request, board, s.id)).toBe('failed');
    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'codex #1' }).click();
    await expect(page.locator('#threadMsgs .msg.system').last()).toContainText('exited with code 3');
    await expect(page.locator('#threadMsgs .msg.system').last()).toContainText('something broke');
    page.once('dialog', (d) => d.accept());
    await page.locator('#threadDelete').click();
    await expect(page.locator('#feedMain')).toBeVisible();
    await expect.poll(async () => (await session(request, board)).length).toBe(0);
  });
});

test.describe('agy (Antigravity)', () => {
  // agy picks its own conversation id and prints one JSON object: jdraw must take the
  // reply from "response" (not show raw JSON) and resume with the id it printed.
  test('shows the JSON reply as text and resumes the same conversation', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'for agy' }], 'you');
    await open(page, board);
    const s = await start(request, board, 'agy', 'Add a note next to this', [target.id]);

    const notes = await waitForElements(request, board, 'note', 2);
    expect(notes.find((n) => n.text === 'fake note').author).toBe('agy');
    await expect.poll(() => status(request, board, s.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, s.id);
    expect(done.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    const final = done.messages.filter((m) => m.from === 'agy').pop().text;
    expect(final).toContain('Added fake note');
    expect(final).not.toContain('conversation_id');

    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'agy #1' }).click();
    await page.locator('#threadInput').fill('make it bigger');
    await page.keyboard.press('Enter');
    await expect(agentSaid(page).last()).toContainText(`resumed ${done.sessionId}: make it bigger`, { timeout: 15_000 });
    expect((await session(request, board, s.id)).sessionId).toBe(done.sessionId);
  });
});

test.describe('active agents bar and quick view', () => {
  test('hides generic agent icon, shows agent logos, and gives a quick view into active work', async ({ page, request }, info) => {
    const board = boardFor(info);
    // An anonymous/generic "agent" tool call must not appear in the topbar.
    await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'from generic' }], 'agent');
    await open(page, board);

    await expect(page.locator('#agents')).toContainText('0 working');
    await expect(page.locator('#agents .agent')).toHaveCount(0);
    await expect(page.locator('#agents .agent[data-agent="agent"]')).toHaveCount(0);

    // Start sessions across two different harnesses (claude + agy).
    const s1 = await start(request, board, 'claude', 'HANG one');
    const s2 = await start(request, board, 'agy', 'HANG two');

    await expect(page.locator('#agents')).toContainText('2 working');
    await expect(page.locator('#agents .agent[data-agent="claude"] .av-claude img')).toBeVisible();
    await expect(page.locator('#agents .agent[data-agent="claude"] .agent-n')).toHaveText('1');
    await expect(page.locator('#agents .agent[data-agent="agy"] .av-agy img')).toHaveAttribute('src', '/icons/agy.svg');
    await expect(page.locator('#agents .agent[data-agent="agy"] .agent-n')).toHaveText('1');
    await expect(page.locator('#agents .agent[data-agent="agent"]')).toHaveCount(0);

    // Clicking the bar opens the quick view popover with both active sessions.
    await page.locator('#agents .agents-trigger').click();
    const pop = page.locator('#agentsPop');
    await expect(pop).toBeVisible();
    await expect(pop.locator('.ap-pill')).toHaveText('2 working');
    await expect(pop.locator(`.ap-row[data-task="${s1.id}"]`)).toContainText('claude #1');
    await expect(pop.locator(`.ap-row[data-task="${s2.id}"]`)).toContainText('agy #1');

    // Escape closes the quick view.
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();

    // Reopen and click a session row to jump straight into its thread.
    await page.locator('#agents .agents-trigger').click();
    await pop.locator(`.ap-row[data-task="${s1.id}"]`).click();
    await expect(pop).toBeHidden();
    await expect(page.locator('#threadWho')).toContainText('claude #1');

    // Stopping both sessions brings the count back to 0 working while keeping logos idle.
    await request.post(`/api/tasks/${s1.id}/cancel?board=${board}`);
    await request.post(`/api/tasks/${s2.id}/cancel?board=${board}`);
    await expect(page.locator('#agents')).toContainText('0 working');
  });
});

test.describe('redesigned chat window', () => {
  test('supports floating, docked and mini-pill layouts, session switcher & tabs, and spatial canvas links', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [n1, n2] = await agentAdd(request, board, [
      { type: 'note', x: 0, y: 0, w: 220, h: 140, color: 'yellow', text: 'Hero copy' },
      { type: 'note', x: 280, y: 0, w: 220, h: 140, color: 'blue', text: 'Pricing card' },
    ], 'you');
    await open(page, board);

    const s1 = await start(request, board, 'claude', 'ASK me which colour', [n1.id]);
    const s2 = await start(request, board, 'codex', 'Add a note', [n2.id]);
    await expect.poll(() => status(request, board, s1.id)).toBe('waiting');
    await expect.poll(() => status(request, board, s2.id)).toBe('done');

    // Fit board in view after codex's auto-focus, then open s1 from its canvas pill -> Floating layout on the right.
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(350);
    await page.locator(`[data-id="${n1.id}"] .taskpill`).click();
    await expect(page.locator('#thread')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/chat-floating/);
    await expect(page.locator('#threadCtx .chat-el-chip')).toContainText('Hero copy');

    // Hovering a linked element chip spotlights it on the canvas via #hoverbox.
    await page.locator('#threadCtx .chat-el-chip').first().hover();
    await expect(page.locator('#hoverbox')).toBeVisible();

    // Toggle Floating -> Docked right panel -> Mini pill -> Expand back to Docked.
    await page.locator('#chatDockBtn').click();
    await expect(page.locator('body')).toHaveClass(/chat-docked/);
    await page.locator('#chatCompactBtn').click();
    await expect(page.locator('#thread')).toBeHidden();
    await expect(page.locator('#chatPill')).toBeVisible();
    await expect(page.locator('#chatPillName')).toHaveText('claude #1');
    await page.locator('#chatPillExpand').click();
    await expect(page.locator('#thread')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/chat-docked/);

    // Switch sessions via the header dropdown, then enable Open Tabs in the overflow menu.
    await page.locator('#threadSwitcherBtn').click();
    await expect(page.locator('#threadSwitcher')).toBeVisible();
    await page.locator(`#threadSwitcher [data-switch-id="${s2.id}"]`).click();
    await expect(page.locator('#threadWho')).toContainText('codex #1');

    await page.locator('#chatMoreBtn').click();
    await page.locator('#chatToggleTabs').click();
    await expect(page.locator('#chatTabs')).toBeVisible();
    await expect(page.locator('#chatTabs .chat-tab')).toHaveCount(2);
    await page.locator(`#chatTabs [data-tab-id="${s1.id}"]`).click();
    await expect(page.locator('#threadWho')).toContainText('claude #1');

    // Select a canvas note and attach it to the composer via + Attach 1 selected.
    await page.locator(`[data-id="${n2.id}"]`).click();
    await expect(page.locator('#chatAttachSel')).toContainText('+ Attach 1 selected');
    await page.locator('#chatAttachSel').click();
    await expect(page.locator('#chatAttached .chat-att-chip')).toContainText('Pricing card');

    // Send reply with attached reference -> resolves waiting state.
    await page.locator('#threadInput').fill('teal');
    await page.keyboard.press('Enter');
    await expect.poll(() => status(request, board, s1.id)).toBe('done');
    const finalSession = await session(request, board, s1.id);
    const userMsg = finalSession.messages.filter((m) => m.from === 'you').pop();
    expect(userMsg.text).toContain(n2.id);
  });
});
