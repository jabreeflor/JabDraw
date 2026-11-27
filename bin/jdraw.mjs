#!/usr/bin/env node
// `jdraw`: a shell interface to the jdraw canvas for any agent that can run
// commands (no MCP needed). Prints JSON.
import { ensureServer, callTool, BASE } from '../lib/client.mjs';
import { readFileSync, writeFileSync } from 'node:fs';

const HELP = `jdraw: read and edit the shared jdraw canvas (${BASE})

Usage:
  jdraw read [--full] [--ids a,b] [--sandbox <id>]  Everything on the board + layout map & selection
  jdraw snapshot [--sandbox <id>] [--ids a,b] [--out file.png]  Visual PNG snapshot & spatial layout diagnostics
  jdraw add '<element json | array>'    Add elements (or pipe JSON on stdin with "-")
  jdraw update '<{id,...} | array>'     Change elements
  jdraw delete <id> [id...]             Delete elements
  jdraw changes <version>               What changed since a version
  jdraw selection                       What the human has selected
  jdraw focus <id> [id...]              Move the human's view to elements
  jdraw tour '<json>' | --clear         Publish or clear an interactive guided walkthrough
  jdraw tasks [--all]                    Sessions the human started for you, with their threads
  jdraw task <id> <running|done|failed> ["result"]   Claim or finish a session
  jdraw reply <id> "<message>"           Write to the human in a session thread
  jdraw ask <id> "<question>"            Ask the human and wait for the answer
  jdraw thread <id> [--log]              Read a session's conversation (and optional raw run log)
  jdraw transcripts [query]              Read or search all agent transcripts (--all-boards, --agent, --element, --logs, --full)
  jdraw say <id> "<message>"             (as the human) write in a thread; resumes it if finished
  jdraw tag <agent> "<what to do>" [id...]          Start a session for an agent
  jdraw workdir [<folder>]               Show or set the board's project folder
  jdraw boards                          List boards
  jdraw guide                           Element types and how to work on the canvas
  jdraw mcp [--agent <name>]              Run a stdio MCP bridge for an external agent
  jdraw serve                           Run the server in the foreground
  jdraw open                            Open the canvas in the browser

Options: --board <name> (default: most recently edited), --as <agent name> (or JDRAW_AGENT; e.g. claude, codex, pi, agy)

Examples:
  jdraw add '{"type":"note","text":"Dock should be to-do oriented, not modes","color":"pink"}'
  jdraw add '{"type":"frame","id":"dock-v1","text":"Dock v1","w":1280,"h":800}'
  jdraw add '{"type":"html","parent":"dock-v1","x":0,"y":720,"w":1280,"h":80,"html":"<div style=...>"}'
  jdraw update '{"id":"dock-v1","text":"Dock v1 (approved)"}'`;

const argv = process.argv.slice(2);
const opts = { board: undefined, as: process.env.JDRAW_AGENT || 'agent', full: false, ids: undefined, sandbox: undefined, outFile: undefined, allBoards: false, agent: undefined, elementId: undefined, logs: false, limit: undefined };
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--board') opts.board = argv[++i];
  else if (a === '--as') opts.as = argv[++i];
  else if (a === '--full') opts.full = true;
  else if (a === '--all-boards') opts.allBoards = true;
  else if (a === '--agent') opts.agent = argv[++i];
  else if (a === '--element') opts.elementId = argv[++i];
  else if (a === '--sandbox') opts.sandbox = argv[++i];
  else if (a === '--out') opts.outFile = argv[++i];
  else if (a === '--logs' || a === '--log') opts.logs = true;
  else if (a === '--limit') opts.limit = Number(argv[++i]);
  else if (a === '--all') rest.push('--all');
  else if (a === '--clear') rest.push('--clear');
  else if (a === '--ids') opts.ids = argv[++i].split(',');
  else if (a === '-h' || a === '--help') rest.unshift('help');
  else rest.push(a);
}
const [cmd, ...args] = rest;

function json(arg) {
  const text = arg === '-' || arg === undefined ? readFileSync(0, 'utf8') : arg;
  try { return JSON.parse(text); } catch (e) { throw new Error(`Invalid JSON: ${e.message}`); }
}
const list = (v) => (Array.isArray(v) ? v : [v]);
const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1));

