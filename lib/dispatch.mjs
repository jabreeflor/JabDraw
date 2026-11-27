// Runs agent sessions. Tagging a harness starts a session: the harness is launched
// headlessly with jdraw's MCP server attached and the session's thread id. Several
// sessions per harness can run at once. While one runs, your messages reach it
// through its canvas tool calls; when it has finished, replying resumes the same
// harness session (same conversation, same context) with your message.
//
// By default runs have full tool access (shell, web, files, and canvas) so agents
// can use gh, git, local tools, etc. Pass access: "canvas" (or set "access": "canvas"
// in jdraw.config.json) to restrict runs to the canvas and read-only file access.
// Override or add harnesses in jdraw.config.json (next to package.json):
//   { "harnesses": { "claude": { "cmd": "claude", "args": [...], "resumeArgs": [...] } },
//     "access": "full", "maxParallel": 3, "maxMinutes": 20 }
// Placeholders: {prompt} {sessionId} {bridge} {node} {agent} {task} {mcpJson} {lastFile} {workdir}
// "sessionFromOutput": regex whose group 1 is the harness's session id, when it picks its own.
// "jsonResult": stdout is one JSON object; the final message is this field of it.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, createWriteStream, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { openCodeConfig, openCodeOutput } from './opencode.mjs';
import { TASK_LOG_DIR } from './paths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = join(ROOT, 'bin', 'jdraw-mcp.mjs');

const CODEX_MCP_BASE = [
  '-c', 'mcp_servers.jdraw.command="{node}"',
  '-c', 'mcp_servers.jdraw.args=["{bridge}","--agent","codex","--task","{task}"]',
  // exec mode can't prompt, so jdraw's tools are pre-approved;
  // canvas_ask may wait for your answer, so allow long tool calls.
  '-c', 'mcp_servers.jdraw.default_tools_approval_mode="approve"',
  '-c', 'mcp_servers.jdraw.tool_timeout_sec=1800',
];
const CODEX_FULL = [...CODEX_MCP_BASE, '-c', 'sandbox_mode="danger-full-access"'];
const CODEX_CANVAS = [...CODEX_MCP_BASE, '-c', 'sandbox_mode="read-only"'];

const CLAUDE_FULL = ['--mcp-config', '{mcpJson}', '--strict-mcp-config', '--permission-mode', 'bypassPermissions'];
const CLAUDE_CANVAS = ['--mcp-config', '{mcpJson}', '--strict-mcp-config',
  '--allowedTools', 'mcp__jdraw__*', 'Read', 'Grep', 'Glob', '--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit'];
const PI_FULL = ['--tools', 'read,bash,edit,write,grep,find,ls,codemode,mcp__jdraw__*'];
const PI_CANVAS = ['--tools', 'read,grep,find,ls,codemode,mcp__jdraw__*'];

// Antigravity: in full mode skip permission prompts so headless runs can use shell/web/files.
// In canvas mode, jdraw's tools and file reads are pre-approved while writes, shell commands,
// URL execution/downloads and unsandboxed runs are explicitly denied.
const AGY_FULL = ['--dangerously-skip-permissions', '--output-format', 'json'];
const AGY_CANVAS_PERMISSIONS = {
  allow: ['mcp(jdraw/*)', 'read_file(*)'],
  deny: ['write_file(*)', 'command(*)', 'execute_url(*)', 'download_url(*)', 'unsandboxed(*)'],
};
const AGY_CANVAS = ['--settings', JSON.stringify({ permissions: AGY_CANVAS_PERMISSIONS }), '--output-format', 'json'];

