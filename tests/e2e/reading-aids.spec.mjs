import { test, expect } from '@playwright/test';
import { newBoard, open, agentAdd, agentTool, elements } from './helpers.mjs';

test.describe('reading aids: arrows, step badges, and guided tour', () => {
  test('curved arrows, auto-curved opposite arrows, and pill labels render cleanly', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [
      { id: 'a', type: 'note', x: 0, y: 0, text: 'Client', step: 'Start' },
      { id: 'b', type: 'note', x: 420, y: 0, text: 'Server', step: 2 },
      { id: 'arr1', type: 'arrow', from: 'a', to: 'b', text: 'request', color: 'blue', strokeWidth: 3 },
      { id: 'arr2', type: 'arrow', from: 'b', to: 'a', text: 'response', dashed: true },
    ], 'claude');

    await open(page, board);

    // Both opposite arrows should auto-curve (quadratic Bezier Q path) and render readable label pills.
    const d1 = await page.locator('#lines g[data-id="arr1"] path.vis').getAttribute('d');
    const d2 = await page.locator('#lines g[data-id="arr2"] path.vis').getAttribute('d');
    expect(d1).toContain(' Q');
    expect(d2).toContain(' Q');
    await expect(page.locator('#lines g[data-id="arr1"] .arrow-pill')).toHaveCount(1);
    await expect(page.locator('#lines g[data-id="arr1"] text')).toHaveText('request');
    await expect(page.locator('#lines g[data-id="arr2"] path.vis')).toHaveAttribute('stroke-dasharray', '6 6');

    // Step badges render with Start styling on the first card and 2 on the second.
    const startBadge = page.locator('[data-id="a"] > .step-badge');
    await expect(startBadge).toHaveText('Start');
    await expect(startBadge).toHaveClass(/is-start/);
    await expect(page.locator('[data-id="b"] > .step-badge')).toHaveText('2');

    // Double-clicking an arrow opens the inline arrow label editor and saves changes.
    await page.locator('#lines g[data-id="arr1"] .arrow-pill').dblclick();
    await expect(page.locator('#arrowEdit')).toBeVisible();
    await page.locator('#arrowEdit').fill('HTTP POST');
    await page.keyboard.press('Enter');
    await expect(page.locator('#lines g[data-id="arr1"] text')).toHaveText('HTTP POST');
    await expect.poll(async () => (await elements(request, board, 'arrow')).find((e) => e.id === 'arr1')?.text).toBe('HTTP POST');
  });

  test('agent canvas_tour opens live walkthrough and highlights active elements and connecting arrows', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [
      { id: 'n1', type: 'note', x: 0, y: 0, text: 'Problem statement', step: 1 },
      { id: 'n2', type: 'note', x: 460, y: 0, text: 'Proposed solution', step: 2 },
      { id: 'n3', type: 'note', x: 920, y: 0, text: 'Rollout plan', step: 3 },
      { id: 'e12', type: 'arrow', from: 'n1', to: 'n2', text: 'leads to' },
      { id: 'e23', type: 'arrow', from: 'n2', to: 'n3', text: 'shipped via' },
    ], 'claude');

    await open(page, board);
    await expect(page.locator('#tourBar')).toBeHidden();

    // Agent publishes a guided tour via MCP/REST tool.
    await agentTool(request, 'canvas_tour', {
      board,
      title: 'Design Proposal',
      start: true,
      steps: [
        { ids: ['n1'], title: 'Why we are here', caption: 'Read the core pain point first.' },
        { ids: ['n2'], title: 'The solution', caption: 'This replaces the old manual flow.' },
        { ids: ['n3'], title: 'Next steps', caption: 'Phased rollout over two weeks.' },
      ],
    }, 'claude');

    await expect(page.locator('#tourBar')).toBeVisible();
    await expect(page.locator('#tourTitle')).toHaveText('Design Proposal');
    await expect(page.locator('#tourCount')).toHaveText('1 / 3');
    await expect(page.locator('#tourStepTitle')).toHaveText('Why we are here');
    await expect(page.locator('#tourCaption')).toHaveText('Read the core pain point first.');
    await expect(page.locator('#tourEdgeHint')).toContainText('leads to');
    await expect(page.locator('[data-id="n1"]')).toHaveClass(/tour-active/);
    await expect(page.locator('#lines g[data-id="e12"]')).toHaveClass(/tour-edge/);

    // Advance with Next button, then ArrowRight key.
    await page.locator('#tourNext').click();
    await expect(page.locator('#tourCount')).toHaveText('2 / 3');
    await expect(page.locator('#tourStepTitle')).toHaveText('The solution');
    await expect(page.locator('[data-id="n2"]')).toHaveClass(/tour-active/);
    await expect(page.locator('#tourEdgeHint')).toContainText('shipped via');

    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#tourCount')).toHaveText('3 / 3');
    await expect(page.locator('#tourStepTitle')).toHaveText('Next steps');
    await expect(page.locator('#tourNext')).toHaveText('Done ✓');

    // Escape closes the tour cleanly.
    await page.keyboard.press('Escape');
    await expect(page.locator('#tourBar')).toBeHidden();
    await expect(page.locator('#tourDot')).toBeVisible();
  });

  test('automatic guided tour follows step badges and arrow flows without an explicit tour', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [
      { id: 'c', type: 'note', x: 700, y: 0, text: 'Third card' },
      { id: 'a', type: 'note', x: 0, y: 0, text: 'First card' },
      { id: 'b', type: 'note', x: 350, y: 0, text: 'Second card' },
      { id: 'ab', type: 'arrow', from: 'a', to: 'b', text: 'step one' },
      { id: 'bc', type: 'arrow', from: 'b', to: 'c', text: 'step two' },
    ], 'codex');

    await open(page, board);
    await page.keyboard.press('g');
    await expect(page.locator('#tourBar')).toBeVisible();
    await expect(page.locator('#tourCount')).toHaveText('1 / 3');
    await expect(page.locator('#tourStepTitle')).toContainText('First card');
    await expect(page.locator('#tourEdgeHint')).toContainText('step one');

    await page.locator('#tourNext').click();
    await expect(page.locator('#tourStepTitle')).toContainText('Second card');
    await page.locator('#tourNext').click();
    await expect(page.locator('#tourStepTitle')).toContainText('Third card');
  });

  test('clicking a step badge jumps directly to that stop and Step button toggles badges', async ({ page, request }, info) => {
    const board = newBoard(info);
    await agentAdd(request, board, [
      { id: 'x1', type: 'note', x: 0, y: 0, text: 'Alpha', step: 1 },
      { id: 'x2', type: 'note', x: 320, y: 0, text: 'Beta', step: 2 },
      { id: 'x3', type: 'note', x: 640, y: 0, text: 'Gamma' },
    ], 'you');

    await open(page, board);
    await page.locator('[data-id="x2"] > .step-badge').click();
    await expect(page.locator('#tourBar')).toBeVisible();
    await expect(page.locator('#tourCount')).toHaveText('2 / 2');
    await expect(page.locator('[data-id="x2"]')).toHaveClass(/tour-active/);
    await page.keyboard.press('Escape');

    // Select Gamma and click Step in the context bar to assign step 3.
    await page.locator('[data-id="x3"]').click();
    await page.locator('#stepBtn').click();
    await expect(page.locator('[data-id="x3"] > .step-badge')).toHaveText('3');
    await expect.poll(async () => (await elements(request, board, 'note')).find((e) => e.id === 'x3')?.step).toBe(3);
  });

  test('guided tour bar and sandbox breadcrumb bar stack without overlapping each other, topbar, sidebar, or chat', async ({ page, request }, info) => {
    const board = newBoard(info);
    const taskRes = await request.post(`/api/tasks?board=${board}`, {
      data: { agent: 'claude', prompt: 'Voice issues triage', dispatch: false },
    });
    expect(taskRes.ok()).toBeTruthy();
    const taskId = (await taskRes.json()).id;

    const sbRes = await request.post('/api/tools/canvas_sandbox', {
      data: { board, title: 'voice — 4 open issues, one agent each', w: 960, h: 480 },
      headers: { 'x-canvas-agent': 'claude', 'x-jdraw-task': taskId },
    });
    expect(sbRes.ok()).toBeTruthy();
    const sb = await sbRes.json();

    const addRes = await request.post('/api/tools/canvas_add', {
      data: {
        board,
        elements: [
          { id: 's1', type: 'note', text: 'Start: open issues overview', step: 'Start' },
          { id: 's2', type: 'note', text: 'Issue #1 fix plan', step: 2 },
          { id: 's3', type: 'note', text: 'Verification & rollout', step: 3 },
        ],
      },
      headers: { 'x-canvas-agent': 'claude', 'x-jdraw-task': taskId },
    });
    expect(addRes.ok()).toBeTruthy();

    await open(page, board);

    // Step into the sandbox (opens #sbbar and its chat thread #thread).
    await page.locator(`.sbcover[data-sb-id="${sb.sandbox}"] .sbcard`).click();
    await expect(page.locator('#sbbar')).toBeVisible();
    await expect(page.locator('#thread')).toBeVisible();

    // Start the guided tour while inside the sandbox.
    await page.locator('#tourBtn').click();
    await expect(page.locator('#tourBar')).toBeVisible();

    const assertNoOverlap = async () => {
      const sbBox = await page.locator('#sbbar').boundingBox();
      const tourBox = await page.locator('#tourBar').boundingBox();
      const brandBox = await page.locator('#topbar .brand').boundingBox();
      const threadBox = await page.locator('#thread').boundingBox();
      expect(sbBox).toBeTruthy();
      expect(tourBox).toBeTruthy();
      expect(brandBox).toBeTruthy();
      expect(threadBox).toBeTruthy();

      // Sandbox bar clears topbar and sits cleanly above the tour card.
      expect(sbBox.y).toBeGreaterThanOrEqual(brandBox.y + brandBox.height - 1);
      expect(tourBox.y).toBeGreaterThanOrEqual(sbBox.y + sbBox.height + 4);

      // Neither HUD bubble overlaps the open chat window.
      expect(sbBox.x + sbBox.width).toBeLessThanOrEqual(threadBox.x + 1);
      expect(tourBox.x + tourBox.width).toBeLessThanOrEqual(threadBox.x + 1);
    };

    await assertNoOverlap();

    // Opening the sidebar should keep both HUD bubbles inside the remaining safe area without overlapping.
    await page.locator('#rail [data-section="layers"]').click();
    await expect(page.locator('body')).toHaveClass(/sb-open/);
    await page.waitForTimeout(300);
    await assertNoOverlap();
    const sidebarBox = await page.locator('#sidebar').boundingBox();
    const sbBoxWithSidebar = await page.locator('#sbbar').boundingBox();
    const tourBoxWithSidebar = await page.locator('#tourBar').boundingBox();
    expect(sbBoxWithSidebar.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width - 1);
    expect(tourBoxWithSidebar.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width - 1);

    // Navigating steps keeps both visible and un-overlapped; Esc closes tour first, then steps out.
    await page.locator('#tourNext').click();
    await expect(page.locator('#tourCount')).toHaveText('2 / 3');
    await assertNoOverlap();
    await page.keyboard.press('Escape');
    await expect(page.locator('#tourBar')).toBeHidden();
    await expect(page.locator('#sbbar')).toBeVisible();
  });
});
