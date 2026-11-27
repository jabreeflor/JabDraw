#!/usr/bin/env node
// jdraw server: serves the canvas UI, keeps boards on disk, streams live
// changes to browsers over SSE and exposes the same tools to any agent harness
// over MCP (Streamable HTTP at /mcp) and plain REST (/api/tools/:name).
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Store, validBoard } from './lib/store.mjs';
import { DATA_DIR } from './lib/paths.mjs';
import { tools, runTool, GUIDE, MCP_IMAGES } from './lib/tools.mjs';
import { renderBoardSnapshot } from './lib/snapshot.mjs';
import { listTranscripts } from './lib/transcripts.mjs';
import { saveAsset, ASSET_DIR } from './lib/assets.mjs';
import { BOARD_FILE_LIMIT, exportBoard, importBoardFile } from './lib/board-transfer.mjs';
import { Dispatcher, knownAgents, titleModels, availableModels, harnessDefaultModels, warmLiveModels, config as dispatchConfig } from './lib/dispatch.mjs';
import { agentAccessMap, agentModelMap, saveSettings } from './lib/settings.mjs';
import { startArtifactServer, serveStatic } from './lib/artifacts.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.JDRAW_PORT || 4747);
const HOST = process.env.JDRAW_HOST || '127.0.0.1';
const ARTIFACT_PORT = Number(process.env.JDRAW_ARTIFACT_PORT || PORT + 1);
const store = new Store(DATA_DIR);
const PUBLIC = join(ROOT, 'public');
const dispatcher = new Dispatcher(store, PORT);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

// ---- helpers ------------------------------------------------------------------
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'content-type': isObj ? 'application/json' : 'text/plain; charset=utf-8', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  return buf.length ? JSON.parse(buf.toString('utf8')) : {};
}

function serveFile(res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(readFileSync(file));
}

// Friendly agent names from MCP clientInfo / headers.
function agentName(raw) {
  const n = String(raw || '').toLowerCase();
  if (!n) return 'agent';
  if (n.includes('claude')) return 'claude';
  if (n.includes('opencode')) return 'opencode';
  if (n.includes('codex')) return 'codex';
  if (n === 'agy' || n.includes('antigravity')) return 'agy';
  if (n === 'pi' || n.startsWith('pi-') || n.includes('pi-coding') || n.includes('pi agent')) return 'pi';
  return n.replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'agent';
}

// ---- SSE ------------------------------------------------------------------------
const streams = new Map(); // board -> Set<res>
function broadcastAll(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const set of streams.values()) for (const res of set) res.write(data);
}
store.subscribe((board, event) => {
  const set = streams.get(board);
  if (!set) return;
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of set) res.write(data);
});
setInterval(() => { for (const set of streams.values()) for (const res of set) res.write(': ping\n\n'); }, 20000);

// ---- MCP (Streamable HTTP, JSON responses) -------------------------------------------
const mcpSessions = new Map(); // MCP session id -> agent name
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

async function mcpHandle(msg, ctx) {
  const { id, method, params = {} } = msg;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize': {
      const name = ctx.forced || agentName(params.clientInfo?.name);
      const sid = randomUUID();
      mcpSessions.set(sid, name);
      ctx.newSession = sid;
      ctx.agent = name;
      return ok({
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'jdraw', version: '0.2.0' },
        instructions: GUIDE + `\nThe human views the canvas at http://localhost:${PORT}.`,
      });
    }
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description: name === 'canvas_read' ? `${description}\n\n${GUIDE}` : description, inputSchema })) });
    case 'tools/call': {
      try {
        const args = params.arguments || {};
        // The folder an agent works in becomes the board's project folder, unless one is set.
        if (ctx.cwd) { const b = store.board(args.board); if (!b.meta.workdir) store.setMeta(b.name, { workdir: ctx.cwd }); }
        const result = await runTool(store, params.name, args, { author: ctx.agent, task: ctx.task, session: ctx.sessionId });
        const content = [{ type: 'text', text: JSON.stringify(result, null, 1) }];
        const imgs = result?.[MCP_IMAGES];
        if (Array.isArray(imgs)) {
          for (const img of imgs) content.push({ type: 'image', data: img.data, mimeType: img.mimeType || 'image/png' });
        }
        return ok({ content });
      } catch (e) {
        return ok({ isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] });
      }
    }
    default:
      if (id === undefined) return null; // notification
      return fail(-32601, `Method not found: ${method}`);
  }
}