export const DEFAULT_HARNESSES = {
  opencode: {
    cmd: 'opencode',
    args: ['run', '--format', 'json', '--agent', 'jdraw-{task}', '{prompt}'],
    resumeArgs: ['run', '--format', 'json', '--agent', 'jdraw-{task}', '--session', '{sessionId}', '{prompt}'],
    outputFormat: 'opencode',
  },
  // Claude Code: print mode with jdraw's task-scoped MCP server.
  claude: {
    cmd: 'claude',
    args: ['-p', '{prompt}', '--session-id', '{sessionId}', ...CLAUDE_FULL],
    resumeArgs: ['-p', '{prompt}', '--resume', '{sessionId}', ...CLAUDE_FULL],
    canvasArgs: ['-p', '{prompt}', '--session-id', '{sessionId}', ...CLAUDE_CANVAS],
    canvasResumeArgs: ['-p', '{prompt}', '--resume', '{sessionId}', ...CLAUDE_CANVAS],
    env: { MCP_TOOL_TIMEOUT: '1800000' },
  },
  // Codex: exec with jdraw injected by config. Session id is read from its output.
  codex: {
    cmd: 'codex',
    args: ['exec', '--skip-git-repo-check', ...CODEX_FULL, '-o', '{lastFile}', '{prompt}'],
    resumeArgs: ['exec', 'resume', '--skip-git-repo-check', ...CODEX_FULL, '-o', '{lastFile}', '{sessionId}', '{prompt}'],
    canvasArgs: ['exec', '--skip-git-repo-check', ...CODEX_CANVAS, '-o', '{lastFile}', '{prompt}'],
    canvasResumeArgs: ['exec', 'resume', '--skip-git-repo-check', ...CODEX_CANVAS, '-o', '{lastFile}', '{sessionId}', '{prompt}'],
    sessionFromOutput: 'session id:\\s*([0-9a-f-]{36})',
  },
  // Pi: print mode, built-ins plus codemode limited to jdraw (registered by `npm run connect`).
  pi: {
    cmd: 'pi',
    args: ['-p', '--session-id', '{sessionId}', ...PI_FULL, '{prompt}'],
    resumeArgs: ['-p', '--session-id', '{sessionId}', ...PI_FULL, '{prompt}'],
    canvasArgs: ['-p', '--session-id', '{sessionId}', ...PI_CANVAS, '{prompt}'],
    canvasResumeArgs: ['-p', '--session-id', '{sessionId}', ...PI_CANVAS, '{prompt}'],
  },
  // Antigravity (agy): print mode with JSON output, jdraw registered by `npm run connect`
  // (agy reads MCP servers only from its own config). The conversation id and the final
  // message come from the JSON result.
  agy: {
    cmd: 'agy',
    args: ['-p', '{prompt}', ...AGY_FULL],
    resumeArgs: ['-p', '{prompt}', '--conversation', '{sessionId}', ...AGY_FULL],
    canvasArgs: ['-p', '{prompt}', ...AGY_CANVAS],
    canvasResumeArgs: ['-p', '{prompt}', '--conversation', '{sessionId}', ...AGY_CANVAS],
    sessionFromOutput: '"conversation_id"\\s*:\\s*"([0-9a-f-]{36})"',
    jsonResult: 'response',
  },
};

export function normalizeAccess(access, fallback = 'full') {
  return access === 'canvas' || access === 'full' ? access : fallback;
}

export function harnessArgs(h, { access = 'full', resuming = false } = {}) {
  const mode = normalizeAccess(access);
  if (mode === 'canvas') {
    if (resuming && h.canvasResumeArgs) return h.canvasResumeArgs;
    if (!resuming && h.canvasArgs) return h.canvasArgs;
  }
  return resuming ? h.resumeArgs : h.args;
}

export function config() {
  const f = process.env.JDRAW_CONFIG || join(ROOT, 'jdraw.config.json');
  let user = {};
  if (existsSync(f)) { try { user = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.error(`jdraw.config.json: ${e.message}`); } }
  return {
    harnesses: { ...DEFAULT_HARNESSES, ...(user.harnesses || {}) },
    access: normalizeAccess(user.access, 'full'),
    maxParallel: user.maxParallel || 3,
    maxMinutes: user.maxMinutes || 20,
  };
}
export function knownAgents() { return Object.keys(config().harnesses); }

const THREAD_RULES = (task) => [
  `This is a live conversation thread with the human (thread ${task.id}). Keep it a conversation:`,
  `- They can write to you while you work. Their messages arrive attached to jdraw tool results as "humanMessages". Read them and adjust course.`,
  `- Use canvas_reply to tell them what you're doing, show progress or answer them. Keep replies short.`,
  `- Use canvas_ask when you need a decision from them. It waits for their answer.`,
  `- Your final message ends this turn and is shown in the thread. They can reply to continue this same session later.`,
].join('\n');

function describeTargets(store, board, ids) {
  const b = store.board(board);
  return ids.map((id) => b.elements.get(id)).filter(Boolean)
    .map((el) => `- ${el.id} (${el.type}${el.text ? `: "${String(el.text).replace(/\s+/g, ' ').slice(0, 80)}"` : ''})`).join('\n');
}

function firstPrompt(store, board, task, port, workdir, access) {
  const targets = describeTargets(store, board, task.targets);
  const accessNote = access === 'canvas'
    ? `The project folder is ${workdir}; read files there if you need context (canvas-only access: no shell or file writes).`
    : `The project folder is ${workdir}. You have shell, web, and file access (e.g. gh, git, local files) in addition to the jdraw canvas tools.`;
  return [
    `You were tagged on jdraw, a shared design canvas (board "${board}"). The human watches it live at http://localhost:${port}/?board=${board}.`,
    ``,
    `${task.by === 'you' ? 'The human' : task.by} asks:`,
    task.messages[0]?.text || '',
    ``,
    targets ? `Elements they tagged:\n${targets}` : 'No elements were tagged: work wherever fits on the board.',
    ``,
    `Use the jdraw MCP tools: start with canvas_read (pass ids to look closely), make the changes on the canvas, then canvas_focus on what you made.`,
    `For working UI, add html artifacts and check their "console" in canvas_read for errors.`,
    ``,
    THREAD_RULES(task),
    ``,
    accessNote,
  ].join('\n');
}

