// Board storage: one JSON file per board in ./data, an in-memory op log for
// change feeds, and a tiny pub/sub so the HTTP layer can fan changes out to
// every open browser tab over SSE.
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { findFreeSpot } from './layout.mjs';

export const TYPES = ['note', 'text', 'rect', 'ellipse', 'frame', 'html', 'embed', 'image', 'video', 'audio', 'arrow', 'draw'];
// Fields that define what an artifact shows; changing one clears its error log.
const CONTENT_KEYS = ['html', 'files', 'dir', 'url', 'src'];

const DEFAULTS = {
  note: { w: 220, h: 180, color: 'yellow' },
  text: { w: 320, h: 40, fontSize: 20 },
  rect: { w: 200, h: 120, color: 'white' },
  ellipse: { w: 160, h: 160, color: 'white' },
  frame: { w: 1280, h: 800, text: 'Frame', color: 'white' },
  html: { w: 800, h: 600 },
  embed: { w: 1024, h: 720 },
  image: { w: 480, h: 320 },
  video: { w: 640, h: 360, controls: true },
  audio: { w: 360, h: 64 },
  arrow: {},
  draw: { color: 'black' },
};

const LOG_LIMIT = 2000;
// Breathing room around sandboxes, so nested ones read as separate pieces of work.
const SB_INSET = 60;   // between a sandbox's edge and what it holds
const SB_HEADER = 120; // top of a sandbox kept clear for the titles of the sandboxes nested in it
const SB_GAP = 120;    // between neighbouring sandboxes
const BOARD_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED_JSON = new Set(['settings.json']);

function cleanFolderName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\0]/g, '').replace(/\s+/g, ' ').trim();
}
function validFolderName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 64;
}
function cleanStep(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Math.round(raw * 10) / 10;
  }
  if (typeof raw === 'string') {
    const s = raw.replace(/[\r\n\0]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!s) return null;
    if (/^\d+$/.test(s)) return Number(s);
    return s;
  }
  return null;
}
function cleanCurve(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 0) return null;
  return Math.max(-600, Math.min(600, Math.round(n)));
}
function cleanStrokeWidth(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1, Math.min(16, Math.round(n * 10) / 10));
}
function cleanTextLine(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\0]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
export function normalizeTour(raw, elementsMap = null) {
  if (!raw || typeof raw !== 'object') return null;
  if (!Array.isArray(raw.steps) || !raw.steps.length) return null;
  const steps = [];
  for (const s of raw.steps.slice(0, 50)) {
    if (!s || typeof s !== 'object') continue;
    const rawIds = Array.isArray(s.ids) ? s.ids : (s.id != null ? [s.id] : []);
    const ids = [];
    const seen = new Set();
    for (const id of rawIds) {
      const str = String(id || '').trim();
      if (!str || seen.has(str)) continue;
      if (elementsMap && !elementsMap.has(str)) continue;
      seen.add(str);
      ids.push(str);
    }
    if (!ids.length) continue;
    const title = cleanTextLine(s.title, 100);
    const caption = typeof s.caption === 'string' ? s.caption.replace(/\0/g, '').trim().slice(0, 500) : '';
    steps.push({ ids, ...(title ? { title } : {}), ...(caption ? { caption } : {}) });
  }
  if (!steps.length) return null;
  const title = cleanTextLine(raw.title, 120);
  const author = typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim().slice(0, 32) : 'agent';
  return {
    ...(title ? { title } : {}),
    author,
    updatedAt: Number(raw.updatedAt) || Date.now(),
    steps,
  };
}

function titleOf(text) {
  const raw = String(text).replace(/\s+/g, ' ').trim();
  const t = raw.replace(/(^|\s)@[\w-]+/g, '').replace(/\s+/g, ' ').trim() || raw;
  return t.length > 48 ? `${t.slice(0, 46).replace(/\s\S*$/, '')}…` : t;
}

function cleanModelId(model) {
  return typeof model === 'string' ? model.trim().replace(/[\r\n\0]/g, '').slice(0, 160) : '';
}

export function normalizeAgents(agent, agents) {
  const raw = [];
  if (Array.isArray(agents)) raw.push(...agents);
  if (Array.isArray(agent)) raw.push(...agent);
  else if (typeof agent === 'string' && agent.trim()) raw.push(agent);
  const out = [];
  for (const a of raw) {
    if (typeof a !== 'string') continue;
    const norm = a.trim().toLowerCase();
    if (norm && !out.includes(norm)) out.push(norm);
  }
  return out;
}

export function taskAgents(t) {
  if (!t) return [];
  if (Array.isArray(t.agents) && t.agents.length) return t.agents;
  return t.agent ? [t.agent] : [];
}

export function deriveTaskStatus(t) {
  const list = taskAgents(t);
  if (!list.length || !t.participants) return t.status;
  const statuses = list.map((a) => t.participants[a]?.status || t.status);
  if (statuses.includes('waiting')) return 'waiting';
  if (statuses.includes('running')) return 'running';
  if (statuses.includes('queued')) return 'queued';
  if (statuses.every((s) => s === 'comment')) return 'comment';
  if (statuses.includes('done')) return 'done';
  if (statuses.includes('failed')) return 'failed';
  if (statuses.includes('cancelled')) return 'cancelled';
  return t.status;
}

// Older task records (single prompt/result or single-agent) become unified collaborative threads.
function migrateTask(t) {
  const out = { ...t };
  if (!out.messages) {
    out.messages = [{ id: 'm0', from: t.by || 'you', text: t.prompt || '', ts: t.createdAt, delivered: true, deliveredTo: {} }];
    if (t.result) out.messages.push({ id: 'm1', from: t.agent, text: t.result, ts: t.endedAt || t.updatedAt, final: true, deliveredTo: {} });
  }
  const agents = normalizeAgents(out.agent, out.agents);
  out.agents = agents;
  out.agent = agents[0] || null;
  if (!out.n && out.agent) out._legacy = true;
  out.title = out.title || titleOf(out.messages[0]?.text || '');
  out.runs = out.runs ?? (t.startedAt ? 1 : 0);
  delete out.prompt; delete out.result;
  const participants = { ...(out.participants || {}) };
  for (const a of agents) {
    if (!participants[a]) {
      participants[a] = {
        agent: a,
        status: out.status || 'queued',
        runs: agents.length === 1 ? out.runs : 0,
        ...(agents.length === 1 && out.sessionId ? { sessionId: out.sessionId } : {}),
        ...(agents.length === 1 && out.access ? { access: out.access } : {}),
        ...(agents.length === 1 && out.model !== undefined ? { model: out.model } : {}),
        ...(agents.length === 1 && out.startedAt ? { startedAt: out.startedAt } : {}),
        ...(agents.length === 1 && out.endedAt ? { endedAt: out.endedAt } : {}),
        ...(agents.length === 1 && out.claimedBy ? { claimedBy: out.claimedBy } : {}),
      };
    }
    if (['queued', 'running', 'waiting'].includes(participants[a].status) && out.dispatch) {
      participants[a].status = 'failed';
    }
  }
  out.participants = participants;
  if (['queued', 'running', 'waiting'].includes(out.status) && out.dispatch) out.status = 'failed';
  if (agents.length) out.status = deriveTaskStatus(out);
  if (out.titleState === 'naming') out.titleState = 'fallback';
  return out;
}

