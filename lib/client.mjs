// Shared by the CLI and the stdio MCP bridge: find the server, start it if needed.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSync, mkdirSync } from 'node:fs';
import { DATA_DIR, SERVER_LOG } from './paths.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BASE = (process.env.JDRAW_URL || `http://localhost:${process.env.JDRAW_PORT || 4747}`).replace(/\/$/, '');

async function alive() {
  try { const r = await fetch(`${BASE}/api/boards`, { signal: AbortSignal.timeout(800) }); return r.ok; } catch { return false; }
}

/** Ensures the canvas server is up, starting it in the background if it is local and down. */
export async function ensureServer() {
  if (await alive()) return;
  const url = new URL(BASE);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(`Canvas server not reachable at ${BASE}`);
  mkdirSync(DATA_DIR, { recursive: true });
  const log = openSync(SERVER_LOG, 'a');
  const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
    detached: true, stdio: ['ignore', log, log], env: { ...process.env, JDRAW_PORT: url.port || '4747' }, cwd: ROOT,
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if (await alive()) return;
  }
  throw new Error(`Started the canvas server but it did not answer at ${BASE}. See ${SERVER_LOG}`);
}

export async function callTool(name, args, agent) {
  const r = await fetch(`${BASE}/api/tools/${name}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-canvas-agent': agent || 'agent', ...(process.env.JDRAW_TASK ? { 'x-jdraw-task': process.env.JDRAW_TASK } : {}) }, body: JSON.stringify(args || {}),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body;
}