function resumePrompt(store, board, task, messages) {
  const targets = describeTargets(store, board, task.targets);
  return [
    `The human replied in the jdraw thread ${task.id} (board "${board}"):`,
    ...messages.map((m) => `> ${m.text.replace(/\n/g, '\n> ')}`),
    ``,
    targets ? `Tagged elements:\n${targets}\n` : '',
    `Continue: canvas_read to see the board as it is now (they may have changed it), do what they ask, and answer in your final message.`,
  ].join('\n');
}

export class Dispatcher {
  constructor(store, port) {
    this.store = store;
    this.port = port;
    this.running = new Map(); // task id -> { child, board, agent }
    this.queue = []; // { board, id }
    mkdirSync(TASK_LOG_DIR, { recursive: true });
    store.subscribe((board, ev) => {
      if (ev.type === 'task' && ev.created) this.enqueue(board, ev.task.id);
      if (ev.type === 'task-message' && ev.message.from === 'you') this.onHumanMessage(board, ev.taskId);
    });
  }

  workdir(board) {
    const w = this.store.board(board).meta.workdir || process.env.JDRAW_WORKDIR;
    return w && existsSync(w) ? w : homedir();
  }

  isRunning(id) { return this.running.has(id); }

  // A reply to a session that isn't running resumes it.
  onHumanMessage(board, id) {
    const task = this.store.board(board).tasks.get(id);
    if (!task || !task.dispatch) return;
    if (this.running.has(id) || task.status === 'queued') return; // a live run picks it up via tool results
    this.store.updateTask(board, id, { status: 'queued' });
    this.enqueue(board, id);
  }

  enqueue(board, id) {
    const task = this.store.board(board).tasks.get(id);
    if (!task?.dispatch) return;
    if (!config().harnesses[task.agent]) {
      this.store.addMessage(board, id, { from: 'system', text: `No launcher for "${task.agent}". Any open ${task.agent} session can pick this up with canvas_tasks.` });
      return;
    }
    if (!this.queue.some((q) => q.id === id)) this.queue.push({ board, id });
    this.pump();
  }

  pump() {
    const { maxParallel } = config();
    for (const item of [...this.queue]) {
      const task = this.store.board(item.board).tasks.get(item.id);
      if (!task || task.status !== 'queued' || this.running.has(item.id)) { this.queue.splice(this.queue.indexOf(item), 1); continue; }
      const busy = [...this.running.values()].filter((r) => r.agent === task.agent).length;
      if (busy >= maxParallel) continue;
      this.queue.splice(this.queue.indexOf(item), 1);
      this.launch(item.board, task);
    }
  }