async function handleMcp(req, res, url) {
  if (req.method === 'GET') return send(res, 405, 'SSE stream not offered; POST JSON-RPC instead', { allow: 'POST, DELETE' });
  if (req.method === 'DELETE') { mcpSessions.delete(req.headers['mcp-session-id']); return send(res, 200, {}); }
  if (req.method !== 'POST') return send(res, 405, 'Method not allowed');
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const forced = url.searchParams.get('agent') ? agentName(url.searchParams.get('agent')) : null;
  const sessionId = req.headers['mcp-session-id'] || null;
  const ctx = {
    forced, sessionId, agent: forced || mcpSessions.get(sessionId) || 'agent',
    task: url.searchParams.get('task') || null, // set by the bridge for sessions jdraw launched
    cwd: url.searchParams.get('cwd') || null,
  };
  const msgs = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(msgs.map((m) => mcpHandle(m, ctx)))).filter(Boolean);
  const headers = ctx.newSession ? { 'mcp-session-id': ctx.newSession } : {};
  if (!out.length) { res.writeHead(202, headers); return res.end(); }
  send(res, 200, Array.isArray(body) ? out : out[0], headers);
}

function settingsSnapshot() {
  const launchers = knownAgents();
  const defaultAccess = dispatchConfig().access;
  return {
    launchers,
    defaultAccess,
    titleModels: titleModels(),
    agentAccess: agentAccessMap(launchers, defaultAccess),
    agentModels: agentModelMap(launchers, harnessDefaultModels()),
    availableModels: availableModels(),
  };
}

