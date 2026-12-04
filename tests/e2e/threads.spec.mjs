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

    // The thread opens, the fast model renames "claude #1" to a short title, and the tagged note glows.
    await expect(page.locator('#threadWho')).toContainText('Add a note next to this');
    await expect(page.locator('#chatAccessBadge')).toHaveText('Full access');
    await expect(page.locator('#chatModelBadge')).toHaveText('Opus');
    await expect(page.locator(`[data-id="${target.id}"]`)).toHaveClass(/working/);
    await expect(page.locator(`[data-id="${target.id}"] .taskpill`)).toContainText('Add a note next to this · working');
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
    await expect(pill).toContainText('Ask me which colour · needs you');
    await expect(page.locator('#taskCount')).toHaveClass(/alert/);
    await pill.click();
    await expect(agentSaid(page).last()).toHaveText('Which colour?');
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Answer Ask me which colour/);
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
    await page.locator('#taskList li', { hasText: 'Slow job' }).click();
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
    await page.locator('#taskList li', { hasText: 'Add a note' }).click();
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Reply to continue Add a note/);
    await page.locator('#threadInput').fill('one more thing');
    await page.keyboard.press('Enter');
    await expect(agentSaid(page).last()).toHaveText(`resumed ${first.sessionId}: one more thing`);
    const after = await session(request, board, s.id);
    expect(after.runs).toBe(2);
    expect(after.sessionId).toBe(first.sessionId);
  });

  test('agent permissions are configured per agent in dashboard settings, not in the inline comment composer', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    try {
      // Inline comment composer has no modal backdrop and no access dropdown.
      await page.keyboard.press('Shift+Digit2');
      await expect(page.locator('#tagDialog')).toBeVisible();
      expect(await page.locator('#tagDialog').evaluate((el) => el.tagName)).toBe('DIV');
      await expect(page.locator('#tagDialog select[id="tagAccess"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(page.locator('#tagDialog')).toBeHidden();

      // Open Agent Settings modal from the dashboard rail and restrict claude to canvas-only.
      await page.locator('#settingsBtn').click();
      await expect(page.locator('#settingsDialog')).toBeVisible();
      await page.getByRole('tab', { name: 'Agents', exact: true }).click();
      const claudeRow = page.locator('#settingsList [data-settings-agent="claude"]');
      await expect(claudeRow.locator('[data-access="full"]')).toHaveAttribute('aria-pressed', 'true');
      await claudeRow.locator('[data-access="canvas"]').click();
      await expect(claudeRow.locator('[data-access="canvas"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(claudeRow.locator('[data-row-saved="claude"]')).toHaveClass(/show/);
      await page.locator('#settingsDialog button', { hasText: 'Done' }).click();
      await expect(page.locator('#settingsDialog')).toBeHidden();

      // Routing to claude from the inline composer applies its saved canvas-only permission.
      await page.keyboard.press('Shift+Digit2');
      await page.locator('.tagagent', { hasText: 'claude' }).click();
      await page.locator('#tagPrompt').fill('Add a note');
      await page.locator('#tagSend').click();
      await expect.poll(async () => (await session(request, board)).length).toBe(1);
      const [s] = await session(request, board);
      await expect.poll(() => status(request, board, s.id)).toBe('done');
      const done = await session(request, board, s.id);
      expect(done.access).toBe('canvas');
    } finally {
      await request.post('/api/settings', { data: { agentAccess: { claude: 'full' } } });
    }
  });

  test('the inline comment composer can continue an existing session instead of starting one', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    const s = await start(request, board, 'claude', 'Add a note');
    await expect.poll(() => status(request, board, s.id)).toBe('done');
    await page.keyboard.press('Shift+Digit2');
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await page.locator('#tagSession').selectOption(s.id);
    await expect(page.locator('#tagComment')).toBeHidden();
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
    await page.locator('#taskList li', { hasText: running.title }).click();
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
    await expect(page.locator(`[data-id="${note.id}"] .taskpill`)).toContainText('Build a prototype');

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
    await page.locator('#taskList li', { hasText: 'Fail please' }).click();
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
    await page.locator('#taskList li', { hasText: 'Add a note next to this' }).click();
    await page.locator('#threadInput').fill('make it bigger');
    await page.keyboard.press('Enter');
    await expect(agentSaid(page).last()).toContainText(`resumed ${done.sessionId}: make it bigger`, { timeout: 15_000 });
    expect((await session(request, board, s.id)).sessionId).toBe(done.sessionId);
  });
});

