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
      const claudeRow = page.locator('#settingsList [data-settings-agent="claude"]');
      await expect(claudeRow.locator('[data-access="full"]')).toHaveAttribute('aria-pressed', 'true');
      await claudeRow.locator('[data-access="canvas"]').click();
      await expect(claudeRow.locator('[data-access="canvas"]')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#settingsSaved')).toBeVisible();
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

test.describe('comments, routing, and small-model session naming', () => {
  test('tagging can be left as a canvas comment and routed to an agent, auto-named by its small model', async ({ page, request }, info) => {
    const board = boardFor(info);
    const [target] = await agentAdd(request, board, [{ type: 'note', x: 0, y: 0, text: 'Pricing hero' }], 'you');
    await open(page, board);

    // Select element -> @ opens tag dialog showing small-model naming hint (no manual name input).
    await page.locator(`[data-id="${target.id}"]`).click();
    await page.keyboard.press('Shift+Digit2');
    await expect(page.locator('#tagDialog')).toBeVisible();
    await page.locator('.tagagent', { hasText: 'claude' }).click();
    await expect(page.locator('#tagNamingHint')).toContainText('haiku');
    await page.locator('.tagagent', { hasText: 'agy' }).click();
    await expect(page.locator('#tagNamingHint')).toContainText('gemini-3.8-flash-low');
    await page.locator('#tagPrompt').fill('tighten hero spacing and contrast');
    await page.locator('#tagComment').click();

    // Comment is left on the element without starting any agent yet.
    const pill = page.locator(`[data-id="${target.id}"] .taskpill.s-comment`);
    await expect(pill).toBeVisible();
    await expect(pill).toContainText('Route →');
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    const [saved] = await session(request, board);
    expect(saved.status).toBe('comment');
    expect(saved.agent).toBeNull();
    expect(saved.dispatch).toBe(false);

    // Route the comment to Claude right from the inline popover.
    await pop.locator('[data-pick-agent="claude"]').click();
    await expect(pop).toContainText('haiku');
    await pop.locator('[data-route-go]').click();

    // Claude runs and Haiku auto-names the session.
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.agent).toBe('claude');
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('haiku');
    expect(done.title).toBe('Tighten Hero Spacing And');
    await expect(pop).toContainText('✦ haiku');

    // Sessions sidebar displays the auto-generated title + model badge.
    await page.locator('#rail [data-section="sessions"]').click();
    await expect(page.locator('#taskList li', { hasText: 'Tighten Hero Spacing And' })).toContainText('haiku');
  });

  test('right-clicking empty canvas leaves a floating comment pin routable to any harness', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);

    await page.mouse.click(560, 340, { button: 'right' });
    await page.locator('#ctxMenu [data-act="leave-comment-here"]').click();
    await expect(page.locator('#tagDialog')).toBeVisible();
    await page.locator('#tagPrompt').fill('explore onboarding checklist layout');
    await page.locator('#tagComment').click();

    const pin = page.locator('#commentsLayer .comment-pin');
    await expect(pin).toBeVisible();
    await expect(pin).toContainText('Route →');

    // Route to Antigravity (agy) -> auto-named by gemini-3.8-flash-low.
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await pop.locator('[data-pick-agent="agy"]').click();
    await expect(pop).toContainText('gemini-3.8-flash-low');
    await pop.locator('[data-route-go]').click();

    const [saved] = await session(request, board);
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.agent).toBe('agy');
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('gemini-3.8-flash-low');
    await expect(pin).toContainText('gemini-3.8-flash-low');
  });

  test('inline @mention can be left as a comment instead of launching immediately', async ({ page, request }, info) => {
    const board = boardFor(info);
    await open(page, board);
    await page.keyboard.press('n');
    await page.mouse.click(500, 300);
    await page.keyboard.type('@codex audit navigation states');

    const commentChip = page.locator('#mentionCommentChip');
    await expect(commentChip).toBeVisible();
    await commentChip.click();

    const [note] = await waitForElements(request, board, 'note');
    await expect.poll(async () => (await session(request, board)).length).toBe(1);
    const [saved] = await session(request, board);
    expect(saved.status).toBe('comment');
    expect(saved.agent).toBe('codex');
    expect(saved.dispatch).toBe(false);
    await expect(page.locator(`[data-id="${note.id}"] .taskpill.s-comment`)).toContainText('For @codex');

    // Route from the comment popover -> Codex runs and its small model names the session.
    const pop = page.locator('#commentPopover');
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('gpt-6-luna');
    await pop.locator('[data-route-go]').click();
    await expect.poll(() => status(request, board, saved.id), { timeout: 15_000 }).toBe('done');
    const done = await session(request, board, saved.id);
    expect(done.titleState).toBe('named');
    expect(done.titleModel).toBe('gpt-6-luna');
    expect(done.title).toBe('Audit Navigation States');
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
