#!/usr/bin/env node
// stdio MCP bridge: for harnesses that only launch MCP servers as commands.
// Relays newline-delimited JSON-RPC from stdin to the canvas server's /mcp
// endpoint (starting the server if needed) and writes replies to stdout.
//   node bin/jdraw-mcp.mjs --agent claude [--task <session id>]
import { createInterface } from 'node:readline';
import { ensureServer, BASE } from '../lib/client.mjs';

const arg = (name) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const agent = arg('--agent') || process.env.JDRAW_AGENT || '';
const task = arg('--task') || process.env.JDRAW_TASK || ''; // the session jdraw launched this agent for
const q = new URLSearchParams({ ...(agent ? { agent } : {}), ...(task ? { task } : {}), cwd: process.cwd() });
const endpoint = `${BASE}/mcp?${q}`;
let session = null;
const ready = ensureServer().catch((e) => { console.error(`[jdraw-mcp] ${e.message}`); });

const rl = createInterface({ input: process.stdin });
let chain = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  chain = chain.then(async () => {
    await ready;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
        body: line,
      });
      session = r.headers.get('mcp-session-id') || session;
      if (r.status === 202) return;
      process.stdout.write(`${await r.text()}\n`);
    } catch (e) {
      if (msg.id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: `Canvas server unreachable at ${BASE}: ${e.message}` } })}\n`);
    }
  });
});
rl.on('close', () => chain.then(() => process.exit(0)));