test.describe('comments, routing, and small-model session naming', () => {
  test('leaving a comment on an element drops a pin that can be routed to an agent and auto-named by its small model', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Pricing hero' }], 'you');
    await open(page, board);

    // Select element -> @ opens minimal comment bubble with no agent preselected; Enter posts a comment.
    await page.locator(`[data-id="${target.id}"]`).click();
    await page.keyboard.press('Shift+Digit2');
    await expect(page.locator('#tagDialog')).toBeVisible();
    await expect(page.locator('#tagComment')).toBeVisible();
    await expect(page.locator('#tagSend')).toBeHidden();
    await page.locator('#tagPrompt').fill('tighten hero spacing and contrast');
    await page.keyboard.press('Enter');

    // A Figma-style teardrop pin sits on the element; no agent has started yet.
    const pin = page.locator('#commentsLayer .comment-pin');
    await expect(pin).toBeVisible();
    const [saved] = await session(request, board);
    expect(saved.status).toBe('comment');
    expect(saved.agent).toBeNull();
    expect(saved.dispatch).toBe(false);

    // Click the pin -> open thread card -> pick Claude avatar -> route!
    await pin.click();
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await pop.locator('[data-pick-agent="claude"]').click();
    await pop.locator('[data-route-go]').click();

    // Claude runs and Haiku auto-names the session.
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.agent).toBe('claude');
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('haiku');
    expect(done.title).toBe('Tighten hero spacing and contrast');
    await expect(pop).toContainText('named by haiku');

    // Sessions sidebar displays the auto-generated title + model badge.
    await page.locator('#rail [data-section="sessions"]').click();
    await expect(page.locator('#taskList li', { hasText: 'Tighten hero spacing and contrast' })).toContainText('haiku');
  });

  test('comment tool (C) places a pin on canvas that can be routed or resolved', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);

    // Press C to enter comment tool and click empty canvas.
    await page.keyboard.press('c');
    await page.mouse.click(560, 340);
    await expect(page.locator('#tagDialog')).toBeVisible();
    await page.locator('#tagPrompt').fill('explore onboarding checklist layout');
    await page.keyboard.press('Enter');

    const pin = page.locator('#commentsLayer .comment-pin');
    await expect(pin).toBeVisible();

    // Click pin -> pick Antigravity (agy) -> route -> auto-named by gemini-3.8-flash-low.
    await pin.click();
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await pop.locator('[data-pick-agent="agy"]').click();
    await pop.locator('[data-route-go]').click();

    const [saved] = await session(request, board);
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.agent).toBe('agy');
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('gemini-3.8-flash-low');
    await expect(pop).toContainText('named by gemini-3.8-flash-low');

    // Resolve hides the pin cleanly.
    await pop.locator('[data-cpop="resolve"]').click();
    await expect(pin).toBeHidden();
    expect((await session(request, board, saved.id)).resolved).toBe(true);
  });

  test('inline @mention can be left as a comment pin instead of launching immediately', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('@codex audit navigation states');

    const commentChip = page.locator('#mentionCommentChip');
    await expect(commentChip).toBeVisible();
    await commentChip.click();

    await waitForElements(request, board, 'note');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [saved] = await session(request, board);
    expect(saved.status).toBe('comment');
    expect(saved.agent).toBe('codex');
    expect(saved.dispatch).toBe(false);

    const pin = page.locator('#commentsLayer .comment-pin');
    await expect(pin).toBeVisible();
    await pin.click();

    // Codex is already pre-selected in the thread popover -> click send to route.
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await pop.locator('[data-route-go]').click();
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('gpt-6-luna');
    expect(done.title).toBe('Audit navigation states');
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
    await expect(pop.locator(`.ap-row[data-task="${s1.id}"]`)).toContainText('Hang one');
    await expect(pop.locator(`.ap-row[data-task="${s2.id}"]`)).toContainText('Hang two');

    // Escape closes the quick view.
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();

    // Reopen and click a session row to jump straight into its thread.
    await page.locator('#agents .agents-trigger').click();
    await pop.locator(`.ap-row[data-task="${s1.id}"]`).click();
    await expect(pop).toBeHidden();
    await expect(page.locator('#threadWho')).toContainText('Hang one');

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
    await expect(page.locator('#chatPillName')).toHaveText('Ask me which colour');
    await page.locator('#chatPillExpand').click();
    await expect(page.locator('#thread')).toBeVisible();
    await expect(page.locator('body')).toHaveClass(/chat-docked/);

    // Switch sessions via the header dropdown, then enable Open Tabs in the overflow menu.
    await page.locator('#threadSwitcherBtn').click();
    await expect(page.locator('#threadSwitcher')).toBeVisible();
    await page.locator(`#threadSwitcher [data-switch-id="${s2.id}"]`).click();
    await expect(page.locator('#threadWho')).toContainText('Add a note');

    await page.locator('#chatMoreBtn').click();
    await page.locator('#chatToggleTabs').click();
    await expect(page.locator('#chatTabs')).toBeVisible();
    await expect(page.locator('#chatTabs .chat-tab')).toHaveCount(2);
    await page.locator(`#chatTabs [data-tab-id="${s1.id}"]`).click();
    await expect(page.locator('#threadWho')).toContainText('Ask me which colour');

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

test.describe.serial('model selection', () => {
  test('settings configures default model and tagging allows selecting a different model on the fly', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Auth flow' }], 'you');
    await open(page, board);
    try {
      // 1. Configure default model for claude (sonnet) and codex (gpt-6-astra) in Agent Settings.
      await page.locator('#settingsBtn').click();
      await expect(page.locator('#settingsDialog')).toBeVisible();
      await page.getByRole('tab', { name: 'Agents', exact: true }).click();
      const claudeRow = page.locator('#settingsList [data-settings-agent="claude"]');
      const claudeModelSel = claudeRow.locator('select[data-default-model]');
      await claudeModelSel.selectOption('sonnet');
      await expect(claudeRow.locator('[data-row-saved="claude"]')).toHaveClass(/show/);
      const codexRow = page.locator('#settingsList [data-settings-agent="codex"]');
      await codexRow.locator('select[data-default-model]').selectOption('gpt-6-astra');
      await expect(codexRow.locator('[data-row-saved="codex"]')).toHaveClass(/show/);
      await page.locator('#settingsDialog button', { hasText: 'Done' }).click();
      await expect(page.locator('#settingsDialog')).toBeHidden();

      // 2. Tagging claude pre-selects its configured default model (sonnet) and runs with it.
      await page.locator(`[data-id="${target.id}"]`).click();
      await page.keyboard.press('Shift+Digit2');
      await expect(page.locator('#tagDialog')).toBeVisible();
      await expect(page.locator('#tagModelRow')).toBeHidden();
      await page.locator('.tagagent', { hasText: 'claude' }).click();
      await expect(page.locator('#tagModelRow')).toBeVisible();
      await expect(page.locator('#tagModel')).toHaveValue('sonnet');
      await page.locator('#tagPrompt').fill('ECHO_MODEL default run');
      await page.locator('#tagSend').click();

      await expect(agentSaid(page).last()).toContainText('model:sonnet');
      await expect(page.locator('#chatModelBadge')).toHaveText('Sonnet');
      const sessionsAfterDefault = await session(request, board);
      expect(sessionsAfterDefault[0].model).toBe('sonnet');

      // 3. Tagging claude again, override the model on the fly to opus!
      await page.locator('#threadBack').click();
      await page.locator(`[data-id="${target.id}"]`).click();
      await page.keyboard.press('Shift+Digit2');
      await page.locator('.tagagent', { hasText: 'claude' }).click();
      await expect(page.locator('#tagModel')).toHaveValue('sonnet');
      await page.locator('#tagModel').selectOption('opus');
      await page.locator('#tagPrompt').fill('ECHO_MODEL override run');
      await page.locator('#tagSend').click();

      await expect(agentSaid(page).last()).toContainText('model:opus');
      await expect(page.locator('#chatModelBadge')).toHaveText('Opus');

      // 4. Routing a saved canvas comment lets you override codex's default model on the fly.
      await page.locator('#threadBack').click();
      await page.keyboard.press('c');
      await page.mouse.click(560, 340);
      await page.locator('#tagPrompt').fill('ECHO_MODEL routed comment');
      await page.keyboard.press('Enter');

      const pin = page.locator('#commentsLayer .comment-pin').last();
      await expect(pin).toBeVisible();
      await pin.click();
      const pop = page.locator('#commentPopover');
      await pop.locator('[data-pick-agent="codex"]').click();
      const cpopModel = pop.locator('[data-cpop-model]');
      await expect(cpopModel).toHaveValue('gpt-6-astra');
      await cpopModel.selectOption('gpt-6-luna');
      await pop.locator('[data-route-go]').click();

      await expect.poll(async () => {
        const list = await session(request, board);
        const codexTask = list.find((t) => t.agent === 'codex');
        return codexTask?.status === 'done' ? codexTask : null;
      }, { timeout: 15_000 }).not.toBeNull();
      const codexTask = (await session(request, board)).find((t) => t.agent === 'codex');
      expect(codexTask.model).toBe('gpt-6-luna');
      expect(codexTask.messages.some((m) => m.text.includes('model:gpt-6-luna'))).toBe(true);
    } finally {
      await request.post('/api/settings', { data: { agentModels: { claude: '', codex: '' } } });
    }
  });

  test('inline @mention in a sticky note lets you switch models on the fly without blurring', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('@agy ECHO_MODEL inline mention');

    const modelChip = page.locator('#mentionModelChip');
    await expect(modelChip).toBeVisible();
    await modelChip.click();
    const modelMenu = page.locator('#mentionModelMenu');
    await expect(modelMenu).toBeVisible();
    await modelMenu.locator('[data-mention-model="claude-opus-5-5-high"]').click();
    await expect(modelChip).toContainText('Claude Opus 5.5 (High)');

    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(async () => {
      const list = await session(request, board);
      return list[0]?.status === 'done' ? list[0] : null;
    }, { timeout: 15_000 }).not.toBeNull();
    const [s] = await session(request, board);
    expect(s.agent).toBe('agy');
    expect(s.model).toBe('claude-opus-5-5-high');
    expect(s.messages.some((m) => m.text.includes('model:claude-opus-5-5-high'))).toBe(true);
  });

  test('defaults use non-fast models, UI has no emojis, and opening a session renames claude #1 via fast model', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);

    // 1. Agent settings defaults to non-fast models (Opus, GPT-6.2-Sol, Gemini 4 Neon) and shows no emojis.
    await page.locator('#settingsBtn').click();
    await expect(page.locator('#settingsDialog')).toBeVisible();
      await page.getByRole('tab', { name: 'Agents', exact: true }).click();
    await expect(page.locator('#settingsList [data-settings-agent="claude"] select[data-default-model]')).toHaveValue('opus');
    await expect(page.locator('#settingsList [data-settings-agent="codex"] select[data-default-model]')).toHaveValue('gpt-6.2-sol');
    await expect(page.locator('#settingsList [data-settings-agent="agy"] select[data-default-model]')).toHaveValue('gemini-4-neon-high');
    await expect(page.locator('#settingsList [data-settings-agent="opencode"] select[data-default-model]')).toHaveValue('opencode/big-pickle');
    const settingsText = await page.locator('#settingsDialog').innerText();
    expect(/\p{Extended_Pictographic}|✦/u.test(settingsText)).toBe(false);
    await page.locator('#settingsDialog button', { hasText: 'Done' }).click();

    // 2. Starting a new claude session starts as "claude #1", then haiku renames it live to a short one-sentence title.
    await page.keyboard.press('Shift+Digit2');
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await expect(page.locator('#tagModel')).toHaveValue('opus');
    await page.locator('#tagPrompt').fill('SLOW_TITLE Build a short video trailer for this app');
    await page.locator('#tagSend').click();

    await expect(page.locator('#thread')).toBeVisible();
    await expect(page.locator('#threadWho')).toContainText('claude #1');
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Message claude #1 while it works/);
    await expect(page.locator('#chatAccessBadge')).toHaveText('Full access');
    const chatTextBefore = await page.locator('#thread').innerText();
    expect(/\p{Extended_Pictographic}|✦/u.test(chatTextBefore)).toBe(false);

    // Once haiku finishes naming, "claude #1" is replaced by the short one-sentence title everywhere.
    await expect(page.locator('#threadWho')).toContainText('Build a short video trailer for this app', { timeout: 10_000 });
    await expect(page.locator('#threadWho')).not.toContainText('claude #1');
    await expect(page.locator('#threadTitle')).toContainText('titled by haiku');
    await expect(page.locator('#threadInput')).toHaveAttribute('placeholder', /Build a short video trailer for this app/);
    await expect(page.locator('#chatModelBadge')).toHaveText('Opus');

    // 3. Opening an existing unnamed session (dispatch: false) triggers the fast model to rename it too.
    const unnamed = await (await request.post(`/api/tasks?board=${board}`, {
      data: { agent: 'claude', prompt: 'Sketch a clean onboarding flow for mobile', dispatch: false },
    })).json();
    expect(unnamed.titleState).toBe('fallback');
    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'claude #2' }).click();
    await expect(page.locator('#threadWho')).toContainText('Sketch a clean onboarding flow for mobile', { timeout: 10_000 });
    await expect(page.locator('#threadWho')).not.toContainText('claude #2');
  });
});