  launch(board, task) {
    const { harnesses, maxMinutes, access: defaultAccess } = config();
    const h = harnesses[task.agent];
    const access = normalizeAccess(task.access, defaultAccess);
    const resuming = !!task.sessionId && task.runs > 0 && !!h.resumeArgs;
    const workdir = task.workdir || this.workdir(board);
    let prompt;
    if (resuming) {
      const fresh = task.messages.filter((m) => m.from === 'you' && !m.delivered);
      prompt = resumePrompt(this.store, board, task, fresh.length ? fresh : [{ text: 'Continue.' }]);
    } else prompt = firstPrompt(this.store, board, task, this.port, workdir, access);
    this.store.markDelivered(board, task.id);

    const sessionId = task.sessionId || (h.sessionFromOutput || h.outputFormat === 'opencode' ? '' : randomUUID());
    const lastFile = join(TASK_LOG_DIR, `${task.id}.last.txt`);
    const mcpJson = JSON.stringify({ mcpServers: { jdraw: { command: process.execPath, args: [BRIDGE, '--agent', task.agent, '--task', task.id], env: { JDRAW_TASK: task.id } } } });
    const fill = (s) => s.replaceAll('{prompt}', prompt).replaceAll('{sessionId}', sessionId).replaceAll('{bridge}', BRIDGE)
      .replaceAll('{node}', process.execPath).replaceAll('{agent}', task.agent).replaceAll('{task}', task.id)
      .replaceAll('{mcpJson}', mcpJson).replaceAll('{lastFile}', lastFile).replaceAll('{workdir}', workdir);
    const args = harnessArgs(h, { access, resuming }).map(fill);
    const log = createWriteStream(join(TASK_LOG_DIR, `${task.id}.log`), { flags: 'a' });
    log.write(`\n===== run ${(task.runs || 0) + 1} ${new Date().toISOString()}${resuming ? ' (resumed)' : ''} [${access}]\n$ ${h.cmd} ${args.map((a) => (a.length > 80 ? `${a.slice(0, 77)}...` : a)).join(' ')}\n\n`);
    try { if (existsSync(lastFile)) unlinkSync(lastFile); } catch {}

    let child;
    try {
      child = spawn(h.cmd, args, {
        cwd: workdir,
        env: { ...process.env, ...(h.env || {}), ...(h.outputFormat === 'opencode' ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeConfig(process.execPath, BRIDGE, task.id, access)) } : {}), JDRAW_URL: `http://localhost:${this.port}`, JDRAW_AGENT: task.agent, JDRAW_TASK: task.id },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      this.store.updateTask(board, task.id, { status: 'failed' });
      this.store.addMessage(board, task.id, { from: 'system', text: `Could not start ${h.cmd}: ${e.message}` });
      return;
    }
    let out = '', all = '';
    const structured = h.outputFormat === 'opencode' ? openCodeOutput((id) => {
      const current = this.store.board(board).tasks.get(task.id);
      if (current && current.sessionId !== id) this.store.updateTask(board, task.id, { sessionId: id });
    }) : null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { log.write(d); if (structured) structured.write(d); else out += d; all = (all + d).slice(-20000); });
    child.stderr.on('data', (d) => { log.write(d); all = (all + d).slice(-20000); });
    this.running.set(task.id, { child, board, agent: task.agent });
    this.store.updateTask(board, task.id, { status: 'running', pid: child.pid, startedAt: Date.now(), runs: (task.runs || 0) + 1, workdir, ...(sessionId ? { sessionId } : {}) });
    this.store.touchAgent(this.store.board(board), task.agent, { task: true });

    const timer = setTimeout(() => { all += `\nStopped after ${maxMinutes} minutes.`; child.kill('SIGTERM'); }, maxMinutes * 60000);
    let finished = false;
    const finish = (code, err) => {
      if (finished) return;
      finished = true;
      const parsed = structured?.finish();
      if (parsed?.error) err = new Error(parsed.error);
      clearTimeout(timer);
      log.end();
      this.running.delete(task.id);
      const cur = this.store.board(board).tasks.get(task.id);
      if (!cur) return this.pump();
      if (!cur.sessionId && h.sessionFromOutput) {
        const m = new RegExp(h.sessionFromOutput, 'i').exec(all);
        if (m) this.store.updateTask(board, task.id, { sessionId: m[1] });
      }
      let final = '';
      try { if (existsSync(lastFile)) final = readFileSync(lastFile, 'utf8').trim(); } catch {}
      if (!final && h.jsonResult) {
        const parse = (t) => { try { return JSON.parse(t); } catch { return null; } };
        const r = parse(out.trim()) || parse(out.trim().split('\n').pop());
        if (r) final = String(r[h.jsonResult] ?? '').trim();
      }
      if (!final) final = parsed ? parsed.text : out.trim();
      if (cur.status === 'cancelled') { /* stopped by you */ }
      else if (err || code !== 0) {
        this.store.updateTask(board, task.id, { status: 'failed', endedAt: Date.now() });
        const tail = all.trim().split('\n').slice(-4).join('\n').slice(0, 800);
        this.store.addMessage(board, task.id, { from: 'system', text: err ? `Could not start ${h.cmd}: ${err.message}` : `${task.agent} exited with code ${code}.\n${tail}` });
      } else {
        if (final) this.store.addMessage(board, task.id, { from: task.agent, text: final.slice(0, 6000), final: true });
        if (cur.status !== 'failed') this.store.updateTask(board, task.id, { status: 'done', endedAt: Date.now() });
      }
      // You wrote after the agent's last tool call: take another turn for it.
      const again = this.store.board(board).tasks.get(task.id);
      if (again && again.status !== 'cancelled' && again.messages.some((m) => m.from === 'you' && !m.delivered)) {
        this.store.updateTask(board, task.id, { status: 'queued' });
        this.queue.push({ board, id: task.id });
      }
      this.pump();
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  }

  cancel(board, id) {
    const t = this.store.board(board).tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    this.queue = this.queue.filter((q) => q.id !== id);
    const run = this.running.get(id);
    const r = this.store.updateTask(board, id, { status: 'cancelled', endedAt: Date.now() });
    this.store.addMessage(board, id, { from: 'system', text: 'Stopped by you. Reply to continue the session.' });
    if (run) run.child.kill('SIGTERM');
    return r;
  }

  logOf(id) {
    const f = join(TASK_LOG_DIR, `${id}.log`);
    return existsSync(f) ? readFileSync(f, 'utf8').slice(-30000) : '';
  }
}
