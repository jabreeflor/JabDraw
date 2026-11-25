// OpenCode 1.x uses a different MCP/permission schema from OpenCode 2.x.
// Keep the launch config structured so paths and task IDs are JSON-escaped.
export function openCodeConfig(node, bridge, task, access = 'full') {
  const permission = access === 'canvas'
    ? { '*': 'deny', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', 'jdraw_canvas_*': 'allow' }
    : { '*': 'allow' };
  return {
    mcp: { jdraw: { type: 'local', command: [node, bridge, '--agent', 'opencode', '--task', task], enabled: true, timeout: 1800000 } },
    // OpenCode deep-merges named agents; use a task-specific name so an existing
    // user-defined jdraw agent cannot contribute extra permission allow rules.
    agent: { [`jdraw-${task}`]: { mode: 'primary', description: 'Work on the shared jdraw canvas', permission } },
  };
}

// JSON events may span chunks. Parse lines as they arrive so a long tool result
// cannot push the session ID out of the dispatcher's bounded diagnostic tail.
export function openCodeOutput(onSession) {
  let pending = '', text = '', error = '';
  function line(raw) {
    let event;
    try { event = JSON.parse(raw); } catch { return; }
    if (!event || typeof event !== 'object' || Array.isArray(event)) return;
    if (typeof event.sessionID === 'string' && event.sessionID.startsWith('ses_')) onSession(event.sessionID);
    if (event.type === 'text' && typeof event.part?.text === 'string') text += `${event.part.text}\n`;
    if (event.type === 'error') error = event.error?.data?.message || event.error?.name || 'OpenCode failed';
  }
  return {
    write(chunk) {
      pending += chunk;
      let i;
      while ((i = pending.indexOf('\n')) !== -1) { line(pending.slice(0, i)); pending = pending.slice(i + 1); }
    },
    finish() { if (pending) line(pending); pending = ''; return { text: text.trim(), error }; },
  };
}