test.describe('shared agent transcript context', () => {
  test('new and resumed agents receive prior board transcripts in prompts, canvas_read, and canvas_transcripts', async ({ request }, info) => {
    const board = boardFor(info);
    const otherBoard = `${board}-other`;
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Dock layout' }], 'you');

    // 1. First agent (claude) finishes a design session on this board.
    const s1 = await start(request, board, 'claude', 'Use bottom dock for wide canvas', [target.id]);
    await expect.poll(() => status(request, board, s1.id), { timeout: 15_000 }).toBe('done');

    // 2. Leave a resolved comment on the same board, plus a session on a second board.
    const commentRes = await request.post(`/api/tasks?board=${board}`, {
      data: { mode: 'comment', prompt: 'Keep Patrick Hand only on canvas nodes', targets: [target.id] },
    });
    const comment = await commentRes.json();
    await request.post(`/api/tasks/${comment.id}/resolve?board=${board}`, { data: { resolved: true } });

    const sOther = await start(request, otherBoard, 'pi', 'Archive mobile drawer rationale');
    await expect.poll(() => status(request, otherBoard, sOther.id), { timeout: 15_000 }).toBe('done');

    // 3. Tag a different agent (codex) on the same board -> it automatically gets prior transcripts
    //    in its prompt, in canvas_read, and via canvas_transcripts.
    const s2 = await start(request, board, 'codex', 'CHECK_CONTEXT Patrick Hand', [target.id]);
    await expect.poll(() => status(request, board, s2.id), { timeout: 15_000 }).toBe('done');
    const codexDone = await session(request, board, s2.id);
    const payload = JSON.parse(codexDone.messages.filter((m) => m.from === 'codex').pop().text);
    expect(payload.promptHasPrior).toBe(true);
    expect(payload.prompt).toContain('Use bottom dock for wide canvas');
    expect(payload.prompt).toContain('Keep Patrick Hand only on canvas nodes');
    expect(payload.readTranscriptCount).toBe(3);
    expect(payload.readSessions.some((t) => t.id === s1.id)).toBe(true);
    expect(payload.readSessions.some((t) => t.id === comment.id)).toBe(true);
    expect(payload.searchedIds).toContain(comment.id);
    expect(payload.searchedIds).not.toContain(s1.id);

    // 3b. External MCP/REST tool call (canvas_transcripts) filters cleanly by agent and query.
    const toolRes = await request.post('/api/tools/canvas_transcripts', {
      data: { board, agent: 'comment', query: 'Patrick Hand' },
    });
    expect(toolRes.ok()).toBeTruthy();
    const toolBody = await toolRes.json();
    expect(toolBody.transcripts.map((t) => t.id)).toEqual([comment.id]);

    // 4. REST /api/transcripts searches across all boards and includes raw run logs.
    const restRes = await request.get(`/api/transcripts?allBoards=true&query=mobile+drawer&includeLogs=true`);
    expect(restRes.ok()).toBeTruthy();
    const restBody = await restRes.json();
    expect(restBody.count).toBe(1);
    expect(restBody.transcripts[0].board).toBe(otherBoard);
    expect(restBody.transcripts[0].hasLog).toBe(true);
    expect(restBody.transcripts[0].log).toContain('run 1');

    // 5. Resuming claude after codex ran injects codex's update into claude's resume prompt.
    await request.post(`/api/tasks/${s1.id}/messages?board=${board}`, { data: { text: 'CHECK_CONTEXT' } });
    await expect.poll(async () => (await session(request, board, s1.id)).runs, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => status(request, board, s1.id), { timeout: 15_000 }).toBe('done');
    const resumedDone = await session(request, board, s1.id);
    const resumedPayload = JSON.parse(resumedDone.messages.filter((m) => m.from === 'claude').pop().text);
    expect(resumedPayload.resumed).toBe(true);
    expect(resumedPayload.promptHasUpdates).toBe(true);
    expect(resumedPayload.prompt).toContain('codex #1');
  });
});