export function validBoard(name) {
  return typeof name === 'string' && BOARD_RE.test(name);
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.boards = new Map();
    this.listeners = new Set();
    this.orgFile = join(dataDir, '.org.json');
    this.org = this.loadOrg();
  }

  // --- board organization (virtual folders & pinned boards) -----------------
  loadOrg() {
    const empty = { folders: [], boardFolders: {}, pinned: [] };
    if (!existsSync(this.orgFile)) return empty;
    try {
      const raw = JSON.parse(readFileSync(this.orgFile, 'utf8'));
      const folders = [];
      const seenIds = new Set();
      if (Array.isArray(raw?.folders)) {
        for (const f of raw.folders) {
          const id = typeof f?.id === 'string' ? f.id.trim() : '';
          const name = cleanFolderName(f?.name);
          if (!id || seenIds.has(id) || !validFolderName(name)) continue;
          seenIds.add(id);
          folders.push({
            id,
            name,
            parentId: typeof f.parentId === 'string' && f.parentId ? f.parentId : null,
            createdAt: Number(f.createdAt) || Date.now(),
          });
        }
      }
      // Drop broken parent references or cycles.
      for (const f of folders) {
        if (f.parentId && !seenIds.has(f.parentId)) f.parentId = null;
      }
      const byId = new Map(folders.map((f) => [f.id, f]));
      for (const f of folders) {
        const visited = new Set([f.id]);
        let cur = f.parentId;
        while (cur) {
          if (visited.has(cur)) { f.parentId = null; break; }
          visited.add(cur);
          cur = byId.get(cur)?.parentId || null;
        }
      }
      const boardFolders = {};
      if (raw?.boardFolders && typeof raw.boardFolders === 'object') {
        for (const [b, fid] of Object.entries(raw.boardFolders)) {
          if (validBoard(b) && typeof fid === 'string' && seenIds.has(fid)) boardFolders[b] = fid;
        }
      }
      const pinned = [];
      const seenPin = new Set();
      if (Array.isArray(raw?.pinned)) {
        for (const b of raw.pinned) {
          if (validBoard(b) && !seenPin.has(b)) { seenPin.add(b); pinned.push(b); }
        }
      }
      return { folders, boardFolders, pinned };
    } catch (e) {
      console.error(`Could not read ${this.orgFile}:`, e.message);
      return empty;
    }
  }

  saveOrg() {
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.orgFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.org, null, 2) + '\n');
    renameSync(tmp, this.orgFile);
  }

  folderById(id) {
    return this.org.folders.find((f) => f.id === id) || null;
  }

  isDescendantFolder(folderId, maybeAncestorId) {
    let cur = folderId;
    const seen = new Set();
    while (cur) {
      if (cur === maybeAncestorId) return true;
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = this.folderById(cur)?.parentId || null;
    }
    return false;
  }

  hasSiblingFolderName(parentId, name, excludeId = null) {
    const key = name.toLowerCase();
    return this.org.folders.some((f) => f.id !== excludeId && (f.parentId || null) === (parentId || null) && f.name.toLowerCase() === key);
  }

  createFolder(rawName, parentId = null) {
    const name = cleanFolderName(rawName);
    if (!validFolderName(name)) throw new Error('Folder name must be 1–64 characters');
    const parent = parentId ? String(parentId) : null;
    if (parent && !this.folderById(parent)) throw new Error('Parent folder not found');
    if (this.hasSiblingFolderName(parent, name)) throw new Error(`Folder "${name}" already exists here`);
    const folder = { id: `f-${randomUUID().slice(0, 8)}`, name, parentId: parent, createdAt: Date.now() };
    this.org.folders.push(folder);
    this.saveOrg();
    return folder;
  }

  renameFolder(id, rawName) {
    const folder = this.folderById(String(id || ''));
    if (!folder) throw new Error('Folder not found');
    const name = cleanFolderName(rawName);
    if (!validFolderName(name)) throw new Error('Folder name must be 1–64 characters');
    if (this.hasSiblingFolderName(folder.parentId, name, folder.id)) throw new Error(`Folder "${name}" already exists here`);
    folder.name = name;
    this.saveOrg();
    return folder;
  }

  moveFolder(id, parentId = null) {
    const folder = this.folderById(String(id || ''));
    if (!folder) throw new Error('Folder not found');
    const parent = parentId ? String(parentId) : null;
    if (parent === folder.id) throw new Error('Cannot move a folder into itself');
    if (parent) {
      if (!this.folderById(parent)) throw new Error('Target folder not found');
      if (this.isDescendantFolder(parent, folder.id)) throw new Error('Cannot move a folder into one of its subfolders');
    }
    if ((folder.parentId || null) === parent) return folder;
    if (this.hasSiblingFolderName(parent, folder.name, folder.id)) throw new Error(`Folder "${folder.name}" already exists in destination`);
    folder.parentId = parent;
    this.saveOrg();
    return folder;
  }

  deleteFolder(id) {
    const folder = this.folderById(String(id || ''));
    if (!folder) throw new Error('Folder not found');
    const up = folder.parentId || null;
    // Promote direct child folders up one level; disambiguate names if needed.
    for (const child of this.org.folders) {
      if (child.parentId !== folder.id) continue;
      let nextName = child.name;
      if (this.hasSiblingFolderName(up, nextName, child.id)) {
        let i = 2;
        while (this.hasSiblingFolderName(up, `${child.name.slice(0, 58)} (${i})`, child.id)) i++;
        nextName = `${child.name.slice(0, 58)} (${i})`;
      }
      child.parentId = up;
      child.name = nextName;
    }
    // Promote boards in this folder up one level.
    for (const [b, fid] of Object.entries(this.org.boardFolders)) {
      if (fid !== folder.id) continue;
      if (up) this.org.boardFolders[b] = up;
      else delete this.org.boardFolders[b];
    }
    this.org.folders = this.org.folders.filter((f) => f.id !== folder.id);
    this.saveOrg();
    return { deleted: folder.id, promotedTo: up };
  }

  moveBoard(boardName, folderId = null) {
    if (!validBoard(boardName)) throw new Error(`Invalid board name "${boardName}"`);
    const target = folderId ? String(folderId) : null;
    if (target && !this.folderById(target)) throw new Error('Target folder not found');
    if (target && !existsSync(join(this.dataDir, `${boardName}.json`))) {
      const b = this.board(boardName);
      b.dirty = true;
      this.write(b);
    }
    if (target) this.org.boardFolders[boardName] = target;
    else delete this.org.boardFolders[boardName];
    this.saveOrg();
    return { board: boardName, folderId: target };
  }

  pinBoard(boardName, pinned = true) {
    if (!validBoard(boardName)) throw new Error(`Invalid board name "${boardName}"`);
    const next = !!pinned;
    if (next && !existsSync(join(this.dataDir, `${boardName}.json`))) {
      const b = this.board(boardName);
      b.dirty = true;
      this.write(b);
    }
    const idx = this.org.pinned.indexOf(boardName);
    if (next && idx === -1) {
      this.org.pinned.push(boardName);
      this.saveOrg();
    } else if (!next && idx !== -1) {
      this.org.pinned.splice(idx, 1);
      this.saveOrg();
    }
    return { board: boardName, pinned: next };
  }

  createBoard(name, { folderId = null } = {}) {
    if (!validBoard(name)) throw new Error(`Invalid board name "${name}" (letters, digits, - and _ only)`);
    if (this.hasBoard(name)) throw new Error(`Board "${name}" already exists`);
    const target = folderId ? String(folderId) : null;
    if (target && !this.folderById(target)) throw new Error('Target folder not found');
    const b = this.board(name);
    b.updatedAt = Date.now();
    b.dirty = true;
    this.write(b);
    if (target) {
      this.org.boardFolders[name] = target;
      this.saveOrg();
    }
    return b;
  }

  boardUpdatedAtMap() {
    const out = {};
    for (const name of this.listBoards()) {
      const loaded = this.boards.get(name);
      const file = join(this.dataDir, `${name}.json`);
      let mtime = 0;
      if (existsSync(file)) {
        try { mtime = Math.round(statSync(file).mtimeMs); } catch {}
      }
      out[name] = Math.max(loaded?.updatedAt || 0, mtime);
    }
    return out;
  }

  orgSnapshot() {
    const folderIds = new Set(this.org.folders.map((f) => f.id));
    const boardsSet = new Set(this.listBoards());
    const boardFolders = {};
    for (const [b, fid] of Object.entries(this.org.boardFolders)) {
      if (folderIds.has(fid) && boardsSet.has(b)) boardFolders[b] = fid;
    }
    const pinned = this.org.pinned.filter((b) => boardsSet.has(b));
    return {
      folders: this.org.folders.map((f) => ({ ...f })),
      boardFolders,
      pinned,
      updatedAt: this.boardUpdatedAtMap(),
    };
  }

  // --- boards ---------------------------------------------------------------
  // The board agents and the UI use when none is named: JDRAW_BOARD, else the most recently edited one.
  defaultBoard() {
    if (process.env.JDRAW_BOARD) return process.env.JDRAW_BOARD;
    let best = null, bestT = -1;
    for (const f of readdirSync(this.dataDir)) {
      if (!f.endsWith('.json') || RESERVED_JSON.has(f) || !validBoard(f.slice(0, -5))) continue;
      const t = statSync(join(this.dataDir, f)).mtimeMs;
      if (t > bestT) { bestT = t; best = f.slice(0, -5); }
    }
    return best || 'main';
  }

  board(name) {
    name = name || this.defaultBoard();
    if (!validBoard(name)) throw new Error(`Invalid board name "${name}" (letters, digits, - and _ only)`);
    let b = this.boards.get(name);
    if (b) return b;
    const file = join(this.dataDir, `${name}.json`);
    let saved = { version: 0, elements: [] };
    let updatedAt = Date.now();
    if (existsSync(file)) {
      try {
        updatedAt = Math.round(statSync(file).mtimeMs);
        saved = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) { console.error(`Could not read ${file}:`, e.message); }
    }
    b = {
      name,
      file,
      version: saved.version || 0,
      updatedAt,
      elements: new Map((saved.elements || []).map((el) => [el.id, el])),
      tour: null,
      log: [], // { v, op, id, element?, patch?, author, ts }
      // Work the human tagged an agent with. Anything still running when the server stopped was interrupted.
      // Agent sessions and their threads. Anything mid-run when the server stopped was interrupted.
      tasks: new Map((saved.tasks || []).map((t) => [t.id, migrateTask(t)])),
      meta: saved.meta || {}, // { workdir }: the project folder agents run in
      waiters: new Map(), // task id -> [resolve] for canvas_ask
      presence: { selection: [], viewport: null, ts: 0 },
      agents: new Map(), // author -> last seen ms
      artifactLogs: new Map(), // element id -> [{ level, msg, ts }] from the running artifact
      saveTimer: null,
    };
    b.tour = normalizeTour(saved.tour, b.elements);
    const counts = {};
    for (const t of [...b.tasks.values()].sort((p, q) => p.createdAt - q.createdAt)) {
      counts[t.agent] = (counts[t.agent] || 0) + 1;
      if (t._legacy) { t.n = counts[t.agent]; delete t._legacy; }
    }
    this.boards.set(name, b);
    return b;
  }

  listBoards() {
    const names = new Set(this.boards.keys());
    for (const f of readdirSync(this.dataDir)) if (f.endsWith('.json') && !RESERVED_JSON.has(f)) names.add(f.slice(0, -5));
    return [...names].filter(validBoard).sort();
  }

  hasBoard(name) {
    return validBoard(name) && (this.boards.has(name) || existsSync(join(this.dataDir, `${name}.json`)));
  }

  renameBoard(from, to) {
    if (!validBoard(from)) throw new Error(`Invalid board name "${from}"`);
    if (!validBoard(to)) throw new Error(`Invalid board name "${to}" (letters, digits, - and _ only)`);
    if (from === to) return this.board(from);
    if (this.hasBoard(to)) throw new Error(`Board "${to}" already exists`);
    const b = this.board(from);
    clearTimeout(b.saveTimer);
    const oldFile = b.file;
    const newFile = join(this.dataDir, `${to}.json`);
    this.boards.delete(from);
    b.name = to;
    b.file = newFile;
    this.boards.set(to, b);
    if (existsSync(oldFile)) renameSync(oldFile, newFile);
    b.updatedAt = Date.now();
    b.dirty = true;
    this.write(b);
    let orgChanged = false;
    if (this.org.boardFolders[from]) {
      this.org.boardFolders[to] = this.org.boardFolders[from];
      delete this.org.boardFolders[from];
      orgChanged = true;
    }
    const pinIdx = this.org.pinned.indexOf(from);
    if (pinIdx !== -1) {
      this.org.pinned[pinIdx] = to;
      this.org.pinned = [...new Set(this.org.pinned)];
      orgChanged = true;
    }
    if (orgChanged) this.saveOrg();
    return b;
  }

  duplicateBoard(from, to) {
    if (!validBoard(from)) throw new Error(`Invalid board name "${from}"`);
    let target = to;
    if (!target) {
      const base = `${from.slice(0, 56)}-copy`;
      target = base;
      let i = 2;
      while (this.hasBoard(target)) target = `${from.slice(0, 52)}-copy-${i++}`;
    } else {
      if (!validBoard(target)) throw new Error(`Invalid board name "${target}" (letters, digits, - and _ only)`);
      if (this.hasBoard(target)) throw new Error(`Board "${target}" already exists`);
    }
    const src = this.board(from);
    const dst = this.createBoardCopy(target, structuredClone([...src.elements.values()]), structuredClone(src.meta), src.tour ? structuredClone(src.tour) : null);
    if (this.org.boardFolders[from]) {
      this.org.boardFolders[dst.name] = this.org.boardFolders[from];
      this.saveOrg();
    }
    return dst;
  }

  importBoard(name, elements, tour = null) {
    let target = name;
    const names = new Set(this.listBoards().map((board) => board.toLowerCase()));
    for (let i = 2; names.has(target.toLowerCase()); i++) {
      const suffix = `-${i}`;
      target = `${name.slice(0, 64 - suffix.length)}${suffix}`;
    }
    return this.createBoardCopy(target, elements, {}, tour);
  }

  createBoardCopy(name, elements, meta = {}, tour = null) {
    const elMap = new Map(elements.map((el) => [el.id, el]));
    const dst = {
      name,
      file: join(this.dataDir, `${name}.json`),
      version: elements.length ? 1 : 0,
      updatedAt: Date.now(),
      elements: elMap,
      tour: normalizeTour(tour, elMap),
      log: [],
      tasks: new Map(),
      meta,
      waiters: new Map(),
      presence: { selection: [], viewport: null, ts: 0 },
      agents: new Map(),
      artifactLogs: new Map(),
      saveTimer: null,
      dirty: true,
    };
    this.write(dst);
    this.boards.set(name, dst);
    return dst;
  }

  clearBoard(name, { author = 'you', clientId = null } = {}) {
    if (!validBoard(name)) throw new Error(`Invalid board name "${name}"`);
    const b = this.board(name);
    const ids = [...b.elements.keys()];
    if (b.tour) {
      b.tour = null;
      this.save(b);
      this.emit(b.name, { type: 'tour', tour: null, author });
    }
    if (!ids.length) return { version: b.version, deleted: 0 };
    const r = this.apply(name, ids.map((id) => ({ op: 'delete', id })), { author, clientId });
    return { version: r.version, deleted: ids.length };
  }

  deleteBoard(name) {
    if (!validBoard(name)) throw new Error(`Invalid board name "${name}"`);
    const b = this.boards.get(name);
    if (b) {
      clearTimeout(b.saveTimer);
      for (const list of b.waiters.values()) for (const w of list) (typeof w === 'function' ? w : w.resolve)(null);
      b.waiters.clear();
      this.boards.delete(name);
    }
    const file = join(this.dataDir, `${name}.json`);
    if (existsSync(file)) unlinkSync(file);
    let orgChanged = false;
    if (this.org.boardFolders[name]) { delete this.org.boardFolders[name]; orgChanged = true; }
    const pinIdx = this.org.pinned.indexOf(name);
    if (pinIdx !== -1) { this.org.pinned.splice(pinIdx, 1); orgChanged = true; }
    if (orgChanged) this.saveOrg();
    return { deleted: name, boards: this.listBoards(), default: this.defaultBoard() };
  }

  save(b) {
    clearTimeout(b.saveTimer);
    b.updatedAt = Date.now();
    b.dirty = true;
    b.saveTimer = setTimeout(() => this.write(b), 150);
  }

  write(b) {
    clearTimeout(b.saveTimer);
    if (!b.dirty) return;
    const tmp = `${b.file}.tmp`;
    const body = JSON.stringify({ version: b.version, meta: b.meta, ...(b.tour ? { tour: b.tour } : {}), elements: [...b.elements.values()], tasks: [...b.tasks.values()].slice(-500) }, null, 1);
    writeFileSync(tmp, body);
    renameSync(tmp, b.file);
    b.updatedAt = Date.now();
    b.dirty = false;
  }

  /** Writes every pending change now (on shutdown). */
  flush() { for (const b of this.boards.values()) this.write(b); }

  // --- pub/sub ----------------------------------------------------------------
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(board, event) { for (const fn of this.listeners) fn(board, event); }

  touchAgent(b, author, { task = false } = {}) {
    if (!author || author === 'you' || author === 'agent') return;
    const now = Date.now();
    const prev = b.agents.get(author);
    b.agents.set(author, { seen: now, directSeen: task ? (prev?.directSeen || 0) : now });
    this.emit(b.name, { type: 'agents', agents: this.agentList(b) });
  }
  agentList(b) {
    return [...b.agents].map(([name, v]) => (typeof v === 'number' ? { name, seen: v, directSeen: v } : { name, seen: v.seen, directSeen: v.directSeen || 0 }));
  }

  // --- geometry helpers ---------------------------------------------------------
  maxZ(b) { let z = 0; for (const el of b.elements.values()) z = Math.max(z, el.z || 0); return z; }
  minZ(b) { let z = 0; for (const el of b.elements.values()) z = Math.min(z, el.z || 0); return z; }

  bounds(b, els = [...b.elements.values()]) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const el of els) {
      const r = this.rectOf(b, el);
      if (!r) continue;
      x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y);
      x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
    }
    if (x1 === Infinity) return null;
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  rectOf(b, el) {
    if (el.type === 'draw' && el.points?.length) {
      const xs = el.points.map((p) => p[0]), ys = el.points.map((p) => p[1]);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    if (el.type === 'arrow') {
      const a = this.endPoint(b, el.from), c = this.endPoint(b, el.to);
      if (!a || !c) return null;
      return { x: Math.min(a.x, c.x), y: Math.min(a.y, c.y), w: Math.abs(a.x - c.x), h: Math.abs(a.y - c.y) };
    }
    return { x: el.x, y: el.y, w: el.w, h: el.h };
  }

  endPoint(b, end) {
    if (!end) return null;
    if (end.id) {
      const t = b.elements.get(end.id);
      return t ? { x: t.x + t.w / 2, y: t.y + t.h / 2 } : null;
    }
    return { x: end.x, y: end.y };
  }

  // --- mutations ----------------------------------------------------------------
  normalizeEnd(end) {
    if (end == null) return null;
    if (typeof end === 'string') return { id: end };
    if (end.id) return { id: String(end.id) };
    if (Number.isFinite(end.x) && Number.isFinite(end.y)) return { x: end.x, y: end.y };
    throw new Error('Arrow ends must be an element id or {x, y}');
  }

  /** Builds a complete element from loose agent/user input. */
  prepare(b, input, author, autoPlace) {
    if (!input || typeof input !== 'object') throw new Error('Element must be an object');
    const type = input.type;
    if (!TYPES.includes(type)) throw new Error(`Unknown element type "${type}". Use one of: ${TYPES.join(', ')}`);
    const now = Date.now();
    const el = { ...DEFAULTS[type], ...input };
    delete el.parent;
    el.id = input.id && !b.elements.has(String(input.id)) ? String(input.id) : randomUUID().slice(0, 8);
    el.author = author;
    el.createdAt = now;
    el.updatedAt = now;

    if (type === 'arrow') {
      el.from = this.normalizeEnd(input.from);
      el.to = this.normalizeEnd(input.to);
      if (!el.from || !el.to) throw new Error('Arrows need both "from" and "to"');
      delete el.x; delete el.y; delete el.w; delete el.h; delete el.step;
      const curve = cleanCurve(input.curve);
      if (curve !== null) el.curve = curve; else delete el.curve;
      const sw = cleanStrokeWidth(input.strokeWidth);
      if (sw !== null) el.strokeWidth = sw; else delete el.strokeWidth;
      if ('dashed' in input) { if (input.dashed) el.dashed = true; else delete el.dashed; }
      if ('startHead' in input) { if (input.startHead) el.startHead = true; else delete el.startHead; }
      if ('endHead' in input) { if (input.endHead === false) el.endHead = false; else delete el.endHead; }
    } else if (type === 'draw') {
      delete el.step;
    } else {
      const step = cleanStep(input.step);
      if (step !== null) el.step = step; else delete el.step;
    }
    if (type === 'html' && !el.html && !el.files && !el.dir) throw new Error('html artifacts need "html", "files" ({"index.html": ...}) or "dir" (absolute folder path)');
    if (type === 'html' && el.dir && !existsSync(String(el.dir))) throw new Error(`Folder not found: ${el.dir}`);
    if (type === 'embed' && !/^https?:\/\//.test(String(el.url || ''))) throw new Error('embed elements need an http(s) "url"');
    if ((type === 'video' || type === 'audio') && !el.src) throw new Error(`${type} elements need "src" (URL) or "path" (local file)`);
    if (type === 'arrow') {
      // positioned by its ends
    } else if (type === 'draw') {
      if (!Array.isArray(el.points) || el.points.length < 2) throw new Error('Draw elements need "points": [[x,y], ...]');
    } else {
      // Coordinates relative to a frame (parent) are converted to absolute.
      // If x or y is omitted with parent, auto-place cleanly inside that frame.
      if (input.parent) {
        const p = b.elements.get(String(input.parent));
        if (!p) throw new Error(`Parent "${input.parent}" not found`);
        if (Number.isFinite(input.x) && Number.isFinite(input.y)) {
          el.x = p.x + input.x;
          el.y = p.y + input.y;
        } else {
          const pos = autoPlace(el, p);
          el.x = pos.x; el.y = pos.y;
        }
      } else if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) {
        const pos = autoPlace(el, null);
        el.x = pos.x; el.y = pos.y;
      }
      for (const k of ['x', 'y', 'w', 'h']) el[k] = Math.round(Number(el[k]) * 10) / 10;
    }
    if (!Number.isFinite(input.z)) el.z = type === 'frame' ? this.minZ(b) - 1 : this.maxZ(b) + 1;
    return el;
  }

  /**
   * Applies a batch of ops: {op:'add', element} | {op:'update', id, patch} | {op:'delete', id}.
   * Returns the applied ops (with server-filled fields) so callers can echo them.
   */
  apply(boardName, ops, { author = 'you', clientId = null, task = null } = {}) {
    const b = this.board(boardName);
    const applied = [];
    // An agent working in a session with a sandbox: things it adds without a position land inside it.
    const homeId = task && author !== 'you' ? this.sandboxFor(b, task)?.id || null : null;
    const containerCursors = new Map();
    // Auto-placement cursor: a row to the right of existing content.
    let cursor = null;
    const autoPlace = (el, targetParent = null) => {
      const container = targetParent || (homeId ? b.elements.get(homeId) : null);
      if (container) {
        let cur = containerCursors.get(container.id);
        if (!cur) {
          const spot = findFreeSpot(this, b, el.w, el.h, { container, gap: 40, pad: 40, topPad: 70 });
          cur = { x: spot.x, y: spot.y, rowH: 0, placed: [] };
          containerCursors.set(container.id, cur);
        } else if (cur.x > container.x + 40 && cur.x + el.w > container.x + container.w - 40) {
          cur.x = container.x + 40;
          cur.y += cur.rowH + 40;
          cur.rowH = 0;
        }
        // Double-check against existing obstacles inside container so auto-place never overlaps.
        const spot = { x: cur.x, y: cur.y };
        const cand = { x: spot.x, y: spot.y, w: el.w, h: el.h };
        const collides = [...b.elements.values()].some((other) => {
          if (other.id === container.id || other.type === 'arrow' || other.type === 'draw') return false;
          const r = this.rectOf(b, other);
          if (!r) return false;
          if (other.type === 'frame' && this.within(r, container)) return false;
          return this.intersects(cand, r);
        }) || cur.placed.some((r) => this.intersects(cand, r));
        const finalPos = collides
          ? findFreeSpot(this, b, el.w, el.h, { container, gap: 40, pad: 40, topPad: 70, extraRects: cur.placed })
          : spot;
        cur.placed.push({ x: finalPos.x, y: finalPos.y, w: el.w, h: el.h });
        cur.x = finalPos.x + el.w + 40;
        cur.rowH = Math.max(cur.rowH, el.h);
        return finalPos;
      }
      if (!cursor) {
        const bb = this.bounds(b);
        cursor = bb ? { x: bb.x + bb.w + 120, y: bb.y, rowH: 0, startX: bb.x + bb.w + 120, n: 0 } : { x: 0, y: 0, rowH: 0, startX: 0, n: 0 };
      }
      const pos = { x: cursor.x, y: cursor.y };
      cursor.x += el.w + 40; cursor.rowH = Math.max(cursor.rowH, el.h); cursor.n++;
      if (cursor.n % 4 === 0) { cursor.x = cursor.startX; cursor.y += cursor.rowH + 40; cursor.rowH = 0; }
      return pos;
    };

    const checkElementSandbox = (el, skipId) => {
      if (author === 'you' || !el) return;
      if (el.type === 'arrow') {
        const p1 = this.endPoint(b, el.from);
        const p2 = this.endPoint(b, el.to);
        if (p1) this.checkSandbox(b, { x: p1.x, y: p1.y, w: 0, h: 0 }, author, task, skipId);
        if (p2) this.checkSandbox(b, { x: p2.x, y: p2.y, w: 0, h: 0 }, author, task, skipId);
        return;
      }
      this.checkSandbox(b, this.rectOf(b, el), author, task, skipId);
    };

    // Validate as we go; if anything is refused, undo the whole batch.
    const backup = new Map(b.elements);
    const relocated = [];
    try {
    // A session with a sandbox does all its work inside it: new things it places outside
    // (absolute x/y, or negative coordinates relative to it) are moved in as one group.
    const strays = homeId ? this.confineAdds(b, homeId, task, ops, author, applied) : null;
    for (const [opIndex, op] of ops.entries()) {
      const ts = Date.now();
      if (op.op === 'add') {
        const rawParent = op.raw ? null : (op.element?.parent ? String(op.element.parent) : null);
        const wasAuto = !op.raw && (!Number.isFinite(op.element?.x) || !Number.isFinite(op.element?.y));
        const el = op.raw ? { ...op.element, author: op.element.author || author } : this.prepare(b, op.element, author, autoPlace);
        if (!el.id || !TYPES.includes(el.type)) throw new Error('Invalid element');
        if (el.session && author !== 'you' && el.session !== task) delete el.session; // agents get theirs from canvas_sandbox
        if (el.sandbox && author !== 'you') delete el.sandbox;
        const shift = strays?.get(opIndex);
        if (shift && (shift.dx || shift.dy)) {
          const from = { x: el.x, y: el.y };
          el.x = Math.round((el.x + shift.dx) * 10) / 10;
          el.y = Math.round((el.y + shift.dy) * 10) / 10;
          relocated.push({ id: el.id, from, to: { x: el.x, y: el.y } });
        }
        // If adding into the session's sandbox (via parent, auto-place, or starting inside it),
        // grow the sandbox and shift sibling sandboxes out of the way BEFORE collision checks.
        if (homeId && el.id !== homeId && el.type !== 'arrow') {
          const curHome = b.elements.get(homeId);
          const r = this.rectOf(b, el);
          if (curHome && r) {
            const explicitParent = rawParent === homeId;
            const autoInHome = wasAuto && !rawParent;
            const startsInHome = r.x >= curHome.x && r.y >= curHome.y
              && r.x < curHome.x + curHome.w && r.y < curHome.y + curHome.h;
            if (explicitParent || autoInHome || startsInHome) {
              const reqW = r.x + r.w + SB_INSET - curHome.x;
              const reqH = r.y + r.h + SB_INSET - curHome.y;
              if (reqW > curHome.w || reqH > curHome.h) {
                this.growSandbox(b, homeId, reqW, reqH, author, applied);
              }
            }
          }
        }
        checkElementSandbox(el, el.id);
        b.elements.set(el.id, el);
        applied.push({ op: 'add', id: el.id, element: el });
      } else if (op.op === 'update') {
        const cur = b.elements.get(op.id);
        if (!cur) throw new Error(`Element "${op.id}" not found`);
        const patch = { ...op.patch };
        for (const k of ['id', 'type', 'author', 'createdAt']) delete patch[k];
        if (author !== 'you') { delete patch.session; delete patch.sandbox; } // only jdraw (canvas_sandbox) and the human hand out sandboxes
        if ('from' in patch) patch.from = this.normalizeEnd(patch.from);
        if ('to' in patch) patch.to = this.normalizeEnd(patch.to);
        if ('step' in patch) patch.step = cur.type === 'arrow' || cur.type === 'draw' ? null : cleanStep(patch.step);
        if ('curve' in patch) patch.curve = cur.type === 'arrow' ? cleanCurve(patch.curve) : null;
        if ('strokeWidth' in patch && cur.type === 'arrow') patch.strokeWidth = cleanStrokeWidth(patch.strokeWidth);
        if ('dashed' in patch) patch.dashed = patch.dashed ? true : null;
        if ('startHead' in patch) patch.startHead = patch.startHead ? true : null;
        if ('endHead' in patch) patch.endHead = patch.endHead === false ? false : null;
        patch.updatedAt = ts;
        patch.editedBy = author;
        const el = { ...cur, ...patch };
        checkElementSandbox(cur, cur.id);
        if ((cur.session || cur.sandbox) && author !== 'you' && !this.mayEditSandbox(b, cur, author, task)) throw this.refusal(b, cur);
        // Moving something out of the session's sandbox keeps it inside instead.
        if (homeId && ('x' in patch || 'y' in patch)) {
          const to = this.confineMove(b, homeId, task, cur, el);
          if (to) {
            relocated.push({ id: cur.id, from: { x: el.x, y: el.y }, to });
            el.x = to.x; el.y = to.y; patch.x = to.x; patch.y = to.y;
          }
        }
        if (homeId && cur.id !== homeId && cur.type !== 'arrow') {
          const curHome = b.elements.get(homeId);
          const oldR = this.rectOf(b, cur);
          const newR = this.rectOf(b, el);
          if (curHome && newR) {
            const wasInHome = oldR && this.within(curHome, oldR);
            const startsInHome = newR.x >= curHome.x && newR.y >= curHome.y
              && newR.x < curHome.x + curHome.w && newR.y < curHome.y + curHome.h;
            if ((wasInHome || startsInHome) && (newR.x >= curHome.x && newR.y >= curHome.y)) {
              const reqW = newR.x + newR.w + SB_INSET - curHome.x;
              const reqH = newR.y + newR.h + SB_INSET - curHome.y;
              if (reqW > curHome.w || reqH > curHome.h) {
                this.growSandbox(b, homeId, reqW, reqH, author, applied);
              }
            }
          }
        }
        checkElementSandbox(el, cur.id);
        b.elements.set(op.id, el);
        if (CONTENT_KEYS.some((k) => k in patch)) b.artifactLogs.delete(op.id);
        for (const [k, v] of Object.entries(el)) if (v === null) delete el[k];
        applied.push({ op: 'update', id: op.id, patch });
      } else if (op.op === 'delete') {
        if (!b.elements.has(op.id)) continue;
        const before = b.elements.get(op.id);
        checkElementSandbox(before, before.id);
        if ((before.session || before.sandbox) && author !== 'you' && !this.mayEditSandbox(b, before, author, task)) throw this.refusal(b, before);
        b.elements.delete(op.id);
        applied.push({ op: 'delete', id: op.id, before });
        // Remove arrows that pointed at the deleted element.
        for (const el of [...b.elements.values()]) {
          if (el.type === 'arrow' && (el.from?.id === op.id || el.to?.id === op.id)) {
            b.elements.delete(el.id);
            applied.push({ op: 'delete', id: el.id, before: el });
          }
        }
      } else {
        throw new Error(`Unknown op "${op.op}"`);
      }
    }
    } catch (e) { b.elements = backup; throw e; }
    if (!applied.length) return { version: b.version, ops: [] };

    for (const a of applied) {
      a.v = ++b.version;
      a.author = author;
      a.ts = Date.now();
      b.log.push(a);
    }
    if (b.log.length > LOG_LIMIT) b.log.splice(0, b.log.length - LOG_LIMIT);
    this.save(b);
    this.touchAgent(b, author, { task: !!task });
    this.emit(b.name, { type: 'ops', ops: applied.map(({ before, ...rest }) => rest), author, clientId, version: b.version });
    return { version: b.version, ops: applied, ...(relocated.length ? { relocated, sandbox: homeId } : {}) };
  }

  // --- keeping a session's work inside its sandbox -------------------------------------
  // Agents often place things by absolute coordinates read off the board (right of the
  // board, just below their sandbox, wherever the last screenshot showed space). Once a
  // session has a sandbox, everything it makes belongs inside it, so the server moves
  // strays in rather than trusting every coordinate.

  /** Elements that block a spot inside the sandbox (not the frames around it, not lines). */
  sandboxObstacles(b, home, skip = new Set()) {
    const out = [];
    for (const el of b.elements.values()) {
      if (el.id === home.id || skip.has(el.id) || el.type === 'arrow' || el.type === 'draw') continue;
      const r = this.rectOf(b, el);
      if (!r || this.within(r, home)) continue; // frames that wrap the sandbox
      out.push({ id: el.id, r, inside: this.within(home, r), sandbox: this.isSandboxFrame(b, el) });
    }
    return out;
  }

  /** Whether the sandbox can grow from `home` to `grown` without swallowing anything outside
   *  it. Sibling sandboxes (and what is in them) are fine: growing shifts them out of the way. */
  canGrowOver(b, home, grown, obstacles) {
    const ancestors = new Set(this.sandboxChain(b, home).map((s) => s.id));
    for (const o of obstacles) {
      if (o.inside || o.sandbox || !this.intersects(grown, o.r)) continue;
      const holder = this.sandboxAt(b, o.r, o.id);
      if (holder && holder.id !== home.id && !ancestors.has(holder.id)) continue; // moves with its sandbox
      return false;
    }
    return true;
  }

  sandboxOffsets(b) {
    if (!this._offsets) this._offsets = new Map();
    let m = this._offsets.get(b.name);
    if (!m) { m = new Map(); this._offsets.set(b.name, m); }
    return m;
  }

  /**
   * Finds the adds in a batch that would land outside the session's sandbox and picks one
   * translation that puts them all inside, keeping their layout. In order of preference:
   * the translation used for this session's last stray batch (so a layout built over several
   * calls stays together), no translation when they sit just right of or below the sandbox
   * (grow to include them, as the agent meant), else the next open spot inside the sandbox.
   * Grows the sandbox to fit, and returns Map(op index -> {dx, dy}).
   */
  confineAdds(b, homeId, task, ops, author, applied) {
    const home = b.elements.get(homeId);
    if (!home) return null;
    // Where the agent's own placement is accepted (lenient); spots the server picks get SB_INSET.
    const PAD_X = 20, PAD_Y = 40;
    const items = [], batchRects = [];
    ops.forEach((op, i) => {
      if (op.op !== 'add' || op.raw || !op.element || typeof op.element !== 'object') return;
      const e = op.element;
      if (!TYPES.includes(e.type) || e.type === 'arrow' || e.type === 'draw') return;
      if (e.parent && String(e.parent) !== homeId) return; // placed in a frame on purpose
      if (!Number.isFinite(e.x) || !Number.isFinite(e.y)) return; // auto-placed: lands inside anyway
      const w = Number.isFinite(e.w) ? e.w : DEFAULTS[e.type].w;
      const h = Number.isFinite(e.h) ? e.h : DEFAULTS[e.type].h;
      const x = e.parent ? home.x + e.x : e.x, y = e.parent ? home.y + e.y : e.y;
      // Placed in the sandbox by relative x/y: it grows to fit, wherever right or below that is.
      const startsInside = (e.parent && e.x >= 0 && e.y >= 0)
        || (x >= home.x && y >= home.y && x < home.x + home.w && y < home.y + home.h);
      if (startsInside) batchRects.push({ x, y, w, h }); // lands inside: strays must not cover it
      else items.push({ i, r: { x, y, w, h } });
    });
    if (!items.length) return null;

    const g = this.bounds(b, items.map((it) => ({ type: 'rect', ...it.r })));
    const obstacles = this.sandboxObstacles(b, home);
    const placedOk = (dx, dy, maxGap) => {
      const gx = g.x + dx, gy = g.y + dy;
      if (gx < home.x + PAD_X || gy < home.y + PAD_Y) return false;
      if (gx - (home.x + home.w) > maxGap || gy - (home.y + home.h) > maxGap) return false;
      const moved = items.map((it) => ({ x: it.r.x + dx, y: it.r.y + dy, w: it.r.w, h: it.r.h }));
      if (moved.some((m) => obstacles.some((o) => o.inside && this.intersects(m, o.r)) || batchRects.some((r) => this.intersects(m, r)))) return false;
      const grown = {
        x: home.x, y: home.y,
        w: Math.max(home.w, gx + g.w + SB_INSET - home.x),
        h: Math.max(home.h, gy + g.h + SB_INSET - home.y),
      };
      return this.canGrowOver(b, home, grown, obstacles);
    };

    const offsets = this.sandboxOffsets(b);
    const last = offsets.get(task);
    let off = null;
    if (last && placedOk(last.dx, last.dy, 600)) off = last;
    else if (placedOk(0, 0, 400)) off = { dx: 0, dy: 0 };
    else {
      const spot = findFreeSpot(this, b, g.w, g.h, { container: home, gap: 60, pad: SB_INSET, topPad: SB_INSET + 20, extraRects: batchRects });
      off = { dx: spot.x - g.x, dy: spot.y - g.y };
    }
    off = { dx: Math.round(off.dx), dy: Math.round(off.dy) };
    offsets.set(task, off);

    const reqW = g.x + off.dx + g.w + SB_INSET - home.x;
    const reqH = g.y + off.dy + g.h + SB_INSET - home.y;
    if (reqW > home.w || reqH > home.h) this.growSandbox(b, homeId, reqW, reqH, author, applied);
    return new Map(items.map((it) => [it.i, off]));
  }

  /**
   * An update that would move one of the session's things out of its sandbox. Returns the
   * position to use instead (or null to leave the move alone): nudged back in when it only
   * pokes out of the left/top edge; left alone when it lands just right of or below the
   * sandbox with nothing in the way (the sandbox grows to include it); else the session's
   * stray translation when that lands inside, else the next open spot inside.
   */
  confineMove(b, homeId, task, cur, next) {
    const home = b.elements.get(homeId);
    if (!home || cur.id === homeId || cur.type === 'arrow' || cur.type === 'draw') return null;
    const oldR = this.rectOf(b, cur), newR = this.rectOf(b, next);
    if (!oldR || !newR || !this.within(home, oldR)) return null; // only what is already inside
    if (newR.x >= home.x && newR.y >= home.y && newR.x < home.x + home.w && newR.y < home.y + home.h) return null;
    const PAD_X = 20, PAD_Y = 40; // accepted as the agent placed it
    if (this.intersects(home, newR)) {
      return { x: Math.max(newR.x, home.x + SB_INSET), y: Math.max(newR.y, home.y + SB_INSET) };
    }
    const obstacles = this.sandboxObstacles(b, home, new Set([cur.id]));
    const nearby = newR.x >= home.x + PAD_X && newR.y >= home.y + PAD_Y
      && newR.x - (home.x + home.w) <= 400 && newR.y - (home.y + home.h) <= 400;
    if (nearby) {
      const grown = { x: home.x, y: home.y, w: Math.max(home.w, newR.x + newR.w + SB_INSET - home.x), h: Math.max(home.h, newR.y + newR.h + SB_INSET - home.y) };
      if (!obstacles.some((o) => o.inside && this.intersects(newR, o.r)) && this.canGrowOver(b, home, grown, obstacles)) return null;
    }
    const last = this.sandboxOffsets(b).get(task);
    if (last) {
      const cand = { x: newR.x + last.dx, y: newR.y + last.dy, w: newR.w, h: newR.h };
      const inside = cand.x >= home.x + PAD_X && cand.y >= home.y + PAD_Y && cand.x < home.x + home.w && cand.y < home.y + home.h;
      if (inside && !obstacles.some((o) => o.inside && this.intersects(cand, o.r))) return { x: cand.x, y: cand.y };
    }
    const spot = findFreeSpot(this, b, newR.w, newR.h, { container: home, gap: 60, pad: SB_INSET, topPad: SB_INSET + 20, skipIds: new Set([cur.id]) });
    return { x: spot.x, y: spot.y };
  }

  // --- sandboxes -------------------------------------------------------------------
  // A sandbox is a frame owned by a session (el.session = task id) or reserved by the human
  // (el.sandbox = true, awaiting agent assignment): that piece of work's own part of the canvas.
  // Only the agents in that piece of work (the session, the sessions it handed work to, and the
  // one that handed work to it) and the human can change what is inside it.
  within(outer, r) { return !!r && r.x >= outer.x && r.y >= outer.y && r.x + r.w <= outer.x + outer.w && r.y + r.h <= outer.y + outer.h; }
  intersects(a, b) { return !!a && !!b && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }
  isSandboxFrame(b, el) {
    return el?.type === 'frame' && ((!!el.session && b.tasks.has(el.session)) || !!el.sandbox);
  }
  sandboxFor(b, taskId) {
    for (const el of b.elements.values()) if (el.type === 'frame' && el.session === taskId) return el;
    return null;
  }
  // The innermost sandbox that fully contains rect.
  sandboxAt(b, r, skipId) {
    let best = null;
    for (const el of b.elements.values()) {
      if (!this.isSandboxFrame(b, el) || el.id === skipId) continue;
      if (this.within(el, r) && (!best || el.w * el.h < best.w * best.h)) best = el;
    }
    return best;
  }
  // The sandboxes around this one, innermost first.
  sandboxChain(b, el) {
    const out = [];
    for (let cur = this.sandboxAt(b, el, el.id); cur && out.length < 32; cur = this.sandboxAt(b, cur, cur.id)) out.push(cur);
    return out;
  }
  // Every session working on the same piece of work as taskId: its ancestors and descendants.
  taskFamily(b, taskId) {
    const fam = new Set([taskId]);
    for (let t = b.tasks.get(taskId); t?.parentTask && !fam.has(t.parentTask); t = b.tasks.get(t.parentTask)) fam.add(t.parentTask);
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of b.tasks.values()) if (t.parentTask && fam.has(t.parentTask) && !fam.has(t.id) && this.isDescendant(b, t.id, taskId)) { fam.add(t.id); grew = true; }
    }
    return fam;
  }
  isDescendant(b, id, root) {
    for (let t = b.tasks.get(id), seen = 0; t && seen < 64; t = b.tasks.get(t.parentTask), seen++) if (t.id === root) return true;
    return false;
  }
  mayEdit(b, owner, author, task) {
    if (author === 'you' || !b.tasks.has(owner)) return true;
    const fam = this.taskFamily(b, owner);
    if (task) return fam.has(task);
    // Agents connected without a session (plain MCP) are matched by name.
    return [...fam].some((id) => b.tasks.get(id)?.agent === author);
  }
  mayEditSandbox(b, sb, author, task) {
    if (author === 'you') return true;
    if (sb.session && b.tasks.has(sb.session)) return this.mayEdit(b, sb.session, author, task);
    if (sb.sandbox) return false; // reserved by the human (no agent assigned yet)
    return true;
  }
  refusal(b, sb) {
    const t = sb.session ? b.tasks.get(sb.session) : null;
    if (t) return new Error(`That is inside the sandbox "${sb.text || t.title}", which belongs to ${t.agent} #${t.n}. Only the agents working on it and the human can change it. Work outside it, or ask in its thread.`);
    return new Error(`That is inside the sandbox "${sb.text || 'Sandbox'}", which is reserved by the human (no agent assigned yet). Work outside it.`);
  }
  checkSandbox(b, r, author, task, skipId) {
    if (author === 'you' || !r) return;
    const sb = this.sandboxAt(b, r, skipId);
    if (sb && !this.mayEditSandbox(b, sb, author, task)) throw this.refusal(b, sb);
    const self = skipId ? b.elements.get(skipId) : null;
    const selfIsSandbox = !!(self && this.isSandboxFrame(b, self));
    // Also refuse partial overlaps into sandboxes owned by other sessions or reserved by the human.
    for (const el of b.elements.values()) {
      if (!this.isSandboxFrame(b, el) || el.id === skipId) continue;
      // Expanding an ancestor sandbox naturally encloses its nested child sandboxes.
      if (selfIsSandbox && this.within(r, el)) continue;
      const hit = (r.w === 0 && r.h === 0) ? this.within(el, r) : this.intersects(el, r);
      if (hit && !this.mayEditSandbox(b, el, author, task)) throw this.refusal(b, el);
    }
  }

  /** The ids of everything inside a sandbox right now: what moves when it is shifted. */
  sandboxContents(b, sb) {
    const rect = { x: sb.x, y: sb.y, w: sb.w, h: sb.h };
    const ids = new Set();
    for (const el of b.elements.values()) {
      if (el.id === sb.id) continue;
      if (el.type === 'arrow') {
        const fromRaw = !el.from?.id && Number.isFinite(el.from?.x) && this.within(rect, { x: el.from.x, y: el.from.y, w: 0, h: 0 });
        const toRaw = !el.to?.id && Number.isFinite(el.to?.x) && this.within(rect, { x: el.to.x, y: el.to.y, w: 0, h: 0 });
        if (fromRaw || toRaw) ids.add(el.id);
        continue;
      }
      const r = this.rectOf(b, el);
      if (r && this.within(rect, r) && (el.type !== 'frame' || el.w * el.h < rect.w * rect.h)) ids.add(el.id);
    }
    return ids;
  }

  /** Shifts a sandbox and every element contained inside it by (dx, dy), recording update ops.
   *  `members` (sandbox id -> ids, taken before anything moved) decides what is inside it:
   *  measuring after other sandboxes have shifted would pick up a sibling's elements that
   *  were just pushed into the space this one is leaving. */
  shiftSandboxSubtree(b, sbId, dx, dy, author, applied, shiftedIds = new Set(), members = null) {
    if ((!dx && !dy) || shiftedIds.has(sbId)) return;
    const sb = b.elements.get(sbId);
    if (!sb) return;
    const oldRect = { x: sb.x, y: sb.y, w: sb.w, h: sb.h };
    const ts = Date.now();
    const ids = members?.get(sbId) || this.sandboxContents(b, sb);
    const toMove = [sb];
    for (const id of ids) {
      const el = b.elements.get(id);
      if (el && !shiftedIds.has(id)) toMove.push(el);
    }
    for (const el of toMove) {
      if (shiftedIds.has(el.id)) continue;
      shiftedIds.add(el.id);
      let patch;
      if (el.type === 'draw' && Array.isArray(el.points)) {
        patch = {
          points: el.points.map((p) => [Math.round((p[0] + dx) * 10) / 10, Math.round((p[1] + dy) * 10) / 10, ...p.slice(2)]),
          updatedAt: ts,
          editedBy: author,
        };
      } else if (el.type === 'arrow') {
        patch = { updatedAt: ts, editedBy: author };
        if (!el.from?.id && Number.isFinite(el.from?.x) && this.within(oldRect, { x: el.from.x, y: el.from.y, w: 0, h: 0 })) {
          patch.from = { x: Math.round((el.from.x + dx) * 10) / 10, y: Math.round((el.from.y + dy) * 10) / 10 };
        }
        if (!el.to?.id && Number.isFinite(el.to?.x) && this.within(oldRect, { x: el.to.x, y: el.to.y, w: 0, h: 0 })) {
          patch.to = { x: Math.round((el.to.x + dx) * 10) / 10, y: Math.round((el.to.y + dy) * 10) / 10 };
        }
      } else {
        patch = { x: Math.round((el.x + dx) * 10) / 10, y: Math.round((el.y + dy) * 10) / 10, updatedAt: ts, editedBy: author };
      }
      b.elements.set(el.id, { ...el, ...patch });
      applied.push({ op: 'update', id: el.id, patch });
    }
  }

  /** Grows a sandbox to at least (reqW, reqH), shifts colliding sibling sandboxes
   *  cleanly out of the way, and expands ancestor sandboxes to enclose everything. */
  growSandbox(b, sbId, reqW, reqH, author, applied, depth = 0, excludeIds = null, members = null) {
    if (depth > 12) return;
    const sb = b.elements.get(sbId);
    if (!sb || !this.isSandboxFrame(b, sb)) return;
    const newW = Math.max(sb.w, Math.round(reqW));
    const newH = Math.max(sb.h, Math.round(reqH));
    if (newW === sb.w && newH === sb.h) return;
    // What each sandbox holds, measured once before anything moves (see shiftSandboxSubtree).
    if (!members) {
      members = new Map();
      for (const el of b.elements.values()) if (this.isSandboxFrame(b, el)) members.set(el.id, this.sandboxContents(b, el));
    }

    const oldRight = sb.x + sb.w;
    const oldBottom = sb.y + sb.h;
    const parent = this.sandboxAt(b, sb, sb.id);
    const parentId = parent?.id || null;
    const excluded = excludeIds || new Set();

    // Collect sibling sandboxes BEFORE resizing sb so growing sb never swallows a sibling in sandboxAt().
    const siblings = [...b.elements.values()].filter((el) => {
      if (el.id === sb.id || excluded.has(el.id) || !this.isSandboxFrame(b, el)) return false;
      const p = this.sandboxAt(b, el, el.id);
      return (p?.id || null) === parentId;
    });

    const patch = { w: newW, h: newH, updatedAt: Date.now(), editedBy: author };
    b.elements.set(sb.id, { ...sb, ...patch });
    applied.push({ op: 'update', id: sb.id, patch });

    // Push right-side siblings if growing wider would collide with them.
    if (newW > sb.w) {
      const rightSibs = siblings.filter((s) => s.x >= oldRight - 2).sort((a, c) => a.x - c.x);
      const movers = [b.elements.get(sb.id)];
      for (const orig of rightSibs) {
        const cur = b.elements.get(orig.id);
        let pushX = 0;
        for (const m of movers) {
          const vOverlap = cur.y < m.y + m.h + 20 && cur.y + cur.h + 20 > m.y;
          if (vOverlap && cur.x < m.x + m.w + SB_GAP) {
            pushX = Math.max(pushX, Math.ceil(m.x + m.w + SB_GAP - cur.x));
          }
        }
        if (pushX > 0) {
          this.shiftSandboxSubtree(b, cur.id, pushX, 0, author, applied, new Set(), members);
          movers.push(b.elements.get(cur.id));
        }
      }
    }

    // Push lower siblings if growing taller would collide with them.
    if (newH > sb.h) {
      const belowSibs = siblings.filter((s) => s.y >= oldBottom - 2).sort((a, c) => a.y - c.y);
      const movers = [b.elements.get(sb.id)];
      for (const orig of belowSibs) {
        const cur = b.elements.get(orig.id);
        let pushY = 0;
        for (const m of movers) {
          const hOverlap = cur.x < m.x + m.w + 20 && cur.x + cur.w + 20 > m.x;
          if (hOverlap && cur.y < m.y + m.h + SB_GAP) {
            pushY = Math.max(pushY, Math.ceil(m.y + m.h + SB_GAP - cur.y));
          }
        }
        if (pushY > 0) {
          this.shiftSandboxSubtree(b, cur.id, 0, pushY, author, applied, new Set(), members);
          movers.push(b.elements.get(cur.id));
        }
      }
    }

    // Expand parent sandbox to enclose this sandbox AND all shifted siblings.
    if (parent) {
      const curParent = b.elements.get(parent.id);
      const updatedSb = b.elements.get(sb.id);
      let needW = Math.max(curParent.w, updatedSb.x + updatedSb.w + SB_INSET - curParent.x);
      let needH = Math.max(curParent.h, updatedSb.y + updatedSb.h + SB_INSET - curParent.y);
      for (const orig of siblings) {
        const cur = b.elements.get(orig.id);
        if (!cur) continue;
        needW = Math.max(needW, cur.x + cur.w + SB_INSET - curParent.x);
        needH = Math.max(needH, cur.y + cur.h + SB_INSET - curParent.y);
      }
      if (needW > curParent.w || needH > curParent.h) {
        const nextExclude = new Set([...excluded, sb.id, ...siblings.map((s) => s.id)]);
        this.growSandbox(b, curParent.id, needW, needH, author, applied, depth + 1, nextExclude, members);
      }
    }
  }

  /** Creates a sandbox by hand (new frame or converting/assigning an existing frame),
   *  optionally starting an agent session owned by that sandbox atomically. */
  createSandbox(boardName, { x, y, w, h, title, frameId, agent, prompt, targets, model, access, dispatch = true, parentTask, clientId = null } = {}) {
    const b = this.board(boardName);
    const normAgent = agent && typeof agent === 'string' ? agent.trim().toLowerCase() : null;
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 80) : '';
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (normAgent && !cleanPrompt) throw new Error('Say what the agent should do');

    if (frameId) {
      const cur = b.elements.get(String(frameId));
      if (!cur || cur.type !== 'frame') throw new Error(`Frame "${frameId}" not found`);
      if (cur.session && b.tasks.has(cur.session)) throw new Error('This sandbox already belongs to a session');
      const rect = this.rectOf(b, cur);
      const insideIds = [...b.elements.values()]
        .filter((e) => e.id !== cur.id && this.within(rect, this.rectOf(b, e)))
        .map((e) => e.id);
      const effectiveTargets = Array.isArray(targets) && targets.length ? targets : insideIds;
      const outer = this.sandboxAt(b, rect, cur.id);
      const effectiveParent = parentTask || outer?.session || undefined;
      let task = null;
      if (normAgent) {
        task = this.createTask(boardName, {
          agent: normAgent, prompt: cleanPrompt, targets: effectiveTargets, by: 'you',
          dispatch: dispatch !== false, access, ...(model !== undefined ? { model } : {}),
          parentTask: effectiveParent, _deferEmit: true,
        });
      }
      const nextText = cleanTitle || (task && (!cur.text || cur.text === 'Frame') ? task.title : undefined);
      const patch = {
        sandbox: true,
        ...(task ? { session: task.id } : {}),
        ...(nextText ? { text: nextText } : {}),
      };
      this.apply(boardName, [{ op: 'update', id: cur.id, patch }], { author: 'you', clientId });
      if (task) {
        this.save(b);
        this.emit(b.name, { type: 'task', task, created: true });
      }
      const updated = b.elements.get(cur.id);
      return { sandbox: updated.id, frame: updated, task };
    }

    const hasPos = Number.isFinite(Number(x)) && Number.isFinite(Number(y));
    const W = Math.max(240, Math.round(Number(w) || 900));
    const H = Math.max(180, Math.round(Number(h) || 600));
    const rect = hasPos ? { x: Math.round(Number(x)), y: Math.round(Number(y)), w: W, h: H } : null;
    const outer = rect ? this.sandboxAt(b, rect) : (parentTask ? this.sandboxFor(b, parentTask) : null);
    const effectiveParent = parentTask || outer?.session || undefined;
    const insideIds = rect
      ? [...b.elements.values()].filter((e) => (!outer || e.id !== outer.id) && this.within(rect, this.rectOf(b, e))).map((e) => e.id)
      : [];
    const effectiveTargets = Array.isArray(targets) && targets.length ? targets : insideIds;
    let task = null;
    if (normAgent) {
      task = this.createTask(boardName, {
        agent: normAgent, prompt: cleanPrompt, targets: effectiveTargets, by: 'you',
        dispatch: dispatch !== false, access, ...(model !== undefined ? { model } : {}),
        parentTask: effectiveParent, _deferEmit: true,
      });
    }
    const frame = {
      type: 'frame',
      text: cleanTitle || (task ? task.title : 'Sandbox'),
      sandbox: true,
      ...(task ? { session: task.id } : {}),
      color: 'white',
      w: W,
      h: H,
      ...(rect ? { x: rect.x, y: rect.y } : {}),
      ...(outer ? { z: (outer.z || 0) + 0.5 } : {}),
    };
    const res = this.apply(boardName, [{ op: 'add', element: frame }], { author: 'you', clientId });
    const el = res.ops[0].element;
    if (task) {
      this.save(b);
      this.emit(b.name, { type: 'task', task, created: true });
    }
    return { sandbox: el.id, frame: el, task };
  }

  /** Gives a session its own area of the board (once). A session started by another
   *  session gets its area inside the parent's sandbox, which grows to make room. */
  claimSandbox(boardName, taskId, { title, w, h, author } = {}) {
    const b = this.board(boardName);
    const t = b.tasks.get(taskId);
    if (!t) throw new Error(`Session "${taskId}" not found`);
    const have = this.sandboxFor(b, taskId);
    if (have) return { sandbox: have.id, created: false, x: have.x, y: have.y, w: have.w, h: have.h };
    const parent = t.parentTask ? this.sandboxFor(b, t.parentTask) : null;
    const W = Math.max(320, Number(w) || (parent ? 720 : 1200)), H = Math.max(240, Number(h) || (parent ? 520 : 800));
    const frame = { type: 'frame', text: String(title || t.title || 'Sandbox').slice(0, 80), session: taskId, color: 'white', w: W, h: H };
    const ops = [];
    if (parent) {
      const siblings = [...b.elements.values()].filter((e) => e.type === 'frame' && e.session && e.session !== taskId && b.tasks.get(e.session)?.parentTask === t.parentTask);
      if (siblings.length) {
        // Helpers sit side by side and wrap to a new row rather than widening the parent
        // into whatever is next to it on the board.
        const rowY = Math.max(...siblings.map((e) => e.y));
        const row = siblings.filter((e) => e.y === rowY);
        const last = row.reduce((m, e) => (e.x + e.w > m.x + m.w ? e : m));
        if (last.x + last.w + SB_GAP + W <= parent.x + parent.w - SB_INSET) { frame.x = last.x + last.w + SB_GAP; frame.y = rowY; }
        else { frame.x = parent.x + SB_INSET; frame.y = Math.max(...siblings.map((e) => e.y + e.h)) + SB_GAP; }
        // Guard against colliding with any tall sibling from an earlier row.
        for (let guard = 0; guard < 16; guard++) {
          const hit = siblings.find((s) => this.intersects({ x: frame.x, y: frame.y, w: W, h: H }, { x: s.x - SB_GAP / 2, y: s.y - SB_GAP / 2, w: s.w + SB_GAP, h: s.h + SB_GAP }));
          if (!hit) break;
          frame.x = parent.x + SB_INSET;
          frame.y = Math.max(frame.y, hit.y + hit.h + SB_GAP);
        }
      } else {
        const inside = [...b.elements.values()].filter((e) => e.id !== parent.id && e.type !== 'arrow' && this.within(parent, this.rectOf(b, e)));
        const bb = this.bounds(b, inside);
        frame.x = parent.x + SB_INSET; frame.y = Math.max(parent.y + SB_HEADER, bb ? bb.y + bb.h + SB_GAP : 0);
      }
      frame.z = (parent.z || 0) + 0.5;
      const pw = Math.max(parent.w, frame.x + W + SB_INSET - parent.x), ph = Math.max(parent.h, frame.y + H + SB_INSET - parent.y);
      if (pw !== parent.w || ph !== parent.h) {
        ops.push({ op: 'update', id: parent.id, patch: { w: Math.round(pw), h: Math.round(ph) } });
        let inner = { x: parent.x, y: parent.y, w: pw, h: ph };
        for (const o of this.sandboxChain(b, parent)) {
          const ow = Math.max(o.w, inner.x + inner.w + SB_INSET - o.x), oh = Math.max(o.h, inner.y + inner.h + SB_INSET - o.y);
          if (ow === o.w && oh === o.h) break;
          ops.push({ op: 'update', id: o.id, patch: { w: Math.round(ow), h: Math.round(oh) } });
          inner = { x: o.x, y: o.y, w: ow, h: oh };
        }
      }
    }
    ops.unshift({ op: 'add', element: frame });
    const res = this.apply(boardName, ops, { author: author || t.agent, task: taskId });
    const el = res.ops[0].element;
    return { sandbox: el.id, created: true, x: el.x, y: el.y, w: el.w, h: el.h };
  }

  // --- sessions & threads --------------------------------------------------------
  // A task is a single- or multi-agent collaborative session (or an unrouted canvas comment waiting to be routed).
  createTask(boardName, { agent, agents, prompt, targets = [], by = 'you', dispatch = true, access, model, models, mode, anchor, parentTask, _deferEmit = false }) {
    const b = this.board(boardName);
    const isComment = mode === 'comment';
    const list = normalizeAgents(agent, agents);
    const normAgent = list[0] || null;
    if (!isComment && !list.length) throw new Error('A session needs an agent');
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) throw new Error('Say what the agent should do');
    const now = Date.now();
    let n = 0;
    if (list.length === 1) {
      n = 1 + Math.max(0, ...[...b.tasks.values()].filter((t) => taskAgents(t).length === 1 && t.agent === normAgent).map((t) => t.n || 0));
    } else if (list.length > 1) {
      n = 1 + Math.max(0, ...[...b.tasks.values()].filter((t) => taskAgents(t).length > 1).map((t) => t.n || 0));
    }
    const text = prompt.trim().slice(0, 8000);
    const modelMap = models && typeof models === 'object' ? models : {};
    const cleanModel = list.length === 1
      ? (normAgent in modelMap ? cleanModelId(modelMap[normAgent]) : (model !== undefined ? cleanModelId(model) : undefined))
      : undefined;
    const participants = {};
    for (const a of list) {
      const mVal = a in modelMap
        ? cleanModelId(modelMap[a])
        : (list.length === 1 && model !== undefined ? cleanModelId(model) : undefined);
      participants[a] = {
        agent: a,
        status: isComment ? 'comment' : 'queued',
        runs: 0,
        ...(access === 'full' || access === 'canvas' ? { access } : {}),
        ...(mVal !== undefined ? { model: mVal } : {}),
      };
    }
    const cleanAnchor = anchor && Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.y))
      ? {
          x: Math.round(Number(anchor.x) * 10) / 10,
          y: Math.round(Number(anchor.y) * 10) / 10,
          ...(Number.isFinite(Number(anchor.dx)) && Number.isFinite(Number(anchor.dy))
            ? { dx: Math.round(Number(anchor.dx) * 10) / 10, dy: Math.round(Number(anchor.dy) * 10) / 10 }
            : {}),
        }
      : undefined;
    const task = {
      id: `t-${randomUUID().slice(0, 6)}`,
      agent: normAgent,
      agents: list,
      participants,
      n,
      title: titleOf(text),
      titleState: 'fallback',
      targets: targets.map(String).filter((id) => b.elements.has(id)),
      ...(cleanAnchor ? { anchor: cleanAnchor } : {}),
      by,
      // The session that handed this work off (canvas_tag from inside a session): its sandbox nests in the parent's.
      ...(parentTask && b.tasks.has(parentTask) ? { parentTask } : {}),
      status: isComment ? 'comment' : 'queued',
      dispatch: isComment ? false : dispatch !== false,
      ...(access === 'full' || access === 'canvas' ? { access } : {}),
      ...(cleanModel !== undefined ? { model: cleanModel } : {}),
      runs: 0,
      createdAt: now,
      updatedAt: now,
      messages: [{ id: randomUUID().slice(0, 8), from: by, text, ts: now, delivered: false, deliveredTo: {} }],
    };
    b.tasks.set(task.id, task);
    if (!_deferEmit) {
      this.save(b);
      this.emit(b.name, { type: 'task', task, created: true });
    }
    return task;
  }

  routeTask(boardName, id, { agent, agents, access, model, models, dispatch = true, prompt, add = false } = {}) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    const list = normalizeAgents(agent, agents);
    if (!list.length) throw new Error('Choose an agent to route this comment to');
    const modelMap = models && typeof models === 'object' ? models : {};
    const prevAgents = taskAgents(t);
    const wasComment = t.status === 'comment';
    t.participants = t.participants || {};

    let routedAgents = [];
    if (add && !wasComment && prevAgents.length) {
      // Invite additional agent(s) into an existing thread without resetting active teammates.
      const nextAgents = [...prevAgents];
      for (const a of list) {
        if (!nextAgents.includes(a)) nextAgents.push(a);
        const existingP = t.participants[a];
        const mVal = a in modelMap ? cleanModelId(modelMap[a]) : (list.length === 1 && model !== undefined ? cleanModelId(model) : undefined);
        if (!existingP) {
          t.participants[a] = {
            agent: a,
            status: 'queued',
            runs: 0,
            ...(access === 'full' || access === 'canvas' ? { access } : {}),
            ...(mVal !== undefined ? { model: mVal } : {}),
          };
          for (const m of t.messages) {
            if (m.deliveredTo) delete m.deliveredTo[a];
          }
          routedAgents.push(a);
        } else {
          if (access === 'full' || access === 'canvas') existingP.access = access;
          if (mVal !== undefined) existingP.model = mVal;
          if (!['queued', 'running', 'waiting'].includes(existingP.status)) {
            existingP.status = 'queued';
            routedAgents.push(a);
          }
        }
      }
      t.agents = nextAgents;
      t.agent = nextAgents[0] || null;
      if (nextAgents.length > 1 && prevAgents.length <= 1) {
        t.n = 1 + Math.max(0, ...[...b.tasks.values()].filter((x) => x.id !== t.id && taskAgents(x).length > 1).map((x) => x.n || 0));
      }
    } else {
      // Routing an unrouted comment (to 1 or multiple agents) or re-routing an idle thread.
      const singleSwitch = list.length === 1 && prevAgents.length <= 1 && prevAgents[0] !== list[0];
      const nextParticipants = {};
      for (const a of list) {
        const prev = !wasComment && prevAgents.includes(a) ? t.participants[a] : null;
        const mVal = a in modelMap
          ? cleanModelId(modelMap[a])
          : (list.length === 1 && model !== undefined ? cleanModelId(model) : undefined);
        if (prev) {
          nextParticipants[a] = {
            ...prev,
            status: 'queued',
            ...(access === 'full' || access === 'canvas' ? { access } : {}),
            ...(mVal !== undefined ? { model: mVal } : {}),
          };
        } else {
          nextParticipants[a] = {
            agent: a,
            status: 'queued',
            runs: 0,
            ...(access === 'full' || access === 'canvas' ? { access } : {}),
            ...(mVal !== undefined ? { model: mVal } : {}),
          };
        }
      }
      t.agents = list;
      t.agent = list[0];
      t.participants = nextParticipants;
      routedAgents = [...list];

      if (list.length === 1) {
        const nextAgent = list[0];
        if (singleSwitch || !t.n || wasComment) {
          t.n = 1 + Math.max(0, ...[...b.tasks.values()].filter((x) => x.id !== t.id && taskAgents(x).length === 1 && x.agent === nextAgent).map((x) => x.n || 0));
        }
        if (singleSwitch || wasComment) {
          delete t.sessionId;
          t.runs = 0;
          delete t.claimedBy;
          if (model === undefined && !(nextAgent in modelMap)) delete t.model;
          if (t.titleState === 'named' && t.titleModel) {
            t.titleState = 'fallback';
            delete t.titleModel;
          }
          for (const m of t.messages) {
            if (m.from === 'you' || m.from === t.by) { m.delivered = false; m.deliveredTo = {}; }
          }
        }
        if (nextParticipants[nextAgent].model !== undefined) t.model = nextParticipants[nextAgent].model;
      } else {
        t.n = 1 + Math.max(0, ...[...b.tasks.values()].filter((x) => x.id !== t.id && taskAgents(x).length > 1).map((x) => x.n || 0));
        delete t.sessionId;
        delete t.claimedBy;
        delete t.model;
        if (wasComment) {
          t.runs = 0;
          for (const m of t.messages) {
            if (m.from === 'you' || m.from === t.by) { m.delivered = false; m.deliveredTo = {}; }
          }
        }
      }
    }

    if (access === 'full' || access === 'canvas') t.access = access;
    t.dispatch = dispatch !== false;
    t.resolved = false;
    if (prompt && String(prompt).trim()) {
      t.messages.push({ id: randomUUID().slice(0, 8), from: 'you', text: String(prompt).trim().slice(0, 8000), ts: Date.now(), delivered: false, deliveredTo: {} });
    }
    t.status = deriveTaskStatus(t);
    t.updatedAt = Date.now();
    this.save(b);
    this.emit(b.name, { type: 'task', task: t, routed: true, routedAgents });
    return t;
  }

  updateParticipant(boardName, id, agentName, patch) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    const norm = String(agentName || '').trim().toLowerCase();
    if (!norm) return this.updateTask(boardName, id, patch);
    t.participants = t.participants || {};
    if (!t.participants[norm]) t.participants[norm] = { agent: norm, status: t.status || 'queued', runs: 0 };
    const p = t.participants[norm];
    for (const k of ['status', 'pid', 'startedAt', 'endedAt', 'runs', 'sessionId', 'workdir', 'claimedBy', 'access', 'model', 'peerTurns']) {
      if (k in patch) p[k] = patch[k];
    }
    const list = taskAgents(t);
    if (list.length <= 1) {
      for (const k of ['pid', 'startedAt', 'endedAt', 'runs', 'sessionId', 'workdir', 'claimedBy', 'access', 'model']) {
        if (k in patch) t[k] = patch[k];
      }
    } else {
      t.runs = list.reduce((sum, a) => sum + (t.participants[a]?.runs || 0), 0);
      if ('workdir' in patch) t.workdir = patch.workdir;
      if ('startedAt' in patch && !t.startedAt) t.startedAt = patch.startedAt;
      if ('endedAt' in patch) t.endedAt = patch.endedAt;
    }
    t.status = deriveTaskStatus(t);
    t.updatedAt = Date.now();
    this.save(b);
    this.emit(b.name, { type: 'task', task: t });
    return t;
  }

  updateTask(boardName, id, patch) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    for (const k of ['status', 'pid', 'startedAt', 'endedAt', 'runs', 'sessionId', 'workdir', 'claimedBy', 'title', 'titleModel', 'titleState', 'resolved', 'anchor', 'access', 'model']) if (k in patch) t[k] = patch[k];
    const list = taskAgents(t);
    if (list.length === 1 && t.participants?.[list[0]]) {
      const p = t.participants[list[0]];
      for (const k of ['status', 'pid', 'startedAt', 'endedAt', 'runs', 'sessionId', 'workdir', 'claimedBy', 'access', 'model']) {
        if (k in patch) p[k] = patch[k];
      }
    }
    t.updatedAt = Date.now();
    this.save(b);
    this.emit(b.name, { type: 'task', task: t });
    return t;
  }

  addMessage(boardName, id, { from, text, final = false }) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    if (!text || !String(text).trim()) throw new Error('Empty message');
    const deliveredTo = from && from !== 'you' && from !== 'system' ? { [from]: true } : {};
    const message = {
      id: randomUUID().slice(0, 8),
      from,
      text: String(text).trim().slice(0, 8000),
      ts: Date.now(),
      ...(final ? { final: true } : {}),
      ...(from === 'you' ? { delivered: false } : {}),
      deliveredTo,
    };
    t.messages.push(message);
    if (t.messages.length > 300) t.messages.splice(0, t.messages.length - 300);
    t.updatedAt = message.ts;
    // Agents waiting in canvas_ask get this answer right away.
    const waiters = b.waiters.get(id);
    if (from === 'you' && waiters?.length) {
      const mentioned = new Set(
        [...message.text.matchAll(/(^|\s)@([a-z0-9][\w-]*)/gi)].map((m) => m[2].toLowerCase()),
      );
      const targeted = waiters.filter((w) => w.agent && mentioned.has(w.agent));
      const wake = targeted.length ? targeted : waiters;
      const keep = waiters.filter((w) => !wake.includes(w));
      if (keep.length) b.waiters.set(id, keep);
      else b.waiters.delete(id);
      for (const w of wake) {
        if (w.agent) message.deliveredTo[w.agent] = true;
        w.resolve(message);
      }
      const list = taskAgents(t);
      if (!list.length || list.every((a) => message.deliveredTo[a])) message.delivered = true;
    }
    this.save(b);
    this.emit(b.name, { type: 'task-message', taskId: id, message });
    this.emit(b.name, { type: 'task', task: t });
    return message;
  }

  /** Messages an agent hasn't seen yet (human + peer messages); marks them seen for that agent. */
  takeUndelivered(boardName, id, agentName = null) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) return [];
    const targetAgent = agentName ? String(agentName).toLowerCase() : (taskAgents(t).length === 1 ? t.agent : null);
    const fresh = t.messages.filter((m) => {
      if (m.from === 'system') return false;
      if (targetAgent) {
        if (m.from === targetAgent) return false;
        if (m.deliveredTo && typeof m.deliveredTo === 'object') return !m.deliveredTo[targetAgent];
        return m.from === 'you' && !m.delivered;
      }
      return m.from === 'you' && !m.delivered;
    });
    if (fresh.length) {
      const list = taskAgents(t);
      for (const m of fresh) {
        if (targetAgent) {
          m.deliveredTo = m.deliveredTo || {};
          m.deliveredTo[targetAgent] = true;
          if (m.from === 'you' && (!list.length || list.every((a) => m.deliveredTo[a]))) m.delivered = true;
        } else {
          m.delivered = true;
        }
      }
      this.save(b);
      this.emit(boardName, { type: 'task', task: t });
    }
    return fresh;
  }

  hasUndelivered(boardName, id, agentName, { humanOnly = false } = {}) {
    const t = this.board(boardName).tasks.get(id);
    if (!t) return false;
    const norm = String(agentName || t.agent || '').toLowerCase();
    return t.messages.some((m) => {
      if (m.from === 'system' || m.from === norm) return false;
      if (humanOnly && m.from !== 'you') return false;
      if (m.deliveredTo && typeof m.deliveredTo === 'object') return !m.deliveredTo[norm];
      return m.from === 'you' && !m.delivered;
    });
  }

  markDelivered(boardName, id, agentName = null) { this.takeUndelivered(boardName, id, agentName); }

  /** Resolves with the human's next message in this thread, or null after timeoutMs. */
  waitForHuman(boardName, id, timeoutMs, agentName = null) {
    const b = this.board(boardName);
    return new Promise((resolve) => {
      const list = b.waiters.get(id) || [];
      const entry = {
        agent: agentName ? String(agentName).toLowerCase() : null,
        resolve: (m) => { clearTimeout(timer); resolve(m); },
      };
      const timer = setTimeout(() => {
        const l = b.waiters.get(id) || [];
        b.waiters.set(id, l.filter((w) => w !== entry));
        resolve(null);
      }, timeoutMs);
      list.push(entry);
      b.waiters.set(id, list);
    });
  }

  deleteTask(boardName, id) {
    const b = this.board(boardName);
    if (!b.tasks.delete(id)) throw new Error(`Session "${id}" not found`);
    this.save(b);
    this.emit(b.name, { type: 'task-deleted', id });
  }

  setMeta(boardName, patch) {
    const b = this.board(boardName);
    Object.assign(b.meta, patch);
    this.save(b);
    return b.meta;
  }

  setTour(boardName, input, { author = 'agent', start = false, task = null } = {}) {
    const b = this.board(boardName);
    if (!input || input.clear) {
      b.tour = null;
      this.save(b);
      this.touchAgent(b, author, { task: !!task });
      this.emit(b.name, { type: 'tour', tour: null, author });
      return null;
    }
    const tour = normalizeTour({ ...input, author, updatedAt: Date.now() }, b.elements);
    if (!tour) throw new Error('Tour needs at least one step referencing existing element ids');
    b.tour = tour;
    this.save(b);
    this.touchAgent(b, author, { task: !!task });
    this.emit(b.name, { type: 'tour', tour: b.tour, author, start: !!start });
    return b.tour;
  }

  taskList(boardName) { return [...this.board(boardName).tasks.values()].sort((a, c) => c.createdAt - a.createdAt); }

  changesSince(boardName, since) {
    const b = this.board(boardName);
    const oldest = b.log[0]?.v ?? b.version + 1;
    if (since < oldest - 1) return { version: b.version, truncated: true, ops: b.log };
    return { version: b.version, truncated: false, ops: b.log.filter((o) => o.v > since) };
  }

  logArtifact(boardName, id, level, msg) {
    const b = this.board(boardName);
    if (!b.elements.has(id)) return;
    const list = b.artifactLogs.get(id) || [];
    if (list.length && list[list.length - 1].msg === msg) list[list.length - 1].count = (list[list.length - 1].count || 1) + 1;
    else list.push({ level: level === 'warn' ? 'warn' : 'error', msg: String(msg).slice(0, 600), ts: Date.now() });
    b.artifactLogs.set(id, list.slice(-20));
  }

  setPresence(boardName, presence) {
    const b = this.board(boardName);
    b.presence = {
      selection: Array.isArray(presence.selection) ? presence.selection.map(String).slice(0, 500) : [],
      viewport: presence.viewport || null,
      ts: Date.now(),
    };
  }
}