// ---- routes ---------------------------------------------------------------------
const server = createServer(async (req, res) => {
  try {
    // Guard against DNS-rebinding: only answer to local host names.
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) && HOST === '127.0.0.1') return send(res, 403, 'Forbidden host');

    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;
    // Writes only from the canvas page itself (or origin-less clients like agents and the CLI), so a
    // web page or an artifact on another origin can't change the board behind your back.
    const origin = req.headers.origin;
    if (origin && req.method !== 'GET' && origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Cross-origin writes are not allowed' });
    const board = url.searchParams.get('board') || store.defaultBoard();
    if ((p.startsWith('/api/') && p !== '/api/tools' && p !== '/api/boards' && p !== '/api/settings' && p !== '/api/transcripts') && !validBoard(board)) return send(res, 400, { error: 'Invalid board name' });

    if (p === '/mcp') return handleMcp(req, res, url);

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, join(PUBLIC, 'index.html'));
    if (req.method === 'GET' && p.startsWith('/assets/')) {
      const f = normalize(join(ASSET_DIR, p.slice(8)));
      if (!f.startsWith(ASSET_DIR)) return send(res, 403, 'Forbidden');
      return serveStatic(req, res, f, { 'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff' });
    }

    if (p === '/api/state' && req.method === 'GET') {
      const b = store.board(board);
      return send(res, 200, { board: b.name, version: b.version, elements: [...b.elements.values()], tour: b.tour || null, agents: store.agentList(b), boards: store.listBoards(), org: store.orgSnapshot(), tasks: store.taskList(b.name), ...settingsSnapshot(), artifactPort: ARTIFACT_PORT, meta: b.meta });
    }
    if (p === '/api/snapshot' && req.method === 'GET') {
      const idsParam = url.searchParams.get('ids');
      const ids = idsParam ? idsParam.split(',').map((s) => s.trim()).filter(Boolean) : null;
      const snap = renderBoardSnapshot(store, board, {
        sandbox: url.searchParams.get('sandbox') || null,
        ids,
        width: url.searchParams.get('width') ? Number(url.searchParams.get('width')) : undefined,
        height: url.searchParams.get('height') ? Number(url.searchParams.get('height')) : undefined,
        showOpenSpace: url.searchParams.get('open') !== '0',
      });
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      return res.end(snap.png);
    }
    if (p === '/api/settings' && req.method === 'GET') {
      return send(res, 200, settingsSnapshot());
    }
    if (p === '/api/settings' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        saveSettings({
          ...(body.agentAccess !== undefined ? { agentAccess: body.agentAccess } : {}),
          ...(body.agentModels !== undefined ? { agentModels: body.agentModels } : {}),
        });
        const snap = settingsSnapshot();
        broadcastAll({ type: 'settings', agentAccess: snap.agentAccess, agentModels: snap.agentModels, availableModels: snap.availableModels });
        return send(res, 200, { ok: true, agentAccess: snap.agentAccess, agentModels: snap.agentModels, availableModels: snap.availableModels });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }

    if (p === '/api/boards' && req.method === 'GET') return send(res, 200, { boards: store.listBoards(), org: store.orgSnapshot(), default: store.defaultBoard() });
    if (p === '/api/boards/create' && req.method === 'POST') {
      const body = await readJson(req);
      const name = String(body.name || '').trim();
      const folderId = body.folderId ? String(body.folderId) : null;
      try {
        const b = store.createBoard(name, { folderId });
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 201, { ok: true, board: b.name, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/move' && req.method === 'POST') {
      const body = await readJson(req);
      const targetBoard = String(body.board || board);
      const folderId = body.folderId ? String(body.folderId) : null;
      try {
        store.moveBoard(targetBoard, folderId);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, board: targetBoard, folderId, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/pin' && req.method === 'POST') {
      const body = await readJson(req);
      const targetBoard = String(body.board || board);
      const pinned = body.pinned !== false;
      try {
        store.pinBoard(targetBoard, pinned);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, board: targetBoard, pinned, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/folders' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const folder = store.createFolder(body.name, body.parentId || null);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 201, { ok: true, folder, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/folders/rename' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const folder = store.renameFolder(body.id, body.name);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, folder, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/folders/move' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const folder = store.moveFolder(body.id, body.parentId || null);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, folder, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/folders/delete' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const r = store.deleteFolder(body.id);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, ...r, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/export' && req.method === 'GET') {
      if (!store.hasBoard(board)) return send(res, 404, { error: 'Board not found' });
      try {
        const { body, omittedFolders } = exportBoard(store.board(board));
        return send(res, 200, body, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-jdraw-omitted-folders': omittedFolders,
        });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/import' && req.method === 'POST') {
      if (Number(req.headers['content-length']) > BOARD_FILE_LIMIT) return send(res, 413, { error: 'Board files must be 128 MiB or smaller' });
      try {
        const bytes = await readBody(req, BOARD_FILE_LIMIT);
        const { name, elements, tour } = importBoardFile(JSON.parse(bytes.toString('utf8')));
        const b = store.importBoard(name, elements, tour);
        broadcastAll({ type: 'boards', boards: store.listBoards(), org: store.orgSnapshot() });
        return send(res, 201, { board: b.name });
      } catch (e) { return send(res, 400, { error: e instanceof SyntaxError ? 'Board file must contain valid JSON' : e.message }); }
    }
    if (p === '/api/boards/rename' && req.method === 'POST') {
      const body = await readJson(req);
      const from = String(body.from || board), to = String(body.to || '').trim();
      try {
        for (const t of store.taskList(from)) if (dispatcher.isRunning(t.id)) return send(res, 400, { error: 'Stop active agent sessions before renaming this board' });
        const b = store.renameBoard(from, to);
        const set = streams.get(from);
        if (set && from !== to) {
          const msg = `data: ${JSON.stringify({ type: 'board-renamed', from, to })}\n\n`;
          for (const s of set) s.write(msg);
          streams.delete(from);
          if (!streams.has(to)) streams.set(to, set);
          else for (const s of set) streams.get(to).add(s);
        }
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, board: b.name, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/duplicate' && req.method === 'POST') {
      const body = await readJson(req);
      const from = String(body.from || board), to = body.to ? String(body.to).trim() : undefined;
      try {
        const b = store.duplicateBoard(from, to);
        const boards = store.listBoards(), org = store.orgSnapshot();
        broadcastAll({ type: 'boards', boards, org });
        return send(res, 200, { ok: true, board: b.name, boards, org });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/clear' && req.method === 'POST') {
      const body = await readJson(req);
      const target = String(body.board || board);
      try {
        const r = store.clearBoard(target, { author: 'you', clientId: body.clientId || null });
        return send(res, 200, { ok: true, ...r });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/delete' && req.method === 'POST') {
      const body = await readJson(req);
      const target = String(body.board || board);
      try {
        if (!validBoard(target)) throw new Error(`Invalid board name "${target}"`);
        if (store.hasBoard(target)) {
          for (const t of store.taskList(target)) if (dispatcher.isRunning(t.id)) dispatcher.cancel(target, t.id);
        }
        const r = store.deleteBoard(target);
        const org = store.orgSnapshot();
        const next = r.boards[0] || r.default || 'main';
        const set = streams.get(target);
        if (set) {
          const msg = `data: ${JSON.stringify({ type: 'board-deleted', board: target, next })}\n\n`;
          for (const s of set) s.write(msg);
          streams.delete(target);
        }
        broadcastAll({ type: 'boards', boards: r.boards, org });
        return send(res, 200, { ok: true, ...r, org, next });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }

    if (p === '/api/events' && req.method === 'GET') {
      const b = store.board(board);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'hello', version: b.version })}\n\n`);
      if (!streams.has(b.name)) streams.set(b.name, new Set());
      streams.get(b.name).add(res);
      req.on('close', () => streams.get(b.name)?.delete(res));
      return;
    }

    if (p === '/api/ops' && req.method === 'POST') {
      const body = await readJson(req);
      const ops = (body.ops || []).map((o) => (o.op === 'add' ? { ...o, raw: true } : o));
      const r = store.apply(board, ops, { author: 'you', clientId: body.clientId });
      return send(res, 200, { version: r.version });
    }

    if (p === '/api/tasks' && req.method === 'GET') {
      return send(res, 200, { tasks: store.taskList(board), ...settingsSnapshot() });
    }
    if (p === '/api/transcripts' && req.method === 'GET') {
      const allBoards = ['1', 'true'].includes(url.searchParams.get('allBoards'));
      if (!allBoards && !validBoard(board)) return send(res, 400, { error: 'Invalid board name' });
      return send(res, 200, listTranscripts(store, {
        board: url.searchParams.get('board') || undefined,
        allBoards,
        agent: url.searchParams.get('agent') || undefined,
        elementId: url.searchParams.get('elementId') || undefined,
        query: url.searchParams.get('query') || undefined,
        includeLogs: ['1', 'true'].includes(url.searchParams.get('includeLogs')),
        full: ['1', 'true'].includes(url.searchParams.get('full')),
        limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
      }));
    }
    if (p === '/api/sandboxes' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        return send(res, 200, store.createSandbox(board, {
          x: body.x,
          y: body.y,
          w: body.w,
          h: body.h,
          title: body.title,
          frameId: body.frameId,
          agent: body.agent,
          prompt: body.prompt,
          targets: body.targets,
          ...('model' in body ? { model: body.model } : {}),
          access: body.access,
          dispatch: body.dispatch !== false,
          parentTask: body.parentTask,
          clientId: body.clientId || null,
        }));
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/tasks' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        return send(res, 200, store.createTask(board, {
          agent: body.agent,
          agents: body.agents,
          prompt: body.prompt,
          targets: body.targets || [],
          by: 'you',
          dispatch: body.dispatch !== false,
          access: body.access,
          ...('model' in body ? { model: body.model } : {}),
          ...('models' in body ? { models: body.models } : {}),
          mode: body.mode,
          anchor: body.anchor,
          parentTask: body.parentTask,
        }));
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    let m;
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/route$/)) && req.method === 'POST') {
      const body = await readJson(req);
      try {
        if (!body.add && dispatcher.isRunning(m[1])) return send(res, 400, { error: 'Stop this active session before routing it to another agent' });
        return send(res, 200, store.routeTask(board, m[1], {
          agent: body.agent,
          agents: body.agents,
          access: body.access,
          ...('model' in body ? { model: body.model } : {}),
          ...('models' in body ? { models: body.models } : {}),
          dispatch: body.dispatch !== false,
          prompt: body.prompt,
          add: !!body.add,
        }));
      } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/resolve$/)) && req.method === 'POST') {
      const body = await readJson(req);
      try { return send(res, 200, store.updateTask(board, m[1], { resolved: body.resolved !== false })); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/name$/)) && req.method === 'POST') {
      const task = store.board(board).tasks.get(m[1]);
      if (!task) return send(res, 404, { error: `Session "${m[1]}" not found` });
      if (task.agent && task.status !== 'comment' && task.titleState !== 'named') {
        dispatcher.nameSession(board, m[1]);
      }
      return send(res, 200, task);
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/messages$/)) && req.method === 'POST') {
      const body = await readJson(req);
      try { return send(res, 200, store.addMessage(board, m[1], { from: 'you', text: body.text })); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)$/)) && req.method === 'DELETE') {
      if (dispatcher.isRunning(m[1])) dispatcher.cancel(board, m[1]);
      try { store.deleteTask(board, m[1]); return send(res, 200, { ok: true }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/boards/meta' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.workdir && !existsSync(body.workdir)) return send(res, 400, { error: `Folder not found: ${body.workdir}` });
      return send(res, 200, store.setMeta(board, { workdir: body.workdir || undefined }));
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/cancel$/)) && req.method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      try { return send(res, 200, dispatcher.cancel(board, m[1], body.agent || null)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/tasks\/([\w-]+)\/log$/)) && req.method === 'GET') return send(res, 200, dispatcher.logOf(m[1], url.searchParams.get('agent') || null));

    if (p === '/api/presence' && req.method === 'POST') {
      store.setPresence(board, await readJson(req));
      return send(res, 200, { ok: true });
    }

    if (p === '/api/tour' && req.method === 'POST') {
      const body = await readJson(req);
      try {
        const tour = store.setTour(board, body.clear ? null : body, { author: 'you', start: !!body.start });
        return send(res, 200, { ok: true, tour });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }

    if (p === '/api/artifact-log' && req.method === 'POST') {
      const body = await readJson(req);
      store.logArtifact(board, String(body.id), body.level, body.msg);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/assets' && req.method === 'POST') {
      const buf = await readBody(req, 1024 * 1024 * 1024);
      return send(res, 200, saveAsset(buf, url.searchParams.get('name') || ''));
    }

    if (p === '/api/tools' && req.method === 'GET') {
      return send(res, 200, { guide: GUIDE, tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    }

    if (p.startsWith('/api/tools/') && req.method === 'POST') {
      const name = p.slice('/api/tools/'.length);
      const args = await readJson(req);
      const author = agentName(req.headers['x-canvas-agent'] || args.as || 'agent');
      delete args.as;
      try { return send(res, 200, await runTool(store, name, args, { author, task: req.headers['x-jdraw-task'] || null, includeImages: false })); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }

    if (req.method === 'GET') {
      const f = normalize(join(PUBLIC, p));
      if (f.startsWith(PUBLIC)) return serveFile(res, f);
    }
    send(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
});

startArtifactServer(store, { port: ARTIFACT_PORT, host: HOST });

// Never lose the last edits: write pending saves before exiting.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { store.flush(); process.exit(0); });
process.on('exit', () => store.flush());

server.listen(PORT, HOST, () => {
  console.log(`jdraw        →  http://localhost:${PORT}   (data: ${DATA_DIR})`);
  console.log(`MCP endpoint →  http://localhost:${PORT}/mcp   (add ?agent=<name> to label an agent)`);
  console.log(`REST tools   →  http://localhost:${PORT}/api/tools`);
  console.log(`Artifacts    →  http://localhost:${ARTIFACT_PORT}/a/<board>/<id>/  (own origin, fully interactive)`);
  warmLiveModels(dispatchConfig().harnesses, () => {
    const snap = settingsSnapshot();
    broadcastAll({ type: 'settings', agentModels: snap.agentModels, availableModels: snap.availableModels });
  });
});