try {
  if (!cmd || cmd === 'help') { out(HELP); process.exit(0); }
  if (cmd === 'serve') { await import('../server.mjs'); }
  else if (cmd === 'mcp') { await import('./jdraw-mcp.mjs'); }
  else {
    await ensureServer();
    const board = opts.board ? { board: opts.board } : {};
    const call = (name, a) => callTool(name, { ...board, ...a }, opts.as);
    switch (cmd) {
      case 'read': out(await call('canvas_read', { full: opts.full, ids: opts.ids, sandbox: opts.sandbox })); break;
      case 'snapshot': {
        const res = await call('canvas_snapshot', { sandbox: opts.sandbox, ids: opts.ids });
        if (opts.outFile) {
          const r = await fetch(`${BASE}${res.snapshotUrl}`);
          const buf = Buffer.from(await r.arrayBuffer());
          writeFileSync(opts.outFile, buf);
          out({ ...res, savedTo: opts.outFile, bytes: buf.length });
        } else {
          out(res);
        }
        break;
      }
      case 'add': out(await call('canvas_add', { elements: list(json(args[0])) })); break;
      case 'update': out(await call('canvas_update', { updates: list(json(args[0])) })); break;
      case 'delete': out(await call('canvas_delete', { ids: args })); break;
      case 'changes': out(await call('canvas_changes', { since: Number(args[0] || 0) })); break;
      case 'selection': out(await call('canvas_selection', {})); break;
      case 'focus': out(await call('canvas_focus', { ids: args })); break;
      case 'tour': out(await call('canvas_tour', args.includes('--clear') ? { clear: true } : json(args[0]))); break;
      case 'tasks': out(await call('canvas_tasks', { all: args.includes('--all') || rest.includes('--all') })); break;
      case 'task': out(await call('canvas_task_update', { id: args[0], status: args[1], result: args.slice(2).join(' ') || undefined })); break;
      case 'reply': out(await call('canvas_reply', { id: args[0], text: args.slice(1).join(' ') })); break;
      case 'ask': out(await call('canvas_ask', { id: args[0], question: args.slice(1).join(' ') })); break;
      case 'thread': out(await call('canvas_thread', { id: args[0], includeLog: opts.logs || undefined, full: opts.full || undefined })); break;
      case 'transcripts': out(await call('canvas_transcripts', {
        query: args.join(' ').trim() || undefined,
        allBoards: opts.allBoards || undefined,
        agent: opts.agent,
        elementId: opts.elementId,
        includeLogs: opts.logs || undefined,
        full: opts.full || undefined,
        limit: Number.isFinite(opts.limit) ? opts.limit : undefined,
      })); break;
      case 'say': {
        const r = await fetch(`${BASE}/api/tasks/${args[0]}/messages${opts.board ? `?board=${opts.board}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: args.slice(1).join(' ') }) });
        out(await r.json()); break;
      }
      case 'workdir': {
        const qs = opts.board ? `?board=${opts.board}` : '';
        if (args[0]) {
          const { resolve } = await import('node:path');
          out(await (await fetch(`${BASE}/api/boards/meta${qs}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workdir: resolve(args[0]) }) })).json());
        } else out((await (await fetch(`${BASE}/api/state${qs}`)).json()).meta);
        break;
      }
      case 'tag': out(await call('canvas_tag', { agent: args[0], prompt: args[1], targets: args.slice(2) })); break;
      case 'boards': out(await call('canvas_boards', {})); break;
      case 'guide': out((await (await fetch(`${BASE}/api/tools`)).json()).guide); break;
      case 'open': {
        const { exec } = await import('node:child_process');
        const url = `${BASE}/${opts.board ? `?board=${opts.board}` : ''}`;
        exec(`${process.platform === 'darwin' ? 'open' : 'xdg-open'} "${url}"`);
        out(url);
        break;
      }
      default: throw new Error(`Unknown command "${cmd}". Run: jdraw help`);
    }
  }
} catch (e) {
  console.error(`canvas: ${e.message}`);
  process.exit(1);
}
