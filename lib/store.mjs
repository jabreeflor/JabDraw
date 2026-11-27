// Board storage: one JSON file per board in ./data, an in-memory op log for
// change feeds, and a tiny pub/sub so the HTTP layer can fan changes out to
// every open browser tab over SSE.
import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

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
const BOARD_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED_JSON = new Set(['settings.json']);

function cleanFolderName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\0]/g, '').replace(/\s+/g, ' ').trim();
}
function validFolderName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 64;
}

function titleOf(text) {
  const raw = String(text).replace(/\s+/g, ' ').trim();
  const t = raw.replace(/(^|\s)@[\w-]+/g, '').replace(/\s+/g, ' ').trim() || raw;
  return t.length > 48 ? `${t.slice(0, 46).replace(/\s\S*$/, '')}…` : t;
}

// Older task records (single prompt/result) become threads.
function migrateTask(t) {
  const out = { ...t };
  if (!out.messages) {
    out.messages = [{ id: 'm0', from: t.by || 'you', text: t.prompt || '', ts: t.createdAt, delivered: true }];
    if (t.result) out.messages.push({ id: 'm1', from: t.agent, text: t.result, ts: t.endedAt || t.updatedAt, final: true });
  }
  if (!out.n && out.agent) out._legacy = true;
  out.title = out.title || titleOf(out.messages[0]?.text || '');
  out.runs = out.runs ?? (t.startedAt ? 1 : 0);
  delete out.prompt; delete out.result;
  if (['queued', 'running', 'waiting'].includes(out.status) && out.dispatch) out.status = 'failed';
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
    const dst = this.createBoardCopy(target, structuredClone([...src.elements.values()]), structuredClone(src.meta));
    if (this.org.boardFolders[from]) {
      this.org.boardFolders[dst.name] = this.org.boardFolders[from];
      this.saveOrg();
    }
    return dst;
  }

  importBoard(name, elements) {
    let target = name;
    const names = new Set(this.listBoards().map((board) => board.toLowerCase()));
    for (let i = 2; names.has(target.toLowerCase()); i++) {
      const suffix = `-${i}`;
      target = `${name.slice(0, 64 - suffix.length)}${suffix}`;
    }
    return this.createBoardCopy(target, elements);
  }

  createBoardCopy(name, elements, meta = {}) {
    const dst = {
      name,
      file: join(this.dataDir, `${name}.json`),
      version: elements.length ? 1 : 0,
      updatedAt: Date.now(),
      elements: new Map(elements.map((el) => [el.id, el])),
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
    if (!ids.length) return { version: b.version, deleted: 0 };
    const r = this.apply(name, ids.map((id) => ({ op: 'delete', id })), { author, clientId });
    return { version: r.version, deleted: ids.length };
  }

  deleteBoard(name) {
    if (!validBoard(name)) throw new Error(`Invalid board name "${name}"`);
    const b = this.boards.get(name);
    if (b) {
      clearTimeout(b.saveTimer);
      for (const list of b.waiters.values()) for (const resolve of list) resolve(null);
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
    const body = JSON.stringify({ version: b.version, meta: b.meta, elements: [...b.elements.values()], tasks: [...b.tasks.values()].slice(-500) }, null, 1);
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
      delete el.x; delete el.y; delete el.w; delete el.h;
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
      if (input.parent) {
        const p = b.elements.get(String(input.parent));
        if (!p) throw new Error(`Parent "${input.parent}" not found`);
        el.x = p.x + (Number(input.x) || 0);
        el.y = p.y + (Number(input.y) || 0);
      } else if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) {
        const pos = autoPlace(el);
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
    // Auto-placement cursor: a row to the right of existing content.
    let cursor = null;
    const autoPlace = (el) => {
      if (!cursor) {
        const bb = this.bounds(b);
        cursor = bb ? { x: bb.x + bb.w + 120, y: bb.y, rowH: 0, startX: bb.x + bb.w + 120, n: 0 } : { x: 0, y: 0, rowH: 0, startX: 0, n: 0 };
      }
      const pos = { x: cursor.x, y: cursor.y };
      cursor.x += el.w + 40; cursor.rowH = Math.max(cursor.rowH, el.h); cursor.n++;
      if (cursor.n % 4 === 0) { cursor.x = cursor.startX; cursor.y += cursor.rowH + 40; cursor.rowH = 0; }
      return pos;
    };

    for (const op of ops) {
      const ts = Date.now();
      if (op.op === 'add') {
        const el = op.raw ? { ...op.element, author: op.element.author || author } : this.prepare(b, op.element, author, autoPlace);
        if (!el.id || !TYPES.includes(el.type)) throw new Error('Invalid element');
        b.elements.set(el.id, el);
        applied.push({ op: 'add', id: el.id, element: el });
      } else if (op.op === 'update') {
        const el = b.elements.get(op.id);
        if (!el) throw new Error(`Element "${op.id}" not found`);
        const patch = { ...op.patch };
        for (const k of ['id', 'type', 'author', 'createdAt']) delete patch[k];
        if ('from' in patch) patch.from = this.normalizeEnd(patch.from);
        if ('to' in patch) patch.to = this.normalizeEnd(patch.to);
        patch.updatedAt = ts;
        patch.editedBy = author;
        Object.assign(el, patch);
        if (CONTENT_KEYS.some((k) => k in patch)) b.artifactLogs.delete(op.id);
        for (const [k, v] of Object.entries(el)) if (v === null) delete el[k];
        applied.push({ op: 'update', id: op.id, patch });
      } else if (op.op === 'delete') {
        if (!b.elements.has(op.id)) continue;
        const before = b.elements.get(op.id);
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
    return { version: b.version, ops: applied };
  }

  // --- sessions & threads --------------------------------------------------------
  // A task is one agent session (or an unrouted canvas comment waiting to be routed).
  createTask(boardName, { agent, prompt, targets = [], by = 'you', dispatch = true, access, model, mode, anchor }) {
    const b = this.board(boardName);
    const isComment = mode === 'comment';
    const normAgent = agent && typeof agent === 'string' ? agent.trim().toLowerCase() : null;
    if (!isComment && !normAgent) throw new Error('A session needs an agent');
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) throw new Error('Say what the agent should do');
    const now = Date.now();
    const n = normAgent
      ? 1 + Math.max(0, ...[...b.tasks.values()].filter((t) => t.agent === normAgent).map((t) => t.n || 0))
      : 0;
    const text = prompt.trim().slice(0, 8000);
    const cleanModel = model !== undefined
      ? (typeof model === 'string' ? model.trim().replace(/[\r\n\0]/g, '').slice(0, 160) : '')
      : undefined;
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
      n,
      title: titleOf(text),
      titleState: 'fallback',
      targets: targets.map(String).filter((id) => b.elements.has(id)),
      ...(cleanAnchor ? { anchor: cleanAnchor } : {}),
      by,
      status: isComment ? 'comment' : 'queued',
      dispatch: isComment ? false : dispatch !== false,
      ...(access === 'full' || access === 'canvas' ? { access } : {}),
      ...(cleanModel !== undefined ? { model: cleanModel } : {}),
      runs: 0,
      createdAt: now,
      updatedAt: now,
      messages: [{ id: randomUUID().slice(0, 8), from: by, text, ts: now, delivered: false }],
    };
    b.tasks.set(task.id, task);
    this.save(b);
    this.emit(b.name, { type: 'task', task, created: true });
    return task;
  }

  routeTask(boardName, id, { agent, access, model, dispatch = true, prompt } = {}) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    if (!agent || typeof agent !== 'string' || !agent.trim()) throw new Error('Choose an agent to route this comment to');
    const nextAgent = agent.trim().toLowerCase();
    const changedAgent = t.agent !== nextAgent;
    if (changedAgent || !t.n) {
      t.agent = nextAgent;
      t.n = 1 + Math.max(0, ...[...b.tasks.values()].filter((x) => x.id !== t.id && x.agent === nextAgent).map((x) => x.n || 0));
    }
    if (changedAgent) {
      delete t.sessionId;
      t.runs = 0;
      delete t.claimedBy;
      if (model === undefined) delete t.model;
      // Re-name with the new harness's smaller model if not yet named (or if switching harness).
      if (t.titleState === 'named' && t.titleModel) {
        t.titleState = 'fallback';
        delete t.titleModel;
      }
      // Mark all human messages undelivered so the new agent receives the full comment context.
      for (const m of t.messages) if (m.from === 'you' || m.from === t.by) m.delivered = false;
    }
    if (access === 'full' || access === 'canvas') t.access = access;
    if (model !== undefined) {
      t.model = typeof model === 'string' ? model.trim().replace(/[\r\n\0]/g, '').slice(0, 160) : '';
    }
    t.dispatch = dispatch !== false;
    t.status = 'queued';
    t.resolved = false;
    if (prompt && String(prompt).trim()) {
      t.messages.push({ id: randomUUID().slice(0, 8), from: 'you', text: String(prompt).trim().slice(0, 8000), ts: Date.now(), delivered: false });
    }
    t.updatedAt = Date.now();
    this.save(b);
    this.emit(b.name, { type: 'task', task: t, routed: true });
    return t;
  }

  updateTask(boardName, id, patch) {
    const b = this.board(boardName);
    const t = b.tasks.get(id);
    if (!t) throw new Error(`Session "${id}" not found`);
    for (const k of ['status', 'pid', 'startedAt', 'endedAt', 'runs', 'sessionId', 'workdir', 'claimedBy', 'title', 'titleModel', 'titleState', 'resolved', 'anchor', 'access', 'model']) if (k in patch) t[k] = patch[k];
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
    const message = { id: randomUUID().slice(0, 8), from, text: String(text).trim().slice(0, 8000), ts: Date.now(), ...(final ? { final: true } : {}), ...(from === 'you' ? { delivered: false } : {}) };
    t.messages.push(message);
    if (t.messages.length > 300) t.messages.splice(0, t.messages.length - 300);
    t.updatedAt = message.ts;
    // An agent waiting in canvas_ask gets this answer right away.
    if (from === 'you' && b.waiters.get(id)?.length) {
      message.delivered = true;
      for (const resolve of b.waiters.get(id)) resolve(message);
      b.waiters.delete(id);
    }
    this.save(b);
    this.emit(b.name, { type: 'task-message', taskId: id, message });
    this.emit(b.name, { type: 'task', task: t });
    return message;
  }

  /** Human messages the agent hasn't seen yet; marks them seen. */
  takeUndelivered(boardName, id) {
    const t = this.board(boardName).tasks.get(id);
    if (!t) return [];
    const fresh = t.messages.filter((m) => m.from === 'you' && !m.delivered);
    if (fresh.length) { for (const m of fresh) m.delivered = true; this.save(this.board(boardName)); this.emit(boardName, { type: 'task', task: t }); }
    return fresh;
  }
  markDelivered(boardName, id) { this.takeUndelivered(boardName, id); }

  /** Resolves with the human's next message in this thread, or null after timeoutMs. */
  waitForHuman(boardName, id, timeoutMs) {
    const b = this.board(boardName);
    return new Promise((resolve) => {
      const list = b.waiters.get(id) || [];
      const done = (m) => { clearTimeout(timer); resolve(m); };
      const timer = setTimeout(() => {
        const l = b.waiters.get(id) || [];
        b.waiters.set(id, l.filter((f) => f !== done));
        resolve(null);
      }, timeoutMs);
      list.push(done);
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