test.describe('clickable links in messages', () => {
  test('bare URLs and Markdown links render as clickable external links in thread messages and comment popovers', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 100, y: 100, text: 'Link test' }], 'you');
    await open(page, board);

    // 1. Agent message with bare URL, Markdown link, inline code URL, and unsafe scheme.
    const s = await start(request, board, 'claude', 'LINKS please https://example.com/from-user', [target.id]);
    await expect.poll(() => status(request, board, s.id), { timeout: 15_000 }).toBe('done');

    await page.locator('#rail [data-section="sessions"]').click();
    await page.locator('#taskList li', { hasText: 'Links please' }).click();

    const userBubble = page.locator('#threadMsgs .msg.you .bubble').first();
    const userLink = userBubble.locator('a.msg-link');
    await expect(userLink).toHaveCount(1);
    await expect(userLink).toHaveAttribute('href', 'https://example.com/from-user');
    await expect(userLink).toHaveAttribute('target', '_blank');
    await expect(userLink).toHaveAttribute('rel', 'noopener noreferrer');

    const aiBubble = agentSaid(page).last();
    const aiLinks = aiBubble.locator('a.msg-link');
    await expect(aiLinks).toHaveCount(2);
    await expect(aiLinks.nth(0)).toHaveText('https://github.com/jabreeflor/jdraw/pull/20');
    await expect(aiLinks.nth(0)).toHaveAttribute('href', 'https://github.com/jabreeflor/jdraw/pull/20');
    await expect(aiLinks.nth(0)).toHaveAttribute('target', '_blank');
    await expect(aiLinks.nth(1)).toHaveText('PR details');
    await expect(aiLinks.nth(1)).toHaveAttribute('href', 'https://github.com/jabreeflor/jdraw/pull/20#discussion_r1');
    // Inline code URL stays code, not an anchor; javascript: scheme is not linkified.
    await expect(aiBubble.locator('code')).toHaveText('https://example.com/code');
    await expect(aiBubble.locator('a[href^="javascript:"]')).toHaveCount(0);
    // Links visually look like links (underlined, pointer cursor, legible color on both bubbles).
    const aiLinkStyle = await aiLinks.first().evaluate((el) => {
      const st = getComputedStyle(el);
      return { decoration: st.textDecorationLine, cursor: st.cursor };
    });
    expect(aiLinkStyle.decoration).toContain('underline');
    expect(aiLinkStyle.cursor).toBe('pointer');

    // 2. Canvas comment popover also renders clickable links.
    await page.locator('#threadBack').click();
    await expect(page.locator('#thread')).toBeHidden();
    const commentRes = await request.post(`/api/tasks?board=${board}`, {
      data: {
        mode: 'comment',
        prompt: 'Check [PR #20](https://github.com/jabreeflor/jdraw/pull/20) and https://example.com/spec.',
        targets: [target.id],
      },
    });
    expect(commentRes.ok()).toBeTruthy();
    const comment = await commentRes.json();
    await page.locator(`.comment-pin[data-task="${comment.id}"]`).click();
    const popLinks = page.locator('#commentPopover .cpop-msg-text a.msg-link');
    await expect(popLinks).toHaveCount(2);
    await expect(popLinks.nth(0)).toHaveText('PR #20');
    await expect(popLinks.nth(0)).toHaveAttribute('href', 'https://github.com/jabreeflor/jdraw/pull/20');
    await expect(popLinks.nth(1)).toHaveText('https://example.com/spec');
    await expect(popLinks.nth(1)).toHaveAttribute('href', 'https://example.com/spec');
  });
});

