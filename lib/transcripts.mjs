// Unified access to all agent session and comment transcripts (conversation threads
// and raw harness run logs) so every agent shares the board's design history.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SAFE_TASK_ID = /^[\w-]+$/;

export function sessionLabel(task) {
  return task.agent ? `${task.agent} #${task.n || 1}` : 'comment';
}

export function taskLogPath(dataDir, taskId) {
  if (!dataDir || !SAFE_TASK_ID.test(String(taskId || ''))) return null;
  return join(dataDir, 'tasks', `${taskId}.log`);
}

export function hasTaskLog(dataDir, taskId) {
  const file = taskLogPath(dataDir, taskId);
  return !!(file && existsSync(file));
}

export function readTaskLog(dataDir, taskId, { maxChars = 12000, full = false } = {}) {
  const file = taskLogPath(dataDir, taskId);
  if (!file || !existsSync(file)) return { exists: false, size: 0, text: '', truncated: false };
  const raw = readFileSync(file, 'utf8');
  if (full || raw.length <= maxChars) return { exists: true, size: raw.length, text: raw, truncated: false };
  const omitted = raw.length - maxChars;
  return {
    exists: true,
    size: raw.length,
    text: `… [${omitted} earlier chars omitted; pass full:true to read more]\n${raw.slice(-maxChars)}`,
    truncated: true,
  };
}

function compactText(text, maxChars) {
  const s = String(text || '');
  if (!maxChars || s.length <= maxChars) return { text: s, truncated: false };
  return { text: `${s.slice(0, maxChars)}… [${s.length} chars, read with full:true]`, truncated: true };
}

function resolveTargets(b, targetIds = []) {
  return targetIds.map((id) => {
    const el = b.elements.get(id);
    if (!el) return { id, type: 'deleted' };
    const out = { id: el.id, type: el.type };
    if (el.text) out.text = String(el.text).replace(/\s+/g, ' ').slice(0, 120);
    return out;
  });
}

export function formatTranscript(store, boardName, task, { full = false, includeLog = false, maxMessageChars = 1200, maxLogChars = 12000 } = {}) {
  const b = store.board(boardName);
  let truncated = false;
  const messages = (task.messages || []).map((m) => {
    const c = full ? { text: String(m.text || ''), truncated: false } : compactText(m.text, maxMessageChars);
    if (c.truncated) truncated = true;
    return {
      from: m.from,
      text: c.text,
      ts: m.ts,
      ...(m.final ? { final: true } : {}),
    };
  });
  const hasLog = hasTaskLog(store.dataDir, task.id);
  const logInfo = includeLog && hasLog ? readTaskLog(store.dataDir, task.id, { maxChars: maxLogChars, full }) : null;
  return {
    id: task.id,
    board: b.name,
    session: sessionLabel(task),
    agent: task.agent || null,
    title: task.title || '',
    status: task.status,
    resolved: !!task.resolved,
    by: task.by || 'you',
    ...(task.model ? { model: task.model } : {}),
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    targets: resolveTargets(b, task.targets || []),
    ...(task.anchor ? { anchor: task.anchor } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    messageCount: (task.messages || []).length,
    messages,
    ...(truncated ? { truncated: true } : {}),
    hasLog,
    ...(logInfo?.exists ? { log: logInfo.text, ...(logInfo.truncated ? { logTruncated: true } : {}) } : {}),
  };
}

function matchesElement(task, elementId) {
  const needle = String(elementId);
  if ((task.targets || []).includes(needle)) return true;
  return (task.messages || []).some((m) => String(m.text || '').includes(needle));
}

function matchesQuery(store, boardName, task, tokens) {
  if (!tokens.length) return true;
  const b = store.board(boardName);
  const parts = [
    boardName,
    task.id,
    sessionLabel(task),
    task.agent || 'comment',
    task.title || '',
    ...(task.targets || []).map((id) => `${id} ${b.elements.get(id)?.text || ''}`),
    ...(task.messages || []).map((m) => `${m.from}: ${m.text || ''}`),
  ];
  const haystack = parts.join('\n').toLowerCase();
  if (tokens.every((tok) => haystack.includes(tok))) return true;
  // Also search the raw run log on disk if one exists so design rationale or
  // details only captured in raw agent output are still discoverable.
  if (hasTaskLog(store.dataDir, task.id)) {
    const log = readTaskLog(store.dataDir, task.id, { full: true });
    const withLog = `${haystack}\n${log.text.toLowerCase()}`;
    return tokens.every((tok) => withLog.includes(tok));
  }
  return false;
}

export function listTranscripts(store, {
  board,
  allBoards = false,
  agent,
  elementId,
  query,
  includeLogs = false,
  full = false,
  limit = 25,
  excludeTaskId = null,
} = {}) {
  const boardNames = allBoards ? store.listBoards() : [board || store.defaultBoard()];
  const agentFilter = agent ? String(agent).trim().toLowerCase() : null;
  const tokens = query ? String(query).trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
  const cap = Math.min(200, Math.max(1, Number(limit) || 25));

  const matched = [];
  for (const name of boardNames) {
    if (allBoards && !store.hasBoard(name)) continue;
    for (const task of store.taskList(name)) {
      if (excludeTaskId && task.id === excludeTaskId) continue;
      if (!(task.messages || []).length) continue;
      if (agentFilter) {
        if (agentFilter === 'comment') {
          if (task.agent && task.status !== 'comment') continue;
        } else if (String(task.agent || '').toLowerCase() !== agentFilter) {
          continue;
        }
      }
      if (elementId && !matchesElement(task, elementId)) continue;
      if (tokens.length && !matchesQuery(store, name, task, tokens)) continue;
      matched.push({ boardName: name, task });
    }
  }
  matched.sort((a, b) => (b.task.updatedAt || b.task.createdAt || 0) - (a.task.updatedAt || a.task.createdAt || 0));

  const slice = matched.slice(0, cap);
  const transcripts = slice.map(({ boardName, task }) => formatTranscript(store, boardName, task, {
    full,
    includeLog: includeLogs,
    maxMessageChars: full ? 0 : 1200,
    maxLogChars: full ? 60000 : 12000,
  }));

  return {
    boards: boardNames,
    count: transcripts.length,
    total: matched.length,
    ...(matched.length > transcripts.length ? { truncated: true } : {}),
    transcripts,
  };
}

/**
 * Compact transcript list embedded in canvas_read so any agent reading a board
 * immediately sees prior agent discussions and design decisions without extra calls.
 */
export function boardTranscriptSummary(store, boardName, { ids = null, full = false, budgetChars = 12000 } = {}) {
  const b = store.board(boardName);
  const all = store.taskList(b.name).filter((t) => (t.messages || []).length > 0);
  const totalCount = all.length;
  if (!totalCount) return { transcriptCount: 0, transcripts: [] };

  let list = all;
  if (ids?.length) {
    const idSet = new Set(ids.map(String));
    list = all.filter((t) => (t.targets || []).some((tid) => idSet.has(tid))
      || (t.messages || []).some((m) => [...idSet].some((id) => String(m.text || '').includes(id))));
  }
  list.sort((a, c) => (c.updatedAt || c.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

  let used = 0;
  const out = [];
  for (const t of list) {
    const base = {
      id: t.id,
      session: sessionLabel(t),
      agent: t.agent || null,
      title: t.title || '',
      status: t.status,
      resolved: !!t.resolved,
      targets: t.targets || [],
      updatedAt: t.updatedAt,
      messageCount: t.messages.length,
      hasLog: hasTaskLog(store.dataDir, t.id),
    };
    if (full) {
      out.push({ ...base, messages: t.messages.map((m) => ({ from: m.from, text: m.text, ts: m.ts })) });
      continue;
    }
    if (used >= budgetChars) {
      out.push({ ...base, truncated: true });
      continue;
    }
    const msgs = [];
    let msgTruncated = false;
    for (const m of t.messages) {
      const remaining = budgetChars - used;
      if (remaining < 120) { msgTruncated = true; break; }
      const cap = Math.min(800, remaining);
      const raw = String(m.text || '');
      const text = raw.length > cap ? `${raw.slice(0, cap)}…` : raw;
      if (raw.length > cap) msgTruncated = true;
      msgs.push({ from: m.from, text });
      used += text.length + 24;
    }
    out.push({ ...base, messages: msgs, ...(msgTruncated ? { truncated: true } : {}) });
  }
  return { transcriptCount: totalCount, transcripts: out };
}

/**
 * Formats the messages of the task being launched. If the thread only contains
 * human/creator messages, returns their text directly; if another agent already
 * participated (e.g. a routed thread), preserves speaker labels for full context.
 */
export function formatTaskConversation(task) {
  const msgs = task.messages || [];
  if (!msgs.length) return '';
  const hasOtherSpeakers = msgs.some((m) => m.from !== 'you' && m.from !== task.by);
  if (!hasOtherSpeakers) return msgs.map((m) => m.text).join('\n\n');
  return msgs.map((m) => `${m.from}: ${m.text}`).join('\n\n');
}

/**
 * Builds a concise plain-text digest of other agent sessions and comments on the
 * board to inject directly into dispatched agent prompts so agents already know
 * prior design decisions and rationale.
 */
export function buildTranscriptPromptContext(store, boardName, task, { maxChars = 6000, sinceTs = 0 } = {}) {
  const b = store.board(boardName);
  const targetSet = new Set(task.targets || []);
  const others = store.taskList(b.name).filter((t) => {
    if (t.id === task.id || !(t.messages || []).length) return false;
    if (sinceTs > 0) {
      const latestMsg = t.messages.reduce((mx, m) => Math.max(mx, m.ts || 0), 0);
      return Math.max(t.updatedAt || 0, latestMsg) > sinceTs;
    }
    return true;
  });
  if (!others.length) return '';

  // Prioritize transcripts that touch the same tagged elements, then most recently updated.
  others.sort((a, c) => {
    const aOverlap = (a.targets || []).some((id) => targetSet.has(id)) ? 1 : 0;
    const cOverlap = (c.targets || []).some((id) => targetSet.has(id)) ? 1 : 0;
    if (aOverlap !== cOverlap) return cOverlap - aOverlap;
    return (c.updatedAt || c.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });

  const header = sinceTs > 0
    ? `Updates from other agent transcripts on board "${b.name}" since your last turn (use canvas_transcripts for full history, raw logs, or other boards):`
    : `Prior agent transcripts on board "${b.name}" (design context from other sessions and comments; use canvas_transcripts or canvas_thread for full history, raw run logs, or other boards):`;

  const lines = [header];
  let used = header.length;

  for (const t of others) {
    const targetInfo = (t.targets || []).length ? ` | targets: ${t.targets.join(', ')}` : '';
    const titlePart = t.title ? ` | "${String(t.title).replace(/\s+/g, ' ').slice(0, 60)}"` : '';
    const statusPart = t.resolved ? `${t.status}, resolved` : t.status;
    const tag = `[${sessionLabel(t)}${titlePart} | ${statusPart}${targetInfo} | id: ${t.id}]`;

    // If budget is nearly full, still emit a one-line index entry so the agent knows the thread exists.
    if (used + tag.length + 40 > maxChars) {
      const indexLine = `${tag} (${t.messages.length} messages — call canvas_thread id="${t.id}" to read)`;
      if (used + indexLine.length + 1 <= maxChars + 800) {
        lines.push(indexLine);
        used += indexLine.length + 1;
      }
      continue;
    }

    const block = [tag];
    let blockChars = tag.length + 1;
    const relevantMsgs = sinceTs > 0 ? t.messages.filter((m) => (m.ts || 0) > sinceTs) : t.messages;
    const msgsToShow = relevantMsgs.length ? relevantMsgs : t.messages.slice(-2);

    for (const m of msgsToShow) {
      const remaining = maxChars - used - blockChars;
      if (remaining < 80) {
        block.push(`  … (${t.messages.length} total messages; call canvas_thread id="${t.id}" for full transcript)`);
        break;
      }
      const singleLine = String(m.text || '').replace(/\s+/g, ' ').trim();
      const cap = Math.min(400, remaining - 16);
      const snippet = singleLine.length > cap ? `${singleLine.slice(0, cap)}…` : singleLine;
      const line = `  ${m.from}: ${snippet}`;
      block.push(line);
      blockChars += line.length + 1;
    }
    lines.push(...block);
    used += blockChars;
  }

  return lines.join('\n');
}