test.describe('multi-agent collaboration', () => {
  test('tagging multiple agents in a sticky note creates one shared pin and runs them together in one thread', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);

    // Type @claude @codex @agy in a sticky note and save as a comment first.
    await page.keyboard.press('n');
    await page.mouse.click(420, 260);
    await page.keyboard.type('@claude @codex @agy COLLAB build our shared sandbox');
    await expect(page.locator('#mentionChip')).toContainText('Start claude, codex, agy');
    await page.locator('#mentionCommentChip').click();

    const [note] = await waitForElements(request, board, 'note');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [saved] = await session(request, board);
    expect(saved.status).toBe('comment');
    expect(saved.agents).toEqual(['claude', 'codex', 'agy']);
    expect(saved.targets).toEqual([note.id]);

    // ONE multi-avatar comment pin shows all 3 agents on the note corner (no hidden overlapping pins!).
    const pins = page.locator('#commentsLayer .comment-pin');
    await expect(pins).toHaveCount(1);
    await expect(pins.first()).toHaveClass(/multi/);
    await expect(pins.first().locator('> .av-stack .av')).toHaveCount(3);

    // Click the pin -> popover pre-selects all 3 agents -> route to all 3 together!
    await pins.first().click();
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await expect(pop.locator('.cb-token')).toHaveCount(3);
    await pop.locator('[data-route-go]').click();

    // All 3 agents run in parallel inside ONE shared thread, see each other's messages, and add notes!
    await expect.poll(() => status(request, board, saved.id), { timeout: 20_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.agents).toEqual(['claude', 'codex', 'agy']);
    expect(done.participants.claude.status).toBe('done');
    expect(done.participants.codex.status).toBe('done');
    expect(done.participants.agy.status).toBe('done');

    // All 3 posted in the shared thread AND at least one synced with a teammate's peerMessages.
    const speakers = new Set(done.messages.filter((m) => m.from !== 'you' && m.from !== 'system').map((m) => m.from));
    expect([...speakers].sort()).toEqual(['agy', 'claude', 'codex']);
    expect(done.messages.some((m) => /synced with /.test(m.text))).toBe(true);

    // All 3 placed work on the canvas.
    const notes = await waitForElements(request, board, 'note', 4);
    const authors = new Set(notes.map((n) => n.author));
    expect(authors.has('claude') && authors.has('codex') && authors.has('agy')).toBe(true);

    // Opening the shared thread displays the collaborators roster and per-agent messages.
    await pop.locator('[data-cpop="thread"]').click();
    await expect(page.locator('#thread .chat-head-meta')).toContainText('claude + codex + agy');
    await expect(page.locator('#threadRoster .roster-pill')).toHaveCount(3);
  });

  test('comment composer and comment popover allow tagging multiple agents, picking per-agent models, and inviting more agents', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Shared spec' }], 'you');
    await open(page, board);

    // 1. Open comment composer on the note and toggle BOTH claude and codex, choosing per-agent models.
    await page.locator(`[data-id="${target.id}"]`).click();
    await page.keyboard.press('Shift+Digit2');
    await expect(page.locator('#tagDialog')).toBeVisible();
    await page.locator('#tagAgents .tagagent[data-agent="claude"]').click();
    await page.locator('#tagAgents .tagagent[data-agent="codex"]').click();
    await expect(page.locator('#tagToken .cb-token')).toHaveCount(2);
    await expect(page.locator('#tagModelsMulti')).toBeVisible();
    await page.locator('[data-tag-model-agent="claude"]').selectOption('opus');
    await page.locator('[data-tag-model-agent="codex"]').selectOption('gpt-6.2-sol');
    await page.locator('#tagPrompt').fill('COLLAB design and implement');
    await page.locator('#tagSend').click();

    await expect(page.locator('#thread .chat-head-meta')).toContainText('claude + codex');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [t1] = await session(request, board);
    await expect.poll(() => status(request, board, t1.id), { timeout: 20_000 }).toBe('done');
    const done1 = await session(request, board, t1.id);
    expect(done1.participants.claude.model).toBe('opus');
    expect(done1.participants.codex.model).toBe('gpt-6.2-sol');
    expect(done1.messages.some((m) => m.from === 'claude' && m.text.includes('[opus]'))).toBe(true);
    expect(done1.messages.some((m) => m.from === 'codex' && m.text.includes('[gpt-6.2-sol]'))).toBe(true);

    // 2. Targeted @mention reply resumes ONLY codex (runs goes 1 -> 2 for codex, stays 1 for claude).
    await page.locator('#threadInput').fill('@codex tighten the schema');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await session(request, board, t1.id)).participants.codex.runs, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => status(request, board, t1.id), { timeout: 15_000 }).toBe('done');
    const afterMention = await session(request, board, t1.id);
    expect(afterMention.participants.claude.runs).toBe(1);
    expect(afterMention.participants.codex.runs).toBe(2);

    // 3. Invite @agy into the live thread via the + Agent roster button!
    await page.locator('[data-roster-add]').click();
    await page.locator('[data-invite-agent="agy"]').click();
    await expect.poll(async () => (await session(request, board, t1.id)).participants?.agy?.status, { timeout: 15_000 }).toBe('done');
    const afterInvite = await session(request, board, t1.id);
    expect(afterInvite.agents).toEqual(['claude', 'codex', 'agy']);
    await expect(page.locator('#threadRoster .roster-pill')).toHaveCount(3);

    // 4. Open a fresh canvas comment (C), save it unrouted, then open its popover and tag MULTIPLE agents!
    await page.locator('#threadBack').click();
    await page.keyboard.press('c');
    await page.mouse.click(640, 320);
    await page.locator('#tagPrompt').fill('COLLAB review checkout flow');
    await page.keyboard.press('Enter');

    const commentPin = page.locator('#commentsLayer .comment-pin').last();
    await expect(commentPin).toBeVisible();
    await commentPin.click();
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await pop.locator('[data-pick-agent="claude"]').click();
    await pop.locator('[data-pick-agent="agy"]').click();
    await expect(pop.locator('.cb-token')).toHaveCount(2);
    await pop.locator('[data-route-go]').click();

    await expect.poll(async () => {
      const list = await session(request, board);
      const t2 = list.find((s) => s.id !== t1.id);
      return t2?.status === 'done' ? t2 : null;
    }, { timeout: 20_000 }).not.toBeNull();
    const t2 = (await session(request, board)).find((s) => s.id !== t1.id);
    expect(t2.agents).toEqual(['claude', 'agy']);
    expect(t2.participants.claude.status).toBe('done');
    expect(t2.participants.agy.status).toBe('done');
  });
});
