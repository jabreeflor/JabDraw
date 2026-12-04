// jdraw client: an infinite, DOM-rendered canvas synced with the server.
// Every local change is an op batch (add/update/delete) sent to /api/ops; the
// server broadcasts everyone's ops (yours in other tabs, and agents') over SSE.
import {
  DRAW_SIZE_KEYS,
  isHighlight, drawSizeKeyOf, strokeSizeOf, drawDashOf, drawFillOf, drawOpacityOf,
  drawBounds, isClosedStroke, buildDrawRenderData, simplifyPoints, makeStraightPoints,
  scaleDrawPoints, segmentToSegmentDist, drawIntersectsSegment, rectIntersectsSegment,
} from './draw.js';
import { esc, renderMarkdown as md } from './markdown.js';

const $ = (s) => document.querySelector(s);
const stage = $('#stage'), world = $('#world'), layer = $('#layer'), lines = $('#lines'), overlay = $('#overlay'), commentsLayer = $('#commentsLayer');

const params = new URLSearchParams(location.search);
let BOARD = params.get('board') || '';
const CLIENT_ID = Math.random().toString(36).slice(2);
const PREFERENCES_KEY = 'jdraw:preferences';
let preferences = {};
try {
  const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) preferences = saved;
} catch { /* Invalid preferences use the defaults. */ }
function preferredAgent() {
  return S.launchers.includes(preferences.defaultAgent) ? preferences.defaultAgent : (S.launchers[0] || null);
}
function savePreference(key, value) {
  const next = { ...preferences, [key]: value };
  try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next)); }
  catch { $('#preferencesStatus').textContent = 'Could not save preferences. Please try again.'; return; }
  preferences = next;
  $('#preferencesStatus').textContent = 'Saved in this browser';
  renderGeneralSettings();
}


const FILL = { yellow: '#ffe58f', orange: '#ffc89a', pink: '#ffb8d2', red: '#ff9b9b', purple: '#d5c4ff', blue: '#b5d3ff', teal: '#a6e6e0', green: '#bdebb0', gray: '#e3e1dc', white: '#ffffff', black: '#1d1c1a' };
const INK = { yellow: '#c28a00', orange: '#ea7a1f', pink: '#e0457b', red: '#d93b3b', purple: '#7c4ddb', blue: '#2f6beb', teal: '#13a39a', green: '#2e9d4c', gray: '#8a867e', white: '#ffffff', black: '#1d1c1a' };
const HIGHLIGHT_INK = { yellow: '#ffd43b', orange: '#ffa94d', pink: '#f783ac', red: '#ff6b6b', purple: '#b197fc', blue: '#74c0fc', teal: '#63e6be', green: '#8ce99a', gray: '#adb5bd', white: '#ffffff', black: '#5c5a55' };
const DRAW_COLORS = ['black', 'gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'white'];
// Per-element typeface, like tldraw: missing or unknown means the hand-drawn one.
const FONTS = ['draw', 'sans', 'serif', 'mono'];
const fontOf = (el) => (FONTS.includes(el?.font) ? el.font : 'draw');
const TEXT_TYPES = new Set(['note', 'text', 'rect', 'ellipse', 'frame', 'arrow']);
const SWATCHES = ['yellow', 'orange', 'pink', 'purple', 'blue', 'teal', 'green', 'gray', 'white', 'black'];
const fill = (c, d) => FILL[c] || c || d;
const ink = (c, d = 'var(--ink)') => INK[c] || c || d;
const drawColor = (c, highlight = false) => {
  if (highlight) return HIGHLIGHT_INK[c] || INK[c] || c || HIGHLIGHT_INK.yellow;
  if (!c || c === 'black') return 'var(--ink)';
  return INK[c] || c;
};
const drawFillTint = (c) => {
  if (!c || c === 'black') return 'var(--ink)';
  return FILL[c] || INK[c] || c;
};
const AGENT_COLORS = { you: '#3b6cf6', claude: '#d97757', codex: '#10a37f', pi: '#4d9abf', opencode: '#6b7280', agy: '#a142f4' };
const AGENT_ALIASES = { agy: 'antigravity' };
const MENTION_RE = /(^|\s)@([a-z0-9][\w-]*)/gi;
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const ICONS = new Set(['claude', 'codex', 'pi', 'opencode', 'agy']);
const isGenericAgent = (name) => !name || name === 'you' || String(name).toLowerCase() === 'agent';
// Round avatar with the harness's real logo, or a coloured initial for anything else.
function avatar(name, cls = '') {
  if (!name) return commentAvatar(cls);
  name = String(name || 'agent');
  if (ICONS.has(name)) return `<i class="av av-${name} ${cls}"><img src="/icons/${name}.svg" alt=""></i>`;
  return `<i class="av ${cls}" style="background:${agentColor(name)}">${esc(name[0].toUpperCase())}</i>`;
}
function commentAvatar(cls = '') {
  return `<i class="av av-comment ${cls}"><svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.4 8.4 0 01-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.4 8.4 0 013.8-.9h.5a8.5 8.5 0 018 8z"/></svg></i>`;
}
function taskAgents(t) {
  if (!t) return [];
  if (Array.isArray(t.agents) && t.agents.length) return t.agents;
  return t.agent ? [t.agent] : [];
}
function isMultiTask(t) { return taskAgents(t).length > 1; }
function participantStatus(t, a) { return t?.participants?.[a]?.status || t?.status; }
function activeParticipants(t) { return taskAgents(t).filter((a) => ACTIVE.includes(participantStatus(t, a))); }
function avatarCluster(agents, cls = '') {
  const list = Array.isArray(agents) ? agents.filter(Boolean) : (agents ? [agents] : []);
  if (!list.length) return commentAvatar(cls);
  if (list.length === 1) return avatar(list[0], cls);
  const shown = list.slice(0, 4).map((a) => avatar(a)).join('');
  const extra = list.length > 4 ? `<i class="av av-more">+${list.length - 4}</i>` : '';
  return `<span class="av-stack ${cls}">${shown}${extra}</span>`;
}
function taskAvatar(t, cls = '') {
  const list = taskAgents(t);
  return list.length ? avatarCluster(list, cls) : commentAvatar(cls);
}
function modelBadgeHtml(t) {
  if (!t) return '';
  if (t.titleState === 'naming') return '<span class="model-pill naming">naming…</span>';
  if (t.titleState === 'named' && t.titleModel) return `<span class="model-pill" title="Session title generated by ${esc(t.titleModel)}">titled by ${esc(t.titleModel)}</span>`;
  return '';
}
function modelLabel(agent, id) {
  if (!id) return 'Harness default';
  const hit = (S.availableModels?.[agent] || []).find((m) => m.id === id);
  return hit?.label || id;
}
function modelOptionsHtml(agent, selected = '', { showDefaultTag = true } = {}) {
  const def = S.agentModels?.[agent] || '';
  const models = S.availableModels?.[agent] || [];
  const opts = [`<option value="">Harness default${showDefaultTag && !def ? ' (default)' : ''}</option>`];
  for (const m of models) {
    const suffix = showDefaultTag && def === m.id ? ' (default)' : '';
    opts.push(`<option value="${esc(m.id)}">${esc(m.label || m.id)}${suffix}</option>`);
  }
  if (selected && !models.some((m) => m.id === selected)) {
    opts.push(`<option value="${esc(selected)}">${esc(selected)}</option>`);
  }
  return opts.join('');
}
function sessionModelBadgeHtml(t) {
  if (!t?.model) return '';
  const lbl = modelLabel(t.agent, t.model);
  return `<span class="model-pill session-model-pill" title="Model: ${esc(t.model)}">${esc(lbl)}</span>`;
}
function agentColor(name) {
  if (AGENT_COLORS[name]) return AGENT_COLORS[name];
  let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 60% 48%)`;
}

const S = {
  elements: new Map(),
  selection: new Set(),
  version: 0,
  cam: { x: 0, y: 0, z: 1 },
  tool: 'select',
  drag: null,
  space: false,
  editing: null,
  artifactPort: 4748,
  touched: new Map(), // element id -> { agent, until }: what agents just changed
  artifactErrors: new Map(), // element id -> [messages] reported by the running artifact
  undo: [], redo: [],
  agents: [],
  feed: [],
  tasks: new Map(),
  launchers: ['claude', 'codex', 'pi', 'opencode', 'agy'],
  titleModels: {},
  agentAccess: {},
  agentModels: {},
  availableModels: {},
  defaultAccess: 'full',
  clipboard: null,
  commentPop: null, // { id, agent }
  boards: [],
  org: { folders: [], boardFolders: {}, pinned: [], updatedAt: {} },
  drawStyle: (() => {
    const def = {
      pen: { color: 'black', size: 'm', dash: 'draw', fill: 'none', opacity: 1 },
      highlight: { color: 'yellow', size: 'm', opacity: 0.42 },
    };
    try {
      const saved = JSON.parse(localStorage.getItem('jdraw:drawstyle') || 'null');
      if (saved) return { pen: { ...def.pen, ...saved.pen }, highlight: { ...def.highlight, ...saved.highlight } };
    } catch {}
    return def;
  })(),
  lastDrawPoint: null,
  lastDrawTool: null,
  tour: null,
  tourState: null,
};

const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (o) => JSON.parse(JSON.stringify(o));
const maxZ = () => Math.max(0, ...[...S.elements.values()].map((e) => e.z || 0));
const minZ = () => Math.min(0, ...[...S.elements.values()].map((e) => e.z || 0));

// ---------------------------------------------------------------------------- camera
function toWorld(sx, sy) { return { x: (sx - S.cam.x) / S.cam.z, y: (sy - S.cam.y) / S.cam.z }; }
let camSaveTimer;
function applyCam() {
  const { x, y, z } = S.cam;
  world.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
  const g = 24 * z;
  stage.style.backgroundSize = `${g}px ${g}px`;
  stage.style.backgroundPosition = `${x}px ${y}px`;
  document.documentElement.style.setProperty('--z', z);
  $('#zoomLabel').textContent = `${Math.round(z * 100)}%`;
  queueMinimap();
  positionMentionUi();
  positionCommentPopover();
  positionTagComposer();
  stage.classList.toggle('passive', !!S.drag || S.space || S.tool !== 'select' || z < 0.3);
  clearTimeout(camSaveTimer);
  camSaveTimer = setTimeout(() => { localStorage.setItem(`cam:${BOARD}`, JSON.stringify(S.cam)); sendPresence(); }, 250);
}
function zoomAt(sx, sy, factor) {
  const z = Math.min(8, Math.max(0.05, S.cam.z * factor));
  const w = toWorld(sx, sy);
  S.cam.z = z; S.cam.x = sx - w.x * z; S.cam.y = sy - w.y * z;
  applyCam();
}
function topHudBottom() {
  const hud = document.getElementById('topHud');
  if (!hud) return 0;
  const r = hud.getBoundingClientRect();
  return r.height > 0 ? Math.ceil(r.bottom) : 0;
}
function fitTo(rect, maxZoom = 1, animate = true) {
  const inset = sidebarInset();
  const th = $('#thread'), tr = th && !th.hidden && th.offsetWidth ? th.getBoundingClientRect() : null;
  const rightEdge = tr && tr.left > innerWidth / 2 ? tr.left : (innerWidth || 1280);
  const topEdge = Math.max(40, topHudBottom() + 16);
  const bottomEdge = (innerHeight || 800) - 40;
  if (!rect) { S.cam = { x: inset + (rightEdge - inset) / 2, y: topEdge + (bottomEdge - topEdge) / 2, z: 1 }; return applyCam(); }
  const vw = Math.max(200, rightEdge - inset), vh = Math.max(200, bottomEdge - topEdge), pad = Math.min(120, vw / 8);
  const z = Math.max(0.05, Math.min(maxZoom, (vw - pad * 2) / Math.max(rect.w, 1), (vh - pad * 2) / Math.max(rect.h, 1)));
  const target = { z, x: inset + vw / 2 - (rect.x + rect.w / 2) * z, y: topEdge + vh / 2 - (rect.y + rect.h / 2) * z };
  animateCam(target, animate);
}
function animateCam(target, animate = true) {
  if (!animate) { S.cam = target; return applyCam(); }
  const from = { ...S.cam }, t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 380), e = 1 - Math.pow(1 - k, 3);
    S.cam = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, z: from.z + (target.z - from.z) * e };
    applyCam();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------------------- geometry
function center(el) { return { x: el.x + el.w / 2, y: el.y + el.h / 2 }; }
function endPoint(end) {
  if (!end) return null;
  if (end.id) { const t = S.elements.get(end.id); return t ? center(t) : null; }
  return { x: end.x, y: end.y };
}
// Point where the segment from the element's center toward p leaves its box.
function clipToBox(el, p) {
  const c = center(el), dx = p.x - c.x, dy = p.y - c.y;
  if (!dx && !dy) return c;
  const pad = 6;
  if (el.type === 'ellipse') {
    const a = el.w / 2 + pad, b = el.h / 2 + pad, t = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
    return { x: c.x + dx * t, y: c.y + dy * t };
  }
  const t = Math.min((el.w / 2 + pad) / Math.abs(dx || 1e-9), (el.h / 2 + pad) / Math.abs(dy || 1e-9));
  return { x: c.x + dx * t, y: c.y + dy * t };
}
function effectiveArrowBend(el) {
  if (Number.isFinite(el.curve) && el.curve !== 0) return el.curve;
  if (!el.from?.id || !el.to?.id || el.from.id === el.to.id) return 0;
  const same = [];
  let hasOpposite = false;
  for (const o of S.elements.values()) {
    if (o.type !== 'arrow' || !o.from?.id || !o.to?.id) continue;
    if (o.from.id === el.from.id && o.to.id === el.to.id) same.push(o.id);
    else if (o.from.id === el.to.id && o.to.id === el.from.id) hasOpposite = true;
  }
  if (!hasOpposite && same.length <= 1) return 0;
  same.sort();
  const idx = Math.max(0, same.indexOf(el.id));
  if (hasOpposite) return 34 + idx * 36;
  const mag = Math.ceil(idx / 2) * 38;
  return idx === 0 ? 0 : (idx % 2 === 1 ? mag : -mag);
}
function arrowGeometry(el) {
  const rawA = endPoint(el.from), rawB = endPoint(el.to);
  if (!rawA || !rawB) return null;
  const fa = el.from?.id && S.elements.get(el.from.id), fb = el.to?.id && S.elements.get(el.to.id);
  const bend = effectiveArrowBend(el);
  const dx = rawB.x - rawA.x, dy = rawB.y - rawA.y, len = Math.hypot(dx, dy);
  if (!bend || len < 2) {
    const a = fa ? clipToBox(fa, rawB) : rawA;
    const b = fb ? clipToBox(fb, rawA) : rawB;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    return { a, b, ctrl: mid, mid, curved: false, d: `M${a.x},${a.y} L${b.x},${b.y}` };
  }
  const nx = -dy / len, ny = dx / len;
  const ctrl = { x: (rawA.x + rawB.x) / 2 + nx * bend, y: (rawA.y + rawB.y) / 2 + ny * bend };
  const a = fa ? clipToBox(fa, ctrl) : rawA;
  const b = fb ? clipToBox(fb, ctrl) : rawB;
  const mid = { x: 0.25 * a.x + 0.5 * ctrl.x + 0.25 * b.x, y: 0.25 * a.y + 0.5 * ctrl.y + 0.25 * b.y };
  return { a, b, ctrl, mid, curved: true, d: `M${a.x},${a.y} Q${ctrl.x},${ctrl.y} ${b.x},${b.y}` };
}
function arrowPoints(el) {
  const g = arrowGeometry(el);
  return g ? [g.a, g.b] : null;
}
function rectOf(el) {
  if (el.type === 'draw') {
    return drawBounds(el.points);
  }
  if (el.type === 'arrow') {
    const g = arrowGeometry(el); if (!g) return null;
    const xs = g.curved ? [g.a.x, g.b.x, g.mid.x] : [g.a.x, g.b.x];
    const ys = g.curved ? [g.a.y, g.b.y, g.mid.y] : [g.a.y, g.b.y];
    const x1 = Math.min(...xs), y1 = Math.min(...ys);
    return { x: x1, y: y1, w: Math.max(...xs) - x1, h: Math.max(...ys) - y1 };
  }
  return { x: el.x, y: el.y, w: el.w, h: el.h };
}
function boundsOf(els) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const el of els) {
    const r = rectOf(el); if (!r) continue;
    x1 = Math.min(x1, r.x); y1 = Math.min(y1, r.y); x2 = Math.max(x2, r.x + r.w); y2 = Math.max(y2, r.y + r.h);
  }
  return x1 === Infinity ? null : { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
const intersects = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const contains = (a, b) => b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;

// ---------------------------------------------------------------------------- sandboxes
// A sandbox is a frame owned by an agent session (el.session = its task id) or reserved
// by the human (el.sandbox = true): that piece of work's own part of the canvas. From
// outside you see a summary card; step in and everything else dims, its thread opens,
// and you work in there with just those agents.
const SB_STATE = { queued: 'work', running: 'work', waiting: 'need', done: 'ok', failed: 'bad', cancelled: 'idle' };
const SB_LABEL = { work: 'working', need: 'needs you', ok: 'done', bad: 'failed', idle: 'stopped', ready: 'unassigned' };
let sbCache = null;
const isSandbox = (el) => el?.type === 'frame' && !!(el.session || el.sandbox);
function sbIndex() {
  if (sbCache) return sbCache;
  const boxes = [...S.elements.values()].filter((el) => isSandbox(el) && !el._draft);
  const parentOf = new Map(); // element id -> innermost sandbox that holds it
  for (const el of S.elements.values()) {
    if (el._draft) continue;
    const r = rectOf(el); if (!r) continue;
    let best = null;
    for (const f of boxes) if (f.id !== el.id && contains(f, r) && (!isSandbox(el) || f.w * f.h > r.w * r.h) && (!best || f.w * f.h < best.w * best.h)) best = f;
    if (best) parentOf.set(el.id, best);
  }
  const open = new Set();
  for (let f = S.elements.get(S.sandbox); f; f = parentOf.get(f.id)) open.add(f.id);
  return (sbCache = { boxes, parentOf, open });
}
// Sessions working on this sandbox's piece of work: the owner, then the ones it handed work to.
function sbSessions(taskId) {
  if (!taskId) return [];
  const out = [], walk = (id) => { const t = S.tasks.get(id); if (!t || out.includes(t)) return; out.push(t); for (const c of S.tasks.values()) if (c.parentTask === id) walk(c.id); };
  walk(taskId);
  return out;
}
function sbState(taskId) {
  const fam = sbSessions(taskId);
  if (!fam.length) return 'idle';
  if (fam.some((t) => t.status === 'waiting')) return 'need';
  return SB_STATE[fam[0].status] || 'idle';
}
function sbStateFor(el) {
  if (!el) return 'idle';
  if (el.session && S.tasks.has(el.session)) return sbState(el.session);
  if (el.sandbox) return 'ready';
  return 'idle';
}
function sbClasses(el) {
  if (el._draft) return ' sandbox sbx-draft';
  const { parentOf, open } = sbIndex();
  let c = '';
  if (isSandbox(el)) c += ` sandbox${open.has(el.id) ? ' sbx-open' : ''}`;
  for (let f = parentOf.get(el.id); f; f = parentOf.get(f.id)) if (!open.has(f.id)) { c += ' sbx-veiled'; break; }
  if (S.sandbox && el.id !== S.sandbox) {
    const inside = (() => { for (let f = parentOf.get(el.id); f; f = parentOf.get(f.id)) if (f.id === S.sandbox) return true; return false; })();
    if (!inside) c += ' sbx-out';
  }
  return c;
}
function renderSandboxMeta(n, el) {
  let meta = n.querySelector('.sbmeta');
  if (!isSandbox(el) || el._draft) { meta?.remove(); delete n.dataset.sb; return; }
  const state = sbStateFor(el), fam = sbSessions(el.session);
  n.dataset.sb = state;
  if (!meta) { meta = document.createElement('div'); meta.className = 'sbmeta'; n.appendChild(meta); }
  const avatars = fam.length ? fam.map((t) => avatar(t.agent, 'sbx-av')).join('') : avatar('you', 'sbx-av');
  const html = `${avatars}<span class="sbx-state">${SB_LABEL[state]}</span>`;
  if (meta._html !== html) { meta._html = html; meta.innerHTML = html; }
}
function renderSandboxCovers() {
  const { boxes, parentOf, open } = sbIndex();
  const want = new Set();
  for (const f of boxes) {
    let veiled = false;
    for (let p = parentOf.get(f.id); p; p = parentOf.get(p.id)) if (!open.has(p.id)) { veiled = true; break; }
    if (open.has(f.id) || veiled) continue;
    want.add(f.id);
    let c = layer.querySelector(`.sbcover[data-sb-id="${CSS.escape(f.id)}"]`);
    if (!c) { c = document.createElement('div'); c.className = 'sbcover'; c.dataset.sbId = f.id; layer.appendChild(c); }
    const state = sbStateFor(f), fam = sbSessions(f.session), owner = fam[0];
    const unassigned = !owner && !!f.sandbox;
    const last = fam.flatMap((t) => t.messages.filter((m) => m.from !== 'you' && m.from !== 'system').map((m) => ({ ...m, agent: t.agent }))).sort((a, b) => b.ts - a.ts)[0];
    const subs = fam.length - 1;
    const who = owner
      ? `${esc(sessionName(owner))}${subs ? ` + ${subs} helper${subs > 1 ? 's' : ''}` : ''} + you`
      : (unassigned ? 'Reserved by you · no agent yet' : 'session ended');
    const rowAvatars = fam.length ? fam.map((t) => avatar(t.agent, 'sbx-av')).join('') : avatar('you', 'sbx-av');
    const actions = unassigned
      ? '<div class="sbx-actions"><button class="sbx-enter" type="button">Step in</button><button class="sbx-assign" type="button">Assign agent</button></div>'
      : '<button class="sbx-enter" type="button">Step in</button>';
    const html = `<div class="sbcard"><div class="sbx-title">${esc(f.text || owner?.title || 'Sandbox')}</div>
      <div class="sbx-row">${rowAvatars}<span class="sbx-pill">${SB_LABEL[state]}</span></div>
      <div class="sbx-who">${who}</div>
      ${last ? `<div class="sbx-last"><b>${esc(last.from)}:</b> ${esc(clip(last.text.replace(/\s+/g, ' '), 120))}</div>` : ''}
      ${actions}</div>`;
    if (c._html !== html) { c._html = html; c.innerHTML = html; }
    c.dataset.sb = state;
    let inEntered = false;
    for (let p = parentOf.get(f.id); p; p = parentOf.get(p.id)) if (p.id === S.sandbox) inEntered = true;
    c.classList.toggle('sbx-out', !!S.sandbox && !inEntered);
    const st = c.style;
    st.left = `${f.x}px`; st.top = `${f.y}px`; st.width = `${f.w}px`; st.height = `${f.h}px`;
    st.zIndex = String(Math.round((f.z || 0) + 900000 + (f.w ? 1e6 / f.w : 0)));
    // Readable at any zoom (13px on screen), but never bigger than the sandbox can hold.
    st.fontSize = `min(calc(13px / var(--z)), ${Math.round(Math.max(10, Math.min(f.w / 18, f.h / 13)))}px)`;
  }
  for (const c of [...layer.querySelectorAll('.sbcover')]) if (!want.has(c.dataset.sbId)) c.remove();
  renderSandboxBar();
}
function renderSandboxBar() {
  let bar = document.getElementById('sbbar');
  const f = S.sandbox && S.elements.get(S.sandbox);
  if (!f) { bar?.remove(); document.body.classList.remove('in-sandbox'); return; }
  // The sandbox you're in grew (an agent added work or spawned a helper): keep all of it in view.
  if (S.sbFitted && (f.w > S.sbFitted.w || f.h > S.sbFitted.h)) { S.sbFitted = { w: f.w, h: f.h }; requestAnimationFrame(() => sbFit(rectOf(f))); }
  document.body.classList.add('in-sandbox');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'sbbar';
    const hud = document.getElementById('topHud');
    if (hud) hud.prepend(bar);
    else document.body.appendChild(bar);
  }
  const { parentOf } = sbIndex();
  const chain = []; for (let p = parentOf.get(f.id); p; p = parentOf.get(p.id)) if (isSandbox(p)) chain.unshift(p);
  const fam = sbSessions(f.session);
  const unassigned = !fam.length && !!f.sandbox;
  const right = unassigned
    ? `<span class="sbx-members">${avatar('you', 'sbx-av')}</span><span class="sbx-note">reserved by you</span><button class="sbx-assign-bar" type="button" data-sb-assign="${esc(f.id)}">Assign agent</button>`
    : `<span class="sbx-members">${fam.map((t) => `<span title="${esc(sessionName(t))}">${avatar(t.agent, 'sbx-av')}</span>`).join('')}${avatar('you', 'sbx-av')}</span><span class="sbx-note">only these agents and you work here</span>`;
  const html = `<button class="sbx-crumb" data-sb-go="">All work</button>${chain.map((p) => `<span class="sep">›</span><button class="sbx-crumb" data-sb-go="${esc(p.id)}">${esc(clip(p.text || 'Sandbox', 28))}</button>`).join('')}<span class="sep">›</span><b>${esc(clip(f.text || 'Sandbox', 40))}</b>
    ${right}<button class="sbx-out-btn" data-sb-go="..">Step out <kbd>Esc</kbd></button>`;
  if (bar._html !== html) { bar._html = html; bar.innerHTML = html; }
  bar.dataset.sb = sbStateFor(f);
}
function enterSandbox(id, { thread = true } = {}) {
  const f = S.elements.get(id); if (!isSandbox(f)) return;
  if (!S.sandbox) S.sbReturnCam = { ...S.cam };
  S.sandbox = id; S.selection.clear();
  sbCache = null; renderAll();
  if (thread && f.session && S.tasks.has(f.session)) { openThread(f.session, false); S.sbThread = f.session; }
  sbFit(rectOf(f));
}
// Fit a sandbox into the canvas area that's left once the sidebar, the bar and the chat take their room.
function sbFit(r) {
  S.sbFitted = { w: r.w, h: r.h };
  const left = sidebarInset() + 30, top = Math.max(110, topHudBottom() + 16);
  const th = $('#thread'), tr = th && !th.hidden && th.offsetWidth ? th.getBoundingClientRect() : null;
  const right = (tr && tr.left > innerWidth / 2 ? tr.left : innerWidth) - 30, bottom = innerHeight - 90;
  const vw = Math.max(200, right - left), vh = Math.max(200, bottom - top);
  const z = Math.max(0.05, Math.min(1.25, vw / r.w, vh / (r.h + 40)));
  animateCam({ z, x: left + (vw - r.w * z) / 2 - r.x * z, y: top + 20 + (vh - (r.h + 40) * z) / 2 + 20 * z - r.y * z });
}
function exitSandbox(to) {
  const cur = S.elements.get(S.sandbox);
  const parent = to === undefined || to === '..' ? (cur && sbIndex().parentOf.get(cur.id)) : (to ? S.elements.get(to) : null);
  if (parent && isSandbox(parent)) { enterSandbox(parent.id); return; }
  S.sandbox = null; S.sbFitted = null; sbCache = null; renderAll();
  // Leaving the sandbox leaves its conversation too (unless you've moved on to another thread).
  if (S.sbThread && S.thread === S.sbThread) closeThread();
  S.sbThread = null;
  if (S.sbReturnCam) animateCam(S.sbReturnCam); S.sbReturnCam = null;
}
document.addEventListener('click', (e) => {
  const assign = e.target.closest('#sbbar [data-sb-assign]');
  if (assign) {
    const f = S.elements.get(assign.dataset.sbAssign);
    if (f) openSandboxDialog({ frameId: f.id, title: f.text, requireAgent: true });
    return;
  }
  const go = e.target.closest('#sbbar [data-sb-go]'); if (!go) return;
  exitSandbox(go.dataset.sbGo);
});

// ---- human-created sandboxes dialog (draw with S, right-click, convert frame, or assign agent) ----
const sbDlg = $('#sandboxDialog');
let sbDlgState = null;

function clearSbDraft() {
  if (sbDlgState?.draftId && S.elements.has(sbDlgState.draftId)) {
    S.elements.delete(sbDlgState.draftId);
    renderAll();
  }
}

function syncSbDlgUi() {
  if (!sbDlgState) return;
  const { agent, requireAgent, frameId } = sbDlgState;
  for (const b of $('#sbAgentPicker').children) {
    const on = b.dataset.agent === agent;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  const modelRow = $('#sbModelRow');
  const promptRow = $('#sbPromptRow');
  if (agent) {
    const sel = $('#sbModel');
    if (sbDlgState.modelAgent !== agent) {
      sbDlgState.modelAgent = agent;
      sbDlgState.model = S.agentModels?.[agent] || '';
      sel.innerHTML = modelOptionsHtml(agent, sbDlgState.model);
      sel.value = sbDlgState.model;
    }
    modelRow.hidden = false;
    promptRow.hidden = false;
  } else {
    modelRow.hidden = true;
    promptRow.hidden = true;
  }
  const submit = $('#sbDlgSubmit');
  if (agent) submit.textContent = requireAgent ? 'Assign & start' : 'Start sandbox';
  else submit.textContent = frameId ? 'Convert to sandbox' : 'Create sandbox';
  $('#sbDlgErr').hidden = true;
}

function openSandboxDialog(opts = {}) {
  closeTagComposer();
  closeCommentPopover();
  if (typeof closeAgentsPop === 'function') closeAgentsPop();
  clearSbDraft();

  const frame = opts.frameId ? S.elements.get(opts.frameId) : null;
  const rect = frame ? rectOf(frame) : (Number.isFinite(opts.x) && Number.isFinite(opts.y) ? { x: opts.x, y: opts.y, w: opts.w || 900, h: opts.h || 600 } : null);
  const requireAgent = !!opts.requireAgent;
  const defaultAgent = requireAgent ? (opts.agent || preferredAgent()) : (opts.agent || null);
  sbDlgState = {
    x: rect?.x, y: rect?.y, w: rect?.w, h: rect?.h,
    frameId: opts.frameId || null,
    draftId: opts.draftId || null,
    requireAgent,
    agent: defaultAgent,
    modelAgent: null,
    model: '',
  };

  const titleEl = $('#sbDlgTitle');
  const descEl = $('#sbDlgDesc');
  const hintEl = $('#sbAgentHint');
  if (requireAgent) {
    titleEl.textContent = 'Assign agent to sandbox';
    descEl.textContent = 'Pick an agent and tell it what to work on inside this sandbox.';
    hintEl.textContent = '(choose who works here)';
  } else if (frame) {
    titleEl.textContent = 'Turn frame into sandbox';
    descEl.textContent = 'Lock this frame as a sandbox. Assign an agent now, or reserve it and assign one later.';
    hintEl.textContent = '(optional — assign now or later)';
  } else {
    titleEl.textContent = 'New sandbox';
    descEl.textContent = 'Carve out part of the canvas for one piece of work. Only the assigned agent and you can edit inside it.';
    hintEl.textContent = '(optional — assign now or later)';
  }

  // Tell the human what's already inside or whether this sandbox will nest inside another.
  const notes = [];
  if (rect) {
    const inside = [...S.elements.values()].filter((e) => !e._draft && e.id !== opts.frameId && e.id !== opts.draftId && contains(rect, rectOf(e)));
    if (inside.length) notes.push(`Includes ${inside.length} ${inside.length === 1 ? 'element' : 'elements'} inside`);
    let outer = null;
    for (const f of S.elements.values()) {
      if (!isSandbox(f) || f._draft || f.id === opts.frameId || f.id === opts.draftId) continue;
      if (contains(f, rect) && (!outer || f.w * f.h < outer.w * outer.h)) outer = f;
    }
    if (outer) notes.push(`Nested inside “${outer.text || 'Sandbox'}”`);
  }
  const insideBox = $('#sbDlgInside');
  insideBox.textContent = notes.join(' · ');
  insideBox.hidden = !notes.length;

  const titleInput = $('#sbTitleInput');
  const initialTitle = opts.title && opts.title !== 'Frame' && opts.title !== 'Sandbox' ? opts.title : '';
  titleInput.value = initialTitle;
  $('#sbPrompt').value = '';

  const picker = $('#sbAgentPicker');
  picker.innerHTML = '';
  for (const name of S.launchers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sbdlg-agent';
    b.dataset.agent = name;
    b.innerHTML = `${avatar(name)}<span>${esc(name)}</span>`;
    b.onclick = () => {
      if (sbDlgState.agent === name && !sbDlgState.requireAgent) sbDlgState.agent = null;
      else sbDlgState.agent = name;
      syncSbDlgUi();
      if (sbDlgState.agent) $('#sbPrompt').focus();
    };
    picker.append(b);
  }
  syncSbDlgUi();
  if (!sbDlg.open) sbDlg.showModal();
  if (requireAgent && sbDlgState.agent) $('#sbPrompt').focus();
  else titleInput.focus();
}

$('#sbModel')?.addEventListener('change', (e) => { if (sbDlgState) sbDlgState.model = e.target.value; });
$('#sbDlgCancel')?.addEventListener('click', () => { sbDlg.close(); });
sbDlg?.addEventListener('close', () => { clearSbDraft(); sbDlgState = null; });
$('#sbPrompt')?.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); $('#sbDlgForm').requestSubmit(); }
});
$('#sbDlgForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!sbDlgState) return;
  const st = sbDlgState;
  const title = $('#sbTitleInput').value.trim();
  const prompt = $('#sbPrompt').value.trim();
  const errEl = $('#sbDlgErr');
  if (st.requireAgent && !st.agent) {
    errEl.textContent = 'Choose an agent for this sandbox.'; errEl.hidden = false; return;
  }
  if (st.agent && !prompt) {
    errEl.textContent = 'Tell the agent what to work on in this sandbox.'; errEl.hidden = false; $('#sbPrompt').focus(); return;
  }
  const submit = $('#sbDlgSubmit');
  submit.disabled = true;
  errEl.hidden = true;
  try {
    await sendChain;
    const payload = {
      ...(st.frameId ? { frameId: st.frameId } : { x: st.x, y: st.y, w: st.w, h: st.h }),
      ...(title ? { title } : {}),
      ...(st.agent ? { agent: st.agent, prompt, ...(st.model ? { model: st.model } : {}) } : {}),
      clientId: CLIENT_ID,
    };
    const r = await fetch(`/api/sandboxes?board=${BOARD}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((x) => x.json()).catch((err) => ({ error: err.message }));
    if (r.error) { errEl.textContent = r.error; errEl.hidden = false; return; }
    clearSbDraft();
    st.draftId = null;
    if (r.frame) S.elements.set(r.frame.id, r.frame);
    if (r.task) S.tasks.set(r.task.id, r.task);
    sbDlg.close();
    S.selection.clear();
    renderAll();
    renderTasks();
    renderAgents();
    refreshWorking();
    queueOutline();
    queueMinimap();
    if (r.task) {
      if (S.sandbox === r.sandbox) { openThread(r.task.id, false); S.sbThread = r.task.id; }
      else toast(`Started ${r.task.agent} #${r.task.n} in “${r.frame.text || 'Sandbox'}”`, () => enterSandbox(r.sandbox));
    } else {
      toast(`Sandbox “${r.frame.text || 'Sandbox'}” ready`, () => enterSandbox(r.sandbox));
    }
  } finally {
    submit.disabled = false;
  }
});

// ---------------------------------------------------------------------------- minimap
// A small map of the whole board in the bottom-right corner: every element as a
// coloured block and the camera's view as a rectangle. Click to centre there, drag
// to pan. The element layer is cached and only repainted when the board changes;
// panning and zooming just redraw the view rectangle on top.
const MM_KEY = 'jdraw:minimap';
const MM = { box: $('#minimap'), cv: $('#minimap canvas'), base: document.createElement('canvas'), dirty: true, raf: 0, map: null, vp: null, drag: null };
const minimapOn = () => localStorage.getItem(MM_KEY) !== '0';
function queueMinimap(dirty) {
  if (dirty) MM.dirty = true;
  if (!MM.raf) MM.raf = requestAnimationFrame(() => { MM.raf = 0; drawMinimap(); });
}
function minimapLayout() {
  const b = boundsOf([...S.elements.values()]); if (!b) return null;
  const pad = Math.max(40, Math.max(b.w, b.h) * 0.05);
  const bx = b.x - pad, by = b.y - pad, bw = b.w + pad * 2, bh = b.h + pad * 2;
  const k = Math.min(200 / bw, 130 / bh);
  const W = Math.round(Math.max(120, bw * k)), H = Math.round(Math.max(72, bh * k));
  const ox = (W - bw * k) / 2, oy = (H - bh * k) / 2;
  return { W, H, k, x: (wx) => ox + (wx - bx) * k, y: (wy) => oy + (wy - by) * k, world: (mx, my) => ({ x: (mx - ox) / k + bx, y: (my - oy) / k + by }) };
}
const MM_ARTIFACT = '#9fcb98', MM_MEDIA = '#a9b8cc';
function paintMinimapBase(m) {
  const dpr = devicePixelRatio || 1, cv = MM.base, ctx = cv.getContext('2d');
  cv.width = m.W * dpr; cv.height = m.H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const css = getComputedStyle(document.documentElement), inkC = css.getPropertyValue('--ink').trim() || '#141414';
  const frameC = css.getPropertyValue('--frame').trim() || '#fff';
  const els = [...S.elements.values()].sort((a, b) => ((b.type === 'frame') - (a.type === 'frame')) || (a.z || 0) - (b.z || 0));
  for (const e of els) {
    ctx.globalAlpha = 1;
    if (e.type === 'arrow' || e.type === 'draw') {
      if (e.type === 'draw') {
        const pts = e.points.map(([x, y]) => ({ x, y })); if (!pts?.length) continue;
        ctx.beginPath(); pts.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](m.x(p.x), m.y(p.y)));
        const hl = isHighlight(e);
        const col = hl ? (HIGHLIGHT_INK[e.color] || INK[e.color] || e.color || HIGHLIGHT_INK.yellow) : (e.color && e.color !== 'black' ? ink(e.color, inkC) : inkC);
        ctx.globalAlpha = Math.max(0.3, drawOpacityOf(e) * (hl ? 0.7 : 0.85));
        ctx.strokeStyle = col;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(1, strokeSizeOf(e) * m.k);
      } else {
        const g = arrowGeometry(e); if (!g) continue;
        ctx.beginPath();
        ctx.moveTo(m.x(g.a.x), m.y(g.a.y));
        if (g.curved) ctx.quadraticCurveTo(m.x(g.ctrl.x), m.y(g.ctrl.y), m.x(g.b.x), m.y(g.b.y));
        else ctx.lineTo(m.x(g.b.x), m.y(g.b.y));
        ctx.globalAlpha = 0.35; ctx.strokeStyle = inkC; ctx.lineWidth = 1;
      }
      ctx.stroke();
      continue;
    }
    const x = m.x(e.x), y = m.y(e.y), w = Math.max(2, e.w * m.k), h = Math.max(2, e.h * m.k);
    if (e.type === 'text') {
      ctx.globalAlpha = 0.5; ctx.fillStyle = ink(e.color, inkC);
      const lineH = Math.min(3, Math.max(1.5, h / 3));
      for (let ly = y; ly < y + h - 0.5; ly += lineH * 2) ctx.fillRect(x, ly, ly === y ? w : w * 0.7, lineH);
      continue;
    }
    if (e.type === 'frame') {
      ctx.fillStyle = fill(e.color, frameC); ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 0.25; ctx.strokeStyle = inkC; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      continue;
    }
    ctx.fillStyle = e.type === 'note' ? fill(e.color, FILL.yellow)
      : e.type === 'html' || e.type === 'embed' ? MM_ARTIFACT
      : DOC_MEDIA.has(e.type) ? MM_MEDIA : fill(e.color, '#fff');
    if (e.type === 'ellipse') { ctx.beginPath(); ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.fill(); }
    else ctx.fillRect(x, y, w, h);
    if (e.type === 'rect' || e.type === 'ellipse') { ctx.globalAlpha = 0.3; ctx.strokeStyle = inkC; ctx.lineWidth = 1; if (e.type === 'rect') ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); else ctx.stroke(); }
  }
  ctx.globalAlpha = 1;
}
function drawMinimap() {
  const on = minimapOn();
  $('#minimapBtn').setAttribute('aria-pressed', String(on));
  const show = on && S.elements.size > 0 && innerWidth > 760;
  MM.box.hidden = !show;
  if (!show) return;
  if (MM.dirty || !MM.map) { MM.map = minimapLayout(); MM.dirty = false; if (MM.map) paintMinimapBase(MM.map); }
  const m = MM.map; if (!m) return;
  const dpr = devicePixelRatio || 1, cv = MM.cv, ctx = cv.getContext('2d');
  if (cv.width !== m.W * dpr || cv.height !== m.H * dpr) { cv.width = m.W * dpr; cv.height = m.H * dpr; cv.style.width = `${m.W}px`; cv.style.height = `${m.H}px`; }
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(MM.base, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2778C1';
  const outline = (id, width) => {
    const el = S.elements.get(id), r = el && rectOf(el); if (!r) return;
    ctx.strokeStyle = accent; ctx.lineWidth = width;
    ctx.strokeRect(m.x(r.x) - 1.5, m.y(r.y) - 1.5, Math.max(2, r.w * m.k) + 3, Math.max(2, r.h * m.k) + 3);
  };
  for (const id of S.selection) outline(id, 1);
  if (docHover) outline(docHover, 2);
  MM.box.dataset.hover = docHover || '';
  // The view: what's visible right of the rail/panel.
  const a = toWorld(sidebarInset(), 0), b = toWorld(innerWidth, innerHeight);
  const vx = m.x(a.x), vy = m.y(a.y), vw = (b.x - a.x) * m.k, vh = (b.y - a.y) * m.k;
  MM.vp = { x: vx, y: vy, w: vw, h: vh };
  // Draw the part of the view that's on the map; off the board, keep a sliver at the nearest edge.
  const span = (v, len, max) => {
    let lo = Math.max(v, 1), hi = Math.min(v + len, max - 1);
    if (hi - lo < 4) { if (v + len <= 1) { lo = 1; hi = 5; } else if (v >= max - 1) { lo = max - 5; hi = max - 1; } else hi = lo + 4; }
    return [lo, hi];
  };
  const [x1, x2] = span(vx, vw, m.W), [y1, y2] = span(vy, vh, m.H);
  ctx.fillStyle = accent; ctx.globalAlpha = 0.12; ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
  ctx.globalAlpha = 1; ctx.strokeStyle = accent; ctx.lineWidth = 1.5; ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
  // A view that covers the whole map can't be grabbed: clicking anywhere centres there instead.
  MM.grab = x1 <= 1 && y1 <= 1 && x2 >= m.W - 1 && y2 >= m.H - 1 ? null : { x1, y1, x2, y2 };
  MM.box.dataset.vp = [vx, vy, vw, vh].map((v) => v.toFixed(1)).join(',');
}
// Centres the camera (in the area right of the panel) on a world point.
function centreOn(p) {
  const inset = sidebarInset();
  S.cam = { ...S.cam, x: inset + (innerWidth - inset) / 2 - p.x * S.cam.z, y: innerHeight / 2 - p.y * S.cam.z };
  applyCam();
}
const inGrab = (p) => { const g = MM.grab; return !!g && p.x >= g.x1 && p.x <= g.x2 && p.y >= g.y1 && p.y <= g.y2; };
const minimapPoint = (e) => { const r = MM.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
MM.cv.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !MM.map) return;
  e.preventDefault(); e.stopPropagation();
  const p = minimapPoint(e), v = MM.vp, inView = inGrab(p);
  // Grabbing the view rectangle drags it from where you grabbed; anywhere else jumps there first.
  MM.drag = { dx: inView ? p.x - (v.x + v.w / 2) : 0, dy: inView ? p.y - (v.y + v.h / 2) : 0 };
  MM.cv.setPointerCapture(e.pointerId);
  MM.box.classList.add('dragging');
  if (!inView) centreOn(MM.map.world(p.x, p.y));
});
MM.cv.addEventListener('pointermove', (e) => {
  if (!MM.drag) { MM.cv.style.cursor = inGrab(minimapPoint(e)) ? 'grab' : 'pointer'; return; }
  const p = minimapPoint(e);
  centreOn(MM.map.world(p.x - MM.drag.dx, p.y - MM.drag.dy));
});
const endMinimapDrag = () => { MM.drag = null; MM.box.classList.remove('dragging'); };
MM.cv.addEventListener('pointerup', endMinimapDrag);
MM.cv.addEventListener('pointercancel', endMinimapDrag);
$('#minimapBtn').onclick = () => { localStorage.setItem(MM_KEY, minimapOn() ? '0' : '1'); queueMinimap(true); };
addEventListener('resize', () => queueMinimap(true));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => queueMinimap(true));

// ---------------------------------------------------------------------------- rendering
const nodes = new Map();
const ARTIFACT_TYPES = new Set(['html', 'embed', 'video', 'audio']);
// Artifacts get everything a normal web page can do, on their own origin (see lib/artifacts.mjs).
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation';
const ALLOW = 'autoplay; fullscreen; clipboard-read; clipboard-write; camera; microphone; display-capture; midi; gamepad; xr-spatial-tracking; accelerometer; gyroscope; web-share';
const artifactOrigin = () => `${location.protocol}//${location.hostname}:${S.artifactPort}`;
function hashStr(t) { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function artifactSrc(el, fresh) {
  if (el.type === 'embed') return el.url || 'about:blank';
  const base = `${artifactOrigin()}/a/${encodeURIComponent(BOARD)}/${encodeURIComponent(el.id)}/`;
  return fresh ? base : `${base}?v=${hashStr(JSON.stringify([el.html, el.files, el.dir]))}`;
}
function renderErrors(n, id) {
  const box = n?.querySelector('.errs'); if (!box) return;
  const errs = S.artifactErrors.get(id) || [];
  box.hidden = !errs.length;
  box.textContent = `${errs.length} error${errs.length === 1 ? '' : 's'}`;
  box.title = errs.slice(-8).join('\n');
}

function renderEl(el) {
  if (el.type === 'arrow' || el.type === 'draw') return; // drawn in SVG
  let n = nodes.get(el.id);
  if (!n) {
    n = document.createElement('div');
    n.dataset.id = el.id;
    n.innerHTML = '<div class="content"></div><span class="badge"></span>';
    if (ARTIFACT_TYPES.has(el.type)) {
      const web = el.type === 'html' || el.type === 'embed';
      n.insertAdjacentHTML('afterbegin', `<div class="chrome"><div class="label"></div><span class="errs" hidden></span><span class="acts">${web ? '<button data-ax="reload" title="Reload" aria-label="Reload"><svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 11-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg></button>' : ''}<button data-ax="open" title="Open in a new tab" aria-label="Open in a new tab"><svg viewBox="0 0 24 24"><path d="M14 5h5v5"/><path d="M10 14L19 5"/><path d="M19 14v5H5V5h5"/></svg></button><button data-ax="full" title="Fullscreen" aria-label="Fullscreen"><svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"/></svg></button></span></div>`);
      n.querySelector('.content').innerHTML = web
        ? `<iframe sandbox="${SANDBOX}" allow="${ALLOW}" allowfullscreen></iframe>`
        : el.type === 'video' ? '<video playsinline preload="metadata"></video>' : '<audio preload="metadata"></audio>';
    } else if (['frame', 'image'].includes(el.type)) n.insertAdjacentHTML('afterbegin', '<div class="label"></div>');
    if (el.type === 'image') n.querySelector('.content').innerHTML = '<img alt="">';
    layer.appendChild(n);
    nodes.set(el.id, n);
  }
  const hasStep = el.step != null && String(el.step).trim() !== '';
  const isTourEl = !!(S.tourState?.active && currentTourIds().has(el.id));
  n.className = `el el-${el.type}${ARTIFACT_TYPES.has(el.type) ? ' artifact' : ''}${S.editing === el.id ? ' editing' : ''}${hasStep ? ' has-step' : ''}${isTourEl ? ' tour-active' : ''}${sbClasses(el)}`;
  const font = fontOf(el);
  if (font === 'draw') delete n.dataset.font; else n.dataset.font = font;
  const st = n.style;
  st.left = `${el.x}px`; st.top = `${el.y}px`; st.width = `${el.w}px`;
  st.height = el.type === 'text' ? 'auto' : `${el.h}px`;
  st.zIndex = String(Math.round((el.z || 0) + 500000));

  const content = n.querySelector('.content');
  if (el.type === 'note') st.background = fill(el.color, FILL.yellow);
  if (el.type === 'rect' || el.type === 'ellipse') { st.background = fill(el.color, '#fff'); st.setProperty('--stroke', ink(el.stroke, '#1d1c1a')); }
  if (el.type === 'frame') st.background = fill(el.color, '#fff');
  if (el.type === 'text') { content.style.color = ink(el.color); content.style.fontSize = `${el.fontSize || 20}px`; }
  if (el.type === 'note' || el.type === 'rect' || el.type === 'ellipse') { if (el.fontSize) content.style.fontSize = `${el.fontSize}px`; }

  const label = n.querySelector('.label');
  if (S.editing !== el.id) {
    if (label) setTextWithMentions(label, el.text || { frame: 'Frame', html: 'Artifact', embed: el.url || 'Embed', video: 'Video', audio: 'Audio' }[el.type] || '');
    else if (!ARTIFACT_TYPES.has(el.type)) setTextWithMentions(content, el.text || '', el.type === 'rect' || el.type === 'ellipse');
  }
  if (el.type === 'html' || el.type === 'embed') {
    const f = n.querySelector('iframe'), src = artifactSrc(el);
    // Only reload when the artifact's content changes, so moving it keeps its state.
    if (f._src !== src) { f._src = src; f.src = src; S.artifactErrors.delete(el.id); renderErrors(n, el.id); }
  }
  if (el.type === 'video' || el.type === 'audio') {
    const m = content.firstElementChild;
    if (m.getAttribute('src') !== el.src) m.setAttribute('src', el.src || '');
    m.controls = el.controls !== false;
    m.loop = !!el.loop; m.muted = !!el.muted; m.autoplay = !!el.autoplay;
    if (el.poster) m.poster = el.poster;
  }
  if (el.type === 'image') {
    const img = n.querySelector('img');
    if (img.getAttribute('src') !== el.src) img.setAttribute('src', el.src || '');
  }
  const who = el.editedBy && el.editedBy !== 'you' ? el.editedBy : el.author;
  const badge = n.querySelector('.badge');
  const showBadge = who && who !== 'you';
  if (badge._who !== who) { badge._who = who; badge.innerHTML = showBadge ? `${avatar(who)}${esc(who)}` : ''; }
  badge.style.display = showBadge ? '' : 'none';
  badge.style.background = agentColor(who);

  let stepEl = n.querySelector(':scope > .step-badge');
  if (hasStep) {
    const labelStr = String(el.step).trim();
    if (!stepEl) {
      stepEl = document.createElement('button');
      stepEl.type = 'button';
      stepEl.className = 'step-badge';
      n.appendChild(stepEl);
    }
    stepEl.dataset.stepId = el.id;
    stepEl.textContent = labelStr;
    stepEl.classList.toggle('is-start', labelStr.toLowerCase() === 'start');
    stepEl.title = `Step ${labelStr} · Click to open guided tour here`;
  } else if (stepEl) {
    stepEl.remove();
  }
  renderTaskPill(n, el);
  renderSandboxMeta(n, el);

  if (el.type === 'text') { const h = n.offsetHeight; if (h) el.h = h; }
}

function svg(tag, attrs) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}
function populateDrawGroup(g, el) {
  g.replaceChildren();
  const data = buildDrawRenderData(el);
  const col = drawColor(el.color, data.isHighlight);
  g.classList.toggle('sel', S.selection.has(el.id));
  g.classList.toggle('is-highlight', data.isHighlight);
  g.dataset.brush = data.isHighlight ? 'highlight' : 'draw';
  g.dataset.dash = drawDashOf(el);
  g.dataset.size = drawSizeKeyOf(el);
  g.dataset.fill = data.fillMode;
  if (data.opacity < 1) g.setAttribute('opacity', String(data.opacity));
  else g.removeAttribute('opacity');

  if (data.fillPath) {
    const fillColor = data.fillMode === 'semi' ? drawFillTint(el.color) : col;
    const fillOpacity = data.fillMode === 'semi' ? (el.color === 'black' || !el.color ? 0.14 : 0.45) : 0.85;
    g.append(svg('path', { d: data.fillPath, class: 'draw-fill', fill: fillColor, 'fill-opacity': String(fillOpacity) }));
  }

  g.append(svg('path', {
    d: data.hitPath,
    class: 'hit',
    'stroke-width': String(Math.max(14, data.strokeWidth + 10)),
  }));

  if (data.isOutlineFill) {
    g.append(svg('path', { d: data.strokePath, class: 'vis vis-outline', fill: col }));
  } else {
    const attrs = { d: data.strokePath, class: 'vis', stroke: col, 'stroke-width': String(data.strokeWidth) };
    if (data.dashArray) attrs['stroke-dasharray'] = data.dashArray;
    g.append(svg('path', attrs));
  }
}
function updateLiveDrawNode(el) {
  let g = lines.querySelector(`g[data-id="${CSS.escape(el.id)}"]`);
  const trail = $('#eraserTrail');
  if (!g) {
    g = svg('g', { 'data-id': el.id });
    if (trail) lines.insertBefore(g, trail);
    else lines.append(g);
  }
  populateDrawGroup(g, el);
}
function renderLines() {
  for (const g of [...lines.querySelectorAll('g[data-id]')]) g.remove();
  const trail = $('#eraserTrail');
  const tourEdges = S.tourState?.active ? activeTourArrowIds() : new Set();
  const items = [...S.elements.values()].filter((e) => e.type === 'arrow' || e.type === 'draw').sort((a, b) => (a.z || 0) - (b.z || 0));
  for (const el of items) {
    const cls = [S.selection.has(el.id) ? 'sel' : '', tourEdges.has(el.id) ? 'tour-edge' : ''].filter(Boolean).join(' ');
    const g = svg('g', { 'data-id': el.id, class: cls });
    if (el.type === 'draw') {
      populateDrawGroup(g, el);
      if (trail) lines.insertBefore(g, trail);
      else lines.append(g);
    } else {
      const geom = arrowGeometry(el); if (!geom) continue;
      const d = geom.d;
      const color = ink(el.color);
      g.append(svg('path', { d, class: 'hit' }));
      const vis = svg('path', { d, class: 'vis', stroke: color, 'stroke-width': el.strokeWidth || 2 });
      if (el.endHead !== false) vis.setAttribute('marker-end', 'url(#head)');
      if (el.startHead) vis.setAttribute('marker-start', 'url(#head)');
      if (el.dashed) vis.setAttribute('stroke-dasharray', '6 6');
      g.append(vis);
      if (trail) lines.insertBefore(g, trail);
      else lines.append(g);
      if (el.text) {
        const lg = svg('g', { class: 'arrow-label' });
        const t = svg('text', {
          x: geom.mid.x,
          y: geom.mid.y,
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          'data-font': fontOf(el),
        });
        if (fontOf(el) !== 'draw') t.style.fontFamily = `var(--font-${fontOf(el)})`;
        t.textContent = el.text;
        lg.append(t);
        g.append(lg);
        let bw = 0, bh = 0, bx = geom.mid.x, by = geom.mid.y;
        try {
          const bb = t.getBBox();
          if (bb && bb.width > 0) { bw = bb.width; bh = bb.height; bx = bb.x; by = bb.y; }
        } catch {}
        if (!bw) {
          bw = Math.max(24, el.text.length * 7.6);
          bh = 18;
          bx = geom.mid.x - bw / 2;
          by = geom.mid.y - bh / 2;
        }
        const padX = 8, padY = 3.5;
        const pill = svg('rect', {
          class: 'arrow-pill',
          x: (bx - padX).toFixed(1),
          y: (by - padY).toFixed(1),
          width: (bw + padX * 2).toFixed(1),
          height: (bh + padY * 2).toFixed(1),
          rx: '7',
          ry: '7',
        });
        if (el.color && el.color !== 'black') pill.style.stroke = color;
        lg.insertBefore(pill, t);
      }
    }
  }
}

function renderSelection() {
  queueOutline();
  queueMinimap(true);
  renderHoverBox();
  overlay.innerHTML = '';
  const sel = [...S.selection].map((id) => S.elements.get(id)).filter(Boolean);
  for (const el of sel) {
    if (el.type === 'arrow') continue;
    const r = rectOf(el); if (!r) continue;
    const pad = el.type === 'draw' ? Math.max(r.w < 12 || r.h < 12 ? 8 : 0, Math.ceil(strokeSizeOf(el) / 2)) : 0;
    const box = document.createElement('div');
    box.className = 'selbox';
    Object.assign(box.style, { left: `${r.x - pad}px`, top: `${r.y - pad}px`, width: `${r.w + pad * 2}px`, height: `${r.h + pad * 2}px` });
    overlay.append(box);
    if (sel.length === 1 && !S.drag) {
      for (const h of ['nw', 'ne', 'sw', 'se']) {
        const d = document.createElement('div');
        d.className = `handle ${h}`; d.dataset.handle = h;
        d.style.left = h.includes('w') ? '0' : '100%';
        d.style.top = h.includes('n') ? '0' : '100%';
        box.append(d);
      }
    }
  }
  const bar = $('#ctxbar');
  bar.hidden = !sel.length || !!S.drag || !!S.editing;
  const sbBtn = bar.querySelector('[data-act="sandbox"]');
  if (sbBtn) {
    const canSandbox = sel.length === 1 && sel[0].type === 'frame' && !(sel[0].session && S.tasks.has(sel[0].session));
    sbBtn.hidden = !canSandbox;
    if (canSandbox) {
      sbBtn.textContent = sel[0].sandbox ? 'Assign agent' : 'Sandbox';
      sbBtn.title = sel[0].sandbox ? 'Assign an agent to this sandbox' : 'Turn this frame into a sandbox';
    }
  }
  // Font picker: only for things with text; lit when the whole selection agrees.
  const texty = sel.filter((el) => TEXT_TYPES.has(el.type));
  $('#fontpick').hidden = $('.ctxbar .fontsep').hidden = !texty.length;
  const fonts = new Set(texty.map(fontOf));
  for (const b of $('#fontpick').children) b.setAttribute('aria-pressed', String(fonts.size === 1 && fonts.has(b.dataset.font)));

  const arrowsOnly = sel.length > 0 && sel.every((el) => el.type === 'arrow');
  $('#arrowStyle').hidden = $('.ctxbar .arrowsep').hidden = !arrowsOnly;
  if (arrowsOnly) {
    $('#arrowStyle [data-act="dashed"]').setAttribute('aria-pressed', String(sel.every((el) => !!el.dashed)));
    $('#arrowStyle [data-act="curve"]').setAttribute('aria-pressed', String(sel.some((el) => Number.isFinite(el.curve) && el.curve !== 0)));
  }
  const steppable = sel.filter((el) => el.type !== 'arrow' && el.type !== 'draw');
  $('#stepBtn').hidden = !steppable.length;
  if (steppable.length) {
    const allStepped = steppable.every((el) => el.step != null && String(el.step).trim() !== '');
    $('#stepBtn').setAttribute('aria-pressed', String(allStepped));
  }
  if (typeof renderDrawPanel === 'function') renderDrawPanel();
  if (typeof renderChatAttached === 'function') renderChatAttached();
}

function renderAll() {
  sbCache = null;
  if (S.sandbox && !isSandbox(S.elements.get(S.sandbox))) S.sandbox = null;
  for (const [id, n] of nodes) if (!S.elements.has(id)) { n.remove(); nodes.delete(id); }
  for (const el of S.elements.values()) renderEl(el);
  renderSandboxCovers();
  renderLines();
  renderCommentPins();
  refreshWorking();
  for (const id of [...S.selection]) if (!S.elements.has(id)) S.selection.delete(id);
  renderSelection();
  positionCommentPopover();
  if (typeof syncTourUi === 'function') syncTourUi();
}
let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderAll(); });
}

function flash(ids, author) {
  for (const id of ids) {
    const n = nodes.get(id); if (!n) continue;
    n.style.setProperty('--flash', agentColor(author));
    n.classList.remove('flash'); void n.offsetWidth; n.classList.add('flash');
  }
}

// ---------------------------------------------------------------------------- ops & sync
function applyOps(ops) {
  for (const op of ops) {
    if (op.op === 'add') S.elements.set(op.element.id, clone(op.element));
    else if (op.op === 'update') {
      const el = S.elements.get(op.id); if (!el) continue;
      Object.assign(el, clone(op.patch));
      for (const [k, v] of Object.entries(el)) if (v === null) delete el[k];
    } else if (op.op === 'delete') S.elements.delete(op.id);
  }
}

let sendChain = Promise.resolve();
function send(ops) {
  if (!ops.length) return;
  sendChain = sendChain.then(() => fetch(`/api/ops?board=${BOARD}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: CLIENT_ID, ops }),
  }).then((r) => r.json()).then((r) => {
    if (r.version) {
      S.version = r.version;
      if (S.org?.updatedAt) {
        S.org.updatedAt[BOARD] = Date.now();
        if (sectionOpen('boards') && boardSort === 'recent') renderSidebarBoards();
      }
    }
    if (r.error) toast(r.error);
  })
    .catch(() => toast('Could not save. Is the server running?')));
}

function commit(redo, undo) {
  if (!redo.length) return;
  applyOps(redo);
  send(redo);
  S.undo.push({ redo, undo });
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  scheduleRender();
}
function undoRedo(isRedo) {
  const entry = (isRedo ? S.redo : S.undo).pop();
  if (!entry) return;
  S.lastDrawPoint = null;
  const ops = isRedo ? entry.redo : entry.undo;
  // Skip ops that no longer apply (e.g. an agent deleted the element meanwhile).
  const valid = ops.filter((o) => (o.op === 'add' ? !S.elements.has(o.element.id) : S.elements.has(o.id)));
  applyOps(valid); send(valid);
  (isRedo ? S.undo : S.redo).push(entry);
  scheduleRender();
}

function snapshot(ids) { return new Map(ids.map((id) => [id, clone(S.elements.get(id))]).filter(([, v]) => v)); }
// Turns "element was snap, is now current" into update ops + inverse ops.
function commitDiffs(snaps) {
  const redo = [], undo = [];
  for (const [id, before] of snaps) {
    const now = S.elements.get(id); if (!now) continue;
    const patch = {}, inv = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(now)])) {
      if (k === 'h' && now.type === 'text') continue;
      if (JSON.stringify(before[k]) !== JSON.stringify(now[k])) { patch[k] = now[k] ?? null; inv[k] = before[k] ?? null; }
    }
    if (Object.keys(patch).length) { redo.push({ op: 'update', id, patch }); undo.unshift({ op: 'update', id, patch: inv }); }
  }
  if (!redo.length) return;
  send(redo);
  S.undo.push({ redo, undo }); S.redo = [];
  scheduleRender();
}
function addElements(els, select = true) {
  const redo = els.map((el) => ({ op: 'add', element: el }));
  const undo = els.map((el) => ({ op: 'delete', id: el.id })).reverse();
  commit(redo, undo);
  if (select) { S.selection = new Set(els.map((e) => e.id)); scheduleRender(); sendPresence(); }
}
function deleteElements(ids) {
  const set = new Set(ids);
  for (const el of S.elements.values()) if (el.type === 'arrow' && (set.has(el.from?.id) || set.has(el.to?.id))) set.add(el.id);
  const els = [...set].map((id) => S.elements.get(id)).filter(Boolean);
  commit(els.map((el) => ({ op: 'delete', id: el.id })), els.map((el) => ({ op: 'add', element: clone(el) })));
  S.selection.clear(); sendPresence();
}
function updateElements(ids, fn) {
  const snaps = snapshot(ids);
  for (const id of ids) { const el = S.elements.get(id); if (el) fn(el); }
  scheduleRender();
  commitDiffs(snaps);
}
function newEl(type, props) {
  return { id: uid(), type, author: 'you', createdAt: Date.now(), updatedAt: Date.now(), z: type === 'frame' ? minZ() - 1 : maxZ() + 1, ...props };
}

let presenceTimer;
function sendPresence() {
  clearTimeout(presenceTimer);
  presenceTimer = setTimeout(() => {
    const a = toWorld(0, 0), b = toWorld(innerWidth, innerHeight);
    fetch(`/api/presence?board=${BOARD}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selection: [...S.selection], viewport: { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(b.x - a.x), h: Math.round(b.y - a.y), zoom: +S.cam.z.toFixed(2) } }),
    }).catch(() => {});
  }, 200);
}

async function loadState() {
  const r = await fetch(`/api/state?board=${BOARD}`).then((x) => x.json());
  S.elements = new Map(r.elements.map((e) => [e.id, e]));
  S.tour = r.tour || null;
  S.version = r.version;
  S.agents = r.agents || [];
  if (r.artifactPort) S.artifactPort = r.artifactPort;
  S.tasks = new Map((r.tasks || []).map((t) => [t.id, t]));
  S.sandbox = null; S.sbReturnCam = null;
  if (r.launchers) S.launchers = r.launchers;
  if (r.titleModels) S.titleModels = r.titleModels;
  if (r.agentAccess) S.agentAccess = r.agentAccess;
  if (r.agentModels) S.agentModels = r.agentModels;
  if (r.availableModels) S.availableModels = r.availableModels;
  if (r.defaultAccess) S.defaultAccess = r.defaultAccess;
  renderAgents();
  renderTasks();
  renderBoards(r.boards, r.org);
  renderAll();
}

function connect() {
  const es = new EventSource(`/api/events?board=${BOARD}`);
  es.onopen = () => { $('#conn').classList.add('ok'); $('#sbConn').classList.add('ok'); };
  es.onerror = () => { $('#conn').classList.remove('ok'); $('#sbConn').classList.remove('ok'); };
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'hello') { if (ev.version !== S.version) loadState(); }
    else if (ev.type === 'ops') {
      S.version = Math.max(S.version, ev.version);
      if (ev.clientId === CLIENT_ID) return;
      applyOps(ev.ops);
      renderAll();
      if (ev.author !== 'you') {
        for (const o of ev.ops) if (o.op !== 'delete') S.touched.set(o.id, { agent: ev.author, until: Date.now() + 8000 });
        refreshWorking();
        flash(ev.ops.filter((o) => o.op !== 'delete').map((o) => o.id), ev.author);
        logFeed(ev.author, ev.ops);
      }
    } else if (ev.type === 'focus') {
      const els = ev.ids.map((id) => S.elements.get(id)).filter(Boolean);
      if (els.length) { fitTo(boundsOf(els), 1.25); setTimeout(() => flash(ev.ids, ev.author), 400); toast(`${ev.author} wants you to look at this`); }
    } else if (ev.type === 'tour') {
      if (typeof onTourEvent === 'function') onTourEvent(ev.tour || null, !!ev.start, ev.author);
    } else if (ev.type === 'agents') { S.agents = ev.agents; renderAgents(); }
    else if (ev.type === 'settings') {
      if (ev.agentAccess) S.agentAccess = ev.agentAccess;
      if (ev.agentModels) S.agentModels = ev.agentModels;
      if (ev.availableModels) S.availableModels = ev.availableModels;
      if ($('#settingsDialog')?.open) renderSettingsDialog();
      if (tagOpen) syncTagModelUi();
      if (S.commentPop) renderCommentPopover();
    }
    else if (ev.type === 'boards') { renderBoards(ev.boards, ev.org); }
    else if (ev.type === 'board-renamed' && ev.from === BOARD && ev.to) { location.search = `?board=${encodeURIComponent(ev.to)}`; }
    else if (ev.type === 'board-deleted' && ev.board === BOARD) { location.search = `?board=${encodeURIComponent(ev.next || 'main')}`; }
    else if (ev.type === 'task') onTask(ev.task, ev.created);
    else if (ev.type === 'task-deleted') { onTaskDeleted(ev.id); }
  };
}

// ---------------------------------------------------------------------------- chrome
let agentsPopOpen = false;
let lastAgentsHtml = '';

function agentSnapshot() {
  const now = Date.now();
  const byName = new Map();
  for (const a of S.agents) {
    if (isGenericAgent(a?.name)) continue;
    byName.set(a.name, { name: a.name, seen: a.seen || 0, directSeen: a.directSeen || 0, sessions: [], waiting: 0, recent: false, working: 0 });
  }
  const activeTasks = [];
  for (const t of S.tasks.values()) {
    const activeHere = activeParticipants(t).filter((a) => !isGenericAgent(a));
    if (!activeHere.length) continue;
    activeTasks.push(t);
    for (const ag of activeHere) {
      let entry = byName.get(ag);
      if (!entry) {
        entry = { name: ag, seen: t.updatedAt || t.createdAt || 0, directSeen: 0, sessions: [], waiting: 0, recent: false, working: 0 };
        byName.set(ag, entry);
      }
      entry.sessions.push(t);
      if (participantStatus(t, ag) === 'waiting') entry.waiting++;
    }
  }
  const list = [...byName.values()].map((a) => {
    a.recent = a.directSeen > 0 && now - a.directSeen < 15000;
    a.working = a.sessions.length > 0 ? a.sessions.length : (a.recent ? 1 : 0);
    return a;
  }).sort((p, q) =>
    (q.waiting - p.waiting)
    || ((q.working > 0) - (p.working > 0))
    || (q.working - p.working)
    || (q.seen - p.seen));
  const totalWorking = list.reduce((sum, a) => sum + a.working, 0);
  const totalWaiting = list.reduce((sum, a) => sum + a.waiting, 0);
  const rank = { waiting: 0, running: 1, queued: 2 };
  activeTasks.sort((p, q) => (rank[p.status] ?? 9) - (rank[q.status] ?? 9) || q.updatedAt - p.updatedAt);
  return { list, activeTasks, totalWorking, totalWaiting };
}

function closeAgentsPop() {
  if (!agentsPopOpen) return;
  agentsPopOpen = false;
  $('#agentsPop').hidden = true;
  const trigger = $('#agents .agents-trigger');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

function renderAgentsPop(snap = agentSnapshot()) {
  const pop = $('#agentsPop');
  if (!agentsPopOpen) { pop.hidden = true; return; }
  const { list, activeTasks, totalWorking, totalWaiting } = snap;
  const liveOnly = list.filter((a) => a.recent && a.sessions.length === 0);
  const idleAgents = list.filter((a) => a.working === 0);
  const launchers = S.launchers.filter((n) => !isGenericAgent(n));

  const activeRows = [
    ...activeTasks.map((t) => `
      <button type="button" class="ap-row" data-task="${esc(t.id)}">
        ${taskAvatar(t)}
        <span class="ap-info">
          <span class="ap-top"><b>${esc(sessionName(t))}</b><span class="status s-${esc(t.status)}">${esc(STATUS[t.status] || t.status)}</span></span>
          <span class="ap-sub">${esc(hasGeneratedTitle(t) ? sessionSubMeta(t) : t.title)}</span>
        </span>
      </button>`),
    ...liveOnly.map((a) => `
      <button type="button" class="ap-row" data-tag="${esc(a.name)}">
        ${avatar(a.name)}
        <span class="ap-info">
          <span class="ap-top"><b>${esc(a.name)}</b><span class="status s-running">active on canvas</span></span>
        </span>
      </button>`),
  ].join('');

  const idleHtml = idleAgents.length ? `
    <div class="ap-sec">Recently active</div>
    <div class="ap-list">${idleAgents.map((a) => `
      <button type="button" class="ap-row ap-idle" data-tag="${esc(a.name)}">
        ${avatar(a.name)}
        <span class="ap-info"><span class="ap-top"><b>${esc(a.name)}</b><span class="ap-meta">${a.seen ? new Date(a.seen).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'idle'}</span></span></span>
        <span class="ap-tag-hint">Tag</span>
      </button>`).join('')}
    </div>` : '';

  const tagHtml = launchers.length ? `
    <div class="ap-foot">
      <span class="ap-foot-lbl">Tag</span>
      <div class="ap-launchers">${launchers.map((name) =>
        `<button type="button" class="ap-launch" data-tag="${esc(name)}" title="Tag @${esc(name)}" aria-label="Tag ${esc(name)}">${avatar(name)}</button>`).join('')}</div>
    </div>` : '';

  pop.innerHTML = `
    <div class="ap-head">
      <span class="ap-title">Agents</span>
      <span class="ap-pill${totalWorking ? ' live' : ''}${totalWaiting ? ' waiting' : ''}">${totalWorking} working</span>
      <button type="button" class="ap-link" data-ap="settings">Settings</button>
      <button type="button" class="ap-link" data-ap="sessions">All sessions</button>
    </div>
    <div class="ap-body">
      ${activeRows ? `<div class="ap-list">${activeRows}</div>` : '<div class="ap-empty">No agents actively working.</div>'}
      ${idleHtml}
    </div>
    ${tagHtml}`;
  pop.hidden = false;
}

function renderAgents() {
  const box = $('#agents');
  const snap = agentSnapshot();
  const { list, totalWorking, totalWaiting } = snap;

  const statusText = totalWorking
    ? `<b>${totalWorking}</b> working${totalWaiting ? ` <span class="agents-wait">· ${totalWaiting} needs you</span>` : ''}`
    : '<b>0</b> working';

  const logosHtml = list.length ? `
    <span class="agents-sep" aria-hidden="true"></span>
    <span class="agents-logos">${list.map((a) => {
      const tip = a.working
        ? `${a.name} · ${a.working} working${a.waiting ? ` (${a.waiting} needs you)` : ''}`
        : `${a.name} · idle · last active ${new Date(a.seen).toLocaleTimeString()}`;
      return `<span class="agent${a.working ? ' busy' : ' idle'}${a.waiting ? ' waiting' : ''}" data-agent="${esc(a.name)}" title="${esc(tip)}" aria-label="${esc(tip)}">${avatar(a.name)}${a.working ? `<span class="agent-n">${a.working}</span>` : ''}</span>`;
    }).join('')}</span>` : '';

  const html = `<button type="button" class="agents-trigger${totalWorking ? ' live' : ''}${totalWaiting ? ' waiting' : ''}" aria-expanded="${agentsPopOpen}" aria-controls="agentsPop" title="Quick view of active agents">
    <span class="agents-dot" aria-hidden="true"></span>
    <span class="agents-label">${statusText}</span>
    ${logosHtml}
  </button>`;

  box.dataset.working = String(totalWorking);
  if (html !== lastAgentsHtml) {
    lastAgentsHtml = html;
    box.innerHTML = html;
  }
  renderAgentsPop(snap);
}

$('#agents').addEventListener('click', (e) => {
  e.stopPropagation();
  agentsPopOpen = !agentsPopOpen;
  lastAgentsHtml = '';
  renderAgents();
});

$('#agentsPop').addEventListener('click', (e) => {
  const taskBtn = e.target.closest('[data-task]');
  if (taskBtn) { closeAgentsPop(); openThread(taskBtn.dataset.task); return; }
  const tagBtn = e.target.closest('[data-tag]');
  if (tagBtn) { closeAgentsPop(); openTag([...S.selection], tagBtn.dataset.tag); return; }
  if (e.target.closest('[data-ap="sessions"]')) { closeAgentsPop(); showTaskPanel(); }
  if (e.target.closest('[data-ap="settings"]')) { closeAgentsPop(); openSettings(); }
});

document.addEventListener('pointerdown', (e) => {
  if (agentsPopOpen && !e.target.closest('#agents, #agentsPop')) closeAgentsPop();
});

setInterval(renderAgents, 5000);

const BOARD_SORT_KEY = 'jdraw:board-sort';
const BOARD_COLLAPSED_KEY = 'jdraw:board-collapsed';
let boardSort = localStorage.getItem(BOARD_SORT_KEY) === 'recent' ? 'recent' : 'alpha';
let boardSearch = '';
let collapsedFolders = new Set();
let revealedCurrentBoard = false;
try {
  const saved = JSON.parse(localStorage.getItem(BOARD_COLLAPSED_KEY) || '[]');
  if (Array.isArray(saved)) collapsedFolders = new Set(saved.map(String));
} catch {}
function saveCollapsedFolders() {
  localStorage.setItem(BOARD_COLLAPSED_KEY, JSON.stringify([...collapsedFolders]));
}

const orgFolders = () => S.org?.folders || [];
const folderById = (id) => orgFolders().find((f) => f.id === id) || null;
const boardFolderOf = (name) => {
  const fid = S.org?.boardFolders?.[name];
  return fid && folderById(fid) ? fid : null;
};
const isBoardPinned = (name) => (S.org?.pinned || []).includes(name);
function folderPathNames(id) {
  const names = [];
  const seen = new Set();
  let cur = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = folderById(cur);
    if (!f) break;
    names.unshift(f.name);
    cur = f.parentId || null;
  }
  return names;
}
function folderDescendantIds(id) {
  const set = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of orgFolders()) {
      if (f.parentId && set.has(f.parentId) && !set.has(f.id)) { set.add(f.id); changed = true; }
    }
  }
  return set;
}
function folderTreeFlat(parentId = null, depth = 0, out = []) {
  const kids = orgFolders()
    .filter((f) => (f.parentId || null) === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  for (const f of kids) {
    out.push({ folder: f, depth });
    folderTreeFlat(f.id, depth + 1, out);
  }
  return out;
}
function sortBoardList(names) {
  const updated = S.org?.updatedAt || {};
  return [...names].sort((a, b) => {
    if (boardSort === 'recent') {
      const dt = (updated[b] || 0) - (updated[a] || 0);
      if (dt) return dt;
    }
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
  });
}
function expandFolderAncestors(folderId) {
  let changed = false;
  let cur = folderId;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (collapsedFolders.delete(cur)) changed = true;
    cur = folderById(cur)?.parentId || null;
  }
  if (changed) saveCollapsedFolders();
}
function formatShortAge(ms) {
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 14) return `${days}d`;
  const wks = Math.floor(days / 7);
  if (wks < 8) return `${wks}w`;
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function renderBoards(boards = [], org = null) {
  const sel = $('#boardPicker');
  const names = [...new Set([...boards, BOARD])].sort();
  S.boards = names;
  if (org) {
    S.org = {
      folders: Array.isArray(org.folders) ? org.folders : [],
      boardFolders: org.boardFolders && typeof org.boardFolders === 'object' ? org.boardFolders : {},
      pinned: Array.isArray(org.pinned) ? org.pinned : [],
      updatedAt: org.updatedAt && typeof org.updatedAt === 'object' ? org.updatedAt : {},
    };
    if (!revealedCurrentBoard) {
      revealedCurrentBoard = true;
      const curFid = boardFolderOf(BOARD);
      if (curFid) expandFolderAncestors(curFid);
    }
  }
  const byFolder = new Map();
  const rootBoards = [];
  for (const b of sortBoardList(names)) {
    const fid = boardFolderOf(b);
    if (fid) {
      if (!byFolder.has(fid)) byFolder.set(fid, []);
      byFolder.get(fid).push(b);
    } else rootBoards.push(b);
  }
  const hasGrouped = byFolder.size > 0;
  const opt = (b) => `<option value="${esc(b)}"${b === BOARD ? ' selected' : ''}>${esc(b)}</option>`;
  let html = '';
  if (!hasGrouped) {
    html = names.map(opt).join('');
  } else {
    if (rootBoards.length) html += `<optgroup label="Boards">${rootBoards.map(opt).join('')}</optgroup>`;
    for (const { folder } of folderTreeFlat()) {
      const list = byFolder.get(folder.id);
      if (!list?.length) continue;
      html += `<optgroup label="${esc(folderPathNames(folder.id).join(' / '))}">${list.map(opt).join('')}</optgroup>`;
    }
  }
  html += '<option value="__new">+ New board…</option><option value="__import">Import board…</option><option value="__export">Export current board</option>';
  sel.innerHTML = html;
  renderSidebarBoards();
}
$('#boardPicker').onchange = (e) => {
  const v = e.target.value;
  if (v === '__new') { renderBoards(S.boards); setSidebar(true, 'boards'); return newBoardField(); }
  if (v === '__import' || v === '__export') {
    renderBoards(S.boards);
    return v === '__import' ? $('#boardImportDialog').showModal() : exportBoardFlow(BOARD);
  }
  openBoard(v);
};
const openBoard = (name) => { if (name !== BOARD) location.search = `?board=${encodeURIComponent(name)}`; };

// ---------------------------------------------------------------------------- sidebar
// Icon rail docked on the left (always visible) plus one expanding panel beside it
// showing a section: Boards, Layers (outline + filters) or Sessions (agent sessions,
// activity and threads). Clicking the active icon or ⌘\ collapses the panel; ⌘\
// again reopens the last section. Opening/closing pans the camera by the panel's
// width so what you were looking at doesn't slide under it.
const SB_KEY = 'jdraw:sidebar';          // '0' = collapsed, else the open section
const SB_LAST = 'jdraw:sidebar-last';    // section ⌘\ reopens
const SECTIONS = ['boards', 'layers', 'sessions'];
const SECTION_NAME = { boards: 'Boards', layers: 'Layers', sessions: 'Sessions' };
const sidebarWide = () => innerWidth > 760;
const sbOpen = () => document.body.classList.contains('sb-open');
const sbSection = () => document.body.dataset.section || 'layers';
const sectionOpen = (s) => sbOpen() && sbSection() === s;
function sidebarInset() {
  const rail = $('#rail').offsetWidth;
  if (!sbOpen() || !sidebarWide()) return rail;
  return rail + $('#sidebar').offsetWidth;
}
function applySection(section, open) {
  document.body.dataset.section = section;
  document.body.classList.toggle('sb-open', open);
  $('#sbTitle').textContent = SECTION_NAME[section];
  for (const b of document.querySelectorAll('.rail-btn[data-section]')) {
    const on = open && b.dataset.section === section;
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
  }
  for (const p of document.querySelectorAll('.sb-pane')) p.hidden = p.dataset.pane !== section;
}
/** Opens the panel on `section` (or the last one), or collapses it to the rail. */
function setSidebar(open, section = sbSection(), animate = true) {
  const before = sidebarInset();
  applySection(section, open);
  localStorage.setItem(SB_KEY, open ? section : '0');
  localStorage.setItem(SB_LAST, section);
  const dx = sidebarInset() - before;
  if (dx) animateCam({ ...S.cam, x: S.cam.x + dx }, animate);
  if (!open) return;
  if (section === 'layers') queueOutline();
  if (section === 'boards') renderSidebarBoards();
  if (section === 'sessions') { renderFeed(); renderTasks(); }
}
const toggleSidebar = () => setSidebar(!sbOpen(), localStorage.getItem(SB_LAST) || sbSection());
for (const b of document.querySelectorAll('.rail-btn[data-section]')) {
  b.onclick = () => { const s = b.dataset.section; setSidebar(!sectionOpen(s), s); };
}
$('#sidebarClose').onclick = () => setSidebar(false);
{
  const saved = localStorage.getItem(SB_KEY);
  const last = SECTIONS.includes(localStorage.getItem(SB_LAST)) ? localStorage.getItem(SB_LAST) : 'layers';
  if (saved === null) applySection(last, sidebarWide());
  else if (saved === '0') applySection(last, false);
  else applySection(SECTIONS.includes(saved) ? saved : last, true); // '1' from the old sidebar = open
}

const BOARD_ICON_SVG = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5"/></svg>';
const CHEV_SVG = '<svg class="sb-chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
const FOLDER_CLOSED_SVG = '<svg class="sb-ficon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/></svg>';
const FOLDER_OPEN_SVG = '<svg class="sb-ficon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v1H5.5a1.5 1.5 0 00-1.45 1.12L3 15V7z"/><path d="M4.05 11.12A1.5 1.5 0 015.5 10h15a1 1 0 01.97 1.24l-1.5 6A2 2 0 0118.03 19H5a2 2 0 01-1.95-2.44l1-5.44z"/></svg>';
const PIN_SVG = '<svg viewBox="0 0 24 24"><path d="M12 17v5M9 4h6l-1 5 3 3v1H7v-1l3-3-1-5z"/></svg>';
const PLUS_SM_SVG = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>';
const SORT_ALPHA_SVG = '<svg viewBox="0 0 24 24"><path d="M4 7h11M4 12h8M4 17h5M17 7v10m0 0l-3-3m3 3l3-3"/></svg>';
const SORT_RECENT_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>';

function renderBoardRowHtml(name, { depth = 0, showPath = false } = {}) {
  const pinned = isBoardPinned(name);
  const fid = boardFolderOf(name);
  const pathStr = showPath && fid ? folderPathNames(fid).join(' / ') : '';
  const age = boardSort === 'recent' ? formatShortAge(S.org?.updatedAt?.[name]) : '';
  return `<li data-board="${esc(name)}" class="sb-board${name === BOARD ? ' on' : ''}${pinned ? ' pinned' : ''}" style="--depth:${depth}" draggable="true" title="${esc(name)}${pathStr ? ` (${esc(pathStr)})` : ''}">
    ${BOARD_ICON_SVG}
    <span class="sb-btext"><span class="lbl">${esc(name)}</span>${pathStr ? `<span class="sb-bpath">${esc(pathStr)}</span>` : ''}</span>
    ${age ? `<span class="meta">${esc(age)}</span>` : ''}
    <span class="sb-row-acts">
      <button type="button" class="sb-act-btn sb-pin-btn${pinned ? ' pinned' : ''}" data-pin-board="${esc(name)}" title="${pinned ? 'Unpin board' : 'Pin board'}" aria-label="${pinned ? 'Unpin board' : 'Pin board'}">${PIN_SVG}</button>
    </span>
  </li>`;
}

function syncBoardSortBtn() {
  const btn = $('#sbBoardSort');
  if (!btn) return;
  const recent = boardSort === 'recent';
  btn.dataset.sort = boardSort;
  btn.classList.toggle('on', recent);
  btn.innerHTML = recent ? SORT_RECENT_SVG : SORT_ALPHA_SVG;
  btn.title = recent ? 'Sorted by recently edited (click for A–Z)' : 'Sorted A–Z (click for recently edited)';
  btn.setAttribute('aria-label', recent ? 'Sorted by recently edited' : 'Sorted A to Z');
}

function setBoardSort(mode) {
  boardSort = mode === 'recent' ? 'recent' : 'alpha';
  localStorage.setItem(BOARD_SORT_KEY, boardSort);
  renderBoards(S.boards);
}

let pendingBoardsRender = false;
function renderSidebarBoards() {
  syncBoardSortBtn();
  const list = $('#sbBoards');
  const pinnedWrap = $('#sbPinnedWrap');
  const pinnedList = $('#sbPinned');
  if (!list) return;
  if (list.querySelector('li.newboard, li.newfolder')) {
    pendingBoardsRender = true;
    return;
  }
  pendingBoardsRender = false;

  const allBoards = S.boards || [];
  const boardSet = new Set(allBoards);
  const query = boardSearch.trim().toLowerCase();

  // Pinned section (hidden while searching so results aren't duplicated)
  const pinnedBoards = (S.org?.pinned || []).filter((b) => boardSet.has(b));
  if (!query && pinnedBoards.length) {
    pinnedWrap.hidden = false;
    pinnedList.innerHTML = pinnedBoards.map((b) => renderBoardRowHtml(b, { depth: 0, showPath: true })).join('');
  } else {
    pinnedWrap.hidden = true;
    pinnedList.innerHTML = '';
  }

  // Search mode: flat filtered list with folder paths
  if (query) {
    const matches = sortBoardList(allBoards.filter((b) => {
      if (b.toLowerCase().includes(query)) return true;
      const fid = boardFolderOf(b);
      return fid ? folderPathNames(fid).join(' / ').toLowerCase().includes(query) : false;
    }));
    if (!matches.length) {
      list.innerHTML = `<li class="sb-empty"><span>No boards matching “${esc(boardSearch.trim())}”</span><button type="button" class="sb-link" data-clear-bfilter>Clear</button></li>`;
      return;
    }
    list.innerHTML = matches.map((b) => renderBoardRowHtml(b, { depth: 0, showPath: true })).join('');
    return;
  }

  // Tree mode: nested folders + boards
  const folders = orgFolders();
  const foldersByParent = new Map();
  for (const f of folders) {
    const p = f.parentId || null;
    if (!foldersByParent.has(p)) foldersByParent.set(p, []);
    foldersByParent.get(p).push(f);
  }
  for (const arr of foldersByParent.values()) arr.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const boardsByFolder = new Map();
  for (const b of allBoards) {
    const fid = boardFolderOf(b);
    if (!boardsByFolder.has(fid)) boardsByFolder.set(fid, []);
    boardsByFolder.get(fid).push(b);
  }
  for (const [k, arr] of boardsByFolder) boardsByFolder.set(k, sortBoardList(arr));

  const countMemo = new Map();
  const countIn = (fid) => {
    if (countMemo.has(fid)) return countMemo.get(fid);
    let n = (boardsByFolder.get(fid) || []).length;
    for (const sub of foldersByParent.get(fid) || []) n += countIn(sub.id);
    countMemo.set(fid, n);
    return n;
  };

  const rows = [];
  const walk = (parentId, depth) => {
    for (const f of foldersByParent.get(parentId) || []) {
      const open = !collapsedFolders.has(f.id);
      const n = countIn(f.id);
      rows.push(`<li data-folder="${esc(f.id)}" class="sb-folder${open ? ' open' : ''}" style="--depth:${depth}" draggable="true" title="${esc(f.name)}">
        ${CHEV_SVG}${open ? FOLDER_OPEN_SVG : FOLDER_CLOSED_SVG}
        <span class="lbl">${esc(f.name)}</span>
        ${n ? `<span class="meta">${n}</span>` : ''}
        <span class="sb-row-acts">
          <button type="button" class="sb-act-btn" data-folder-new-board="${esc(f.id)}" title="New board in ${esc(f.name)}" aria-label="New board in ${esc(f.name)}">${PLUS_SM_SVG}</button>
        </span>
      </li>`);
      if (open) {
        const subFolders = foldersByParent.get(f.id) || [];
        const subBoards = boardsByFolder.get(f.id) || [];
        if (!subFolders.length && !subBoards.length) {
          rows.push(`<li class="sb-empty-folder" data-empty-folder="${esc(f.id)}" style="--depth:${depth + 1}">Empty folder</li>`);
        } else {
          walk(f.id, depth + 1);
        }
      }
    }
    for (const b of boardsByFolder.get(parentId) || []) {
      rows.push(renderBoardRowHtml(b, { depth }));
    }
  };
  walk(null, 0);
  list.innerHTML = rows.join('');
}

async function orgPost(path, body) {
  const r = await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) { toast(r.error); return null; }
  if (r.boards) renderBoards(r.boards, r.org);
  return r;
}

async function togglePinBoard(name) {
  const next = !isBoardPinned(name);
  await orgPost('/api/boards/pin', { board: name, pinned: next });
}

async function moveBoardToFolder(name, folderId) {
  if (boardFolderOf(name) === (folderId || null)) return;
  const r = await orgPost('/api/boards/move', { board: name, folderId: folderId || null });
  if (!r) return;
  if (folderId) { expandFolderAncestors(folderId); renderSidebarBoards(); }
  const f = folderId ? folderById(folderId) : null;
  toast(f ? `Moved "${name}" to "${f.name}"` : `Moved "${name}" to top level`);
}

async function moveFolderTo(id, parentId) {
  const f = folderById(id);
  if (!f || (f.parentId || null) === (parentId || null)) return;
  const r = await orgPost('/api/boards/folders/move', { id, parentId: parentId || null });
  if (!r) return;
  if (parentId) { expandFolderAncestors(parentId); renderSidebarBoards(); }
  const dest = parentId ? folderById(parentId) : null;
  toast(dest ? `Moved "${f.name}" into "${dest.name}"` : `Moved "${f.name}" to top level`);
}

function handleBoardsListClick(e) {
  const clearBtn = e.target.closest('[data-clear-bfilter]');
  if (clearBtn) {
    boardSearch = '';
    const f = $('#sbBoardFilter'); if (f) f.value = '';
    renderSidebarBoards();
    return;
  }
  const pinBtn = e.target.closest('[data-pin-board]');
  if (pinBtn) {
    e.stopPropagation();
    togglePinBoard(pinBtn.dataset.pinBoard);
    return;
  }
  const newInBtn = e.target.closest('[data-folder-new-board]');
  if (newInBtn) {
    e.stopPropagation();
    newBoardField(newInBtn.dataset.folderNewBoard);
    return;
  }
  const folderLi = e.target.closest('li[data-folder]');
  if (folderLi) {
    const id = folderLi.dataset.folder;
    if (collapsedFolders.has(id)) collapsedFolders.delete(id);
    else collapsedFolders.add(id);
    saveCollapsedFolders();
    renderSidebarBoards();
    return;
  }
  const li = e.target.closest('li[data-board]');
  if (li) openBoard(li.dataset.board);
}
$('#sbBoards').onclick = handleBoardsListClick;
$('#sbPinned').onclick = handleBoardsListClick;

$('#sbBoardFilter').oninput = (e) => {
  boardSearch = e.target.value;
  renderSidebarBoards();
};
$('#sbBoardFilter').onkeydown = (e) => {
  if (e.key === 'Escape' && boardSearch) {
    e.preventDefault();
    boardSearch = '';
    e.target.value = '';
    renderSidebarBoards();
  }
};
$('#sbBoardSort').onclick = () => setBoardSort(boardSort === 'alpha' ? 'recent' : 'alpha');

function newBoardField(folderId = null) {
  if (folderId) {
    expandFolderAncestors(folderId);
    if (boardSearch) { boardSearch = ''; $('#sbBoardFilter').value = ''; }
    renderSidebarBoards();
  }
  const list = $('#sbBoards');
  const existing = list.querySelector('.newboard');
  if (existing) return existing.querySelector('input').focus();
  const li = document.createElement('li');
  li.className = 'newboard';
  const depth = folderId ? folderPathNames(folderId).length : 0;
  li.style.setProperty('--depth', String(depth));
  li.innerHTML = `${BOARD_ICON_SVG}<input class="sb-filter" placeholder="board-name" maxlength="64" spellcheck="false" autocomplete="off" style="flex:1;margin:0">`;
  const anchor = folderId ? list.querySelector(`li[data-folder="${CSS.escape(folderId)}"]`) : null;
  if (anchor) anchor.after(li);
  else list.append(li);
  const input = li.querySelector('input');
  let keepOpen = false;
  const done = () => {
    if (keepOpen || !li.isConnected) return;
    li.remove();
    if (pendingBoardsRender) renderSidebarBoards();
  };
  input.onkeydown = async (e) => {
    if (e.key === 'Escape') { keepOpen = false; return done(); }
    if (e.key !== 'Enter') return;
    const v = input.value.trim().replace(/\s+/g, '-');
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(v)) { input.setCustomValidity('x'); input.style.borderColor = '#c33'; toast('Board names use letters, numbers, - and _'); return; }
    if (folderId) {
      keepOpen = true;
      const r = await orgPost('/api/boards/create', { name: v, folderId });
      keepOpen = false;
      if (!r) { input.style.borderColor = '#c33'; input.focus(); return; }
      done();
      openBoard(r.board);
      return;
    }
    openBoard(v);
  };
  input.onblur = () => setTimeout(done, 150);
  input.focus();
}

function newFolderField(parentId = null) {
  if (boardSearch) { boardSearch = ''; $('#sbBoardFilter').value = ''; }
  if (parentId) expandFolderAncestors(parentId);
  renderSidebarBoards();
  const list = $('#sbBoards');
  const existing = list.querySelector('.newfolder');
  if (existing) return existing.querySelector('input').focus();
  const li = document.createElement('li');
  li.className = 'newfolder';
  const depth = parentId ? folderPathNames(parentId).length : 0;
  li.style.setProperty('--depth', String(depth));
  li.innerHTML = `${FOLDER_CLOSED_SVG}<input class="sb-filter" placeholder="Folder name" maxlength="64" spellcheck="false" autocomplete="off" style="flex:1;margin:0">`;
  const anchor = parentId ? list.querySelector(`li[data-folder="${CSS.escape(parentId)}"]`) : null;
  if (anchor) anchor.after(li);
  else list.prepend(li);
  const input = li.querySelector('input');
  let keepOpen = false;
  const done = () => {
    if (keepOpen || !li.isConnected) return;
    li.remove();
    if (pendingBoardsRender) renderSidebarBoards();
  };
  input.onkeydown = async (e) => {
    if (e.key === 'Escape') { keepOpen = false; return done(); }
    if (e.key !== 'Enter') return;
    const v = input.value.replace(/[\r\n\0]/g, '').replace(/\s+/g, ' ').trim();
    if (!v || v.length > 64) { input.style.borderColor = '#c33'; toast('Folder name must be 1–64 characters'); return; }
    keepOpen = true;
    const r = await orgPost('/api/boards/folders', { name: v, parentId: parentId || null });
    keepOpen = false;
    if (!r) { input.style.borderColor = '#c33'; input.focus(); return; }
    done();
  };
  input.onblur = () => setTimeout(done, 150);
  input.focus();
}

$('#sbNewBoard').onclick = () => newBoardField(null);
$('#sbNewFolder').onclick = () => newFolderField(null);

// Drag-and-drop for boards and folders
let boardDrag = null;
function clearBoardDropMarks() {
  for (const el of document.querySelectorAll('[data-pane="boards"] .drop-over')) el.classList.remove('drop-over');
}
function canDropOrg(drag, targetFolderId) {
  if (!drag) return false;
  const dest = targetFolderId || null;
  if (drag.type === 'board') return boardFolderOf(drag.name) !== dest;
  if (drag.type === 'folder') {
    const f = folderById(drag.id);
    if (!f || (f.parentId || null) === dest) return false;
    if (dest && folderDescendantIds(drag.id).has(dest)) return false;
    return true;
  }
  return false;
}
function dropTargetFolderOf(el) {
  if (!el) return { valid: false, folderId: null, mark: null };
  const rootDrop = el.closest('#sbRootDrop');
  if (rootDrop) return { valid: true, folderId: null, mark: rootDrop };
  const folderLi = el.closest('li[data-folder]');
  if (folderLi) return { valid: true, folderId: folderLi.dataset.folder, mark: folderLi };
  const emptyLi = el.closest('li[data-empty-folder]');
  if (emptyLi) {
    const fid = emptyLi.dataset.emptyFolder;
    return { valid: true, folderId: fid, mark: $(`#sbBoards li[data-folder="${CSS.escape(fid)}"]`) || emptyLi };
  }
  const boardLi = el.closest('#sbBoards li[data-board]');
  if (boardLi) {
    const fid = boardFolderOf(boardLi.dataset.board);
    const mark = fid ? $(`#sbBoards li[data-folder="${CSS.escape(fid)}"]`) : $('#sbRootDrop');
    return { valid: true, folderId: fid, mark };
  }
  if (el.closest('#sbBoards')) return { valid: true, folderId: null, mark: $('#sbRootDrop') };
  return { valid: false, folderId: null, mark: null };
}
{
  const pane = $('[data-pane="boards"]');
  pane?.addEventListener('dragstart', (e) => {
    const folderLi = e.target.closest('li[data-folder]');
    const boardLi = e.target.closest('li[data-board]');
    if (folderLi) {
      boardDrag = { type: 'folder', id: folderLi.dataset.folder };
      folderLi.classList.add('dragging');
    } else if (boardLi) {
      boardDrag = { type: 'board', name: boardLi.dataset.board };
      boardLi.classList.add('dragging');
    } else return;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('application/x-jdraw-org', JSON.stringify(boardDrag)); } catch {}
    const isNested = boardDrag.type === 'board' ? !!boardFolderOf(boardDrag.name) : !!folderById(boardDrag.id)?.parentId;
    if (isNested) $('#sbRootDrop').hidden = false;
  });
  pane?.addEventListener('dragover', (e) => {
    if (!boardDrag) return;
    const target = dropTargetFolderOf(e.target);
    clearBoardDropMarks();
    if (!target.valid || !canDropOrg(boardDrag, target.folderId)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (target.mark && !target.mark.hidden) target.mark.classList.add('drop-over');
  });
  pane?.addEventListener('dragleave', (e) => {
    if (!pane.contains(e.relatedTarget)) clearBoardDropMarks();
  });
  pane?.addEventListener('drop', async (e) => {
    let drag = boardDrag;
    if (!drag) {
      try { drag = JSON.parse(e.dataTransfer.getData('application/x-jdraw-org') || 'null'); } catch {}
    }
    const target = dropTargetFolderOf(e.target);
    clearBoardDropMarks();
    $('#sbRootDrop').hidden = true;
    boardDrag = null;
    if (!drag || !target.valid || !canDropOrg(drag, target.folderId)) return;
    e.preventDefault();
    if (drag.type === 'board') await moveBoardToFolder(drag.name, target.folderId);
    else if (drag.type === 'folder') await moveFolderTo(drag.id, target.folderId);
  });
  pane?.addEventListener('dragend', () => {
    boardDrag = null;
    clearBoardDropMarks();
    $('#sbRootDrop').hidden = true;
    for (const el of pane.querySelectorAll('.dragging')) el.classList.remove('dragging');
  });
}

const TYPE_ICON = {
  note: '<path d="M4 4h16v10l-6 6H4z M14 20v-6h6"/>',
  text: '<path d="M5 5h14M12 5v14"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="2"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8" ry="7"/>',
  frame: '<path d="M7 3v18M17 3v18M3 7h18M3 17h18"/>',
  arrow: '<path d="M5 19L19 5M10 5h9v9"/>',
  draw: '<path d="M4 20c4-1 6-6 9-9l3-3 2 2-3 3c-3 3-8 5-11 7z"/>',
  html: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12"/>',
  embed: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 2.5 14.5 0 17M12 3.5c-2.5 2.5-2.5 14.5 0 17"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M20 16l-5-5-8 8"/>',
  video: '<rect x="3.5" y="6" width="13" height="12" rx="2"/><path d="M16.5 10.5l4-2.5v8l-4-2.5"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
};
const TYPE_NAME = { note: 'Note', text: 'Text', rect: 'Rectangle', ellipse: 'Ellipse', frame: 'Frame', arrow: 'Arrow', draw: 'Drawing', html: 'Artifact', embed: 'Web page', image: 'Image', video: 'Video', audio: 'Audio' };

// Outline filters: type groups and authors (chips, OR within a group, none on = all),
// plus "Selected" and "Agent edits" toggles. Groups combine with each other and with
// the text filter (AND). Chip state is remembered per board.
const TYPE_GROUPS = [
  ['notes', 'Notes', ['note']],
  ['text', 'Text', ['text']],
  ['shapes', 'Shapes', ['rect', 'ellipse']],
  ['frames', 'Frames', ['frame']],
  ['artifacts', 'Artifacts', ['html', 'embed']],
  ['media', 'Media', ['image', 'video', 'audio']],
  ['lines', 'Lines', ['arrow', 'draw']],
];
const GROUP_OF = Object.fromEntries(TYPE_GROUPS.flatMap(([k, , types]) => types.map((t) => [t, k])));
const GROUP_ICON = { notes: 'note', text: 'text', shapes: 'rect', frames: 'frame', artifacts: 'html', media: 'image', lines: 'arrow' };
const RECENT_MS = 30 * 60000;
const SBF_KEY = `jdraw:sbfilters:${BOARD}`;
const SBF = (() => {
  const d = { types: [], authors: [], sel: false, recent: false, open: false };
  try { const s = JSON.parse(localStorage.getItem(SBF_KEY)); if (s) return { ...d, ...s, types: [...(s.types || [])], authors: [...(s.authors || [])] }; } catch {}
  return d;
})();
const saveSBF = () => localStorage.setItem(SBF_KEY, JSON.stringify(SBF));
const activeFilterCount = () => SBF.types.length + SBF.authors.length + SBF.sel + SBF.recent;
// Last changed by an agent recently, or an agent is working on it right now.
const agentEdited = (e, working) => working.has(e.id) || ((e.editedBy || e.author) !== 'you' && Date.now() - (e.updatedAt || e.createdAt || 0) < RECENT_MS);

let outlineTimer, outlineSig = '';
function queueOutline() {
  if (outlineTimer) return;
  outlineTimer = setTimeout(() => { outlineTimer = null; renderOutline(); }, 120);
}
// Type counts cover everything (so "Lines" counts every arrow); the rest count what can be listed.
function renderFilterChips(all, els, working) {
  const typeN = {}, authorN = {};
  for (const e of all) { const g = GROUP_OF[e.type]; if (g) typeN[g] = (typeN[g] || 0) + 1; }
  for (const e of els) { const a = e.author || 'agent'; authorN[a] = (authorN[a] || 0) + 1; }
  const chip = (key, on, inner, n, title) =>
    `<button class="sb-chip${on ? ' on' : ''}" data-f="${esc(key)}" aria-pressed="${on}" title="${esc(title)}">${inner}<span class="n">${n}</span></button>`;
  // Only what is on the board, plus anything still switched on so it can be switched off.
  const types = TYPE_GROUPS.filter(([k]) => typeN[k] || SBF.types.includes(k)).map(([k, name]) =>
    chip(`type:${k}`, SBF.types.includes(k), `<svg viewBox="0 0 24 24">${TYPE_ICON[GROUP_ICON[k]]}</svg>${name}`, typeN[k] || 0, name));
  const names = [...new Set([...Object.keys(authorN), ...SBF.authors])]
    .sort((a, b) => (b === 'you') - (a === 'you') || (authorN[b] || 0) - (authorN[a] || 0) || a.localeCompare(b));
  const authors = names.map((a) => chip(`author:${a}`, SBF.authors.includes(a), `${avatar(a)}<span class="nm">${a === 'you' ? 'You' : esc(a)}</span>`, authorN[a] || 0, a === 'you' ? 'Made by you' : `Made by ${a}`));
  const nSel = els.filter((e) => S.selection.has(e.id)).length;
  const nRecent = els.filter((e) => agentEdited(e, working)).length;
  const quick = [
    chip('sel', SBF.sel, 'Selected', nSel, 'Only what is selected on the canvas'),
    chip('recent', SBF.recent, '<i class="pulse"></i>Agent edits', nRecent, 'Changed by an agent in the last 30 minutes, or being worked on now'),
  ];
  const row = (label, chips) => chips.length ? `<div class="sb-frow" role="group" aria-label="${label}"><span class="sb-flabel">${label}</span>${chips.join('')}</div>` : '';
  $('#sbFilters').innerHTML = row('Type', types) + row('By', authors) + row('Show', quick);
}
function renderLayersBadge() {
  const n = activeFilterCount();
  $('#railLayersN').hidden = !n; $('#railLayersN').textContent = n || '';
  $('#railLayersN').closest('.rail-btn').dataset.tip = n ? `Layers · ${n} filter${n > 1 ? 's' : ''} on` : 'Layers';
}
function clearOutlineFilters() {
  $('#sbFilter').value = '';
  Object.assign(SBF, { types: [], authors: [], sel: false, recent: false });
  saveSBF(); renderOutline();
}
function toggleOutlineFilter(key) {
  const [kind, val] = key.split(/:(.*)/s);
  const flip = (arr) => { const i = arr.indexOf(val); if (i < 0) arr.push(val); else arr.splice(i, 1); };
  if (kind === 'type') flip(SBF.types);
  else if (kind === 'author') flip(SBF.authors);
  else SBF[kind] = !SBF[kind];
  saveSBF(); renderOutline();
}
$('#sbFilter').oninput = queueOutline;
$('#sbFilter').onkeydown = (e) => { if (e.key === 'Escape') { e.target.value = ''; queueOutline(); e.target.blur(); } };
$('#sbFiltersBtn').onclick = () => { SBF.open = !SBF.open; saveSBF(); renderOutline(); };
$('#sbFilters').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) toggleOutlineFilter(b.dataset.f); };
$('#sbClear').onclick = clearOutlineFilters;

// Layers reads the board as a document: the biggest text at the top is the title
// (the text right under it a lede), each frame is a section, and elsewhere things
// stacked directly under one another form a section whose top item is the heading
// and the rest bullets. Sections read top to bottom by rows, left to right in a row.
const STACK_GAP = 60;            // "directly below": at most this far under, overlapping columns
const DOC_MEDIA = new Set(['html', 'embed', 'image', 'video', 'audio']);
const SWATCHED = new Set(['note', 'rect', 'ellipse']);
const textLines = (e) => (e.text || (e.type === 'embed' ? e.url : '') || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const firstOf = (e) => (e.type === 'arrow' ? arrowLabel(e) : textLines(e)[0]) || TYPE_NAME[e.type] || e.type;
const restOf = (e) => (e.type === 'arrow' ? (e.text || '').replace(/\s+/g, ' ').trim() : textLines(e).slice(1).join(' '));
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
function arrowLabel(a) {
  const end = (x) => { const t = x?.id && S.elements.get(x.id); return t ? clip(textLines(t)[0] || TYPE_NAME[t.type], 32) : 'a point'; };
  return `${end(a.from)} → ${end(a.to)}`;
}
const docRect = (e) => {
  if (e.type !== 'arrow') return rectOf(e);
  const r = rectOf(e); return r && { x: r.x + r.w / 2, y: r.y + r.h / 2, w: 1, h: 1 }; // read at its midpoint
};
// Group into rows (things side by side at similar heights), then left to right.
function readingOrder(nodes) {
  const rows = [];
  for (const n of [...nodes].sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x)) {
    const row = rows[rows.length - 1];
    if (row && n.r.y < row.y + Math.max(24, Math.min(row.h, n.r.h) * 0.5)) row.items.push(n);
    else rows.push({ y: n.r.y, h: Math.max(n.r.h, 1), items: [n] });
  }
  return rows.flatMap((row) => row.items.sort((a, b) => a.r.x - b.r.x));
}
// Each element's parent is the closest element it sits directly under.
function stackGroups(items) {
  const parent = new Map();
  for (const e of items) {
    let best = null, bestGap = Infinity;
    for (const p of items) {
      if (p === e || p.y >= e.y) continue;
      const gap = e.y - (p.y + p.h), ov = Math.min(e.x + e.w, p.x + p.w) - Math.max(e.x, p.x);
      if (gap >= -8 && gap < STACK_GAP && ov > 0.5 * Math.min(e.w, p.w) && gap < bestGap) { best = p; bestGap = gap; }
    }
    if (best) parent.set(e.id, best);
  }
  const byId = new Map(items.map((e) => [e.id, e]));
  const kids = new Map();
  for (const [id, p] of parent) (kids.get(p.id) || kids.set(p.id, []).get(p.id)).push(byId.get(id));
  // A stack reads as one heading with its whole column as bullets beneath it.
  const descendants = (e) => (kids.get(e.id) || []).flatMap((k) => [k, ...descendants(k)]);
  return items.filter((e) => !parent.has(e.id)).map((root) => ({
    el: root, r: rectOf(root),
    kids: readingOrder(descendants(root).map((k) => ({ el: k, r: rectOf(k), kids: [] }))),
  }));
}
// Builds the tree for one container (the board, or a frame): frames hold what they contain.
function docNodes(items, inFrame) {
  const frames = items.filter((e) => e.type === 'frame');
  const arrows = items.filter((e) => e.type === 'arrow' || e.type === 'draw');
  const rest = items.filter((e) => e.type !== 'frame' && e.type !== 'arrow' && e.type !== 'draw');
  const nodes = [
    ...stackGroups(rest),
    ...frames.map((f) => ({ el: f, r: rectOf(f), kids: docNodes(inFrame.get(f.id) || [], inFrame) })),
    ...arrows.map((a) => ({ el: a, r: docRect(a) || { x: 0, y: 0, w: 1, h: 1 }, kids: [] })),
  ];
  return readingOrder(nodes);
}
function buildDoc(els) {
  // The server stores absolute positions, so an element belongs to the smallest frame that fully contains it.
  const frames = els.filter((e) => e.type === 'frame');
  const inFrame = new Map(), owned = new Set();
  for (const e of els) {
    const r = rectOf(e); if (!r) continue;
    let best = null;
    for (const f of frames) if (f !== e && contains(f, r) && f.w * f.h > r.w * r.h && (!best || f.w * f.h < best.w * best.h)) best = f;
    if (best) { (inFrame.get(best.id) || inFrame.set(best.id, []).get(best.id)).push(e); owned.add(e.id); }
  }
  let top = els.filter((e) => !owned.has(e.id));
  // Title: the largest text with nothing above it; the text just under it is the lede.
  const boxes = top.filter((e) => e.type !== 'arrow' && e.type !== 'draw');
  const clear = (t) => !boxes.some((o) => o !== t && o.y + o.h <= t.y + 1);
  const title = top.filter((e) => e.type === 'text' && clear(e))
    .sort((a, b) => (b.fontSize || 20) - (a.fontSize || 20) || a.y - b.y)[0] || null;
  let lede = null;
  if (title) {
    const bottom = title.y + title.h;
    lede = top.filter((e) => e.type === 'text' && e !== title && e.y >= bottom - 8 && e.y - bottom < STACK_GAP
      && Math.min(e.x + e.w, title.x + title.w) - Math.max(e.x, title.x) > 0)
      .sort((a, b) => a.y - b.y)[0] || null;
    top = top.filter((e) => e !== title && e !== lede);
  }
  return { title, lede, nodes: docNodes(top, inFrame) };
}
const docMark = (e) => SWATCHED.has(e.type) && (e.color || e.type === 'note')
  ? `<span class="sw" style="background:${esc(fill(e.color, FILL.yellow))}"></span>`
  : `<svg viewBox="0 0 24 24">${TYPE_ICON[e.type] || TYPE_ICON.rect}</svg>`;
// A top-level node is a section heading, except lone artifacts/media and arrows, which are lines.
const isLine = (n) => n.el.type === 'arrow' || n.el.type === 'draw' || (DOC_MEDIA.has(n.el.type) && !n.kids.length);

function renderOutline() {
  renderLayersBadge();
  if (!sectionOpen('layers')) return;
  const q = $('#sbFilter').value.trim().toLowerCase();
  const all = [...S.elements.values()];
  // Arrows are left out unless labelled (or "Lines" is on); unlabelled drawings too.
  const showLines = SBF.types.includes('lines');
  const els = all.filter((e) => !(e.type === 'arrow' || e.type === 'draw') || e.text || showLines);
  const working = SBF.recent || SBF.open ? workingMap() : new Map();
  const minute = SBF.recent || SBF.open ? Math.floor(Date.now() / 60000) : 0;
  const sig = `${q}|${JSON.stringify(SBF)}|${minute}|${[...working.keys()].join(',')}|${[...S.selection].join(',')}|${all.map((e) => `${e.id}:${e.type}:${e.author || ''}:${e.editedBy || ''}:${e.updatedAt || 0}:${e.color || ''}:${e.fontSize || ''}:${e.step ?? ''}:${e.text || ''}:${e.from?.id || ''}>${e.to?.id || ''}:${e.x | 0},${e.y | 0},${e.w | 0},${e.h | 0}`).join(';')}`;
  if (sig === outlineSig) return;
  outlineSig = sig;
  const nActive = activeFilterCount();
  $('#sbFiltersN').textContent = nActive || '';
  $('#sbFiltersBtn').classList.toggle('on', !!nActive);
  $('#sbFiltersBtn').setAttribute('aria-expanded', String(SBF.open));
  $('#sbFilters').hidden = !SBF.open;
  if (SBF.open) renderFilterChips(all, els, working);

  const textMatch = (e) => !q || `${firstOf(e)} ${e.text || ''}`.toLowerCase().includes(q) || (TYPE_NAME[e.type] || '').toLowerCase().includes(q);
  const match = (e) => textMatch(e)
    && (!SBF.types.length || SBF.types.includes(GROUP_OF[e.type]))
    && (!SBF.authors.length || SBF.authors.includes(e.author || 'agent'))
    && (!SBF.sel || S.selection.has(e.id))
    && (!SBF.recent || agentEdited(e, working));
  const filtering = !!(q || nActive);
  const doc = buildDoc(els);
  // A node shows if it matches or anything under it does; then it's kept, dimmed, as context.
  const visible = (n) => match(n.el) || n.kids.some(visible);
  const cls = (e, base) => `dl ${base}${filtering && !match(e) ? ' ctx' : ''}${S.selection.has(e.id) ? ' sel' : ''}${e.id === docHover ? ' hover' : ''}`;
  const attrs = (e, base) => `class="${cls(e, base)}" data-id="${esc(e.id)}" data-type="${e.type}"`;
  const md = [];
  const stepChip = (e) => {
    if (e.step == null || String(e.step).trim() === '') return '';
    const s = String(e.step).trim();
    return `<span class="doc-step${s.toLowerCase() === 'start' ? ' is-start' : ''}">${esc(s)}</span>`;
  };
  const stepPrefix = (e) => (e.step != null && String(e.step).trim() !== '' ? `[${String(e.step).trim()}] ` : '');
  const bullets = (nodes, depth) => {
    const shown = nodes.filter(visible); if (!shown.length) return '';
    return `<ul>${shown.map((n) => {
      const first = firstOf(n.el), rest = clip(restOf(n.el), 90);
      md.push(`${'  '.repeat(depth)}- **${stepPrefix(n.el)}${first}**${restOf(n.el) ? ` ${restOf(n.el)}` : ''}`);
      const icon = n.el.type === 'note' ? '' : `<svg viewBox="0 0 24 24">${TYPE_ICON[n.el.type] || TYPE_ICON.rect}</svg>`;
      return `<li><div ${attrs(n.el, 'doc-li')} title="${esc(n.el.text || first)}">${stepChip(n.el)}${icon}<span class="tx"><b>${esc(first)}</b>${rest ? ` <span class="rest">${esc(rest)}</span>` : ''}</span></div>${bullets(n.kids, depth + 1)}</li>`;
    }).join('')}</ul>`;
  };
  let html = '';
  if (doc.title && (!filtering || match(doc.title))) {
    html += `<h2 ${attrs(doc.title, 'doc-title')}>${esc(textLines(doc.title).join(' '))}</h2>`;
    md.push(`# ${textLines(doc.title).join(' ')}`);
  }
  if (doc.lede && (!filtering || match(doc.lede))) {
    html += `<p ${attrs(doc.lede, 'doc-lede')}>${esc(textLines(doc.lede).join(' '))}</p>`;
    md.push('', textLines(doc.lede).join(' '));
  }
  let prevLine = false; // consecutive lines (artifacts, arrows) form one list
  for (const n of doc.nodes.filter(visible)) {
    const e = n.el, first = firstOf(e), rest = restOf(e);
    if (isLine(n)) {
      html += `<div ${attrs(e, 'doc-line')} title="${esc(e.text || first)}"><svg viewBox="0 0 24 24">${TYPE_ICON[e.type] || TYPE_ICON.rect}</svg><span class="tx">${esc(first)}${e.type === 'arrow' && rest ? ` <span class="rest">${esc(rest)}</span>` : ''}</span><span class="kind">${esc(TYPE_NAME[e.type] || '')}</span></div>`;
      if (!prevLine) md.push('');
      prevLine = true;
      md.push(e.type === 'arrow' ? `- ${first}${rest ? `: ${rest}` : ''}` : `- ${first} (${TYPE_NAME[e.type]})`);
      continue;
    }
    const mark = e.type === 'text' ? '' : docMark(e);
    const count = e.type === 'frame' ? `<span class="meta">${n.kids.length}</span>` : '';
    html += `<section class="doc-sec"><div ${attrs(e, `doc-h${e.type === 'text' ? ' doc-h-text' : ''}`)}><div class="hd">${stepChip(e)}${mark}<b>${esc(first)}</b>${count}</div>${rest ? `<p>${esc(clip(rest, 160))}</p>` : ''}</div>`;
    prevLine = false;
    md.push('', `## ${stepPrefix(e)}${first}`, ...(rest ? ['', rest] : []), '');
    html += `${bullets(n.kids, 0)}</section>`;
  }
  docMarkdown = md.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  const shown = els.filter(match).length;
  $('#sbCount').textContent = els.length ? String(els.length) : '';
  $('#sbCopyMd').disabled = !els.length;
  $('#sbActive').hidden = !filtering;
  // With the chips tucked away, name what's on so a filtered doc is never a mystery.
  const what = SBF.open ? [] : [
    ...TYPE_GROUPS.filter(([k]) => SBF.types.includes(k)).map(([, name]) => name),
    ...SBF.authors.map((a) => (a === 'you' ? 'You' : a)),
    ...(SBF.sel ? ['Selected'] : []), ...(SBF.recent ? ['Agent edits'] : []),
  ];
  $('#sbShown').textContent = `${shown} of ${els.length}${what.length ? ` · ${what.join(', ')}` : ' shown'}`;
  $('#sbShown').title = $('#sbShown').textContent;
  $('#sbOutline').innerHTML = html || `<p class="empty">${filtering ? 'Nothing matches these filters.' : 'Nothing here yet. Pick a tool below, or tag an agent with @.'}</p>`;
}
let docMarkdown = '', docHover = null;
// Hovering a line outlines its element on the canvas and on the minimap.
function setDocHover(id) {
  if (id === docHover) return;
  docHover = id;
  for (const d of document.querySelectorAll('#sbOutline .dl.hover')) d.classList.remove('hover');
  if (id) $(`#sbOutline .dl[data-id="${CSS.escape(id)}"]`)?.classList.add('hover');
  renderHoverBox();
  queueMinimap();
}
function renderHoverBox() {
  const box = $('#hoverbox'), el = docHover && S.elements.get(docHover), r = el && rectOf(el);
  box.hidden = !r;
  if (r) Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}
$('#sbOutline').addEventListener('pointerover', (e) => setDocHover(e.target.closest('.dl[data-id]')?.dataset.id || null));
$('#sbOutline').addEventListener('pointerleave', () => setDocHover(null));
$('#sbOutline').onclick = (e) => {
  const line = e.target.closest('.dl[data-id]'); if (!line) return;
  const el = S.elements.get(line.dataset.id); if (!el) return;
  S.selection = new Set([el.id]);
  renderSelection(); sendPresence();
  fitTo(rectOf(el), 1);
};
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const ta = Object.assign(document.createElement('textarea'), { value: text });
  ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select();
  const ok = document.execCommand('copy'); ta.remove(); return ok;
}
function buildBoardMarkdown(all) {
  const els = all.filter((e) => !(e.type === 'arrow' || e.type === 'draw') || e.text);
  const byId = new Map(all.map((e) => [e.id, e]));
  const endName = (x) => { const t = x?.id && byId.get(x.id); return t ? clip(textLines(t)[0] || TYPE_NAME[t.type], 32) : 'a point'; };
  const first = (e) => (e.type === 'arrow' ? `${endName(e.from)} → ${endName(e.to)}` : textLines(e)[0]) || TYPE_NAME[e.type] || e.type;
  const doc = buildDoc(els);
  const md = [];
  const bullets = (nodes, depth) => {
    for (const n of nodes) {
      const f = first(n.el), r = restOf(n.el);
      md.push(`${'  '.repeat(depth)}- **${f}**${r ? ` ${r}` : ''}`);
      bullets(n.kids, depth + 1);
    }
  };
  if (doc.title) md.push(`# ${textLines(doc.title).join(' ')}`);
  if (doc.lede) md.push('', textLines(doc.lede).join(' '));
  let prevLine = false;
  for (const n of doc.nodes) {
    const e = n.el, f = first(e), r = restOf(e);
    if (isLine(n)) {
      if (!prevLine) md.push('');
      prevLine = true;
      md.push(e.type === 'arrow' ? `- ${f}${r ? `: ${r}` : ''}` : `- ${f} (${TYPE_NAME[e.type]})`);
      continue;
    }
    prevLine = false;
    md.push('', `## ${f}`, ...(r ? ['', r] : []), '');
    bullets(n.kids, 0);
  }
  return md.join('\n').replace(/\n{3,}/g, '\n\n').trim() + (md.length ? '\n' : '');
}
$('#sbCopyMd').onclick = async () => {
  outlineSig = ''; renderOutline();
  const filtered = !$('#sbActive').hidden;
  toast(await copyText(docMarkdown) ? `Copied as Markdown${filtered ? ' (what the filters show)' : ''}` : 'Could not copy to the clipboard');
};

function describe(el) {
  const t = (el?.text || '').replace(/\s+/g, ' ').slice(0, 40);
  return t ? `${el.type} “${t}”` : el?.type || 'element';
}
function logFeed(author, ops) {
  const counts = {};
  for (const o of ops) counts[o.op] = (counts[o.op] || 0) + 1;
  const verb = { add: 'added', update: 'updated', delete: 'deleted' };
  let text = Object.entries(counts).map(([k, n]) => `${verb[k]} ${n}`).join(', ');
  if (ops.length === 1 && ops[0].op !== 'delete') text = `${verb[ops[0].op]} ${describe(S.elements.get(ops[0].id))}`;
  S.feed.unshift({ author, text, ids: ops.filter((o) => o.op !== 'delete').map((o) => o.id), ts: Date.now() });
  S.feed = S.feed.slice(0, 100);
  renderFeed();
}
function renderFeed() {
  const list = $('#feedList');
  list.innerHTML = '';
  for (const f of S.feed) {
    const li = document.createElement('li');
    li.innerHTML = `${avatar(f.author)}<b></b><span></span><time>${new Date(f.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>`;
    li.querySelector('b').textContent = f.author;
    li.querySelector('span').textContent = f.text;
    li.onclick = () => { const els = f.ids.map((id) => S.elements.get(id)).filter(Boolean); if (els.length) { fitTo(boundsOf(els), 1.25); flash(f.ids, f.author); } };
    list.append(li);
  }
  if (!S.feed.length) list.innerHTML = '<li style="color:var(--muted)">Agent changes will show up here.</li>';
}

let toastTimer;
function toast(msg, onClick) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  t.classList.toggle('clickable', !!onClick);
  t.onclick = onClick ? () => { t.hidden = true; onClick(); } : null;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, onClick ? 5000 : 2600);
}

function setTool(t) {
  if (S.tool !== t) { S.lastDrawPoint = null; S.lastDrawTool = null; }
  S.tool = t;
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
  stage.className = `tool-${t}`;
  if (typeof renderDrawPanel === 'function') renderDrawPanel();
  if (typeof updatePassive === 'function') updatePassive();
}
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);

// ---- tldraw-style floating Draw style panel ----
function saveDrawStyle() {
  try { localStorage.setItem('jdraw:drawstyle', JSON.stringify(S.drawStyle)); } catch {}
}
function selectedDrawEls() {
  return [...S.selection].map((id) => S.elements.get(id)).filter((el) => el?.type === 'draw');
}
const dpColors = $('#dpColors');
for (const c of DRAW_COLORS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'dp-color';
  b.dataset.drawColor = c;
  b.title = c;
  b.setAttribute('aria-label', c);
  b.style.background = c === 'black' ? 'var(--ink)' : (c === 'white' ? '#ffffff' : INK[c]);
  dpColors.append(b);
}
function renderDrawPanel() {
  const panel = $('#drawPanel');
  if (!panel) return;
  const activeBrush = S.tool === 'pen' ? 'pen' : S.tool === 'highlight' ? 'highlight' : null;
  const selDraws = selectedDrawEls();
  const show = !S.editing && (!!activeBrush || (selDraws.length > 0 && !S.drag));
  panel.hidden = !show;
  if (!show) return;
  panel.classList.toggle('drawing-now', S.drag?.kind === 'pen');

  const isSelMode = !activeBrush && selDraws.length > 0;
  const allHighlight = activeBrush === 'highlight' || (isSelMode && selDraws.every(isHighlight));
  $('#dpTitle').textContent = activeBrush === 'highlight' ? 'Highlight' : activeBrush === 'pen' ? 'Draw' : (allHighlight ? 'Highlight' : 'Drawing');
  $('#dpHint').textContent = activeBrush ? 'Shift = line' : `${selDraws.length} selected`;

  panel.querySelector('[data-dp-sec="fill"]').hidden = allHighlight;
  panel.querySelector('[data-dp-sec="dash"]').hidden = allHighlight;

  // Determine displayed values (either active brush state or agreed selection values)
  const style = activeBrush ? S.drawStyle[activeBrush] : null;
  const colors = isSelMode ? new Set(selDraws.map((e) => e.color || 'black')) : new Set([style.color]);
  const sizes = isSelMode ? new Set(selDraws.map(drawSizeKeyOf)) : new Set([style.size]);
  const dashes = isSelMode ? new Set(selDraws.map(drawDashOf)) : new Set([style.dash || 'draw']);
  const fills = isSelMode ? new Set(selDraws.map(drawFillOf)) : new Set([style.fill || 'none']);
  const opacity = isSelMode ? drawOpacityOf(selDraws[0]) : (style.opacity ?? (allHighlight ? 0.42 : 1));

  for (const b of dpColors.children) {
    const c = b.dataset.drawColor;
    b.style.background = allHighlight
      ? (HIGHLIGHT_INK[c] || INK[c])
      : (c === 'black' ? 'var(--ink)' : (c === 'white' ? '#ffffff' : INK[c]));
    b.setAttribute('aria-pressed', String(colors.size === 1 && colors.has(c)));
  }
  for (const b of $('#dpSize').children) b.setAttribute('aria-pressed', String(sizes.size === 1 && sizes.has(b.dataset.drawSize)));
  for (const b of $('#dpDash').children) b.setAttribute('aria-pressed', String(dashes.size === 1 && dashes.has(b.dataset.drawDash)));
  for (const b of $('#dpFill').children) b.setAttribute('aria-pressed', String(fills.size === 1 && fills.has(b.dataset.drawFill)));
  const pct = Math.round(opacity * 100);
  $('#dpOpacity').value = String(pct);
  $('#dpOpacityVal').textContent = `${pct}%`;
}
function applyDrawStylePatch(patch) {
  const mode = S.tool === 'highlight' ? 'highlight' : S.tool === 'pen' ? 'pen' : null;
  if (mode) {
    Object.assign(S.drawStyle[mode], patch);
    saveDrawStyle();
    S.lastDrawPoint = null;
  }
  const selIds = selectedDrawEls().map((e) => e.id);
  if (selIds.length) {
    updateElements(selIds, (el) => {
      if ('color' in patch) el.color = patch.color;
      if ('size' in patch) { el.size = patch.size; delete el.strokeWidth; }
      if ('dash' in patch && !isHighlight(el)) {
        el.dash = patch.dash;
        if (patch.dash !== 'dashed') delete el.dashed;
      }
      if ('fill' in patch && !isHighlight(el)) {
        el.fill = patch.fill;
        if (patch.fill !== 'none' && el.points?.length >= 3) el.closed = true;
        else if (patch.fill === 'none') delete el.closed;
      }
      if ('opacity' in patch) {
        if (patch.opacity >= 1 && !isHighlight(el)) delete el.opacity;
        else el.opacity = patch.opacity;
      }
    });
  }
  renderDrawPanel();
}
dpColors.onclick = (e) => {
  const c = e.target.closest('[data-draw-color]')?.dataset.drawColor;
  if (c) applyDrawStylePatch({ color: c });
};
$('#dpSize').onclick = (e) => {
  const size = e.target.closest('[data-draw-size]')?.dataset.drawSize;
  if (size) applyDrawStylePatch({ size });
};
$('#dpDash').onclick = (e) => {
  const dash = e.target.closest('[data-draw-dash]')?.dataset.drawDash;
  if (dash) applyDrawStylePatch({ dash });
};
$('#dpFill').onclick = (e) => {
  const f = e.target.closest('[data-draw-fill]')?.dataset.drawFill;
  if (f) applyDrawStylePatch({ fill: f });
};
let opacitySnaps = null;
$('#dpOpacity').addEventListener('input', (e) => {
  const op = Math.max(0.1, Math.min(1, Number(e.target.value) / 100));
  $('#dpOpacityVal').textContent = `${Math.round(op * 100)}%`;
  const mode = S.tool === 'highlight' ? 'highlight' : S.tool === 'pen' ? 'pen' : null;
  if (mode) { S.drawStyle[mode].opacity = op; saveDrawStyle(); }
  const selIds = selectedDrawEls().map((el) => el.id);
  if (selIds.length) {
    if (!opacitySnaps) opacitySnaps = snapshot(selIds);
    for (const id of selIds) {
      const el = S.elements.get(id);
      if (!el) continue;
      if (op >= 1 && !isHighlight(el)) delete el.opacity;
      else el.opacity = op;
      updateLiveDrawNode(el);
    }
  }
});
$('#dpOpacity').addEventListener('change', () => {
  if (opacitySnaps) { commitDiffs(opacitySnaps); opacitySnaps = null; }
});
$('#drawPanel').addEventListener('pointerdown', (e) => e.stopPropagation());

$('#zoomIn').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1.25);
$('#zoomOut').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 0.8);
$('#zoomLabel').onclick = () => fitTo(boundsOf([...S.elements.values()]));

const swatches = $('#swatches');
for (const c of SWATCHES) {
  const b = document.createElement('button');
  b.className = 'swatch'; b.title = c; b.style.background = c === 'white' ? '#fff' : (FILL[c] && c !== 'black' ? INK[c] : FILL[c]);
  b.onclick = () => updateElements([...S.selection], (el) => { el.color = c; });
  swatches.append(b);
}
$('#fontpick').onclick = (e) => {
  const font = e.target.closest('button')?.dataset.font; if (!font) return;
  const ids = [...S.selection].filter((id) => TEXT_TYPES.has(S.elements.get(id)?.type));
  // 'draw' is the default, so it is stored by removing the field.
  updateElements(ids, (el) => { if (font === 'draw') delete el.font; else el.font = font; });
};
$('#ctxbar').onclick = (e) => {
  const act = e.target.closest('button')?.dataset.act; if (!act) return;
  const ids = [...S.selection];
  if (act === 'del') deleteElements(ids);
  if (act === 'dup') duplicate(ids);
  if (act === 'sandbox') {
    const f = S.elements.get(ids[0]);
    if (f?.type === 'frame') openSandboxDialog({ frameId: f.id, title: f.text, requireAgent: !!f.sandbox });
  }
  if (act === 'tag') openTag(ids);
  if (act === 'dashed') {
    const arrows = ids.filter((id) => S.elements.get(id)?.type === 'arrow');
    const allDashed = arrows.every((id) => !!S.elements.get(id)?.dashed);
    updateElements(arrows, (el) => { if (allDashed) delete el.dashed; else el.dashed = true; });
  }
  if (act === 'curve') {
    const arrows = ids.filter((id) => S.elements.get(id)?.type === 'arrow');
    updateElements(arrows, (el) => {
      const cur = Number.isFinite(el.curve) ? el.curve : 0;
      if (cur === 0) el.curve = 48;
      else if (cur > 0) el.curve = -48;
      else delete el.curve;
    });
  }
  if (act === 'step') {
    const steppable = ids.map((id) => S.elements.get(id)).filter((el) => el && el.type !== 'arrow' && el.type !== 'draw');
    if (!steppable.length) return;
    const allStepped = steppable.every((el) => el.step != null && String(el.step).trim() !== '');
    if (allStepped) {
      updateElements(steppable.map((el) => el.id), (el) => { delete el.step; });
    } else {
      const selectedIds = new Set(steppable.map((el) => el.id));
      let maxN = 0;
      for (const el of S.elements.values()) {
        if (selectedIds.has(el.id)) continue;
        const n = Number(el.step);
        if (Number.isFinite(n) && n > maxN) maxN = Math.floor(n);
      }
      const ordered = [...steppable].sort((a, b) => (Math.abs(a.y - b.y) > 80 ? a.y - b.y : a.x - b.x));
      const assigns = new Map(ordered.map((el, i) => [el.id, maxN + i + 1]));
      updateElements(ordered.map((el) => el.id), (el) => { el.step = assigns.get(el.id); });
    }
  }
  if (act === 'front') { let z = maxZ(); updateElements(ids, (el) => { el.z = ++z; }); }
  if (act === 'back') { let z = minZ(); updateElements(ids, (el) => { el.z = --z; }); }
  if (act === 'ask') {
    const text = `On the jdraw canvas (board "${BOARD}"), look at: ${ids.map((id) => `${id} (${describe(S.elements.get(id))})`).join(', ')}`;
    navigator.clipboard.writeText(text).then(() => toast('Reference copied. Paste it to your agent.'));
  }
};

$('#helpBtn').onclick = () => {
  const o = location.origin;
  $('#helpCmds').textContent = [
    `# Claude Code`,
    `claude mcp add -s user --transport http jdraw ${o}/mcp?agent=claude`,
    ``,
    `# Codex`,
    `codex mcp add jdraw --url ${o}/mcp?agent=codex`,
    ``,
    `# Pi`,
    `pi mcp add jdraw --url ${o}/mcp?agent=pi`,
    ``,
    `# OpenCode 1.x (run in the jdraw folder)`,
    `npm run connect -- opencode`,
    ``,
    `# Antigravity (agy)`,
    `agy mcp add jdraw ${o}/mcp?agent=agy`,
    ``,
    `# Anything else (stdio MCP bridge)`,
    `node <jdraw folder>/bin/jdraw-mcp.mjs --agent <name>`,
  ].join('\n');
  $('#help').showModal();
};

// ---------------------------------------------------------------------------- editing
function startEdit(id, isNew = false) {
  const el = S.elements.get(id);
  if (el?.type === 'arrow') { startEditArrow(id); return; }
  const n = nodes.get(id);
  if (!el || !n || el.type === 'draw') return;
  S.editing = id;
  const target = n.querySelector('.label') || n.querySelector('.content');
  const snap = snapshot([id]);
  const before = isNew ? '' : snap.get(id)?.text || '';
  renderEl(el); renderSelection();
  target.contentEditable = 'plaintext-only';
  target.textContent = el.text || '';
  target.focus();
  document.getSelection().selectAllChildren(target);
  beginMentionEdit(target, n, before);
  let finished = false;
  const done = (cancel) => {
    if (finished) return;
    finished = true;
    const picked = new Set(M.picked);
    const pickedModels = { ...M.models };
    const asComment = !!M.leaveAsComment;
    endMentionEdit();
    target.removeEventListener('blur', onBlur);
    target.removeEventListener('keydown', onKey);
    target.removeEventListener('input', onInput);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('click', onClick);
    target.contentEditable = 'false';
    S.editing = null;
    const cur = S.elements.get(id);
    if (cur && !cancel) {
      cur.text = target.innerText.replace(/\n$/, '');
      renderEl(cur);
      if (isNew) {
        // Brand-new element: it only reaches the server now, as one add.
        S.elements.delete(id);
        if (cur.text || cur.type !== 'text') addElements([cur]);
      } else commitDiffs(snap);
      tagFromMentions(cur, before, picked, asComment, pickedModels);
    } else if (isNew) S.elements.delete(id);
    renderAll();
  };
  const onBlur = () => done(false);
  const onInput = () => { M.dismissed = false; updateMentionUi(); };
  const onKeyUp = (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) { M.dismissed = false; updateMentionUi(); }
  };
  const onClick = () => { M.dismissed = false; updateMentionUi(); };
  const onKey = (e) => {
    e.stopPropagation();
    if (M.modelMenuOpen && e.key === 'Escape') { e.preventDefault(); closeMentionModelMenu(); return; }
    if (M.open) {
      if (e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')) { e.preventDefault(); moveMention(1); return; }
      if (e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')) { e.preventDefault(); moveMention(-1); return; }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey)) {
        e.preventDefault(); acceptMention(M.items[M.idx]); return;
      }
      if (e.key === 'Escape') { e.preventDefault(); M.dismissed = true; closeMentionMenu(); updateMentionChip(); return; }
    }
    // Titles (frames, artifacts, images) are one line: Enter finishes. Notes take ⌘Enter / Ctrl+Enter.
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey || target.classList.contains('label')))) {
      e.preventDefault(); closeMentionMenu(); target.blur();
    }
  };
  target.addEventListener('blur', onBlur);
  target.addEventListener('keydown', onKey);
  target.addEventListener('input', onInput);
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('click', onClick);
}

function duplicate(ids, offset = 24) {
  copyElements(ids.map((id) => S.elements.get(id)).filter(Boolean), offset, offset);
}
function copyElements(els, dx = 24, dy = dx) {
  const map = new Map();
  for (const el of els) map.set(el.id, uid());
  let z = maxZ();
  const copies = els.map((el) => {
    const c = { ...clone(el), id: map.get(el.id), author: 'you', editedBy: undefined, createdAt: Date.now(), z: ++z };
    delete c.editedBy;
    if (c.type === 'draw') c.points = c.points.map((p) => (p.length >= 3 ? [p[0] + dx, p[1] + dy, p[2]] : [p[0] + dx, p[1] + dy]));
    else if (c.type === 'arrow') {
      for (const k of ['from', 'to']) {
        if (c[k].id) c[k] = map.has(c[k].id) ? { id: map.get(c[k].id) } : c[k];
        else c[k] = { x: c[k].x + dx, y: c[k].y + dy };
      }
    } else { c.x += dx; c.y += dy; }
    return c;
  });
  addElements(copies);
}
function pasteElementsAt(els, at) {
  if (!els.length) return;
  const b = boundsOf(els);
  if (!b) return copyElements(els, 32, 32);
  copyElements(els, Math.round(at.x - (b.x + b.w / 2)), Math.round(at.y - (b.y + b.h / 2)));
}

// ---------------------------------------------------------------------------- pointer
function elementAt(clientX, clientY, exclude) {
  for (const t of document.elementsFromPoint(clientX, clientY)) {
    const n = t.closest?.('.el, g[data-id]');
    if (n && n.dataset.id !== exclude && S.elements.has(n.dataset.id)) return S.elements.get(n.dataset.id);
  }
  return null;
}
function translate(el, snap, dx, dy) {
  if (el.type === 'draw') el.points = snap.points.map((p) => (p.length >= 3 ? [p[0] + dx, p[1] + dy, p[2]] : [p[0] + dx, p[1] + dy]));
  else if (el.type === 'arrow') {
    for (const k of ['from', 'to']) if (!snap[k].id) el[k] = { x: snap[k].x + dx, y: snap[k].y + dy };
  } else { el.x = snap.x + dx; el.y = snap.y + dy; }
}

function setErasingVisual(id, on) {
  const n = nodes.get(id) || lines.querySelector(`g[data-id="${CSS.escape(id)}"]`);
  if (n) n.classList.toggle('erasing', on);
}
function renderEraserTrail(trail) {
  const path = $('#eraserTrail');
  if (!path) return;
  if (!trail || trail.length < 2) { path.setAttribute('d', ''); return; }
  path.setAttribute('stroke-width', String(14 / S.cam.z));
  path.setAttribute('d', trail.map((p, i) => `${i ? 'L' : 'M'}${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`).join(' '));
}
function sweepEraserSegment(d, a, b) {
  const radius = 8 / S.cam.z;
  for (const el of S.elements.values()) {
    if (d.marked.has(el.id)) continue;
    let hit = false;
    if (el.type === 'draw') {
      hit = drawIntersectsSegment(el, a, b, radius);
    } else if (el.type === 'arrow') {
      const pts = arrowPoints(el);
      if (pts) hit = segmentToSegmentDist(a, b, pts[0], pts[1]) <= radius + 4;
    } else if (el.type === 'frame') {
      // Only erase a frame when sweeping across its border, never when erasing sketches inside it.
      const r = rectOf(el), edge = 10 / S.cam.z;
      const inInner = (p) => p.x > r.x + edge && p.x < r.x + r.w - edge && p.y > r.y + edge && p.y < r.y + r.h - edge;
      if (!(inInner(a) && inInner(b)) && rectIntersectsSegment(r, a, b, radius * 0.5)) hit = true;
    } else {
      hit = rectIntersectsSegment(rectOf(el), a, b, radius * 0.4);
    }
    if (hit) {
      d.marked.add(el.id);
      setErasingVisual(el.id, true);
    }
  }
}

stage.addEventListener('pointerdown', (e) => {
  if (S.editing) return;
  const w = toWorld(e.clientX, e.clientY);
  if (e.target.closest('[data-ax]')) return; // artifact header buttons
  const stepBadge = e.target.closest('.step-badge');
  if (stepBadge) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof startTour === 'function') startTour({ targetId: stepBadge.dataset.stepId });
    return;
  }
  const pin = e.target.closest('.comment-pin');
  if (pin) { e.stopPropagation(); openCommentPopover(pin.dataset.task); return; }
  const pill = e.target.closest('.taskpill');
  if (pill) { pill.click(); return; } // opens comment popover or session thread
  const sbcard = e.target.closest('.sbcard');
  if (sbcard && e.button === 0 && S.tool === 'select' && !e.shiftKey) {
    e.stopPropagation();
    const id = sbcard.closest('.sbcover').dataset.sbId;
    if (e.target.closest('.sbx-assign')) {
      const f = S.elements.get(id);
      if (f) openSandboxDialog({ frameId: f.id, title: f.text, requireAgent: true });
    } else {
      enterSandbox(id);
    }
    return;
  }
  // Media controls are interactive: clicking them selects the element but doesn't drag it.
  const media = e.target.closest('video, audio');
  if (media && !stage.classList.contains('passive') && S.tool === 'select') {
    const id = media.closest('.el').dataset.id;
    if (!S.selection.has(id)) { S.selection = new Set([id]); renderSelection(); sendPresence(); }
    return;
  }

  if (e.button === 1 || S.space || S.tool === 'hand') {
    S.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, cam: { ...S.cam } };
    stage.classList.add('panning', 'down');
    stage.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  stage.setPointerCapture(e.pointerId);

  const handle = e.target.closest('.handle');
  if (handle) {
    const id = [...S.selection][0];
    S.drag = { kind: 'resize', id, handle: handle.dataset.handle, start: w, snaps: snapshot([id]) };
    return;
  }

  const t = S.tool;
  if (t === 'comment') {
    e.preventDefault();
    const hit = elementAt(e.clientX, e.clientY);
    const targetIds = hit && hit.type !== 'frame' ? [hit.id] : [];
    const anchor = targetIds.length
      ? { x: w.x, y: w.y, dx: w.x - hit.x, dy: w.y - hit.y }
      : { x: w.x, y: w.y };
    openTag(targetIds, null, { anchor, comment: true });
    return;
  }
  if (t === 'note' || t === 'text') {
    e.preventDefault(); // keep the click from moving focus off the new note's text
    const el = t === 'note' ? newEl('note', { x: w.x - 110, y: w.y - 90, w: 220, h: 180, color: 'yellow', text: '' })
      : newEl('text', { x: w.x, y: w.y - 14, w: 320, h: 30, fontSize: 20, text: '' });
    S.elements.set(el.id, el); renderAll();
    S.selection = new Set([el.id]);
    setTool('select');
    startEditNew(el);
    return;
  }
  if (t === 'rect' || t === 'ellipse' || t === 'frame') {
    const el = newEl(t, { x: w.x, y: w.y, w: 1, h: 1, color: 'white', ...(t === 'frame' ? { text: 'Frame' } : {}) });
    S.elements.set(el.id, el);
    S.drag = { kind: 'create', id: el.id, start: w };
    return;
  }
  if (t === 'sandbox') {
    const el = newEl('frame', { x: w.x, y: w.y, w: 1, h: 1, color: 'white', text: 'Sandbox', sandbox: true, _draft: true });
    S.elements.set(el.id, el);
    S.drag = { kind: 'create-sandbox', id: el.id, start: w };
    return;
  }
  if (t === 'arrow') {
    const target = elementAt(e.clientX, e.clientY);
    const from = target && target.type !== 'arrow' && target.type !== 'draw' ? { id: target.id } : { x: w.x, y: w.y };
    const el = newEl('arrow', { from, to: { x: w.x, y: w.y } });
    S.elements.set(el.id, el);
    S.drag = { kind: 'arrow', id: el.id };
    return;
  }
  if (t === 'pen' || t === 'highlight') {
    const isHl = t === 'highlight';
    const st = S.drawStyle[isHl ? 'highlight' : 'pen'];
    const pVal = e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5;
    const wx = Math.round(w.x * 10) / 10, wy = Math.round(w.y * 10) / 10;
    const connectFrom = e.shiftKey && S.lastDrawPoint && S.lastDrawTool === t ? S.lastDrawPoint : null;
    const startPt = connectFrom || { x: wx, y: wy };
    const initPoints = connectFrom ? makeStraightPoints(connectFrom, { x: wx, y: wy }) : [[wx, wy, pVal]];
    const props = {
      points: initPoints,
      color: st.color || (isHl ? 'yellow' : 'black'),
      size: st.size || 'm',
      ...(isHl ? { brush: 'highlight', opacity: st.opacity ?? 0.42 } : {
        dash: st.dash || 'draw',
        ...(st.fill && st.fill !== 'none' ? { fill: st.fill } : {}),
        ...(st.opacity != null && st.opacity < 1 ? { opacity: st.opacity } : {}),
      }),
    };
    const el = newEl('draw', props);
    S.elements.set(el.id, el);
    S.drag = { kind: 'pen', id: el.id, tool: t, start: startPt, straight: !!connectFrom || e.shiftKey };
    updateLiveDrawNode(el);
    renderDrawPanel();
    return;
  }
  if (t === 'eraser') {
    S.drag = { kind: 'eraser', prev: w, trail: [{ x: w.x, y: w.y, t: performance.now() }], marked: new Set() };
    sweepEraserSegment(S.drag, w, w);
    return;
  }

  // select tool
  const hitNode = e.target.closest('.el, g[data-id]');
  let hit = hitNode && S.elements.get(hitNode.dataset.id);
  if (!hit) {
    const drawHits = [...S.elements.values()]
      .filter((el) => el.type === 'draw' && drawIntersectsSegment(el, w, w, 6 / S.cam.z))
      .sort((a, b) => (b.z || 0) - (a.z || 0));
    if (drawHits.length) hit = drawHits[0];
  }
  const onFrameBody = hit?.type === 'frame' && !e.target.closest('.label') && !S.selection.has(hit.id);
  if (hit && !onFrameBody) {
    if (e.shiftKey) { S.selection.has(hit.id) ? S.selection.delete(hit.id) : S.selection.add(hit.id); }
    else if (!S.selection.has(hit.id)) S.selection = new Set([hit.id]);
    if (e.altKey) { duplicate([...S.selection], 0); }
    // Moving a frame carries everything inside it.
    const ids = new Set(S.selection);
    for (const id of [...ids]) {
      const f = S.elements.get(id);
      if (f?.type === 'frame') for (const el of S.elements.values()) { const r = rectOf(el); if (r && el.id !== id && contains(f, r)) ids.add(el.id); }
    }
    S.drag = { kind: 'move', start: w, snaps: snapshot([...ids]), moved: false };
    renderSelection(); sendPresence();
    return;
  }
  S.drag = { kind: 'marquee', sx: e.clientX, sy: e.clientY, base: e.shiftKey ? new Set(S.selection) : new Set(), frame: onFrameBody ? hit.id : null };
  if (!e.shiftKey) { S.selection.clear(); renderSelection(); }
});

function startEditNew(el) {
  startEdit(el.id, true); // right away, so the first keystrokes land in the note
}

stage.addEventListener('pointermove', (e) => {
  const d = S.drag; if (!d) return;
  const w = toWorld(e.clientX, e.clientY);
  if (d.kind === 'pan') {
    S.cam.x = d.cam.x + (e.clientX - d.sx); S.cam.y = d.cam.y + (e.clientY - d.sy); applyCam();
    return;
  }
  if (d.kind === 'move') {
    let dx = w.x - d.start.x, dy = w.y - d.start.y;
    if (!d.moved && Math.hypot(dx * S.cam.z, dy * S.cam.z) < 3) return;
    d.moved = true;
    if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    for (const [id, snap] of d.snaps) { const el = S.elements.get(id); if (el) translate(el, snap, Math.round(dx), Math.round(dy)); }
  } else if (d.kind === 'resize') {
    const el = S.elements.get(d.id), s = d.snaps.get(d.id);
    if (!el) return;
    const sRect = el.type === 'draw' ? rectOf(s) : s;
    let x1 = sRect.x, y1 = sRect.y, x2 = sRect.x + sRect.w, y2 = sRect.y + sRect.h;
    if (d.handle.includes('w')) x1 = w.x; else x2 = w.x;
    if (d.handle.includes('n')) y1 = w.y; else y2 = w.y;
    if (e.shiftKey && sRect.w && sRect.h) { const ratio = sRect.w / sRect.h; const nw = Math.abs(x2 - x1); const nh = nw / ratio; if (d.handle.includes('n')) y1 = y2 - nh; else y2 = y1 + nh; }
    const nx = Math.round(Math.min(x1, x2)), ny = Math.round(Math.min(y1, y2));
    const minSide = el.type === 'draw' ? 10 : 20;
    const nw = Math.max(minSide, Math.round(Math.abs(x2 - x1))), nh = Math.max(minSide, Math.round(Math.abs(y2 - y1)));
    if (el.type === 'draw') {
      el.points = scaleDrawPoints(s.points, sRect, { x: nx, y: ny, w: nw, h: nh });
    } else {
      el.x = nx; el.y = ny; el.w = nw; el.h = nh;
    }
  } else if (d.kind === 'create' || d.kind === 'create-sandbox') {
    const el = S.elements.get(d.id);
    el.x = Math.min(d.start.x, w.x); el.y = Math.min(d.start.y, w.y);
    el.w = Math.abs(w.x - d.start.x); el.h = Math.abs(w.y - d.start.y);
    if (e.shiftKey) el.h = el.w;
  } else if (d.kind === 'arrow') {
    S.elements.get(d.id).to = { x: w.x, y: w.y };
  } else if (d.kind === 'pen') {
    const el = S.elements.get(d.id);
    if (!el) return;
    if (e.shiftKey) {
      d.straight = true;
      el.points = makeStraightPoints(d.start, w);
      updateLiveDrawNode(el);
    } else {
      d.straight = false;
      const pts = el.points, last = pts[pts.length - 1];
      if (Math.hypot(last[0] - w.x, last[1] - w.y) * S.cam.z > 1.8) {
        const pVal = e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5;
        pts.push([Math.round(w.x * 10) / 10, Math.round(w.y * 10) / 10, pVal]);
        updateLiveDrawNode(el);
      }
    }
    return;
  } else if (d.kind === 'eraser') {
    const now = performance.now();
    d.trail.push({ x: w.x, y: w.y, t: now });
    while (d.trail.length > 2 && now - d.trail[0].t > 240) d.trail.shift();
    renderEraserTrail(d.trail);
    sweepEraserSegment(d, d.prev, w);
    d.prev = w;
    return;
  } else if (d.kind === 'marquee') {
    const m = $('#marquee');
    const x = Math.min(d.sx, e.clientX), y = Math.min(d.sy, e.clientY), mw = Math.abs(e.clientX - d.sx), mh = Math.abs(e.clientY - d.sy);
    d.moved = mw + mh > 4;
    Object.assign(m.style, { left: `${x}px`, top: `${y}px`, width: `${mw}px`, height: `${mh}px` });
    m.hidden = !d.moved;
    const a = toWorld(x, y), b = toWorld(x + mw, y + mh), r = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
    S.selection = new Set(d.base);
    for (const el of S.elements.values()) {
      const er = rectOf(el); if (!er) continue;
      if (el.type === 'frame' ? contains(r, er) : intersects(r, er)) S.selection.add(el.id);
    }
    renderSelection();
    return;
  }
  scheduleRender();
});

stage.addEventListener('pointerup', (e) => {
  const d = S.drag; if (!d) return;
  S.drag = null;
  stage.classList.remove('down');
  if (!S.space && S.tool !== 'hand') stage.classList.remove('panning');
  if (d.kind === 'move') { if (d.moved) commitDiffs(d.snaps); }
  else if (d.kind === 'resize') commitDiffs(d.snaps);
  else if (d.kind === 'create') {
    const el = S.elements.get(d.id);
    if (el.w < 8 && el.h < 8) {
      const def = { rect: [200, 120], ellipse: [160, 160], frame: [1280, 800] }[el.type];
      el.w = def[0]; el.h = def[1]; el.x = d.start.x - (el.type === 'frame' ? 0 : el.w / 2); el.y = d.start.y - (el.type === 'frame' ? 0 : el.h / 2);
    }
    for (const k of ['x', 'y', 'w', 'h']) el[k] = Math.round(el[k]);
    S.elements.delete(el.id);
    addElements([el]);
    setTool('select');
  } else if (d.kind === 'create-sandbox') {
    const el = S.elements.get(d.id);
    if (el.w < 8 && el.h < 8) {
      el.w = 900; el.h = 600; el.x = d.start.x; el.y = d.start.y;
    } else {
      el.w = Math.max(240, el.w); el.h = Math.max(180, el.h);
    }
    for (const k of ['x', 'y', 'w', 'h']) el[k] = Math.round(el[k]);
    setTool('select');
    renderAll();
    openSandboxDialog({ x: el.x, y: el.y, w: el.w, h: el.h, draftId: el.id });
  } else if (d.kind === 'arrow') {
    const el = S.elements.get(d.id);
    const target = elementAt(e.clientX, e.clientY, el.id);
    if (target && target.type !== 'arrow' && target.type !== 'draw' && target.id !== el.from.id) el.to = { id: target.id };
    const a = endPoint(el.from), b = endPoint(el.to);
    S.elements.delete(el.id);
    if (a && b && Math.hypot(a.x - b.x, a.y - b.y) > 10) addElements([el]);
    setTool('select');
  } else if (d.kind === 'pen') {
    const el = S.elements.get(d.id);
    S.elements.delete(el.id);
    if (el && el.points.length >= 1) {
      if (el.points.length === 1) {
        const [x, y, p] = el.points[0];
        el.points.push([x, y, p ?? 0.5]);
      } else if (!d.straight && el.points.length > 6) {
        const tol = Math.min(0.6, 0.45 / Math.max(0.5, S.cam.z));
        const simplified = simplifyPoints(el.points, tol);
        if (simplified.length >= 2) el.points = simplified;
      }
      if (drawFillOf(el) !== 'none' && isClosedStroke(el.points, strokeSizeOf(el))) el.closed = true;
      const last = el.points[el.points.length - 1];
      S.lastDrawPoint = { x: last[0], y: last[1] };
      S.lastDrawTool = d.tool;
      addElements([el], false);
    }
    renderDrawPanel();
  } else if (d.kind === 'eraser') {
    renderEraserTrail([]);
    for (const id of d.marked) setErasingVisual(id, false);
    if (d.marked.size) {
      S.lastDrawPoint = null;
      deleteElements([...d.marked]);
    }
  } else if (d.kind === 'marquee') {
    $('#marquee').hidden = true;
    if (!d.moved && d.frame) S.selection = new Set([d.frame]);
    sendPresence();
  }
  scheduleRender();
});

stage.addEventListener('dblclick', (e) => {
  if (S.tool === 'pen' || S.tool === 'highlight' || S.tool === 'eraser') return;
  // The first click captured the pointer on the stage, so e.target is the stage: look at
  // what is actually under the pointer.
  const under = document.elementsFromPoint(e.clientX, e.clientY).find((t) => t.closest?.('.el, g[data-id]'));
  const n = under?.closest('.el, g[data-id]');
  if (n) { startEdit(n.dataset.id); return; }
  const w = toWorld(e.clientX, e.clientY);
  const el = newEl('text', { x: w.x, y: w.y - 14, w: 320, h: 30, fontSize: 20, text: '' });
  S.elements.set(el.id, el); renderAll();
  S.selection = new Set([el.id]);
  startEditNew(el);
});

stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01));
  else { S.cam.x -= e.deltaX; S.cam.y -= e.deltaY; applyCam(); }
}, { passive: false });

// ---------------------------------------------------------------------------- keyboard
const TOOL_KEYS = { v: 'select', h: 'hand', n: 'note', t: 'text', r: 'rect', o: 'ellipse', a: 'arrow', p: 'pen', d: 'pen', k: 'highlight', e: 'eraser', f: 'frame', s: 'sandbox', c: 'comment' };
addEventListener('keydown', (e) => {
  if (typeof handleCtxMenuKey === 'function' && handleCtxMenuKey(e)) return;
  if (S.editing || e.target.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], dialog')) return;
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (e.key === ' ' && !S.space) { S.space = true; stage.classList.add('panning', 'passive'); e.preventDefault(); return; }
  if (mod && e.key === '\\') { e.preventDefault(); toggleSidebar(); return; }
  if (mod && k === 'z') { e.preventDefault(); undoRedo(e.shiftKey); return; }
  if (mod && k === 'y') { e.preventDefault(); undoRedo(true); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicate([...S.selection]); return; }
  if (mod && k === 'a') { e.preventDefault(); S.selection = new Set(S.elements.keys()); renderSelection(); sendPresence(); return; }
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, 1.25); return; }
  if (mod && k === '-') { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, 0.8); return; }
  if (mod && k === '0') { e.preventDefault(); zoomAt(innerWidth / 2, innerHeight / 2, 1 / S.cam.z); return; }
  if (mod) return;
  if (e.shiftKey && (e.key === '!' || e.code === 'Digit1')) { fitTo(boundsOf([...S.elements.values()])); return; }
  if (e.key === '@' || (e.shiftKey && e.code === 'Digit2')) { e.preventDefault(); openTag([...S.selection]); return; }
  if ((e.key === 'Backspace' || e.key === 'Delete') && S.selection.size) { e.preventDefault(); deleteElements([...S.selection]); return; }
  if (e.key === 'Escape') {
    if (S.tourState?.active) { stopTour(); return; }
    if (closeChatPopovers()) return;
    if (agentsPopOpen) { closeAgentsPop(); return; }
    if (S.sandbox && !S.selection.size) { exitSandbox(); return; }
    S.selection.clear(); setTool('select'); renderSelection(); sendPresence();
    return;
  }
  if (k === 'g' && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    if (S.tourState?.active) stopTour(); else startTour();
    return;
  }
  if (e.key === 'Enter' && S.selection.size === 1) { e.preventDefault(); startEdit([...S.selection][0]); return; }
  if (S.tourState?.active && !S.selection.size && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    e.preventDefault();
    goTour(S.tourState.index + (e.key === 'ArrowRight' ? 1 : -1));
    return;
  }
  if (e.key.startsWith('Arrow') && S.selection.size) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    const snaps = snapshot([...S.selection]);
    for (const [id, s] of snaps) translate(S.elements.get(id), s, dx, dy);
    commitDiffs(snaps);
    return;
  }
  if (e.key === ']' && S.selection.size) { let z = maxZ(); updateElements([...S.selection], (el) => { el.z = ++z; }); return; }
  if (e.key === '[' && S.selection.size) { let z = minZ(); updateElements([...S.selection], (el) => { el.z = --z; }); return; }
  if ((e.key === '[' || e.key === ']') && !S.selection.size && (S.tool === 'pen' || S.tool === 'highlight')) {
    const mode = S.tool === 'highlight' ? 'highlight' : 'pen';
    const cur = DRAW_SIZE_KEYS.indexOf(S.drawStyle[mode].size || 'm');
    const next = Math.max(0, Math.min(DRAW_SIZE_KEYS.length - 1, cur + (e.key === ']' ? 1 : -1)));
    applyDrawStylePatch({ size: DRAW_SIZE_KEYS[next] });
    return;
  }
  if (TOOL_KEYS[k] && !e.altKey) setTool(TOOL_KEYS[k]);
});
addEventListener('keyup', (e) => {
  if (e.key === ' ') { S.space = false; if (S.tool !== 'hand' && !S.drag) stage.classList.remove('panning'); updatePassive(); }
});

// ---------------------------------------------------------------------------- clipboard & drop
const CLIP_PREFIX = 'jdraw-elements:';
function copySelection(ids) {
  const els = ids.map((id) => clone(S.elements.get(id))).filter(Boolean);
  if (!els.length) return;
  S.clipboard = els;
  copyText(CLIP_PREFIX + JSON.stringify(els));
  toast(`Copied ${els.length === 1 ? describe(els[0]) : `${els.length} elements`}`);
}
function cutSelection(ids) {
  const els = ids.map((id) => clone(S.elements.get(id))).filter(Boolean);
  if (!els.length) return;
  S.clipboard = els;
  copyText(CLIP_PREFIX + JSON.stringify(els));
  deleteElements(ids);
  toast(`Cut ${els.length === 1 ? describe(els[0]) : `${els.length} elements`}`);
}
addEventListener('copy', (e) => {
  if (S.editing || !S.selection.size || document.getSelection().toString()) return;
  e.preventDefault();
  const els = [...S.selection].map((id) => clone(S.elements.get(id))).filter(Boolean);
  S.clipboard = els;
  e.clipboardData.setData('text/plain', CLIP_PREFIX + JSON.stringify(els));
});
addEventListener('cut', (e) => {
  if (S.editing || !S.selection.size) return;
  e.preventDefault();
  const els = [...S.selection].map((id) => clone(S.elements.get(id))).filter(Boolean);
  S.clipboard = els;
  e.clipboardData.setData('text/plain', CLIP_PREFIX + JSON.stringify(els));
  deleteElements([...S.selection]);
});

const isMedia = (f) => /^(image|video|audio)\//.test(f.type);
async function uploadMedia(file, at) {
  toast(`Uploading ${file.name || 'file'}…`);
  const r = await fetch(`/api/assets?name=${encodeURIComponent(file.name || 'file')}`, { method: 'POST', body: file }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  const kind = file.type.split('/')[0];
  let w = 480, h = 320;
  if (kind === 'image') {
    const img = new Image(); img.src = r.url; await img.decode().catch(() => {});
    const scale = Math.min(1, 640 / (img.naturalWidth || 640));
    w = Math.round((img.naturalWidth || 480) * scale); h = Math.round((img.naturalHeight || 320) * scale);
  } else if (kind === 'video') {
    const v = document.createElement('video'); v.preload = 'metadata'; v.src = r.url;
    await new Promise((ok) => { v.onloadedmetadata = ok; v.onerror = ok; setTimeout(ok, 4000); });
    const vw = v.videoWidth || 1280, vh = v.videoHeight || 720, scale = Math.min(1, 720 / vw);
    w = Math.round(vw * scale); h = Math.round(vh * scale);
  } else { w = 360; h = 64; }
  const name = file.name && !/^image\.\w+$/.test(file.name) ? file.name : '';
  addElements([newEl(kind, { x: Math.round(at.x - w / 2), y: Math.round(at.y - h / 2), w, h, src: r.url, text: name, ...(kind === 'video' ? { controls: true } : {}) })]);
}
const viewCenter = () => toWorld(innerWidth / 2, innerHeight / 2);

// YouTube/Vimeo/Loom share links become their embeddable form.
function embedUrl(u) {
  try {
    const url = new URL(u);
    const yt = url.hostname.includes('youtube.com') ? url.searchParams.get('v') : url.hostname === 'youtu.be' ? url.pathname.slice(1) : null;
    if (yt) return `https://www.youtube.com/embed/${yt}`;
    if (url.hostname === 'vimeo.com' && /^\/\d+/.test(url.pathname)) return `https://player.vimeo.com/video${url.pathname}`;
    if (url.hostname.endsWith('loom.com') && url.pathname.startsWith('/share/')) return u.replace('/share/', '/embed/');
    return u;
  } catch { return u; }
}

function pasteTextAt(text, at, useCenter = false) {
  if (!text) return false;
  if (text.startsWith(CLIP_PREFIX)) {
    try {
      const els = JSON.parse(text.slice(CLIP_PREFIX.length));
      if (useCenter) pasteElementsAt(els, at);
      else copyElements(els, 32, 32);
      return true;
    } catch { toast('Could not paste'); return false; }
  }
  const c = at, t = text.trim();
  // A pasted link becomes a live embed; pasted HTML becomes a running artifact.
  if (/^https?:\/\/\S+$/.test(t)) {
    if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(t)) addElements([newEl('video', { x: Math.round(c.x - 320), y: Math.round(c.y - 180), w: 640, h: 360, src: t, controls: true })]);
    else addElements([newEl('embed', { x: Math.round(c.x - 512), y: Math.round(c.y - 360), w: 1024, h: 720, url: embedUrl(t), text: t })]);
    return true;
  }
  if (/^<(!doctype|html|svg|div|body|style|script|main|section)/i.test(t)) {
    addElements([newEl('html', { x: Math.round(c.x - 400), y: Math.round(c.y - 300), w: 800, h: 600, html: t, text: 'Pasted HTML' })]);
    return true;
  }
  addElements([newEl('note', { x: Math.round(c.x - 110), y: Math.round(c.y - 90), w: 220, h: 180, color: 'yellow', text })]);
  return true;
}
async function pasteAt(at) {
  let text = '';
  try { text = await navigator.clipboard.readText(); } catch {}
  if (text) return pasteTextAt(text, at, true);
  if (S.clipboard?.length) return pasteElementsAt(S.clipboard, at);
  toast('Nothing to paste');
}

addEventListener('paste', async (e) => {
  if (S.editing || e.target.closest?.('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]')) return;
  const files = [...e.clipboardData.files].filter(isMedia);
  if (files.length) { e.preventDefault(); for (const f of files) await uploadMedia(f, viewCenter()); return; }
  const text = e.clipboardData.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  pasteTextAt(text, viewCenter(), false);
});

stage.addEventListener('dragover', (e) => e.preventDefault());
stage.addEventListener('drop', async (e) => {
  e.preventDefault();
  const at = toWorld(e.clientX, e.clientY);
  const files = [...e.dataTransfer.files].filter(isMedia);
  if (!files.length && [...e.dataTransfer.files].length) toast('Drop images, videos or audio. For a folder or app, ask an agent to add it as an html artifact.');
  for (const f of files) await uploadMedia(f, at);
  const link = !files.length && e.dataTransfer.getData('text/uri-list');
  if (link) addElements([newEl('embed', { x: Math.round(at.x - 512), y: Math.round(at.y - 360), w: 1024, h: 720, url: embedUrl(link.split('\n')[0]), text: link.split('\n')[0] })]);
});

// ---------------------------------------------------------------------------- artifacts
// Artifacts take the pointer (so you can click, type and play in them) unless you're
// moving things around, panning, using another tool, or zoomed far out.
function updatePassive() {
  stage.classList.toggle('passive', !!S.drag || S.space || S.tool !== 'select' || S.cam.z < 0.3);
}
stage.addEventListener('pointerdown', () => requestAnimationFrame(updatePassive));
addEventListener('pointerup', () => requestAnimationFrame(updatePassive));

layer.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ax]'); if (!b) return;
  e.stopPropagation();
  const n = b.closest('.el'), el = S.elements.get(n.dataset.id); if (!el) return;
  const frame = n.querySelector('iframe, video, audio');
  if (b.dataset.ax === 'reload' && frame) { const src = artifactSrc(el); frame.src = el.type === 'embed' ? src : `${src}&r=${Date.now()}`; S.artifactErrors.delete(el.id); renderErrors(n, el.id); }
  if (b.dataset.ax === 'open') window.open(el.type === 'html' ? artifactSrc(el, true) : el.url || el.src, '_blank', 'noopener');
  if (b.dataset.ax === 'full') (frame || n).requestFullscreen?.();
});
layer.addEventListener('dblclick', (e) => { if (e.target.closest('[data-ax]')) e.stopPropagation(); }, true);

// Errors from running artifacts: shown on the artifact and reported to agents via canvas_read.
addEventListener('message', (e) => {
  const d = e.data;
  if (!d?.__canvasArtifact || e.origin !== artifactOrigin()) return;
  const id = String(d.id);
  if (!S.elements.has(id)) return;
  if (d.wheel) {
    const r = nodes.get(id)?.querySelector('iframe')?.getBoundingClientRect(); if (!r) return;
    return zoomAt(r.left + d.wheel.x * S.cam.z, r.top + d.wheel.y * S.cam.z, Math.exp(-d.wheel.dy * 0.01));
  }
  const list = S.artifactErrors.get(id) || [];
  if (d.level === 'error') { list.push(d.msg); S.artifactErrors.set(id, list.slice(-20)); renderErrors(nodes.get(id), id); }
  fetch(`/api/artifact-log?board=${BOARD}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, level: d.level, msg: d.msg }) }).catch(() => {});
});

addEventListener('resize', () => { sendPresence(); positionMentionUi(); positionCommentPopover(); positionTagComposer(); });

// ---------------------------------------------------------------------------- boot
(async () => {
  setTool('select');
  if (!BOARD) BOARD = (await fetch('/api/boards').then((r) => r.json())).default;
  document.title = `${BOARD} · jdraw`;
  await loadState();
  const lastChat = localStorage.getItem(`jdraw:lastChat:${BOARD}`);
  if (['expanded', 'minimized'].includes(preferences.chatStartup) && S.tasks.has(lastChat) && !S.tasks.get(lastChat).resolved) {
    openThread(lastChat, false, preferences.chatStartup === 'minimized');
  }
  const saved = localStorage.getItem(`cam:${BOARD}`);
  if (saved) { S.cam = JSON.parse(saved); applyCam(); }
  else fitTo(boundsOf([...S.elements.values()]), 1, false);
  connect();
  sendPresence();
  renderFeed();
  renderLayersBadge();
})();


// ---------------------------------------------------------------------------- tagging agents
function taggableAgents() {
  return [...new Set([...S.launchers, ...S.agents.map((a) => a.name)])].filter((n) => !isGenericAgent(n));
}
function matchAgents(query) {
  const q = String(query || '').toLowerCase();
  const all = taggableAgents();
  if (!q) return all;
  const prefix = [], contains = [];
  for (const name of all) {
    const low = name.toLowerCase(), alias = (AGENT_ALIASES[low] || '').toLowerCase();
    if (low.startsWith(q) || alias.startsWith(q)) prefix.push(name);
    else if (low.includes(q) || alias.includes(q)) contains.push(name);
  }
  return [...prefix, ...contains];
}
function mentions(text) {
  const known = new Set(taggableAgents().map((n) => n.toLowerCase()));
  const out = new Set();
  for (const m of String(text || '').matchAll(MENTION_RE)) {
    const name = m[2].toLowerCase();
    if (known.has(name) || name === 'any') out.add(name);
  }
  return out;
}
function pendingMentions(text, before, picked) {
  const old = mentions(before);
  const out = [];
  for (const agent of mentions(text)) if (!old.has(agent) || picked?.has(agent)) out.push(agent);
  return out;
}
function setTextWithMentions(node, text, wrapFlex = false) {
  const raw = String(text || '');
  const known = new Set(taggableAgents().map((n) => n.toLowerCase()));
  let hit = false;
  const html = esc(raw).replace(/(^|\s)(@([a-z0-9][\w-]*))/gi, (full, pre, tag, name) => {
    const low = name.toLowerCase();
    if (!known.has(low) && low !== 'any') return full;
    hit = true;
    return `${pre}<span class="mention" style="--mc:${agentColor(low)}">${tag}</span>`;
  });
  if (!hit) { node.textContent = raw; return; }
  node.innerHTML = wrapFlex ? `<span>${html}</span>` : html;
}

// Inline @agent autocomplete & tag-ready chip while editing canvas elements.
const M = { open: false, items: [], idx: 0, match: null, target: null, node: null, before: '', picked: new Set(), models: {}, modelAgent: null, modelMenuOpen: false, dismissed: false, leaveAsComment: false, mx: -1, my: -1 };
const mentionMenu = $('#mentionMenu'), mentionChip = $('#mentionChip'), mentionModelChip = $('#mentionModelChip'), mentionModelMenu = $('#mentionModelMenu'), mentionCommentChip = $('#mentionCommentChip');
addEventListener('pointerdown', (e) => { M.mx = e.clientX; M.my = e.clientY; }, true);

function closeMentionModelMenu() {
  M.modelMenuOpen = false;
  if (mentionModelMenu) mentionModelMenu.hidden = true;
}
function beginMentionEdit(target, node, before) {
  M.target = target; M.node = node; M.before = before; M.picked = new Set(); M.models = {}; M.modelAgent = null; M.dismissed = false; M.leaveAsComment = false;
  closeMentionMenu();
  closeMentionModelMenu();
  mentionChip.hidden = true;
  if (mentionModelChip) mentionModelChip.hidden = true;
  mentionCommentChip.hidden = true;
}
function endMentionEdit() {
  M.target = null; M.node = null; M.before = ''; M.picked.clear(); M.models = {}; M.modelAgent = null; M.dismissed = false; M.leaveAsComment = false;
  closeMentionMenu();
  closeMentionModelMenu();
  mentionChip.hidden = true;
  if (mentionModelChip) mentionModelChip.hidden = true;
  mentionCommentChip.hidden = true;
}
function closeMentionMenu() {
  M.open = false; M.items = []; M.idx = 0; M.match = null;
  mentionMenu.hidden = true;
}
function mentionAtCaret(target) {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount || !sel.isCollapsed || !target.contains(sel.anchorNode)) return null;
  let node = sel.anchorNode, offset = sel.anchorOffset;
  if (node.nodeType !== Node.TEXT_NODE) {
    const prev = offset > 0 ? node.childNodes[offset - 1] : null;
    if (prev?.nodeType !== Node.TEXT_NODE) return null;
    node = prev; offset = prev.data.length;
  }
  const before = node.data.slice(0, offset);
  const m = /(^|\s)@([a-z0-9_-]*)$/i.exec(before);
  if (!m) return null;
  // Guard against mid-word "@" split across adjacent text nodes (e.g. email).
  if (!m[1] && m.index === 0 && node.previousSibling?.nodeType === Node.TEXT_NODE && /\S$/.test(node.previousSibling.data)) return null;
  const query = m[2];
  return { node, atOffset: offset - query.length - 1, endOffset: offset, query };
}
function renderMentionMenu() {
  const hint = IS_MAC ? '⌘↵ start' : 'Ctrl↵ start';
  mentionMenu.innerHTML = M.items.map((name, i) => {
    const busy = [...S.tasks.values()].filter((t) => t.agent === name && ACTIVE.includes(t.status)).length;
    const meta = busy ? `${busy} working` : (i === M.idx ? '↵' : '');
    return `<button type="button" class="mention-item${i === M.idx ? ' on' : ''}" role="option" aria-selected="${i === M.idx}" data-agent="${esc(name)}" data-idx="${i}">${avatar(name)}<span class="m-name">@${esc(name)}</span>${meta ? `<span class="m-meta">${esc(meta)}</span>` : ''}</button>`;
  }).join('') + `<div class="mention-foot"><span>Tab / ↵ prefill</span><span>${hint}</span></div>`;
  mentionMenu.hidden = false;
  positionMentionUi();
}
function renderMentionSelection() {
  for (const b of mentionMenu.querySelectorAll('.mention-item')) {
    const on = Number(b.dataset.idx) === M.idx;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
    const name = b.dataset.agent;
    const busy = [...S.tasks.values()].filter((t) => t.agent === name && ACTIVE.includes(t.status)).length;
    if (!busy) {
      let meta = b.querySelector('.m-meta');
      if (on && !meta) { meta = document.createElement('span'); meta.className = 'm-meta'; meta.textContent = '↵'; b.append(meta); }
      else if (!on && meta) meta.remove();
    }
  }
}
function moveMention(delta) {
  if (!M.items.length) return;
  M.idx = (M.idx + delta + M.items.length) % M.items.length;
  renderMentionSelection();
}
function renderMentionModelMenu() {
  if (!M.modelMenuOpen || !M.modelAgent || !mentionModelMenu) return;
  const agent = M.modelAgent;
  const def = S.agentModels?.[agent] || '';
  const selected = agent in M.models ? M.models[agent] : def;
  const items = [{ id: '', label: `Harness default${!def ? ' (default)' : ''}` }];
  for (const m of S.availableModels?.[agent] || []) {
    items.push({ id: m.id, label: `${m.label || m.id}${def === m.id ? ' (default)' : ''}` });
  }
  mentionModelMenu.innerHTML = items.map((m) => {
    const on = m.id === selected;
    return `<button type="button" class="mention-item${on ? ' on' : ''}" role="option" aria-selected="${on}" data-mention-model="${esc(m.id)}"><span class="m-name">${esc(m.label)}</span>${on ? '<span class="m-check">✓</span>' : ''}</button>`;
  }).join('');
  mentionModelMenu.hidden = false;
  positionMentionUi();
}
function updateMentionChip() {
  if (!M.target || M.open) {
    mentionChip.hidden = true;
    if (mentionModelChip) mentionModelChip.hidden = true;
    closeMentionModelMenu();
    mentionCommentChip.hidden = true;
    return;
  }
  const agents = pendingMentions(M.target.innerText.replace(/\n$/, ''), M.before, M.picked);
  if (!agents.length) {
    mentionChip.hidden = true;
    if (mentionModelChip) mentionModelChip.hidden = true;
    closeMentionModelMenu();
    mentionCommentChip.hidden = true;
    return;
  }
  mentionChip.innerHTML = `${agents.map((a) => avatar(a)).join('')}<span>Start ${esc(agents.join(', '))}</span><kbd>${IS_MAC ? '⌘↵' : 'Ctrl↵'}</kbd>`;
  mentionChip.title = `Finish editing to start ${agents.join(', ')} right away`;
  mentionChip.hidden = false;
  const single = agents.length === 1 && S.launchers.includes(agents[0]) ? agents[0] : null;
  if (single && mentionModelChip) {
    M.modelAgent = single;
    const curModel = single in M.models ? M.models[single] : (S.agentModels?.[single] || '');
    mentionModelChip.innerHTML = `<span class="m-model-lbl">${esc(modelLabel(single, curModel))}</span><span class="m-chev">▾</span>`;
    mentionModelChip.title = `Choose model for @${single} (on the fly)`;
    mentionModelChip.hidden = false;
  } else {
    M.modelAgent = null;
    if (mentionModelChip) mentionModelChip.hidden = true;
    closeMentionModelMenu();
  }
  mentionCommentChip.innerHTML = `${commentAvatar()}<span>Leave comment</span>`;
  mentionCommentChip.title = 'Save as a canvas comment you can route to an agent later';
  mentionCommentChip.hidden = false;
  positionMentionUi();
}
function updateMentionUi() {
  if (!M.target) return;
  const match = !M.dismissed && mentionAtCaret(M.target);
  const items = match ? matchAgents(match.query) : [];
  if (!match || !items.length) { closeMentionMenu(); updateMentionChip(); return; }
  const sameQuery = M.open && M.match?.query === match.query && M.match?.atOffset === match.atOffset;
  M.open = true; M.match = match; M.items = items;
  M.idx = sameQuery && M.idx < items.length ? M.idx : 0;
  mentionChip.hidden = true;
  if (mentionModelChip) mentionModelChip.hidden = true;
  closeMentionModelMenu();
  mentionCommentChip.hidden = true;
  renderMentionMenu();
}
function positionMentionUi() {
  if (M.open && M.match && M.target) {
    let rect;
    try {
      const r = document.createRange();
      r.setStart(M.match.node, M.match.atOffset);
      r.setEnd(M.match.node, Math.min(M.match.endOffset, M.match.node.data.length));
      rect = r.getBoundingClientRect();
    } catch {}
    if (!rect || (!rect.width && !rect.height)) rect = M.target.getBoundingClientRect();
    const mw = mentionMenu.offsetWidth || 210, mh = mentionMenu.offsetHeight || 160;
    const left = Math.max(8, Math.min(rect.left, innerWidth - mw - 8));
    let top = rect.bottom + 6;
    if (top + mh > innerHeight - 8) top = Math.max(8, rect.top - mh - 6);
    mentionMenu.style.left = `${Math.round(left)}px`;
    mentionMenu.style.top = `${Math.round(top)}px`;
  }
  if (!mentionChip.hidden && M.node) {
    const rect = (M.target?.classList.contains('label') ? M.target : M.node).getBoundingClientRect();
    const cw = mentionChip.offsetWidth || 140, ch = mentionChip.offsetHeight || 28;
    const mw = (!mentionModelChip || mentionModelChip.hidden) ? 0 : (mentionModelChip.offsetWidth || 110) + 6;
    const ccw = mentionCommentChip.hidden ? 0 : (mentionCommentChip.offsetWidth || 126) + 6;
    const left = Math.max(8, Math.min(rect.left, innerWidth - cw - mw - ccw - 8));
    let top = rect.bottom + 8;
    if (top + ch > innerHeight - 8) top = Math.max(8, rect.top - ch - 8);
    mentionChip.style.left = `${Math.round(left)}px`;
    mentionChip.style.top = `${Math.round(top)}px`;
    let x = left + cw + 6;
    if (mentionModelChip && !mentionModelChip.hidden) {
      mentionModelChip.style.left = `${Math.round(x)}px`;
      mentionModelChip.style.top = `${Math.round(top)}px`;
      x += (mentionModelChip.offsetWidth || 110) + 6;
    }
    if (!mentionCommentChip.hidden) {
      mentionCommentChip.style.left = `${Math.round(x)}px`;
      mentionCommentChip.style.top = `${Math.round(top)}px`;
    }
    if (M.modelMenuOpen && mentionModelMenu && !mentionModelMenu.hidden && mentionModelChip) {
      const mRect = mentionModelChip.getBoundingClientRect();
      const mmw = mentionModelMenu.offsetWidth || 210, mmh = mentionModelMenu.offsetHeight || 180;
      const mLeft = Math.max(8, Math.min(mRect.left, innerWidth - mmw - 8));
      let mTop = mRect.bottom + 6;
      if (mTop + mmh > innerHeight - 8) mTop = Math.max(8, mRect.top - mmh - 6);
      mentionModelMenu.style.left = `${Math.round(mLeft)}px`;
      mentionModelMenu.style.top = `${Math.round(mTop)}px`;
    }
  }
}
function acceptMention(agent) {
  if (!M.open || !M.match || !agent) return;
  const { node, atOffset, endOffset } = M.match;
  const before = node.data.slice(0, atOffset);
  const after = node.data.slice(endOffset);
  const hasSpace = /^ /.test(after);
  const inserted = `@${agent}${hasSpace ? '' : ' '}`;
  node.data = before + inserted + after;
  const caret = before.length + agent.length + 2;
  const r = document.createRange();
  r.setStart(node, Math.min(caret, node.data.length));
  r.collapse(true);
  const sel = document.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  M.picked.add(agent.toLowerCase());
  M.dismissed = false;
  closeMentionMenu();
  updateMentionChip();
}
mentionMenu.addEventListener('mousedown', (e) => e.preventDefault());
mentionMenu.addEventListener('pointermove', (e) => {
  if (e.clientX === M.mx && e.clientY === M.my) return; // ignore synthetic move under stationary cursor
  M.mx = e.clientX; M.my = e.clientY;
  const b = e.target.closest('.mention-item'); if (!b) return;
  const i = Number(b.dataset.idx);
  if (i !== M.idx) { M.idx = i; renderMentionSelection(); }
});
mentionMenu.addEventListener('click', (e) => {
  const b = e.target.closest('.mention-item');
  if (b) acceptMention(b.dataset.agent);
});
mentionChip.addEventListener('mousedown', (e) => e.preventDefault());
mentionChip.addEventListener('click', () => { M.leaveAsComment = false; if (M.target) M.target.blur(); });
mentionModelChip?.addEventListener('mousedown', (e) => e.preventDefault());
mentionModelChip?.addEventListener('click', () => {
  if (!M.modelAgent) return;
  M.modelMenuOpen = !M.modelMenuOpen;
  if (M.modelMenuOpen) renderMentionModelMenu();
  else closeMentionModelMenu();
});
mentionModelMenu?.addEventListener('mousedown', (e) => e.preventDefault());
mentionModelMenu?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-mention-model]');
  if (!b || !M.modelAgent) return;
  M.models[M.modelAgent] = b.dataset.mentionModel;
  closeMentionModelMenu();
  updateMentionChip();
});
mentionCommentChip.addEventListener('mousedown', (e) => e.preventDefault());
mentionCommentChip.addEventListener('click', () => { M.leaveAsComment = true; if (M.target) M.target.blur(); });

// Writing "@codex @claude make this darker" in a note or text element tags ALL mentioned
// agents together in ONE shared collaborative session (or leaves one shared routable comment).
function tagFromMentions(el, before, picked, asComment = false, pickedModels = {}) {
  if (!el?.text || !S.elements.has(el.id)) return;
  const agents = pendingMentions(el.text, before, picked);
  if (!agents.length) return;
  const models = {};
  for (const a of agents) if (a in pickedModels) models[a] = pickedModels[a];
  const singleModel = agents.length === 1 && agents[0] in pickedModels ? { model: pickedModels[agents[0]] } : {};
  const modelsOpt = Object.keys(models).length ? { models } : {};
  if (asComment) createTask(agents, el.text, [el.id], false, false, undefined, { mode: 'comment', ...singleModel, ...modelsOpt });
  else createTask(agents, el.text, [el.id], true, false, undefined, { ...singleModel, ...modelsOpt });
}

async function createTask(agentOrAgents, prompt, targets, dispatch, open = false, access, opts = {}) {
  await sendChain; // your pending edits (e.g. the note you just tagged) must reach the server first
  const isComment = opts.mode === 'comment';
  const agents = Array.isArray(agentOrAgents)
    ? [...new Set(agentOrAgents.filter(Boolean))]
    : (agentOrAgents ? [agentOrAgents] : []);
  const primary = agents[0] || null;
  const r = await fetch(`/api/tasks?board=${BOARD}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent: primary,
      ...(agents.length ? { agents } : {}),
      prompt,
      targets,
      dispatch: isComment ? false : dispatch,
      ...(access ? { access } : {}),
      ...('model' in opts ? { model: opts.model } : {}),
      ...(opts.models && Object.keys(opts.models).length ? { models: opts.models } : {}),
      ...(isComment ? { mode: 'comment' } : {}),
      ...(opts.anchor ? { anchor: opts.anchor } : {}),
    }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  S.tasks.set(r.id, r);
  renderTasks();
  renderAgents();
  renderCommentPins();
  refreshWorking();
  for (const id of r.targets || []) { const el = S.elements.get(id), n = nodes.get(id); if (el && n) renderTaskPill(n, el); }
  if (isComment) {
    toast(agents.length > 1 ? `Comment posted for ${agents.map((a) => `@${a}`).join(', ')}` : 'Comment posted', () => openCommentPopover(r.id));
    if (opts.openPopover) openCommentPopover(r.id);
  } else {
    const label = sessionName(r);
    toast(dispatch ? `Started ${label}.` : `Queued for ${label}. Ask it to check its canvas tasks.`, () => openThread(r.id));
    if (open) openThread(r.id);
  }
  return r;
}
async function routeTask(id, agentOrAgents, access, prompt, modelOrModels, opts = {}) {
  const agents = Array.isArray(agentOrAgents)
    ? [...new Set(agentOrAgents.filter(Boolean))]
    : (agentOrAgents ? [agentOrAgents] : []);
  const primary = agents[0] || null;
  const isModelsMap = modelOrModels && typeof modelOrModels === 'object';
  const r = await fetch(`/api/tasks/${id}/route?board=${BOARD}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      agent: primary,
      agents,
      ...(access ? { access } : {}),
      ...(isModelsMap ? { models: modelOrModels } : (modelOrModels !== undefined ? { model: modelOrModels } : {})),
      ...(prompt ? { prompt } : {}),
      ...(opts.add ? { add: true } : {}),
    }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  S.tasks.set(r.id, r);
  renderTasks();
  renderAgents();
  renderCommentPins();
  refreshWorking();
  for (const tid of r.targets || []) { const el = S.elements.get(tid), n = nodes.get(tid); if (el && n) renderTaskPill(n, el); }
  if (S.commentPop?.id === r.id) renderCommentPopover();
  if (S.thread === r.id) renderThread();
  const label = opts.add && agents.length ? `Added ${agents.map((a) => `@${a}`).join(', ')} to thread` : `Sent to ${sessionName(r)}`;
  toast(label, () => openThread(r.id));
  return r;
}
async function resolveTask(id, resolved = true) {
  const r = await fetch(`/api/tasks/${id}/resolve?board=${BOARD}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resolved }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  S.tasks.set(r.id, r);
  if (resolved && S.commentPop?.id === id) closeCommentPopover();
  renderTasks();
  renderCommentPins();
  for (const tid of r.targets || []) { const el = S.elements.get(tid), n = nodes.get(tid); if (el && n) renderTaskPill(n, el); }
  if (resolved) toast('Comment resolved · Undo', () => resolveTask(id, false));
  else toast('Comment reopened');
  return r;
}
async function sendMessage(id, text) {
  const r = await fetch(`/api/tasks/${id}/messages?board=${BOARD}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) toast(r.error);
}

const fallbackSessionName = (t) => {
  const list = taskAgents(t);
  if (!list.length) return 'Comment';
  if (list.length === 1) return `${list[0]} #${t.n || 1}`;
  return list.join(' + ');
};
const hasGeneratedTitle = (t) => !!(t?.titleState === 'named' && t.title && t.title.trim());
const sessionName = (t) => (hasGeneratedTitle(t) ? t.title : fallbackSessionName(t));
const sessionSubMeta = (t) => {
  const list = taskAgents(t);
  if (!list.length) return 'Comment';
  if (list.length > 1) return list.join(' + ');
  return t.model ? `${list[0]} · ${modelLabel(list[0], t.model)}` : list[0];
};
const ACTIVE = ['queued', 'running', 'waiting'];
const STATUS = { comment: 'comment', queued: 'starting…', running: 'working…', waiting: 'needs you', done: 'done', failed: 'failed', cancelled: 'stopped' };

function relTime(ts) {
  const s = Math.max(0, Math.round((Date.now() - (ts || Date.now())) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}
function autoGrow(ta) {
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(132, Math.max(24, ta.scrollHeight))}px`;
}
function shortToastText(text) {
  return String(text || '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (u) => u.slice(0, 8))
    .replace(/\s+/g, ' ')
    .slice(0, 96);
}
function taskWorldPoint(t) {
  const els = (t.targets || []).map((id) => S.elements.get(id)).filter(Boolean);
  if (els.length) {
    const first = els[0];
    if (t.anchor && Number.isFinite(t.anchor.dx) && Number.isFinite(t.anchor.dy) && first.x != null) {
      return { x: first.x + t.anchor.dx, y: first.y + t.anchor.dy };
    }
    const b = boundsOf(els);
    if (b) return { x: b.x + b.w - 4, y: b.y + 4 };
  }
  if (t.anchor && Number.isFinite(t.anchor.x)) return { x: t.anchor.x, y: t.anchor.y };
  return null;
}

let tagDefaultImplicit = false;
let tagAgents = [], tagModels = {}, tagTargets = [], tagAnchor = null, tagOpen = false;
const tagComposer = $('#tagDialog');
let composerPinNode = null;

function composerWorldPoint() {
  const els = tagTargets.map((id) => S.elements.get(id)).filter(Boolean);
  if (els.length) {
    const first = els[0];
    if (tagAnchor && Number.isFinite(tagAnchor.dx) && Number.isFinite(tagAnchor.dy) && first.x != null) {
      return { x: first.x + tagAnchor.dx, y: first.y + tagAnchor.dy };
    }
    const b = boundsOf(els);
    if (b) return { x: b.x + b.w - 4, y: b.y + 4 };
  }
  return tagAnchor || viewCenter();
}
function syncComposerTargetOutline() {
  for (const n of nodes.values()) n.classList.remove('comment-target');
  if (!tagOpen) return;
  for (const id of tagTargets) nodes.get(id)?.classList.add('comment-target');
}
function effectiveTagAgents() {
  const prompt = $('#tagPrompt')?.value || '';
  const fromText = [...mentions(prompt)].filter((a) => S.launchers.includes(a));
  const out = tagDefaultImplicit && fromText.length ? [] : [...tagAgents];
  for (const a of fromText) if (!out.includes(a)) out.push(a);
  return out;
}
function renderComposerPin() {
  if (composerPinNode) { composerPinNode.remove(); composerPinNode = null; }
  syncComposerTargetOutline();
  if (!tagOpen || !commentsLayer) return;
  const pt = composerWorldPoint();
  const active = effectiveTagAgents();
  composerPinNode = document.createElement('div');
  composerPinNode.className = `composer-pin${active.length > 1 ? ' multi' : ''}`;
  composerPinNode.style.left = `${pt.x}px`;
  composerPinNode.style.top = `${pt.y}px`;
  composerPinNode.innerHTML = active.length ? avatarCluster(active) : avatar('you');
  commentsLayer.append(composerPinNode);
}
function positionTagComposer() {
  if (!tagOpen || tagComposer.hidden) return;
  const pt = composerWorldPoint();
  const px = S.cam.x + pt.x * S.cam.z;
  const py = S.cam.y + pt.y * S.cam.z;
  const w = tagComposer.offsetWidth || 320, h = tagComposer.offsetHeight || 110;
  const pinOffset = Math.max(38, (composerPinNode?.offsetWidth || 30) + 10);
  let left = px + pinOffset;
  if (left + w > innerWidth - 12) left = Math.max(12, px - w - 12);
  left = Math.max(sidebarInset() + 10, Math.min(left, innerWidth - w - 12));
  let top = py - 30;
  if (top + h > innerHeight - 12) top = Math.max(12, innerHeight - h - 12);
  top = Math.max(12, top);
  tagComposer.style.left = `${Math.round(left)}px`;
  tagComposer.style.top = `${Math.round(top)}px`;
}
function closeTagComposer() {
  if (!tagOpen) return;
  tagOpen = false;
  tagAgents = [];
  tagModels = {};
  tagComposer.hidden = true;
  if (composerPinNode) { composerPinNode.remove(); composerPinNode = null; }
  syncComposerTargetOutline();
}
function syncTagModelUi() {
  const row = $('#tagModelRow');
  const sel = $('#tagModel');
  const multi = $('#tagModelsMulti');
  if (!row || !sel) return;
  const agents = effectiveTagAgents();
  const continuing = !!$('#tagSession')?.value;
  if (!agents.length || continuing) {
    row.hidden = true;
    if (multi) { multi.hidden = true; multi.innerHTML = ''; }
    return;
  }
  for (const a of agents) {
    if (!(a in tagModels)) tagModels[a] = S.agentModels?.[a] || '';
  }
  if (agents.length === 1) {
    const agent = agents[0];
    if (multi) { multi.hidden = true; multi.innerHTML = ''; }
    sel.innerHTML = modelOptionsHtml(agent, tagModels[agent], { showDefaultTag: true });
    sel.value = tagModels[agent];
    row.hidden = false;
    return;
  }
  row.hidden = true;
  if (multi) {
    multi.innerHTML = agents.map((agent) => `
      <div class="cb-model-row">
        <span class="cb-model-agent">${avatar(agent)}@${esc(agent)}</span>
        <select class="cb-model-select" data-tag-model-agent="${esc(agent)}" aria-label="${esc(agent)} model">${modelOptionsHtml(agent, tagModels[agent], { showDefaultTag: true })}</select>
      </div>`).join('');
    for (const agent of agents) {
      const s = multi.querySelector(`[data-tag-model-agent="${CSS.escape(agent)}"]`);
      if (s) s.value = tagModels[agent];
    }
    multi.hidden = false;
  }
}
function syncTagComposerUi() {
  const token = $('#tagToken');
  if (tagAgents.length) {
    token.hidden = false;
    token.innerHTML = tagAgents.map((a) =>
      `<span class="cb-token">${avatar(a)}<span>@${esc(a)}</span><button type="button" data-remove-agent="${esc(a)}" aria-label="Remove @${esc(a)}" title="Remove @${esc(a)}">×</button></span>`,
    ).join('');
  } else {
    token.hidden = true;
    token.innerHTML = '';
  }
  const active = effectiveTagAgents();
  for (const b of $('#tagAgents').children) {
    const on = tagAgents.includes(b.dataset.agent);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  syncTagModelUi();
  const hasText = !!$('#tagPrompt').value.trim();
  const continuing = !!$('#tagSession').value;
  const commentBtn = $('#tagComment');
  const sendBtn = $('#tagSend');
  if (active.length) {
    commentBtn.hidden = true;
    sendBtn.hidden = false;
    sendBtn.disabled = !hasText;
    const label = active.join(', ');
    sendBtn.title = continuing ? 'Reply in session (↵)' : `Send to ${label} (↵)`;
    sendBtn.setAttribute('aria-label', sendBtn.title);
  } else {
    commentBtn.hidden = false;
    commentBtn.disabled = !hasText;
    sendBtn.hidden = true;
  }
  renderComposerPin();
}
function fillSessions() {
  const sel = $('#tagSession');
  const row = $('#tagSessionRow');
  if (tagAgents.length !== 1) {
    sel.innerHTML = '<option value=""></option>';
    row.hidden = true;
    syncTagComposerUi();
    return;
  }
  const single = tagAgents[0];
  const mine = [...S.tasks.values()].filter((t) => taskAgents(t).length === 1 && t.agent === single && t.status !== 'comment').sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12);
  sel.innerHTML = `<option value="">New ${esc(single)} session</option>` + mine.map((t) =>
    `<option value="${esc(t.id)}">${hasGeneratedTitle(t)
      ? `Continue ${esc(sessionName(t))} (${STATUS[t.status] || t.status})`
      : `Continue ${esc(sessionName(t))}: ${esc(t.title)} (${STATUS[t.status] || t.status})`}</option>`).join('');
  row.hidden = mine.length === 0;
  syncTagComposerUi();
}
function openTag(ids, agent = null, opts = {}) {
  tagDefaultImplicit = !agent && !opts.comment && !!preferences.defaultAgent;
  if (tagDefaultImplicit) agent = preferredAgent();
  if (typeof closeAgentsPop === 'function') closeAgentsPop();
  closeCommentPopover();
  tagTargets = ids.filter((id) => S.elements.has(id));
  tagAnchor = opts.anchor || (!tagTargets.length ? viewCenter() : null);
  tagAgents = Array.isArray(agent) ? [...new Set(agent.filter(Boolean))] : (agent ? [agent] : []);
  tagModels = {};
  for (const a of tagAgents) tagModels[a] = S.agentModels?.[a] || '';
  tagOpen = true;
  const box = $('#tagAgents');
  box.innerHTML = '';
  for (const name of S.launchers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.agent = name;
    b.className = `tagagent${tagAgents.includes(name) ? ' on' : ''}`;
    b.setAttribute('aria-pressed', String(tagAgents.includes(name)));
    const sm = S.titleModels[name];
    b.title = sm ? `@${name} · click to toggle · auto-named by ${sm}` : `@${name} · click to toggle`;
    b.setAttribute('aria-label', name);
    b.innerHTML = `${avatar(name)}<span class="sr-only">${esc(name)}</span>`;
    b.onclick = () => {
      if (tagDefaultImplicit && !tagAgents.includes(name)) tagAgents = [];
      tagDefaultImplicit = false;
      if (tagAgents.includes(name)) {
        tagAgents = tagAgents.filter((a) => a !== name);
      } else {
        tagAgents = [...tagAgents, name];
        if (!(name in tagModels)) tagModels[name] = S.agentModels?.[name] || '';
      }
      fillSessions();
      positionTagComposer();
      $('#tagPrompt').focus();
    };
    box.append(b);
  }
  $('#tagTargets').textContent = tagTargets.length
    ? `On ${tagTargets.length === 1 ? describe(S.elements.get(tagTargets[0])) : `${tagTargets.length} selected elements`}`
    : opts.anchor
      ? 'Comment on canvas'
      : 'Comment on board';
  const ta = $('#tagPrompt');
  ta.value = '';
  autoGrow(ta);
  fillSessions();
  tagComposer.hidden = false;
  renderComposerPin();
  positionTagComposer();
  ta.focus();
}
function submitTagComposer(forceComment = false) {
  const prompt = $('#tagPrompt').value.trim();
  if (!prompt) { $('#tagPrompt').focus(); return; }
  const targets = [...tagTargets];
  const anchor = tagAnchor || (!targets.length ? viewCenter() : undefined);
  const existing = $('#tagSession').value;
  const agents = forceComment ? [] : effectiveTagAgents();
  const chosenModels = {};
  for (const a of agents) chosenModels[a] = a in tagModels ? tagModels[a] : (S.agentModels?.[a] || '');
  closeTagComposer();
  if (!agents.length) {
    createTask(null, prompt, targets, false, false, undefined, { mode: 'comment', anchor, openPopover: false });
    return;
  }
  if (existing && agents.length === 1) {
    const extra = targets.length ? `\n\n(Look at: ${targets.map((id) => `${id} ${describe(S.elements.get(id))}`).join(', ')})` : '';
    sendMessage(existing, prompt + extra);
    openThread(existing);
  } else {
    const singleModelOpt = agents.length === 1 ? { model: chosenModels[agents[0]] } : {};
    createTask(agents, prompt, targets, true, true, undefined, { anchor, ...singleModelOpt, models: chosenModels });
  }
}
$('#tagModel')?.addEventListener('change', (e) => {
  const active = effectiveTagAgents();
  if (active.length === 1) tagModels[active[0]] = e.target.value;
});
$('#tagModelsMulti')?.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-tag-model-agent]');
  if (sel) tagModels[sel.dataset.tagModelAgent] = sel.value;
});
$('#tagToken').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-agent]');
  if (btn) {
    const rm = btn.dataset.removeAgent;
    tagAgents = tagAgents.filter((a) => a !== rm);
    fillSessions();
    positionTagComposer();
    $('#tagPrompt').focus();
  }
});
$('#tagSession').addEventListener('change', syncTagComposerUi);
$('#tagClose').addEventListener('click', closeTagComposer);
$('#tagComment').addEventListener('click', () => submitTagComposer(true));
$('#tagForm').addEventListener('submit', (e) => { e.preventDefault(); submitTagComposer(!effectiveTagAgents().length); });
$('#tagPrompt').addEventListener('input', () => { autoGrow($('#tagPrompt')); syncTagComposerUi(); positionTagComposer(); });
$('#tagPrompt').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeTagComposer(); return; }
  if (e.key === 'Backspace' && !$('#tagPrompt').value && tagAgents.length) {
    e.preventDefault(); tagAgents = tagAgents.slice(0, -1); fillSessions(); positionTagComposer(); return;
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    submitTagComposer(e.altKey || !effectiveTagAgents().length);
  }
});
tagComposer.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeTagComposer(); }
});
addEventListener('pointerdown', (e) => {
  if (!tagOpen) return;
  if (e.target.closest('#tagDialog, #tagBtn, [data-act="tag"]')) return;
  closeTagComposer();
}, true);

// ---- Agent permissions & default model settings modal (from dashboard rail & agents popover) ----
const SHIELD_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z"/></svg>';
const rowSavedTimers = new Map();
const rowSavedUntil = new Map();
function flashRowSaved(agent) {
  rowSavedUntil.set(agent, Date.now() + 1600);
  const badge = $(`[data-row-saved="${CSS.escape(agent)}"]`);
  if (badge) badge.classList.add('show');
  clearTimeout(rowSavedTimers.get(agent));
  rowSavedTimers.set(agent, setTimeout(() => {
    rowSavedUntil.delete(agent);
    $(`[data-row-saved="${CSS.escape(agent)}"]`)?.classList.remove('show');
  }, 1600));
}
function renderSettingsDialog() {
  const list = $('#settingsList');
  if (!list) return;
  list.innerHTML = S.launchers.map((name) => {
    const access = S.agentAccess[name] || S.defaultAccess || 'full';
    const defModel = S.agentModels?.[name] || '';
    const sm = S.titleModels[name];
    const desc = access === 'canvas' ? 'Canvas tools & read-only files' : 'Shell, web, files & canvas';
    return `<div class="settings-row" data-settings-agent="${esc(name)}">
      <div class="settings-agent">
        ${avatar(name)}
        <div class="settings-agent-info">
          <div class="settings-agent-name"><span>${esc(name)}</span></div>
          <div class="settings-agent-desc">${desc}${sm ? ` · Auto-titles via ${esc(sm)}` : ''}</div>
        </div>
      </div>
      <div class="settings-right">
        <span class="row-saved${(rowSavedUntil.get(name) || 0) > Date.now() ? ' show' : ''}" data-row-saved="${esc(name)}">Saved</span>
        <label class="settings-model-wrap">
          <span class="settings-model-lbl">Default</span>
          <select class="settings-model" data-default-model aria-label="${esc(name)} default model">${modelOptionsHtml(name, defModel, { showDefaultTag: false })}</select>
        </label>
        <div class="perm-seg" role="group" aria-label="${esc(name)} permissions">
          <button type="button" data-access="full" class="${access === 'full' ? 'on' : ''}" aria-pressed="${access === 'full'}">${SHIELD_SVG}<span>Full access</span></button>
          <button type="button" data-access="canvas" class="${access === 'canvas' ? 'on' : ''}" aria-pressed="${access === 'canvas'}">Canvas only</button>
        </div>
      </div>
    </div>`;
  }).join('');
  for (const name of S.launchers) {
    const sel = list.querySelector(`[data-settings-agent="${CSS.escape(name)}"] [data-default-model]`);
    if (sel) sel.value = S.agentModels?.[name] || '';
  }
}
async function openSettings() {
  closeTagComposer();
  closeCommentPopover();
  const r = await fetch('/api/settings').then((x) => x.json()).catch(() => null);
  if (r?.agentAccess) S.agentAccess = r.agentAccess;
  if (r?.agentModels) S.agentModels = r.agentModels;
  if (r?.availableModels) S.availableModels = r.availableModels;
  if (r?.titleModels) S.titleModels = r.titleModels;
  if (r?.launchers) S.launchers = r.launchers;
  renderSettingsDialog();
  renderGeneralSettings();
  selectSettingsTab('general');
  $('#settingsDialog').showModal();
}
function selectSettingsTab(name) {
  for (const tab of document.querySelectorAll('[data-settings-tab]')) {
    const active = tab.dataset.settingsTab === name;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
  }
}
function renderGeneralSettings() {
  const select = $('#defaultAgent');
  select.innerHTML = S.launchers.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('') || '<option value="">No agents configured</option>';
  select.value = preferredAgent() || '';
  select.disabled = !S.launchers.length;
  for (const button of document.querySelectorAll('[data-chat-startup]')) {
    button.setAttribute('aria-pressed', String(button.dataset.chatStartup === (preferences.chatStartup === 'minimized' ? 'minimized' : 'expanded')));
  }
  $('#startupPreview').hidden = true;
}
$('.settings-tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-settings-tab]');
  if (tab) selectSettingsTab(tab.dataset.settingsTab);
});
$('.settings-tabs').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const name = event.key === 'Home' ? 'general' : event.key === 'End' ? 'agents' : event.target.dataset.settingsTab === 'general' ? 'agents' : 'general';
  selectSettingsTab(name);
  $(`[data-settings-tab="${name}"]`).focus();
});
$('#defaultAgent').onchange = (event) => savePreference('defaultAgent', event.target.value);
for (const button of document.querySelectorAll('[data-chat-startup]')) {
  button.onclick = () => savePreference('chatStartup', button.dataset.chatStartup);
}
$('#previewStartup').onclick = () => {
  const preview = $('#startupPreview');
  const minimized = preferences.chatStartup === 'minimized';
  preview.innerHTML = `<strong>Chat with ${esc(preferredAgent() || 'an agent')}</strong>${minimized ? '<span> ↗</span>' : '<p>What would you like to work on?</p><div class="preview-composer">Write a message…</div>'}`;
  preview.classList.toggle('minimized', minimized);
  preview.hidden = false;
};
$('#settingsBtn').onclick = openSettings;
$('#settingsList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-access]');
  if (!btn) return;
  const row = btn.closest('[data-settings-agent]');
  const agent = row?.dataset.settingsAgent;
  const access = btn.dataset.access;
  if (!agent || !access) return;
  S.agentAccess[agent] = access;
  renderSettingsDialog();
  const r = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentAccess: { [agent]: access } }),
  }).then((x) => x.json()).catch((err) => ({ error: err.message }));
  if (r.error) return toast(r.error);
  if (r.agentAccess) S.agentAccess = r.agentAccess;
  if (r.agentModels) S.agentModels = r.agentModels;
  renderSettingsDialog();
  flashRowSaved(agent);
});
$('#settingsList').addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-default-model]');
  if (!sel) return;
  const row = sel.closest('[data-settings-agent]');
  const agent = row?.dataset.settingsAgent;
  if (!agent) return;
  const model = sel.value;
  S.agentModels[agent] = model;
  const r = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentModels: { [agent]: model } }),
  }).then((x) => x.json()).catch((err) => ({ error: err.message }));
  if (r.error) return toast(r.error);
  if (r.agentModels) S.agentModels = r.agentModels;
  if (r.availableModels) S.availableModels = r.availableModels;
  renderSettingsDialog();
  flashRowSaved(agent);
});

// Unread = agent messages you haven't seen in the thread view.
const seen = JSON.parse(localStorage.getItem('jdraw:seen') || '{}');
const unread = (t) => t.messages.filter((m) => m.from !== 'you' && m.ts > (seen[t.id] || 0)).length;
function markSeen(t) { seen[t.id] = Math.max(...t.messages.map((m) => m.ts), 0); localStorage.setItem('jdraw:seen', JSON.stringify(seen)); }

function onTask(task, created) {
  const prev = S.tasks.get(task.id);
  S.tasks.set(task.id, task);
  const last = task.messages[task.messages.length - 1];
  const prevLast = prev?.messages?.[prev.messages.length - 1];
  const openHere = S.thread === task.id && chatLayout !== 'compact' && !$('#thread').hidden;
  if (last && last.id !== prevLast?.id && last.from !== 'you' && !openHere) {
    toast(`${sessionName(task)}: ${shortToastText(last.text)}`, () => openThread(task.id));
  } else if (prev && prev.status !== task.status && task.status === 'waiting' && !openHere) toast(`${sessionName(task)} needs you`, () => openThread(task.id));
  if (created && task.by !== 'you') toast(`${task.by} started ${sessionName(task)}`, () => openThread(task.id));
  renderTasks();
  renderAgents();
  renderCommentPins();
  refreshWorking();
  if ([...S.elements.values()].some(isSandbox)) scheduleRender();
  if (S.thread === task.id) renderThread();
  else if (S.thread) { renderChatTabs(); renderChatSwitcher(); }
  if (S.commentPop?.id === task.id) renderCommentPopover();
  for (const id of task.targets) { const el = S.elements.get(id), n = nodes.get(id); if (el && n) renderTaskPill(n, el); }
}

function onTaskDeleted(id) {
  S.tasks.delete(id);
  chatOpenTabs = chatOpenTabs.filter((tid) => tid !== id);
  if (S.commentPop?.id === id) closeCommentPopover();
  if (S.thread === id) {
    const next = chatOpenTabs.find((tid) => S.tasks.has(tid));
    if (next) openThread(next, false);
    else closeThread();
  } else if (S.thread) {
    renderChatTabs();
    renderChatSwitcher();
  }
  renderTasks();
  renderAgents();
  renderCommentPins();
  refreshWorking();
  for (const [eid, n] of nodes) { const el = S.elements.get(eid); if (el) renderTaskPill(n, el); }
}

// Active/recent agent session status pill on an element (comments render as Figma-style pins instead).
function renderTaskPill(n, el) {
  const on = [...S.tasks.values()].filter((t) => !t.resolved && t.status !== 'comment' && t.targets.includes(el.id));
  const active = on.filter((t) => ACTIVE.includes(t.status));
  const task = active.sort((a, b) => b.updatedAt - a.updatedAt)[0] || on.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  let pill = n.querySelector('.taskpill');
  const recent = task && (ACTIVE.includes(task.status) || Date.now() - (task.endedAt || task.updatedAt) < 10 * 60000);
  if (!recent) { pill?.remove(); return; }
  if (!pill) { pill = document.createElement('span'); n.append(pill); }
  const agents = taskAgents(task);
  pill.className = `taskpill s-${task.status}${agents.length > 1 ? ' multi' : ''}`;
  pill.onclick = (e) => { e.stopPropagation(); openThread(task.id); };
  pill.title = `${hasGeneratedTitle(task) ? `${sessionName(task)} (${task.agent})` : `${sessionName(task)}: ${task.title}`}${task.titleModel ? ` (titled by ${task.titleModel})` : ''}\nClick to open the conversation`;
  const more = active.length > 1 ? ` +${active.length - 1}` : '';
  const activeHere = activeParticipants(task);
  const statusTxt = agents.length > 1 && activeHere.length
    ? `${activeHere.length}/${agents.length} ${STATUS[task.status]}`
    : STATUS[task.status];
  pill.innerHTML = `${taskAvatar(task)}<span class="tp-name">${esc(sessionName(task))}</span> · ${statusTxt}${more}${unread(task) ? '<b class="dot"></b>' : ''}`;
}

// Figma-style comment pins on the canvas (both free-canvas comments and element comments).
function renderCommentPins() {
  if (!commentsLayer) return;
  const pinned = [...S.tasks.values()].filter((t) => {
    if (t.resolved) return false;
    const hasTargets = (t.targets || []).some((id) => S.elements.has(id));
    if (t.status === 'comment') return hasTargets || !!t.anchor;
    return !!t.anchor && !hasTargets;
  });
  const keep = new Set(pinned.map((t) => t.id));
  for (const child of [...commentsLayer.children]) {
    if (child.classList.contains('composer-pin')) continue;
    if (!keep.has(child.dataset.task)) child.remove();
  }
  for (const t of pinned) {
    const pt = taskWorldPoint(t);
    if (!pt) continue;
    let pin = commentsLayer.querySelector(`.comment-pin[data-task="${CSS.escape(t.id)}"]`);
    if (!pin) {
      pin = document.createElement('button');
      pin.type = 'button';
      pin.dataset.task = t.id;
      pin.onclick = (e) => { e.stopPropagation(); openCommentPopover(t.id); };
      commentsLayer.append(pin);
    }
    const isComment = t.status === 'comment';
    const agents = taskAgents(t);
    const isMulti = agents.length > 1;
    pin.className = `comment-pin s-${t.status}${isMulti ? ' multi' : ''}${S.commentPop?.id === t.id ? ' open' : ''}${t.resolved ? ' resolved' : ''}`;
    pin.style.left = `${pt.x}px`;
    pin.style.top = `${pt.y}px`;
    const firstMsg = t.messages[0];
    const authorLabel = agents.length && !isComment ? sessionName(t) : 'You';
    const meta = isComment
      ? (agents.length ? `For ${agents.map((a) => `@${a}`).join(', ')}` : 'Comment')
      : `${sessionName(t)} · ${STATUS[t.status] || t.status}`;
    const label = `${meta}${hasGeneratedTitle(t) ? '' : `: ${t.title}`}${t.titleModel ? ` (${t.titleModel})` : ''}`;
    pin.title = label;
    pin.setAttribute('aria-label', label);
    let badge = '';
    if (t.status === 'running' || t.status === 'queued') badge = '<span class="pin-badge b-running"></span>';
    else if (t.status === 'waiting') badge = '<span class="pin-badge b-waiting"></span>';
    else if (t.status === 'done') badge = '<span class="pin-badge b-done">✓</span>';
    else if (t.status === 'failed') badge = '<span class="pin-badge b-failed">!</span>';
    else if (t.messages.length > 1) badge = `<span class="pin-badge">${t.messages.length}</span>`;
    const pinAv = agents.length ? avatarCluster(agents) : avatar('you');
    let statusLine = '';
    if (!isComment && isMulti) {
      statusLine = `<div class="pin-preview-agents">${agents.map((a) => {
        const st = participantStatus(t, a);
        return `<span class="pin-preview-agent s-${esc(st)}">${avatar(a)}<span>${esc(a)}</span><span class="ev-dot"></span></span>`;
      }).join('')}</div>`;
    } else if (!isComment && agents.length) {
      statusLine = `<div class="pin-preview-status">${avatar(agents[0])}<span>${esc(sessionName(t))} · ${esc(STATUS[t.status] || t.status)}</span>${modelBadgeHtml(t)}</div>`;
    } else if (isComment && agents.length) {
      statusLine = `<div class="pin-preview-status">${avatarCluster(agents)}<span>Tagged ${esc(agents.map((a) => `@${a}`).join(', '))} · click to route</span></div>`;
    }
    pin.innerHTML = `${pinAv}${badge}<span class="pin-preview">
      <span class="pin-preview-head"><b>${esc(authorLabel)}</b><time>${esc(relTime(firstMsg?.ts || t.createdAt))}</time></span>
      <span class="pin-preview-body">${esc(firstMsg?.text || t.title)}</span>
      ${statusLine}
    </span>`;
  }
}

// ---- Figma-style comment thread popover (#commentPopover) ----
const commentPopover = $('#commentPopover');
function commentScreenPoint(t) {
  const pt = taskWorldPoint(t);
  if (pt) return { x: S.cam.x + pt.x * S.cam.z, y: S.cam.y + pt.y * S.cam.z };
  return { x: innerWidth / 2, y: innerHeight / 2 };
}
function closeCommentPopover() {
  if (!S.commentPop) return;
  S.commentPop = null;
  commentPopover.hidden = true;
  renderCommentPins();
}
function openCommentPopover(id) {
  const t = S.tasks.get(id);
  if (!t) return;
  closeTagComposer();
  const initAgents = t.status === 'comment' ? [...taskAgents(t)] : [];
  const initModels = {};
  for (const a of initAgents) {
    const pm = t.participants?.[a]?.model;
    initModels[a] = typeof pm === 'string' ? pm : (initAgents.length === 1 && typeof t.model === 'string' ? t.model : (S.agentModels?.[a] || ''));
  }
  S.commentPop = { id, agents: initAgents, models: initModels, more: false };
  renderCommentPopover();
  renderCommentPins();
  commentPopover.querySelector('.cpop-reply-input')?.focus();
}
function positionCommentPopover() {
  if (!S.commentPop || commentPopover.hidden) return;
  const t = S.tasks.get(S.commentPop.id);
  if (!t) return closeCommentPopover();
  const p = commentScreenPoint(t);
  const w = commentPopover.offsetWidth || 320, h = commentPopover.offsetHeight || 220;
  const pinEl = commentsLayer?.querySelector(`.comment-pin[data-task="${CSS.escape(t.id)}"]`);
  const pinOffset = Math.max(38, (pinEl?.offsetWidth || 30) + 10);
  let left = p.x + pinOffset;
  if (left + w > innerWidth - 12) left = Math.max(12, p.x - w - 12);
  left = Math.max(sidebarInset() + 10, Math.min(left, innerWidth - w - 12));
  let top = p.y - 30;
  if (top + h > innerHeight - 12) top = Math.max(12, innerHeight - h - 12);
  top = Math.max(12, top);
  commentPopover.style.left = `${Math.round(left)}px`;
  commentPopover.style.top = `${Math.round(top)}px`;
}
function renderRouteControlsHtml(selectedAgents) {
  const selected = Array.isArray(selectedAgents) ? selectedAgents : (selectedAgents ? [selectedAgents] : []);
  const agentsHtml = S.launchers.map((name) => {
    const sm = S.titleModels[name];
    const on = selected.includes(name);
    const tip = sm ? `@${name} · click to toggle · auto-named by ${sm}` : `@${name} · click to toggle`;
    return `<button type="button" class="cpop-agent${on ? ' on' : ''}" data-pick-agent="${esc(name)}" aria-pressed="${on}" title="${esc(tip)}" aria-label="${esc(name)}">${avatar(name)}<span class="sr-only">${esc(name)}</span></button>`;
  }).join('');
  const label = selected.length ? selected.join(', ') : 'agent';
  return `<div class="cb-bar">
      <div class="cb-agents">${agentsHtml}</div>
      <button type="button" class="cb-submit cb-submit-agent" data-route-go ${selected.length ? '' : 'disabled'} title="Send to ${esc(label)}" aria-label="Route to ${esc(label)}"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>
    </div>`;
}
function effectiveCommentPopAgents() {
  if (!S.commentPop) return [];
  const ta = commentPopover.querySelector('.cpop-reply-input');
  const fromText = ta ? [...mentions(ta.value)].filter((a) => S.launchers.includes(a)) : [];
  const out = [...(S.commentPop.agents || [])];
  for (const a of fromText) if (!out.includes(a)) out.push(a);
  return out;
}
function syncPopoverReplyUi() {
  const ta = commentPopover.querySelector('.cpop-reply-input');
  const sendBtn = commentPopover.querySelector('[data-route-go], [data-reply-go]');
  if (!ta || !sendBtn || !S.commentPop) return;
  const hasText = !!ta.value.trim();
  const picked = S.commentPop.agents || [];
  sendBtn.disabled = !hasText && !picked.length;
}
function renderCommentPopover() {
  if (!S.commentPop) { commentPopover.hidden = true; return; }
  const t = S.tasks.get(S.commentPop.id);
  if (!t) return closeCommentPopover();
  const prevText = commentPopover.querySelector('.cpop-reply-input')?.value || '';
  const pickedAgents = S.commentPop.agents || [];
  const existingAgents = t.status === 'comment' ? [] : taskAgents(t);
  const targetEls = (t.targets || []).map((id) => S.elements.get(id)).filter(Boolean);
  const crumb = targetEls.length
    ? (targetEls.length === 1 ? clip(firstOf(targetEls[0]), 28) : `${targetEls.length} elements`)
    : '';
  const msgsHtml = t.messages.filter((m) => m.from !== 'system').map((m) => {
    const isYou = m.from === 'you';
    const label = isYou ? 'You' : m.from;
    return `<li class="cpop-msg">
      <div class="cpop-msg-head">${avatar(isYou ? 'you' : m.from)}<b>${esc(label)}</b><time>${esc(relTime(m.ts))}</time></div>
      <div class="cpop-msg-text">${md(m.text)}</div>
    </li>`;
  }).join('');
  let eventHtml = '';
  const tAgents = taskAgents(t);
  if (t.status !== 'comment' && tAgents.length > 1) {
    const chips = tAgents.map((a) => {
      const st = participantStatus(t, a);
      return `<span class="cpop-event-chip s-${esc(st)}">${avatar(a)}<span>@${esc(a)}</span><span class="ev-dot"></span></span>`;
    }).join('');
    const named = t.titleState === 'named' && t.titleModel ? `named by ${esc(t.titleModel)}` : t.titleState === 'naming' ? 'naming…' : '';
    eventHtml = `<div class="cpop-events">
      <div class="cpop-event-chips">${chips}</div>
      <div style="display:flex;align-items:center;gap:6px;">
        ${named ? `<span>${named}</span>` : ''}
        <button type="button" class="ev-link" data-cpop="thread">Open collaborative session →</button>
      </div>
    </div>`;
  } else if (t.status !== 'comment' && t.agent) {
    const verb = t.status === 'done' ? 'finished' : (STATUS[t.status] || t.status);
    const modelPart = t.model ? ` · ${esc(modelLabel(t.agent, t.model))}` : '';
    const named = t.titleState === 'named' && t.titleModel ? ` · named by ${esc(t.titleModel)}` : t.titleState === 'naming' ? ' · naming…' : '';
    eventHtml = `<div class="cpop-event s-${t.status}">
      <span class="ev-dot"></span>
      <span>${esc(sessionName(t))} ${esc(verb)}${modelPart}${named}</span>
      <button type="button" class="ev-link" data-cpop="thread">Open session →</button>
    </div>`;
  }
  const agentsHtml = S.launchers.map((name) => {
    const sm = S.titleModels[name];
    const on = pickedAgents.includes(name);
    const inThread = existingAgents.includes(name);
    const tip = inThread
      ? `@${name} is in this thread · click to tag`
      : (sm ? `Tag @${name} · named by ${sm}` : `Tag @${name}`);
    return `<button type="button" class="cpop-agent${on ? ' on' : ''}${inThread ? ' in-thread' : ''}" data-pick-agent="${esc(name)}" aria-pressed="${on}" title="${esc(tip)}" aria-label="${esc(name)}">${avatar(name)}<span class="sr-only">${esc(name)}</span></button>`;
  }).join('');
  const tokenHtml = pickedAgents.length
    ? `<span class="cb-tokens">${pickedAgents.map((a) =>
        `<span class="cb-token">${avatar(a)}<span>@${esc(a)}</span><button type="button" data-clear-pick="${esc(a)}" aria-label="Remove @${esc(a)}">×</button></span>`,
      ).join('')}</span>`
    : '';
  let modelRowHtml = '';
  if (pickedAgents.length === 1) {
    const a = pickedAgents[0];
    const mVal = a in S.commentPop.models ? S.commentPop.models[a] : (S.agentModels?.[a] || '');
    modelRowHtml = `<div class="cb-model-row"><span class="cb-model-lbl">Model</span><select class="cb-model-select" data-cpop-model="${esc(a)}" aria-label="Model">${modelOptionsHtml(a, mVal, { showDefaultTag: true })}</select></div>`;
  } else if (pickedAgents.length > 1) {
    modelRowHtml = `<div class="cb-models-multi">${pickedAgents.map((a) => {
      const mVal = a in S.commentPop.models ? S.commentPop.models[a] : (S.agentModels?.[a] || '');
      return `<div class="cb-model-row"><span class="cb-model-agent">${avatar(a)}@${esc(a)}</span><select class="cb-model-select" data-cpop-model="${esc(a)}" aria-label="${esc(a)} model">${modelOptionsHtml(a, mVal, { showDefaultTag: true })}</select></div>`;
    }).join('')}</div>`;
  }
  const pickedLabel = pickedAgents.join(', ');
  const submitBtn = pickedAgents.length
    ? `<button type="submit" class="cb-submit cb-submit-agent" data-route-go title="Send to ${esc(pickedLabel)} (↵)" aria-label="Send to ${esc(pickedLabel)}"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>`
    : `<button type="submit" class="cb-submit cb-submit-comment" data-reply-go ${prevText.trim() ? '' : 'disabled'} title="Reply (↵)" aria-label="Reply"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button>`;

  commentPopover.innerHTML = `
    <div class="cpop-head">
      <span class="cpop-crumb">${esc(crumb)}</span>
      <div class="cpop-acts">
        <button type="button" class="cpop-icon${t.resolved ? ' resolved' : ''}" data-cpop="resolve" title="${t.resolved ? 'Reopen comment' : 'Resolve comment'}" aria-label="${t.resolved ? 'Reopen comment' : 'Resolve comment'}"><svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg></button>
        <button type="button" class="cpop-icon" data-cpop="more" title="More actions" aria-label="More actions"><svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/></svg></button>
        <button type="button" class="cpop-icon" data-cpop="close" title="Close (Esc)" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
        ${S.commentPop.more ? `<div class="cpop-more" role="menu">
          <button type="button" data-cpop="thread">Open in Sessions</button>
          <button type="button" data-cpop="delete" class="danger">Delete comment</button>
        </div>` : ''}
      </div>
    </div>
    <ol class="cpop-msgs">${msgsHtml}</ol>
    ${eventHtml}
    <form class="cpop-composer">
      <div class="cb-input-row">
        ${tokenHtml}
        <textarea class="cpop-reply-input" rows="1" placeholder="${pickedAgents.length ? `Optional note for ${esc(pickedAgents.map((a) => `@${a}`).join(', '))}…` : 'Reply… or pick agents'}">${esc(prevText)}</textarea>
      </div>
      ${modelRowHtml}
      <div class="cb-bar">
        <div class="cb-agents">${agentsHtml}</div>
        <div class="cb-actions">${submitBtn}</div>
      </div>
    </form>`;
  for (const sel of commentPopover.querySelectorAll('[data-cpop-model]')) {
    const a = sel.dataset.cpopModel;
    sel.value = a in S.commentPop.models ? S.commentPop.models[a] : (S.agentModels?.[a] || '');
  }
  commentPopover.hidden = false;
  const list = commentPopover.querySelector('.cpop-msgs');
  if (list) list.scrollTop = list.scrollHeight;
  const ta = commentPopover.querySelector('.cpop-reply-input');
  autoGrow(ta);
  syncPopoverReplyUi();
  positionCommentPopover();
}
function submitCommentPopover() {
  const t = S.commentPop && S.tasks.get(S.commentPop.id);
  if (!t) return;
  const ta = commentPopover.querySelector('.cpop-reply-input');
  const text = ta?.value.trim() || '';
  const agents = effectiveCommentPopAgents();
  const chosenModels = {};
  for (const a of agents) {
    chosenModels[a] = a in S.commentPop.models ? S.commentPop.models[a] : (S.agentModels?.[a] || '');
  }
  if (agents.length) {
    const addMode = t.status !== 'comment' && ACTIVE.includes(t.status);
    S.commentPop.agents = [];
    S.commentPop.models = {};
    if (ta) ta.value = '';
    const modelArg = agents.length === 1 ? chosenModels[agents[0]] : chosenModels;
    routeTask(t.id, agents, undefined, text || undefined, modelArg, { add: addMode });
    return;
  }
  if (!text) return;
  if (ta) { ta.value = ''; autoGrow(ta); }
  sendMessage(t.id, text);
}
commentPopover.addEventListener('click', (e) => {
  const t = S.commentPop && S.tasks.get(S.commentPop.id);
  if (!t) return;
  const pick = e.target.closest('[data-pick-agent]');
  if (pick) {
    const name = pick.dataset.pickAgent;
    const cur = S.commentPop.agents || [];
    if (cur.includes(name)) {
      S.commentPop.agents = cur.filter((a) => a !== name);
    } else {
      S.commentPop.agents = [...cur, name];
      if (!(name in S.commentPop.models)) S.commentPop.models[name] = S.agentModels?.[name] || '';
    }
    S.commentPop.more = false;
    renderCommentPopover();
    commentPopover.querySelector('.cpop-reply-input')?.focus();
    return;
  }
  const clearBtn = e.target.closest('[data-clear-pick]');
  if (clearBtn) {
    const rm = clearBtn.dataset.clearPick;
    S.commentPop.agents = rm ? (S.commentPop.agents || []).filter((a) => a !== rm) : [];
    renderCommentPopover();
    commentPopover.querySelector('.cpop-reply-input')?.focus();
    return;
  }
  const act = e.target.closest('[data-cpop]')?.dataset.cpop;
  if (act === 'close') closeCommentPopover();
  else if (act === 'resolve') resolveTask(t.id, !t.resolved);
  else if (act === 'more') { S.commentPop.more = !S.commentPop.more; renderCommentPopover(); }
  else if (act === 'thread') { const id = t.id; closeCommentPopover(); openThread(id); }
  else if (act === 'delete') { fetch(`/api/tasks/${t.id}?board=${BOARD}`, { method: 'DELETE' }); closeCommentPopover(); }
});
commentPopover.addEventListener('change', (e) => {
  if (e.target.matches('[data-cpop-model]') && S.commentPop) {
    const a = e.target.dataset.cpopModel;
    if (a) S.commentPop.models[a] = e.target.value;
  }
});
commentPopover.addEventListener('input', (e) => {
  if (e.target.matches('.cpop-reply-input')) { autoGrow(e.target); syncPopoverReplyUi(); positionCommentPopover(); }
});
commentPopover.addEventListener('submit', (e) => {
  e.preventDefault();
  submitCommentPopover();
});
commentPopover.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') { closeCommentPopover(); return; }
  if (e.target.matches('.cpop-reply-input')) {
    if (e.key === 'Backspace' && !e.target.value && S.commentPop?.agents?.length) {
      e.preventDefault(); S.commentPop.agents = S.commentPop.agents.slice(0, -1); renderCommentPopover(); commentPopover.querySelector('.cpop-reply-input')?.focus(); return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitCommentPopover(); }
  }
});
addEventListener('pointerdown', (e) => {
  if (!S.commentPop) return;
  if (e.target.closest('#commentPopover, .comment-pin')) return;
  closeCommentPopover();
}, true);

function showTaskPanel() {
  closeThread();
  if (!sectionOpen('sessions')) setSidebar(true, 'sessions');
  renderFeed();
  renderTasks();
}

function renderTasks() {
  const all = [...S.tasks.values()];
  const active = all.filter((t) => ACTIVE.includes(t.status)).length;
  const comments = all.filter((t) => t.status === 'comment' && !t.resolved).length;
  const needs = all.filter((t) => t.status === 'waiting' || unread(t)).length;
  const count = $('#taskCount');
  count.hidden = !(active || needs || comments); count.textContent = active || needs || comments;
  count.classList.toggle('alert', all.some((t) => t.status === 'waiting'));
  const list = $('#taskList');
  if (!list) return;
  list.innerHTML = '';
  const rank = (t) => (ACTIVE.includes(t.status) ? 2 : t.status === 'comment' ? 1 : 0);
  const tasks = all.sort((a, b) => (rank(b) - rank(a)) || b.updatedAt - a.updatedAt).slice(0, 50);
  for (const t of tasks) {
    const li = document.createElement('li');
    li.className = `task s-${t.status}${S.thread === t.id ? ' active-thread' : ''}`;
    const last = [...t.messages].reverse().find((m) => m.from !== 'system') || t.messages[0];
    const u = unread(t);
    li.innerHTML = `${taskAvatar(t)}<div class="tbody"><div class="thead"><b title="${esc(sessionName(t))}">${esc(sessionName(t))}</b><span class="status">${STATUS[t.status] || t.status}</span>
      ${u ? `<span class="unread">${u}</span>` : ''}<time>${new Date(t.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
      <div class="ttitle">${hasGeneratedTitle(t) ? `<span class="ttitle-agent">${esc(taskAgents(t).length > 1 ? taskAgents(t).join(' + ') : (t.agent || 'Comment'))}</span>` : `<span class="ttitle-txt">${esc(t.title)}</span>`}${sessionModelBadgeHtml(t)}${modelBadgeHtml(t)}</div>
      <div class="tlast">${last && last.from !== t.messages[0].from || t.messages.length > 1 ? `<span>${last.from === 'you' ? 'You' : esc(last.from)}:</span> ${esc(last.text.replace(/\s+/g, ' ').slice(0, 140))}` : ''}</div></div>`;
    li.onclick = () => openThread(t.id);
    list.append(li);
  }
  if (!tasks.length) list.innerHTML = '<li class="muted">Select something and press @ (or leave a comment) to start an agent session.</li>';
}

// ---- standalone redesigned chat window
const CHAT_LAYOUT_KEY = 'jdraw:chatLayout';
const CHAT_WIDTH_KEY = 'jdraw:chatWidth';
const CHAT_TABS_KEY = 'jdraw:chatTabs';
const CHAT_LAYOUTS = new Set(['floating', 'docked', 'compact']);

S.thread = null;
let threadRouteAgents = [];
let threadRouteModels = {};
let rosterAddOpen = false;
let chatLayout = CHAT_LAYOUTS.has(localStorage.getItem(CHAT_LAYOUT_KEY)) ? localStorage.getItem(CHAT_LAYOUT_KEY) : 'floating';
let chatExpandedLayout = chatLayout === 'docked' ? 'docked' : 'floating';
let chatTabsOn = localStorage.getItem(CHAT_TABS_KEY) === '1';
let chatOpenTabs = [];
let chatAttachedIds = [];
let chatSwitcherOpen = false;
let chatMoreOpen = false;

{
  const savedW = Number(localStorage.getItem(CHAT_WIDTH_KEY));
  if (savedW >= 320 && savedW <= 580) document.documentElement.style.setProperty('--chat-w', `${Math.round(savedW)}px`);
}

function closeChatPopovers() {
  if (!chatSwitcherOpen && !chatMoreOpen) return false;
  chatSwitcherOpen = false;
  chatMoreOpen = false;
  $('#threadSwitcher').hidden = true;
  $('#chatMore').hidden = true;
  $('#threadSwitcherBtn').setAttribute('aria-expanded', 'false');
  $('#chatMoreBtn').setAttribute('aria-expanded', 'false');
  return true;
}

function syncChatShell() {
  const hasThread = !!(S.thread && S.tasks.has(S.thread));
  const compact = hasThread && chatLayout === 'compact';
  const expanded = hasThread && !compact;
  $('#thread').hidden = !expanded;
  $('#chatPill').hidden = !compact;
  document.body.classList.toggle('chat-open', hasThread);
  document.body.classList.toggle('chat-floating', expanded && chatLayout === 'floating');
  document.body.classList.toggle('chat-docked', expanded && chatLayout === 'docked');
  document.body.classList.toggle('chat-compact', compact);
  $('#chatDockBtn').classList.toggle('on', chatLayout === 'docked');
  $('#chatDockBtn').title = chatLayout === 'docked' ? 'Switch to Floating card' : 'Dock as right panel';
  for (const b of document.querySelectorAll('#chatMore [data-chat-layout]')) {
    const on = b.dataset.chatLayout === chatLayout;
    b.querySelector('.chat-check').textContent = on ? '✓' : '';
  }
  const tabsCheck = $('#chatToggleTabs .chat-check');
  if (tabsCheck) tabsCheck.textContent = chatTabsOn ? '✓' : '';
}

function setChatLayout(mode) {
  if (!CHAT_LAYOUTS.has(mode)) return;
  chatLayout = mode;
  if (mode !== 'compact') chatExpandedLayout = mode;
  localStorage.setItem(CHAT_LAYOUT_KEY, mode);
  closeChatPopovers();
  syncChatShell();
  if (S.thread && S.tasks.has(S.thread)) {
    renderChatPill();
    if (mode !== 'compact') { renderThread(true); $('#threadInput').focus(); }
  }
}

function closeThread() {
  closeChatPopovers();
  setDocHover(null);
  S.thread = null;
  localStorage.removeItem(`jdraw:lastChat:${BOARD}`);
  chatAttachedIds = [];
  syncChatShell();
  renderTasks();
}

function openThread(id, focusInput = true, minimized = false) {
  if (!S.tasks.has(id)) return;
  if (S.thread !== id) chatAttachedIds = [];
  S.thread = id;
  localStorage.setItem(`jdraw:lastChat:${BOARD}`, id);
  rosterAddOpen = false;
  const t = S.tasks.get(id);
  const existing = taskAgents(t);
  threadRouteAgents = existing.length ? [...existing] : (preferredAgent() ? [preferredAgent()] : []);
  threadRouteModels = {};
  for (const a of threadRouteAgents) {
    const pm = t.participants?.[a]?.model;
    threadRouteModels[a] = typeof pm === 'string' ? pm : (existing.length === 1 && typeof t.model === 'string' ? t.model : (S.agentModels?.[a] || ''));
  }
  if (!chatOpenTabs.includes(id)) chatOpenTabs.push(id);
  if (minimized) chatLayout = 'compact';
  else if (chatLayout === 'compact') {
    chatLayout = chatExpandedLayout;
    localStorage.setItem(CHAT_LAYOUT_KEY, chatLayout);
  }
  closeChatPopovers();
  syncChatShell();
  renderThread(true);
  if (t.agent && t.status !== 'comment' && t.titleState !== 'named' && t.titleState !== 'naming') {
    fetch(`/api/tasks/${id}/name?board=${BOARD}`, { method: 'POST' }).catch(() => {});
  }
  if (focusInput) $('#threadInput').focus();
}

function shortElLabel(el) {
  const txt = (el.text || '').trim().split(/\r?\n/)[0];
  return clip(txt || TYPE_NAME[el.type] || el.type, 18);
}

function elSwatchColor(el) {
  return FILL[el.color] || INK[el.color] || el.color || '#2778C1';
}

function renderChatTabs() {
  const bar = $('#chatTabs');
  chatOpenTabs = chatOpenTabs.filter((id) => S.tasks.has(id));
  if (!chatTabsOn || !chatOpenTabs.length) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = chatOpenTabs.map((id) => {
    const t = S.tasks.get(id);
    const on = id === S.thread;
    return `<div class="chat-tab${on ? ' on' : ''}" role="tab" aria-selected="${on}" data-tab-id="${esc(id)}" title="${esc(t.title)}">
      ${taskAvatar(t)}<span class="tab-lbl">${esc(sessionName(t))}</span>
      <button type="button" class="tab-x" data-tab-close="${esc(id)}" aria-label="Close tab">×</button>
    </div>`;
  }).join('');
}

function renderChatSwitcher() {
  const pop = $('#threadSwitcher');
  if (!chatSwitcherOpen) { pop.hidden = true; return; }
  const tasks = [...S.tasks.values()].sort((a, b) => (ACTIVE.includes(b.status) - ACTIVE.includes(a.status)) || b.updatedAt - a.updatedAt).slice(0, 30);
  pop.innerHTML = `<div class="chat-sw-head">Board sessions (${tasks.length})</div>` +
    tasks.map((t) => {
      const u = unread(t);
      const time = new Date(t.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return `<button type="button" class="chat-sw-item${t.id === S.thread ? ' on' : ''}" data-switch-id="${esc(t.id)}">
        ${taskAvatar(t)}
        <span class="chat-sw-info">
          <span class="chat-sw-row"><b>${esc(sessionName(t))}</b><span class="status s-${esc(t.status)}">${esc(STATUS[t.status] || t.status)}</span>${u ? `<span class="unread">${u}</span>` : ''}<time>${time}</time></span>
          <span class="chat-sw-desc">${esc(hasGeneratedTitle(t) ? sessionSubMeta(t) : t.title)}</span>
        </span>
      </button>`;
    }).join('');
  pop.hidden = false;
}

function renderChatPill() {
  const t = S.thread && S.tasks.get(S.thread);
  if (!t) return;
  $('#chatPillAv').innerHTML = `${taskAvatar(t)}<span class="chat-dot s-${t.status}"></span>`;
  $('#chatPillName').textContent = sessionName(t);
  const st = $('#chatPillStatus');
  st.textContent = STATUS[t.status] || t.status;
  st.className = `status s-${t.status}`;
  $('#chatPillSub').textContent = hasGeneratedTitle(t) ? sessionSubMeta(t) : t.title;
}

function renderChatAttached() {
  const wrap = $('#chatAttached');
  const btn = $('#chatAttachSel');
  if (!wrap || !btn) return;
  chatAttachedIds = chatAttachedIds.filter((id) => S.elements.has(id));
  wrap.hidden = !chatAttachedIds.length;
  wrap.innerHTML = chatAttachedIds.map((id) => {
    const el = S.elements.get(id);
    return `<span class="chat-att-chip" data-el-ref="${esc(id)}">${esc(shortElLabel(el))}<button type="button" data-att-rm="${esc(id)}" aria-label="Remove">×</button></span>`;
  }).join('');
  const selIds = [...S.selection].filter((id) => S.elements.has(id));
  if (selIds.length) {
    btn.textContent = `+ Attach ${selIds.length} selected`;
    btn.classList.add('has-sel');
  } else {
    btn.textContent = '+ Selection';
    btn.classList.remove('has-sel');
  }
}

function renderThread(scroll) {
  const t = S.tasks.get(S.thread); if (!t) return;
  const agents = taskAgents(t);
  const multi = agents.length > 1;
  $('#threadAv').innerHTML = `${taskAvatar(t)}<span class="chat-dot s-${t.status}"></span>`;
  $('#threadWho').innerHTML = `<b title="${esc(sessionName(t))}">${esc(sessionName(t))}</b><span class="status s-${t.status}">${STATUS[t.status] || t.status}</span>`;
  $('#threadTitle').innerHTML = hasGeneratedTitle(t)
    ? `${esc(multi ? agents.join(' + ') : (t.agent || 'Comment'))}${modelBadgeHtml(t)}`
    : `${esc(t.title)}${modelBadgeHtml(t)}`;
  $('#threadTitle').title = t.title;
  $('#threadDelete').hidden = ACTIVE.includes(t.status);
  const liveTargets = (t.targets || []).map((id) => S.elements.get(id)).filter(Boolean);
  $('#threadFocus').hidden = !(liveTargets.length || t.anchor);
  $('#threadLog').hidden = !t.dispatch;

  // Live collaborators roster strip (shown for routed sessions so you can see every participant & invite more)
  const roster = $('#threadRoster');
  if (roster) {
    if (t.status !== 'comment' && agents.length) {
      const invitable = S.launchers.filter((a) => !agents.includes(a));
      const pills = agents.map((a) => {
        const st = participantStatus(t, a);
        const pm = t.participants?.[a]?.model;
        const isActive = ACTIVE.includes(st);
        return `<span class="roster-pill s-${esc(st)}" data-roster-agent="${esc(a)}">
          ${avatar(a)}
          <button type="button" class="roster-name" data-mention-insert="${esc(a)}" title="Mention @${esc(a)} in your reply">@${esc(a)}</button>
          <span class="roster-dot" aria-hidden="true"></span>
          <span class="roster-st">${esc(STATUS[st] || st)}</span>
          ${pm ? `<span class="roster-model" title="Model: ${esc(pm)}">${esc(modelLabel(a, pm))}</span>` : ''}
          ${isActive && multi ? `<button type="button" class="roster-stop" data-stop-agent="${esc(a)}" title="Stop @${esc(a)}" aria-label="Stop @${esc(a)}">×</button>` : ''}
        </span>`;
      }).join('');
      const addHtml = invitable.length ? `<div class="roster-add-wrap">
        <button type="button" class="roster-add-btn" data-roster-add aria-expanded="${rosterAddOpen}" title="Add another agent to collaborate in this thread">+ Agent</button>
        ${rosterAddOpen ? `<div class="roster-add-pop" role="menu">${invitable.map((a) =>
          `<button type="button" class="roster-add-item" data-invite-agent="${esc(a)}">${avatar(a)}<span>Add @${esc(a)}</span></button>`,
        ).join('')}</div>` : ''}
      </div>` : '';
      roster.innerHTML = pills + addHtml;
      roster.hidden = false;
    } else {
      roster.hidden = true;
      roster.innerHTML = '';
    }
  }

  // Spatial linked elements strip
  const ctx = $('#threadCtx');
  if (liveTargets.length) {
    ctx.hidden = false;
    ctx.innerHTML = `<span class="chat-ctx-lbl">Linked</span>` +
      liveTargets.map((el) => `<button type="button" class="chat-el-chip" data-el-ref="${esc(el.id)}" title="Click to focus · Hover to highlight"><i class="sw" style="background:${esc(elSwatchColor(el))}"></i><span>${esc(shortElLabel(el))}</span></button>`).join('') +
      `<button type="button" class="chat-ctx-all" data-focus-all>Focus all</button>`;
  } else {
    ctx.hidden = true;
    ctx.innerHTML = '';
  }

  // Comment routing bar when this thread is an unassigned canvas comment (supports multi-agent selection)
  const routeBox = $('#threadRoute');
  if (t.status === 'comment') {
    if (!threadRouteAgents.length && preferredAgent()) {
      threadRouteAgents = [preferredAgent()];
      threadRouteModels[preferredAgent()] = S.agentModels?.[preferredAgent()] || '';
    }
    const routeLabel = threadRouteAgents.length
      ? `Route to ${threadRouteAgents.map((a) => `@${a}`).join(', ')}`
      : 'Choose agents to route to';
    const firstSmall = threadRouteAgents.length === 1 && S.titleModels[threadRouteAgents[0]]
      ? `<span class="model-pill">titled by ${esc(S.titleModels[threadRouteAgents[0]])}</span>` : '';
    const modelsHtml = threadRouteAgents.length === 1
      ? `<div class="cb-model-row"><span class="cb-model-lbl">Model</span><select class="cb-model-select" data-thread-route-model="${esc(threadRouteAgents[0])}" aria-label="Model">${modelOptionsHtml(threadRouteAgents[0], threadRouteModels[threadRouteAgents[0]] ?? '', { showDefaultTag: true })}</select></div>`
      : threadRouteAgents.length > 1
        ? `<div class="cb-models-multi">${threadRouteAgents.map((a) =>
            `<div class="cb-model-row"><span class="cb-model-agent">${avatar(a)}@${esc(a)}</span><select class="cb-model-select" data-thread-route-model="${esc(a)}" aria-label="${esc(a)} model">${modelOptionsHtml(a, threadRouteModels[a] ?? '', { showDefaultTag: true })}</select></div>`,
          ).join('')}</div>`
        : '';
    routeBox.innerHTML = `<div class="thread-route-head"><span>${esc(routeLabel)}</span>${firstSmall}</div>${modelsHtml}${renderRouteControlsHtml(threadRouteAgents)}`;
    for (const sel of routeBox.querySelectorAll('[data-thread-route-model]')) {
      const a = sel.dataset.threadRouteModel;
      sel.value = a in threadRouteModels ? threadRouteModels[a] : (S.agentModels?.[a] || '');
    }
    routeBox.hidden = false;
  } else {
    routeBox.hidden = true;
  }

  // Messages
  const box = $('#threadMsgs');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.innerHTML = '';
  const lastAiIdx = t.status === 'waiting'
    ? t.messages.reduce((acc, m, i) => (m.from !== 'you' && m.from !== 'system' ? i : acc), -1)
    : -1;
  t.messages.forEach((m, i) => {
    const li = document.createElement('li');
    const who = m.from === 'you' ? 'you' : m.from === 'system' ? 'system' : 'ai';
    const isWaitingQ = i === lastAiIdx;
    li.className = `msg ${who}${m.final ? ' final' : ''}${isWaitingQ ? ' waiting-q' : ''}`;
    const time = m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    if (who === 'ai') {
      const speaker = multi ? `@${m.from}` : m.from;
      li.innerHTML = `<div class="msg-meta">${avatar(m.from)}<b>${esc(speaker)}</b>${time ? `<time>${time}</time>` : ''}<button type="button" class="msg-copy" data-copy-msg="${i}">Copy</button></div><div class="bubble">${md(m.text)}</div>`;
    } else if (who === 'you') {
      li.innerHTML = `<div class="msg-meta">${time ? `<time>${time}</time>` : ''}<b>You</b></div><div class="bubble">${md(m.text)}</div>${m.delivered === false && ACTIVE.includes(t.status) ? '<small class="pending">sending on its next step…</small>' : ''}`;
    } else {
      li.innerHTML = `<div class="bubble">${md(m.text)}</div>`;
    }
    box.append(li);
  });
  const workingNow = agents.filter((a) => ['running', 'queued'].includes(participantStatus(t, a)));
  if (ACTIVE.includes(t.status) && workingNow.length) {
    const whoHtml = multi ? `<span class="typing-who">${avatarCluster(workingNow)}<span>${esc(workingNow.join(', '))}</span></span>` : '';
    box.insertAdjacentHTML('beforeend', `<li class="msg ai typing"><div class="bubble">${whoHtml}<i></i><i></i><i></i></div></li>`);
  }
  if (scroll || atBottom) box.scrollTop = box.scrollHeight;
  // Steering bar & composer metadata
  const steer = $('#threadSteer');
  const active = ACTIVE.includes(t.status);
  steer.hidden = !active;
  steer.classList.toggle('waiting', t.status === 'waiting');
  $('#threadSteerText').textContent = t.status === 'waiting'
    ? `${sessionName(t)} is waiting for your answer`
    : multi
      ? `${workingNow.length || activeParticipants(t).length} collaborating — replies reach the team (or @mention one)`
      : 'Working on canvas — replies steer its next step';
  const modelBadge = $('#chatModelBadge');
  if (modelBadge) {
    if (!multi && t.model) {
      modelBadge.hidden = false;
      modelBadge.textContent = modelLabel(t.agent, t.model);
      modelBadge.title = `Model: ${t.model}`;
    } else modelBadge.hidden = true;
  }
  const accessBadge = $('#chatAccessBadge');
  if (t.access) {
    accessBadge.hidden = false;
    accessBadge.textContent = t.access === 'canvas' ? 'Canvas only' : 'Full access';
  } else accessBadge.hidden = true;

  $('#threadInput').placeholder = t.status === 'comment' ? 'Add a note to this comment…'
    : t.status === 'waiting' ? `Answer ${sessionName(t)}…`
    : multi
      ? `Message ${sessionName(t)} (or @mention one)…`
      : ACTIVE.includes(t.status) ? `Message ${sessionName(t)} while it works…`
      : t.dispatch ? `Reply to continue ${sessionName(t)}…` : `Message ${sessionName(t)}…`;

  renderChatTabs();
  renderChatSwitcher();
  renderChatPill();
  renderChatAttached();
  if (chatLayout !== 'compact') markSeen(t);
  renderTasks();
}
$('#threadRoster')?.addEventListener('click', (e) => {
  const t = S.thread && S.tasks.get(S.thread);
  if (!t) return;
  if (e.target.closest('[data-roster-add]')) {
    rosterAddOpen = !rosterAddOpen;
    renderThread();
    return;
  }
  const inv = e.target.closest('[data-invite-agent]');
  if (inv) {
    rosterAddOpen = false;
    routeTask(t.id, [inv.dataset.inviteAgent], undefined, undefined, undefined, { add: true });
    return;
  }
  const stop = e.target.closest('[data-stop-agent]');
  if (stop) {
    fetch(`/api/tasks/${t.id}/cancel?board=${BOARD}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: stop.dataset.stopAgent }),
    });
    return;
  }
  const mentionBtn = e.target.closest('[data-mention-insert]');
  if (mentionBtn) {
    const inp = $('#threadInput');
    const tag = `@${mentionBtn.dataset.mentionInsert} `;
    if (!inp.value.includes(tag.trim())) inp.value = (inp.value ? `${inp.value.trimEnd()} ` : '') + tag;
    inp.focus();
  }
});
$('#threadRoute').addEventListener('click', (e) => {
  const t = S.thread && S.tasks.get(S.thread);
  if (!t) return;
  const pick = e.target.closest('[data-pick-agent]');
  if (pick) {
    const name = pick.dataset.pickAgent;
    if (threadRouteAgents.includes(name)) {
      threadRouteAgents = threadRouteAgents.filter((a) => a !== name);
    } else {
      threadRouteAgents = [...threadRouteAgents, name];
      if (!(name in threadRouteModels)) threadRouteModels[name] = S.agentModels?.[name] || '';
    }
    renderThread();
    return;
  }
  if (e.target.closest('[data-route-go]') && threadRouteAgents.length) {
    const modelArg = threadRouteAgents.length === 1 ? threadRouteModels[threadRouteAgents[0]] : threadRouteModels;
    routeTask(t.id, threadRouteAgents, undefined, undefined, modelArg);
  }
});
$('#threadRoute').addEventListener('change', (e) => {
  if (e.target.matches('[data-thread-route-model]')) {
    const a = e.target.dataset.threadRouteModel;
    if (a) threadRouteModels[a] = e.target.value;
  }
});
$('#threadForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#threadInput').value.trim();
  if (!text || !S.thread) return;
  const extra = chatAttachedIds.length
    ? `\n\n(Look at: ${chatAttachedIds.map((id) => `${id} ${describe(S.elements.get(id))}`).join(', ')})`
    : '';
  chatAttachedIds = [];
  $('#threadInput').value = '';
  renderChatAttached();
  sendMessage(S.thread, text + extra);
});
$('#threadInput').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#threadForm').requestSubmit(); }
  if (e.key === 'Escape') { if (!closeChatPopovers()) $('#threadInput').blur(); }
});
$('#threadBack').onclick = closeThread;
$('#chatPillExpand').onclick = () => setChatLayout(chatExpandedLayout);
$('#chatPillClose').onclick = closeThread;
$('#chatDockBtn').onclick = () => setChatLayout(chatLayout === 'docked' ? 'floating' : 'docked');
$('#chatCompactBtn').onclick = () => setChatLayout('compact');
$('#threadSwitcherBtn').onclick = (e) => {
  e.stopPropagation();
  chatMoreOpen = false;
  $('#chatMore').hidden = true;
  $('#chatMoreBtn').setAttribute('aria-expanded', 'false');
  chatSwitcherOpen = !chatSwitcherOpen;
  $('#threadSwitcherBtn').setAttribute('aria-expanded', String(chatSwitcherOpen));
  renderChatSwitcher();
};
$('#chatMoreBtn').onclick = (e) => {
  e.stopPropagation();
  chatSwitcherOpen = false;
  $('#threadSwitcher').hidden = true;
  $('#threadSwitcherBtn').setAttribute('aria-expanded', 'false');
  chatMoreOpen = !chatMoreOpen;
  $('#chatMoreBtn').setAttribute('aria-expanded', String(chatMoreOpen));
  $('#chatMore').hidden = !chatMoreOpen;
  syncChatShell();
};
$('#threadSwitcher').addEventListener('click', (e) => {
  const b = e.target.closest('[data-switch-id]');
  if (b) openThread(b.dataset.switchId);
});
$('#chatTabs').addEventListener('click', (e) => {
  const x = e.target.closest('[data-tab-close]');
  if (x) {
    e.stopPropagation();
    const id = x.dataset.tabClose;
    chatOpenTabs = chatOpenTabs.filter((tid) => tid !== id);
    if (S.thread === id) {
      const next = chatOpenTabs.find((tid) => S.tasks.has(tid));
      if (next) openThread(next, false);
      else closeThread();
    } else renderChatTabs();
    return;
  }
  const tab = e.target.closest('[data-tab-id]');
  if (tab) openThread(tab.dataset.tabId);
});
$('#chatMore').addEventListener('click', (e) => {
  const lay = e.target.closest('[data-chat-layout]');
  if (lay) { setChatLayout(lay.dataset.chatLayout); return; }
  if (e.target.closest('#chatToggleTabs')) {
    chatTabsOn = !chatTabsOn;
    localStorage.setItem(CHAT_TABS_KEY, chatTabsOn ? '1' : '0');
    closeChatPopovers();
    syncChatShell();
    renderChatTabs();
  }
});
$('#chatCopyMd').onclick = () => {
  const t = S.tasks.get(S.thread);
  closeChatPopovers();
  if (!t) return;
  const head = hasGeneratedTitle(t) ? `${sessionName(t)} (${t.agent || 'Comment'})` : `${sessionName(t)} — ${t.title}`;
  const mdOut = `# ${head}\n\n` + t.messages.map((m) => `**${m.from === 'you' ? 'You' : m.from}:**\n${m.text}`).join('\n\n');
  copyText(mdOut).then((ok) => toast(ok ? 'Copied conversation as Markdown' : 'Could not copy'));
};
$('#thread').addEventListener('pointerover', (e) => {
  const chip = e.target.closest('[data-el-ref]');
  if (chip) setDocHover(chip.dataset.elRef);
});
$('#thread').addEventListener('pointerout', (e) => {
  const chip = e.target.closest('[data-el-ref]');
  if (chip && !chip.contains(e.relatedTarget)) setDocHover(null);
});
$('#thread').addEventListener('click', (e) => {
  const rm = e.target.closest('[data-att-rm]');
  if (rm) {
    chatAttachedIds = chatAttachedIds.filter((id) => id !== rm.dataset.attRm);
    renderChatAttached();
    return;
  }
  const chip = e.target.closest('[data-el-ref]');
  if (chip) {
    const el = S.elements.get(chip.dataset.elRef);
    if (el) { fitTo(rectOf(el), 1.25); flash([el.id], S.tasks.get(S.thread)?.agent || 'you'); }
    return;
  }
  if (e.target.closest('[data-focus-all]')) { $('#threadFocus').click(); return; }
  const cp = e.target.closest('[data-copy-msg]');
  if (cp) {
    const t = S.tasks.get(S.thread), msg = t?.messages?.[Number(cp.dataset.copyMsg)];
    if (msg) copyText(msg.text).then((ok) => toast(ok ? 'Copied message' : 'Could not copy'));
  }
});
$('#chatAttachSel').onclick = () => {
  const selIds = [...S.selection].filter((id) => S.elements.has(id));
  if (!selIds.length) { toast('Select one or more elements on the canvas first'); return; }
  for (const id of selIds) if (!chatAttachedIds.includes(id)) chatAttachedIds.push(id);
  renderChatAttached();
  $('#threadInput').focus();
};
addEventListener('pointerdown', (e) => {
  if (rosterAddOpen && !e.target.closest('.roster-add-wrap')) {
    rosterAddOpen = false;
    if (S.thread) renderThread();
  }
  if (!chatSwitcherOpen && !chatMoreOpen) return;
  if (e.target.closest('#threadSwitcher, #threadSwitcherBtn, #chatMore, #chatMoreBtn')) return;
  closeChatPopovers();
}, true);

// Left-edge drag resize for the chat window
(() => {
  const handle = $('#chatResize');
  let drag = null;
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.classList.add('dragging');
    drag = { startX: e.clientX, startW: $('#thread').getBoundingClientRect().width };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const next = Math.max(320, Math.min(580, Math.round(drag.startW + (drag.startX - e.clientX))));
    document.documentElement.style.setProperty('--chat-w', `${next}px`);
    localStorage.setItem(CHAT_WIDTH_KEY, String(next));
  });
  handle.addEventListener('pointerup', () => { drag = null; handle.classList.remove('dragging'); });
})();

$('#threadDelete').onclick = () => { if (confirm('Delete this session and its conversation?')) fetch(`/api/tasks/${S.thread}?board=${BOARD}`, { method: 'DELETE' }); };
$('#threadStop').onclick = () => fetch(`/api/tasks/${S.thread}/cancel?board=${BOARD}`, { method: 'POST' });
$('#threadFocus').onclick = () => {
  closeChatPopovers();
  const t = S.tasks.get(S.thread);
  const els = (t?.targets || []).map((id) => S.elements.get(id)).filter(Boolean);
  if (els.length) { fitTo(boundsOf(els), 1.25); flash(t.targets, t.agent || 'you'); }
  else if (t?.anchor) centreOn(t.anchor);
};
$('#threadLog').onclick = async () => {
  closeChatPopovers();
  const t = S.tasks.get(S.thread);
  $('#logTitle').textContent = hasGeneratedTitle(t) ? `${sessionName(t)} · ${t.agent || 'Comment'}` : `${sessionName(t)} · ${t.title}`;
  $('#logBody').textContent = await fetch(`/api/tasks/${t.id}/log?board=${BOARD}`).then((r) => r.text()) || 'No output yet.';
  $('#logDialog').showModal();
};
setInterval(() => { for (const el of S.elements.values()) { const n = nodes.get(el.id); if (n) renderTaskPill(n, el); } }, 60000);

// ---------------------------------------------------------------------------- live "working" highlight
// An element glows in an agent's colour while that agent works on it: it's the target of the
// agent's running task, or the agent changed it in the last few seconds.
function workingMap() {
  const now = Date.now(), map = new Map();
  for (const t of S.tasks.values()) {
    const active = taskAgents(t).filter((a) => ['running', 'waiting'].includes(participantStatus(t, a)));
    if (!active.length) continue;
    for (const id of t.targets) map.set(id, active[0]);
  }
  for (const [id, a] of S.touched) {
    if (a.until < now) { S.touched.delete(id); continue; }
    if (!map.has(id)) map.set(id, a.agent);
  }
  return map;
}
function refreshWorking() {
  const map = workingMap();
  for (const [id, n] of nodes) {
    const agent = map.get(id);
    n.classList.toggle('working', !!agent);
    if (agent) n.style.setProperty('--work', agentColor(agent));
  }
  for (const g of lines.querySelectorAll('g[data-id]')) {
    const agent = map.get(g.dataset.id);
    g.classList.toggle('working', !!agent);
    if (agent) g.style.setProperty('--work', agentColor(agent));
  }
}
setInterval(refreshWorking, 1000);

// ---------------------------------------------------------------------------- board dialogs & management
const BOARD_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
function promptBoardName({ title, desc = '', initial = '', okLabel = 'Save', disallow = [] }) {
  return new Promise((resolve) => {
    const dlg = $('#boardPromptDialog'), form = $('#boardPromptForm'), input = $('#boardPromptInput'), err = $('#boardPromptErr');
    $('#boardPromptTitle').textContent = title;
    $('#boardPromptDesc').textContent = desc;
    $('#boardPromptDesc').hidden = !desc;
    $('#boardPromptOk').textContent = okLabel;
    input.value = initial;
    err.hidden = true;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      form.removeEventListener('submit', onSubmit);
      $('#boardPromptCancel').removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onClose);
      resolve(val);
    };
    const onCancel = () => { dlg.close('cancel'); finish(null); };
    const onClose = () => finish(null);
    const onSubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim().replace(/\s+/g, '-');
      if (!BOARD_NAME_RE.test(v)) {
        err.textContent = 'Use letters, numbers, - and _ (1–64 chars).';
        err.hidden = false; input.focus(); return;
      }
      if (disallow.includes(v)) {
        err.textContent = `Board "${v}" already exists.`;
        err.hidden = false; input.focus(); return;
      }
      dlg.close('ok');
      finish(v);
    };
    form.addEventListener('submit', onSubmit);
    $('#boardPromptCancel').addEventListener('click', onCancel);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

function confirmAction({ title, body, okLabel = 'Confirm', danger = true }) {
  return new Promise((resolve) => {
    const dlg = $('#confirmDialog'), ok = $('#confirmOk');
    $('#confirmTitle').textContent = title;
    $('#confirmBody').textContent = body;
    ok.textContent = okLabel;
    ok.classList.toggle('danger-btn', danger);
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    dlg.showModal();
    ok.focus();
  });
}

function promptFolderName({ title, desc = '', initial = '', okLabel = 'Save', disallow = [] }) {
  return new Promise((resolve) => {
    const dlg = $('#boardPromptDialog'), form = $('#boardPromptForm'), input = $('#boardPromptInput'), err = $('#boardPromptErr');
    $('#boardPromptTitle').textContent = title;
    $('#boardPromptDesc').textContent = desc;
    $('#boardPromptDesc').hidden = !desc;
    $('#boardPromptOk').textContent = okLabel;
    input.value = initial;
    err.hidden = true;
    const lowerDisallow = new Set(disallow.map((s) => s.toLowerCase()));
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      form.removeEventListener('submit', onSubmit);
      $('#boardPromptCancel').removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onClose);
      resolve(val);
    };
    const onCancel = () => { dlg.close('cancel'); finish(null); };
    const onClose = () => finish(null);
    const onSubmit = (e) => {
      e.preventDefault();
      const v = input.value.replace(/[\r\n\0]/g, '').replace(/\s+/g, ' ').trim();
      if (!v || v.length > 64) {
        err.textContent = 'Folder name must be 1–64 characters.';
        err.hidden = false; input.focus(); return;
      }
      if (lowerDisallow.has(v.toLowerCase())) {
        err.textContent = `Folder "${v}" already exists here.`;
        err.hidden = false; input.focus(); return;
      }
      dlg.close('ok');
      finish(v);
    };
    form.addEventListener('submit', onSubmit);
    $('#boardPromptCancel').addEventListener('click', onCancel);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

async function createNewBoardPrompt(folderId = null) {
  const f = folderId ? folderById(folderId) : null;
  const name = await promptBoardName({
    title: f ? `New board in "${f.name}"` : 'New board',
    desc: 'Use letters, numbers, - and _.',
    okLabel: 'Create',
    disallow: S.boards || [],
  });
  if (!name) return;
  if (folderId) {
    const r = await orgPost('/api/boards/create', { name, folderId });
    if (r) openBoard(r.board);
    return;
  }
  openBoard(name);
}

async function createFolderPrompt(parentId = null) {
  const parent = parentId ? folderById(parentId) : null;
  const siblings = orgFolders().filter((f) => (f.parentId || null) === (parentId || null)).map((f) => f.name);
  const name = await promptFolderName({
    title: parent ? `New subfolder in "${parent.name}"` : 'New folder',
    desc: 'Group related boards together.',
    okLabel: 'Create',
    disallow: siblings,
  });
  if (!name) return null;
  const r = await orgPost('/api/boards/folders', { name, parentId: parentId || null });
  if (r && parentId) { expandFolderAncestors(parentId); renderSidebarBoards(); }
  return r?.folder || null;
}

async function renameFolderFlow(id) {
  const f = folderById(id);
  if (!f) return;
  const siblings = orgFolders().filter((x) => x.id !== id && (x.parentId || null) === (f.parentId || null)).map((x) => x.name);
  const next = await promptFolderName({
    title: 'Rename folder',
    desc: `Rename "${f.name}" to:`,
    initial: f.name,
    okLabel: 'Rename',
    disallow: siblings,
  });
  if (!next || next === f.name) return;
  const r = await orgPost('/api/boards/folders/rename', { id, name: next });
  if (r) toast(`Renamed folder to "${r.folder.name}"`);
}

async function deleteFolderFlow(id) {
  const f = folderById(id);
  if (!f) return;
  const parent = f.parentId ? folderById(f.parentId) : null;
  const destLabel = parent ? `"${parent.name}"` : 'the top level';
  const ok = await confirmAction({
    title: `Delete folder "${f.name}"?`,
    body: `Any boards or subfolders inside will be moved to ${destLabel}. No boards will be deleted.`,
    okLabel: 'Delete folder',
  });
  if (!ok) return;
  const r = await orgPost('/api/boards/folders/delete', { id });
  if (r) {
    collapsedFolders.delete(id);
    saveCollapsedFolders();
    toast(`Deleted folder "${f.name}"`);
  }
}

async function renameBoardFlow(name) {
  const next = await promptBoardName({
    title: 'Rename board',
    desc: `Rename "${name}" to:`,
    initial: name,
    okLabel: 'Rename',
    disallow: (S.boards || []).filter((b) => b !== name),
  });
  if (!next || next === name) return;
  const r = await fetch('/api/boards/rename', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: name, to: next }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  for (const prefix of ['cam:', 'jdraw:sbfilters:']) {
    const v = localStorage.getItem(`${prefix}${name}`);
    if (v !== null) { localStorage.setItem(`${prefix}${next}`, v); localStorage.removeItem(`${prefix}${name}`); }
  }
  if (name === BOARD) return openBoard(r.board);
  renderBoards(r.boards, r.org);
  toast(`Renamed "${name}" to "${r.board}"`);
}

async function duplicateBoardFlow(name) {
  const r = await fetch('/api/boards/duplicate', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: name }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  renderBoards(r.boards, r.org);
  toast(`Duplicated as "${r.board}"`, () => openBoard(r.board));
}

const boardFile = $('#boardFile');
function chooseBoardFile() { boardFile.click(); }
$('#boardChooseFile').onclick = () => {
  $('#boardImportDialog').close();
  chooseBoardFile();
};
boardFile.onchange = async () => {
  const [file] = boardFile.files;
  boardFile.value = '';
  if (!file) return;
  boardFile.disabled = true;
  try {
    const res = await fetch('/api/boards/import', { method: 'POST', body: file });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Could not import board');
    openBoard(result.board);
  } catch (err) { toast(`Import failed. ${err.message}`); }
  finally { boardFile.disabled = false; }
};

async function exportBoardFlow(name) {
  try {
    if (name === BOARD) await sendChain;
    const res = await fetch(`/api/boards/export?board=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error((await res.json()).error || 'Could not export board');
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.jdraw.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    toast(Number(res.headers.get('x-jdraw-omitted-folders'))
      ? 'Folder-linked artifacts are represented by placeholders in the export.'
      : `Downloading "${a.download}"`);
  } catch (err) { toast(`Export failed. ${err.message}`); }
}

async function clearBoardFlow(name) {
  if (name === BOARD) {
    if (!S.elements.size) return toast('Board is already empty');
    const n = S.elements.size;
    const ok = await confirmAction({
      title: `Clear "${name}"?`,
      body: `Remove all ${n} ${n === 1 ? 'element' : 'elements'} from this board. You can undo this with ${IS_MAC ? '⌘Z' : 'Ctrl+Z'}.`,
      okLabel: 'Clear board',
    });
    if (!ok) return;
    deleteElements([...S.elements.keys()]);
    toast(`Cleared "${name}" (${IS_MAC ? '⌘Z' : 'Ctrl+Z'} to undo)`);
    return;
  }
  const ok = await confirmAction({
    title: `Clear "${name}"?`,
    body: `Remove all elements from "${name}".`,
    okLabel: 'Clear board',
  });
  if (!ok) return;
  const r = await fetch('/api/boards/clear', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ board: name, clientId: CLIENT_ID }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  toast(r.deleted ? `Cleared ${r.deleted} ${r.deleted === 1 ? 'element' : 'elements'} from "${name}"` : `"${name}" was already empty`);
}

async function deleteBoardFlow(name) {
  const ok = await confirmAction({
    title: `Delete "${name}"?`,
    body: 'This permanently deletes the board and all of its elements.',
    okLabel: 'Delete board',
  });
  if (!ok) return;
  const r = await fetch('/api/boards/delete', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ board: name }),
  }).then((x) => x.json()).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error);
  localStorage.removeItem(`cam:${name}`);
  localStorage.removeItem(`jdraw:sbfilters:${name}`);
  if (name === BOARD) {
    location.search = `?board=${encodeURIComponent(r.next || 'main')}`;
    return;
  }
  renderBoards(r.boards, r.org);
  toast(`Deleted "${name}"`);
}

async function copyBoardMarkdown(name = BOARD) {
  let md;
  if (name === BOARD) {
    md = buildBoardMarkdown([...S.elements.values()]);
  } else {
    const r = await fetch(`/api/state?board=${encodeURIComponent(name)}`).then((x) => x.json()).catch((e) => ({ error: e.message }));
    if (r.error) return toast(r.error);
    md = buildBoardMarkdown(r.elements || []);
  }
  if (!md.trim()) return toast(`"${name}" has nothing to copy`);
  toast(await copyText(md) ? `Copied "${name}" as Markdown` : 'Could not copy to the clipboard');
}

// ---------------------------------------------------------------------------- right-click context menu
const MOD_KBD = IS_MAC ? '⌘' : 'Ctrl+';
const SHIFT_KBD = IS_MAC ? '⇧' : 'Shift+';
const DEL_KBD = IS_MAC ? '⌫' : 'Del';
const CTX_ICON = {
  ...TYPE_ICON,
  sandbox: '<rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke-dasharray="3.5 2.5"/><rect x="9.5" y="11" width="5" height="4.5" rx="1"/><path d="M10.5 11V9.5a1.5 1.5 0 013 0V11"/>',
  at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 005 0V12a8.5 8.5 0 10-3.5 6.9"/>',
  comment: '<path d="M21 11.5a8.4 8.4 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.4 8.4 0 01-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.4 8.4 0 013.8-.9h.5a8.5 8.5 0 018 8z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shapes: '<rect x="3.5" y="10.5" width="9" height="9" rx="1.5"/><circle cx="15.5" cy="8.5" r="4.5"/>',
  paste: '<rect x="8" y="4" width="8" height="4" rx="1"/><path d="M8 6H6a2 2 0 00-2 2v11a2 2 0 002 2h12a2 2 0 002-2V8a2 2 0 00-2-2h-2"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  cut: '<circle cx="6.5" cy="17.5" r="2.5"/><circle cx="6.5" cy="6.5" r="2.5"/><path d="M8.5 8.5L19 19M8.5 15.5L19 5"/>',
  dup: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 000 12h3"/>',
  selectAll: '<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 3"/><path d="M9 12l2 2 4-4"/>',
  front: '<rect x="9" y="3" width="12" height="12" rx="2"/><path d="M15 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-8a2 2 0 012-2h4"/>',
  back: '<rect x="3" y="9" width="12" height="12" rx="2"/><path d="M9 9V5a2 2 0 012-2h8a2 2 0 012 2v8a2 2 0 01-2 2h-4"/>',
  fit: '<path d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4"/>',
  zoom: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  map: '<path d="M9 4.5L3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>',
  board: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5"/>',
  edit: '<path d="M4 20h4l11-11-4-4L4 16v4z"/>',
  ref: '<path d="M10 14l4-4M8.5 11.5l-2 2a3 3 0 004.2 4.2l2-2M15.5 12.5l2-2a3 3 0 00-4.2-4.2l-2 2"/>',
  md: '<path d="M5 4h10l4 4v12a1 1 0 01-1 1H5a1 1 0 01-1-1V5a1 1 0 011-1z"/><path d="M8 13h8M8 17h5"/>',
  clear: '<path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12"/><path d="M10 11v6M14 11v6"/>',
  trash: '<path d="M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12"/>',
  open: '<path d="M14 5h5v5M19 5l-9 9M10 7H6a2 2 0 00-2 2v9a2 2 0 002 2h9a2 2 0 002-2v-4"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  export: '<path d="M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4"/>',
  folder: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/>',
  folderPlus: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/><path d="M12 11v6M9 14h6"/>',
  pin: '<path d="M12 17v5M9 4h6l-1 5 3 3v1H7v-1l3-3-1-5z"/>',
  sort: '<path d="M4 7h11M4 12h8M4 17h5M17 7v10m0 0l-3-3m3 3l3-3"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
};

const ctxMenu = $('#ctxMenu'), ctxSubmenu = $('#ctxSubmenu');
const CTX = { open: false, items: [], subItems: [], subParentIdx: -1, active: 'main', idx: -1, subIdx: -1, subTimer: 0 };

function renderMenuList(box, items, prefix) {
  box.innerHTML = items.map((it, i) => {
    if (it.sep) return '<div class="ctx-sep" role="separator"></div>';
    if (it.head) return `<div class="ctx-head">${esc(it.head)}</div>`;
    const cls = `ctx-item${it.accent ? ' accent' : ''}${it.danger ? ' danger' : ''}`;
    const lead = it.avatar ? avatar(it.avatar) : it.icon ? `<svg viewBox="0 0 24 24">${it.icon}</svg>` : '';
    const right = [
      it.meta ? `<span class="ctx-meta">${esc(it.meta)}</span>` : '',
      it.check ? '<span class="ctx-check">✓</span>' : '',
      it.kbd ? `<kbd class="ctx-kbd">${esc(it.kbd)}</kbd>` : '',
      it.submenu ? '<span class="ctx-chev">▸</span>' : '',
    ].join('');
    return `<button type="button" class="${cls}" role="menuitem" data-act="${esc(it.id || '')}" data-${prefix}-idx="${i}"${it.disabled ? ' disabled' : ''}${it.submenu ? ' aria-haspopup="menu"' : ''}>${lead}<span class="ctx-lbl">${esc(it.label)}</span>${right}</button>`;
  }).join('');
}

function clampMenuPos(box, x, y) {
  box.style.left = '0px'; box.style.top = '0px';
  const w = box.offsetWidth || 220, h = box.offsetHeight || 200;
  const left = Math.max(8, Math.min(x, innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, innerHeight - h - 8));
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
}

function syncCtxHighlight() {
  for (const b of ctxMenu.querySelectorAll('.ctx-item')) {
    const i = Number(b.dataset.mIdx);
    b.classList.toggle('on', i === CTX.idx || i === CTX.subParentIdx);
  }
  for (const b of ctxSubmenu.querySelectorAll('.ctx-item')) {
    b.classList.toggle('on', CTX.active === 'sub' && Number(b.dataset.sIdx) === CTX.subIdx);
  }
}

function closeSubmenu() {
  clearTimeout(CTX.subTimer); CTX.subTimer = 0;
  CTX.subItems = []; CTX.subParentIdx = -1; CTX.subIdx = -1; CTX.active = 'main';
  ctxSubmenu.hidden = true;
  syncCtxHighlight();
}

function openSubmenu(parentIdx, focusFirst = false) {
  clearTimeout(CTX.subTimer); CTX.subTimer = 0;
  const item = CTX.items[parentIdx];
  if (!item?.submenu?.length) { closeSubmenu(); return; }
  CTX.subItems = item.submenu;
  CTX.subParentIdx = parentIdx;
  CTX.subIdx = focusFirst ? nextEnabled(item.submenu, -1, 1) : -1;
  CTX.active = focusFirst ? 'sub' : 'main';
  renderMenuList(ctxSubmenu, item.submenu, 's');
  ctxSubmenu.hidden = false;
  const parentBtn = ctxMenu.querySelector(`[data-m-idx="${parentIdx}"]`);
  const pr = parentBtn ? parentBtn.getBoundingClientRect() : ctxMenu.getBoundingClientRect();
  const sw = ctxSubmenu.offsetWidth || 190, sh = ctxSubmenu.offsetHeight || 160;
  let left = pr.right + 4;
  if (left + sw > innerWidth - 8) left = Math.max(8, pr.left - sw - 4);
  const top = Math.max(8, Math.min(pr.top - 4, innerHeight - sh - 8));
  ctxSubmenu.style.left = `${Math.round(left)}px`;
  ctxSubmenu.style.top = `${Math.round(top)}px`;
  syncCtxHighlight();
}

function closeCtxMenu() {
  if (!CTX.open) return;
  CTX.open = false; CTX.items = []; CTX.idx = -1;
  closeSubmenu();
  ctxMenu.hidden = true;
}

function openCtxMenu(x, y, items) {
  closeCtxMenu();
  CTX.open = true;
  CTX.items = items;
  CTX.idx = -1;
  CTX.active = 'main';
  renderMenuList(ctxMenu, items, 'm');
  ctxMenu.hidden = false;
  clampMenuPos(ctxMenu, x, y);
  syncCtxHighlight();
}

function nextEnabled(items, cur, delta) {
  const enabled = items.map((it, i) => (!it.sep && !it.head && !it.disabled ? i : -1)).filter((i) => i >= 0);
  if (!enabled.length) return -1;
  const pos = enabled.indexOf(cur);
  if (pos < 0) return delta > 0 ? enabled[0] : enabled[enabled.length - 1];
  return enabled[(pos + delta + enabled.length) % enabled.length];
}

function runCtxItem(item, parentIdx) {
  if (!item || item.disabled) return;
  if (item.action) {
    const fn = item.action;
    closeCtxMenu();
    fn();
  } else if (item.submenu && parentIdx !== undefined) {
    openSubmenu(parentIdx, true);
  }
}

function handleCtxMenuKey(e) {
  if (!CTX.open) return false;
  if (e.key === 'Escape') { e.preventDefault(); closeCtxMenu(); return true; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const d = e.key === 'ArrowDown' ? 1 : -1;
    if (CTX.active === 'sub') CTX.subIdx = nextEnabled(CTX.subItems, CTX.subIdx, d);
    else { CTX.idx = nextEnabled(CTX.items, CTX.idx, d); if (CTX.subParentIdx !== CTX.idx) closeSubmenu(); }
    syncCtxHighlight();
    return true;
  }
  if (e.key === 'ArrowRight' && CTX.active === 'main' && CTX.items[CTX.idx]?.submenu) {
    e.preventDefault(); openSubmenu(CTX.idx, true); return true;
  }
  if (e.key === 'ArrowLeft' && CTX.active === 'sub') {
    e.preventDefault(); closeSubmenu(); return true;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (CTX.active === 'sub') runCtxItem(CTX.subItems[CTX.subIdx]);
    else runCtxItem(CTX.items[CTX.idx], CTX.idx);
    return true;
  }
  return false;
}

for (const box of [ctxMenu, ctxSubmenu]) {
  box.addEventListener('mousedown', (e) => e.preventDefault());
  box.addEventListener('contextmenu', (e) => e.preventDefault());
}
ctxMenu.addEventListener('pointermove', (e) => {
  const b = e.target.closest('.ctx-item'); if (!b) return;
  const i = Number(b.dataset.mIdx);
  if (i === CTX.idx && CTX.active === 'main') return;
  if (CTX.subParentIdx >= 0 && i === CTX.subParentIdx) {
    clearTimeout(CTX.subTimer); CTX.subTimer = 0;
    CTX.idx = i; CTX.active = 'main';
    syncCtxHighlight();
    return;
  }
  const apply = () => {
    CTX.idx = i; CTX.active = 'main';
    if (CTX.items[i]?.submenu) openSubmenu(i, false);
    else closeSubmenu();
    syncCtxHighlight();
  };
  if (CTX.subParentIdx >= 0) {
    clearTimeout(CTX.subTimer);
    CTX.subTimer = setTimeout(apply, 180);
  } else apply();
});
ctxMenu.addEventListener('click', (e) => {
  const b = e.target.closest('.ctx-item'); if (!b) return;
  clearTimeout(CTX.subTimer); CTX.subTimer = 0;
  const i = Number(b.dataset.mIdx);
  runCtxItem(CTX.items[i], i);
});
ctxSubmenu.addEventListener('pointerenter', () => { clearTimeout(CTX.subTimer); CTX.subTimer = 0; });
ctxSubmenu.addEventListener('pointermove', (e) => {
  clearTimeout(CTX.subTimer); CTX.subTimer = 0;
  const b = e.target.closest('.ctx-item'); if (!b) return;
  const i = Number(b.dataset.sIdx);
  CTX.active = 'sub'; CTX.subIdx = i;
  syncCtxHighlight();
});
ctxSubmenu.addEventListener('click', (e) => {
  const b = e.target.closest('.ctx-item'); if (!b) return;
  runCtxItem(CTX.subItems[Number(b.dataset.sIdx)]);
});

addEventListener('pointerdown', (e) => {
  if (!CTX.open) return;
  if (e.target.closest('#ctxMenu, #ctxSubmenu')) return;
  closeCtxMenu();
  if (e.button === 0 && e.target.closest('#stage')) { e.preventDefault(); e.stopPropagation(); }
}, true);
addEventListener('blur', closeCtxMenu);
addEventListener('resize', closeCtxMenu);
stage.addEventListener('wheel', closeCtxMenu, { passive: true });

// ---- menu builders ----
function addAtPoint(type, w) {
  if (type === 'note' || type === 'text') {
    const el = type === 'note'
      ? newEl('note', { x: Math.round(w.x - 110), y: Math.round(w.y - 90), w: 220, h: 180, color: 'yellow', text: '' })
      : newEl('text', { x: Math.round(w.x), y: Math.round(w.y - 14), w: 320, h: 30, fontSize: 20, text: '' });
    S.elements.set(el.id, el); renderAll();
    S.selection = new Set([el.id]);
    setTool('select');
    startEditNew(el);
    return;
  }
  const def = { rect: [200, 120], ellipse: [160, 160], frame: [1280, 800] }[type];
  if (!def) return;
  const el = newEl(type, {
    x: Math.round(w.x - (type === 'frame' ? 0 : def[0] / 2)),
    y: Math.round(w.y - (type === 'frame' ? 0 : def[1] / 2)),
    w: def[0], h: def[1], color: 'white',
    ...(type === 'frame' ? { text: 'Frame' } : {}),
  });
  addElements([el]);
  setTool('select');
}

function copyReference(ids) {
  const text = `On the jdraw canvas (board "${BOARD}"), look at: ${ids.map((id) => `${id} (${describe(S.elements.get(id))})`).join(', ')}`;
  copyText(text).then((ok) => toast(ok ? 'Reference copied. Paste it to your agent.' : 'Could not copy to the clipboard'));
}

function tagAgentMenuItem(ids, w) {
  const n = ids.length;
  const label = n ? `Tag agent (${n} selected)…` : 'Tag agent…';
  const agents = taggableAgents();
  const submenu = [
    { id: 'tag-dialog', label: 'Choose agent & prompt…', icon: CTX_ICON.at, action: () => openTag(ids, undefined, { anchor: w }) },
    { id: 'leave-comment', label: 'Leave as comment…', icon: CTX_ICON.comment, action: () => openTag(ids, undefined, { anchor: w, comment: true }) },
    ...(agents.length ? [
      { sep: true },
      ...agents.map((name) => {
        const busy = [...S.tasks.values()].filter((t) => t.agent === name && ACTIVE.includes(t.status)).length;
        return { id: `tag-${name}`, label: `@${name}`, avatar: name, meta: busy ? `${busy} working` : '', action: () => openTag(ids, name, { anchor: w }) };
      }),
    ] : []),
  ];
  return { id: 'tag', label, icon: CTX_ICON.at, kbd: '@', accent: true, action: () => openTag(ids, undefined, { anchor: w }), submenu };
}

function boardSubmenuItems(name) {
  const isCurrent = name === BOARD;
  return [
    { id: 'board-new', label: 'New board…', icon: CTX_ICON.plus, action: createNewBoardPrompt },
    { id: 'board-rename', label: 'Rename board…', icon: CTX_ICON.edit, action: () => renameBoardFlow(name) },
    { id: 'board-duplicate', label: 'Duplicate board', icon: CTX_ICON.dup, action: () => duplicateBoardFlow(name) },
    { id: 'board-import', label: 'Import board…', icon: CTX_ICON.import, action: chooseBoardFile },
    { id: 'board-export', label: 'Export board', icon: CTX_ICON.export, action: () => exportBoardFlow(name) },
    { id: 'board-md', label: 'Copy as Markdown', icon: CTX_ICON.md, disabled: isCurrent && !S.elements.size, action: () => copyBoardMarkdown(name) },
    { sep: true },
    { id: 'board-clear', label: 'Clear board', icon: CTX_ICON.clear, danger: true, disabled: isCurrent && !S.elements.size, action: () => clearBoardFlow(name) },
    { id: 'board-delete', label: 'Delete board…', icon: CTX_ICON.trash, danger: true, action: () => deleteBoardFlow(name) },
  ];
}

function selectionMenuItems(ids, w) {
  const single = ids.length === 1 ? S.elements.get(ids[0]) : null;
  const canEdit = single && single.type !== 'arrow' && single.type !== 'draw';
  const sandboxItems = single?.type === 'frame'
    ? (isSandbox(single)
        ? [
            { id: 'enter-sandbox', label: 'Step into sandbox', icon: CTX_ICON.sandbox, action: () => enterSandbox(single.id) },
            ...(!single.session || !S.tasks.has(single.session)
              ? [{ id: 'assign-sandbox', label: 'Assign agent…', icon: CTX_ICON.at, accent: true, action: () => openSandboxDialog({ frameId: single.id, title: single.text, requireAgent: true }) }]
              : []),
            { sep: true },
          ]
        : [
            { id: 'to-sandbox', label: 'Turn into sandbox…', icon: CTX_ICON.sandbox, accent: true, action: () => openSandboxDialog({ frameId: single.id, title: single.text }) },
            { sep: true },
          ])
    : [];
  return [
    { head: single ? describe(single) : `${ids.length} elements selected` },
    ...sandboxItems,
    tagAgentMenuItem(ids, w),
    { id: 'copy-ref', label: 'Copy reference', icon: CTX_ICON.ref, action: () => copyReference(ids) },
    { sep: true },
    ...(canEdit ? [{ id: 'edit', label: 'Edit text', icon: CTX_ICON.edit, kbd: '↵', action: () => startEdit(single.id) }] : []),
    { id: 'dup', label: 'Duplicate', icon: CTX_ICON.dup, kbd: `${MOD_KBD}D`, action: () => duplicate(ids) },
    { id: 'copy', label: 'Copy', icon: CTX_ICON.copy, kbd: `${MOD_KBD}C`, action: () => copySelection(ids) },
    { id: 'cut', label: 'Cut', icon: CTX_ICON.cut, kbd: `${MOD_KBD}X`, action: () => cutSelection(ids) },
    { id: 'paste', label: 'Paste here', icon: CTX_ICON.paste, kbd: `${MOD_KBD}V`, action: () => pasteAt(w) },
    { sep: true },
    { id: 'front', label: 'Bring to front', icon: CTX_ICON.front, kbd: ']', action: () => { let z = maxZ(); updateElements(ids, (el) => { el.z = ++z; }); } },
    { id: 'back', label: 'Send to back', icon: CTX_ICON.back, kbd: '[', action: () => { let z = minZ(); updateElements(ids, (el) => { el.z = --z; }); } },
    { id: 'zoom-sel', label: 'Zoom to selection', icon: CTX_ICON.fit, action: () => fitTo(boundsOf(ids.map((id) => S.elements.get(id)).filter(Boolean)), 1.25) },
    { sep: true },
    { id: 'del', label: 'Delete', icon: CTX_ICON.trash, kbd: DEL_KBD, danger: true, action: () => deleteElements(ids) },
  ];
}

function canvasMenuItems(w) {
  const selIds = [...S.selection].filter((id) => S.elements.has(id));
  return [
    { id: 'add-note', label: 'Add sticky note', icon: CTX_ICON.note, kbd: 'N', action: () => addAtPoint('note', w) },
    { id: 'add-text', label: 'Add text', icon: CTX_ICON.text, kbd: 'T', action: () => addAtPoint('text', w) },
    {
      id: 'add-shape', label: 'Add shape', icon: CTX_ICON.shapes,
      submenu: [
        { id: 'add-rect', label: 'Rectangle', icon: CTX_ICON.rect, kbd: 'R', action: () => addAtPoint('rect', w) },
        { id: 'add-ellipse', label: 'Ellipse', icon: CTX_ICON.ellipse, kbd: 'O', action: () => addAtPoint('ellipse', w) },
        { id: 'add-frame', label: 'Frame', icon: CTX_ICON.frame, kbd: 'F', action: () => addAtPoint('frame', w) },
      ],
    },
    { id: 'add-sandbox', label: 'New sandbox…', icon: CTX_ICON.sandbox, kbd: 'S', action: () => openSandboxDialog({ x: Math.round(w.x), y: Math.round(w.y), w: 900, h: 600 }) },
    { sep: true },
    { id: 'paste', label: 'Paste here', icon: CTX_ICON.paste, kbd: `${MOD_KBD}V`, action: () => pasteAt(w) },
    { id: 'undo', label: 'Undo', icon: CTX_ICON.undo, kbd: `${MOD_KBD}Z`, disabled: !S.undo.length, action: () => undoRedo(false) },
    { id: 'redo', label: 'Redo', icon: CTX_ICON.redo, kbd: `${SHIFT_KBD}${MOD_KBD}Z`, disabled: !S.redo.length, action: () => undoRedo(true) },
    { id: 'select-all', label: 'Select all', icon: CTX_ICON.selectAll, kbd: `${MOD_KBD}A`, disabled: !S.elements.size, action: () => { S.selection = new Set(S.elements.keys()); renderSelection(); sendPresence(); } },
    { sep: true },
    tagAgentMenuItem(selIds, w),
    { id: 'leave-comment-here', label: 'Leave comment here…', icon: CTX_ICON.comment, action: () => openTag([], undefined, { anchor: w, comment: true }) },
    { id: 'copy-md', label: 'Copy as Markdown', icon: CTX_ICON.md, disabled: !S.elements.size, action: () => copyBoardMarkdown(BOARD) },
    { sep: true },
    { id: 'zoom-fit', label: 'Zoom to fit', icon: CTX_ICON.fit, kbd: `${SHIFT_KBD}1`, action: () => fitTo(boundsOf([...S.elements.values()])) },
    { id: 'zoom-100', label: 'Reset zoom (100%)', icon: CTX_ICON.zoom, kbd: `${MOD_KBD}0`, action: () => zoomAt(innerWidth / 2, innerHeight / 2, 1 / S.cam.z) },
    { id: 'toggle-minimap', label: 'Minimap', icon: CTX_ICON.map, check: minimapOn(), action: () => { localStorage.setItem(MM_KEY, minimapOn() ? '0' : '1'); queueMinimap(true); } },
    { sep: true },
    { id: 'board-menu', label: `Board “${BOARD}”`, icon: CTX_ICON.board, submenu: boardSubmenuItems(BOARD) },
  ];
}

stage.addEventListener('contextmenu', (e) => {
  if (S.editing && e.target.closest('[contenteditable="true"], [contenteditable="plaintext-only"]')) return;
  if (e.target.closest('iframe')) return;
  e.preventDefault();
  const w = toWorld(e.clientX, e.clientY);
  const sbCover = e.target.closest('.sbcover');
  if (sbCover && S.elements.has(sbCover.dataset.sbId)) {
    const sid = sbCover.dataset.sbId;
    S.selection = new Set([sid]);
    renderSelection(); sendPresence();
    openCtxMenu(e.clientX, e.clientY, selectionMenuItems([sid], w));
    return;
  }
  const hit = elementAt(e.clientX, e.clientY);
  const selEls = [...S.selection].map((id) => S.elements.get(id)).filter(Boolean);
  const selBox = selEls.length > 1 ? boundsOf(selEls) : null;
  const inSelBox = !!selBox && w.x >= selBox.x && w.x <= selBox.x + selBox.w && w.y >= selBox.y && w.y <= selBox.y + selBox.h;

  if (hit && S.selection.has(hit.id)) {
    openCtxMenu(e.clientX, e.clientY, selectionMenuItems([...S.selection], w));
    return;
  }
  if (inSelBox && (!hit || hit.type === 'frame')) {
    openCtxMenu(e.clientX, e.clientY, selectionMenuItems([...S.selection], w));
    return;
  }
  if (hit && (hit.type !== 'frame' || e.target.closest('.label'))) {
    if (e.shiftKey) S.selection.add(hit.id);
    else S.selection = new Set([hit.id]);
    renderSelection(); sendPresence();
    openCtxMenu(e.clientX, e.clientY, selectionMenuItems([...S.selection], w));
    return;
  }
  openCtxMenu(e.clientX, e.clientY, canvasMenuItems(w));
});

function moveDestinationItems(currentFolderId, excludeIds, onPick, allowCreate = true) {
  const flat = folderTreeFlat().filter(({ folder }) => !excludeIds.has(folder.id));
  return [
    {
      id: 'move-root',
      label: 'Top level',
      icon: CTX_ICON.board,
      check: !currentFolderId,
      disabled: !currentFolderId,
      action: () => onPick(null),
    },
    ...(flat.length ? [{ sep: true }] : []),
    ...flat.map(({ folder, depth }) => ({
      id: `move-folder-${folder.id}`,
      label: `${depth ? `${'  '.repeat(depth)}↳ ` : ''}${folder.name}`,
      icon: CTX_ICON.folder,
      check: currentFolderId === folder.id,
      disabled: currentFolderId === folder.id,
      action: () => onPick(folder.id),
    })),
    ...(allowCreate ? [
      { sep: true },
      {
        id: 'move-new-folder',
        label: 'New folder…',
        icon: CTX_ICON.folderPlus,
        action: async () => {
          const created = await createFolderPrompt(null);
          if (created) await onPick(created.id);
        },
      },
    ] : []),
  ];
}

const boardsPane = $('[data-pane="boards"]');
boardsPane?.addEventListener('contextmenu', (e) => {
  if (e.target.closest('input, textarea')) return;
  e.preventDefault();
  const folderLi = e.target.closest('li[data-folder]');
  if (folderLi) {
    const id = folderLi.dataset.folder;
    const f = folderById(id);
    if (!f) return;
    openCtxMenu(e.clientX, e.clientY, [
      { head: f.name },
      { id: 'folder-new-board', label: 'New board here…', icon: CTX_ICON.plus, action: () => createNewBoardPrompt(id) },
      { id: 'folder-new-sub', label: 'New subfolder…', icon: CTX_ICON.folderPlus, action: () => createFolderPrompt(id) },
      { id: 'folder-rename', label: 'Rename folder…', icon: CTX_ICON.edit, action: () => renameFolderFlow(id) },
      { id: 'folder-move', label: 'Move folder', icon: CTX_ICON.folder, submenu: moveDestinationItems(f.parentId || null, folderDescendantIds(id), (dest) => moveFolderTo(id, dest), false) },
      { sep: true },
      { id: 'folder-delete', label: 'Delete folder…', icon: CTX_ICON.trash, danger: true, action: () => deleteFolderFlow(id) },
    ]);
    return;
  }
  const li = e.target.closest('li[data-board]');
  if (!li) {
    openCtxMenu(e.clientX, e.clientY, [
      { id: 'board-new', label: 'New board…', icon: CTX_ICON.plus, action: () => createNewBoardPrompt(null) },
      { id: 'folder-new', label: 'New folder…', icon: CTX_ICON.folderPlus, action: () => createFolderPrompt(null) },
      { id: 'board-import', label: 'Import board…', icon: CTX_ICON.import, action: chooseBoardFile },
      { sep: true },
      { id: 'board-sort-alpha', label: 'Sort: Name (A–Z)', icon: CTX_ICON.sort, check: boardSort === 'alpha', action: () => setBoardSort('alpha') },
      { id: 'board-sort-recent', label: 'Sort: Recently edited', icon: CTX_ICON.clock, check: boardSort === 'recent', action: () => setBoardSort('recent') },
    ]);
    return;
  }
  const name = li.dataset.board;
  const pinned = isBoardPinned(name);
  const items = [
    { head: name },
    ...(name !== BOARD ? [{ id: 'board-open', label: 'Open board', icon: CTX_ICON.open, action: () => openBoard(name) }] : []),
    { id: 'board-pin', label: pinned ? 'Unpin board' : 'Pin board', icon: CTX_ICON.pin, action: () => togglePinBoard(name) },
    { id: 'board-move', label: 'Move to folder', icon: CTX_ICON.folder, submenu: moveDestinationItems(boardFolderOf(name), new Set(), (fid) => moveBoardToFolder(name, fid), true) },
    { sep: true },
    ...boardSubmenuItems(name),
  ];
  openCtxMenu(e.clientX, e.clientY, items);
});

// ---------------------------------------------------------------------------- inline arrow label editor
function startEditArrow(id) {
  const el = S.elements.get(id);
  const geom = el && arrowGeometry(el);
  if (!el || !geom) return;
  const input = $('#arrowEdit');
  if (!input) return;
  const sx = geom.mid.x * S.cam.z + S.cam.x;
  const sy = geom.mid.y * S.cam.z + S.cam.y;
  S.editing = id;
  renderSelection();
  input.value = el.text || '';
  input.style.left = `${Math.max(90, Math.min(innerWidth - 90, sx))}px`;
  input.style.top = `${Math.max(40, Math.min(innerHeight - 40, sy))}px`;
  input.hidden = false;
  input.focus();
  input.select();
  const snap = snapshot([id]);
  let finished = false;
  const done = (cancel) => {
    if (finished) return;
    finished = true;
    input.removeEventListener('blur', onBlur);
    input.removeEventListener('keydown', onKey);
    input.hidden = true;
    S.editing = null;
    const cur = S.elements.get(id);
    if (cur && !cancel) {
      const next = input.value.trim();
      if (next) cur.text = next; else delete cur.text;
      commitDiffs(snap);
    }
    renderAll();
  };
  const onBlur = () => done(false);
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); done(false); }
    else if (e.key === 'Escape') { e.preventDefault(); done(true); }
  };
  input.addEventListener('blur', onBlur);
  input.addEventListener('keydown', onKey);
}

// ---------------------------------------------------------------------------- guided tour & reading order
function stepSortKey(raw) {
  const s = String(raw ?? '').trim();
  const low = s.toLowerCase();
  if (low === 'start' || low === 'intro' || low === 'begin') return [-1, 0, ''];
  const m = /^(\d+(?:\.\d+)?)(.*)$/.exec(s);
  if (m) return [0, Number(m[1]), m[2].trim().toLowerCase()];
  return [1, 0, low];
}
function compareStepKeys(a, b) {
  return (a[0] - b[0]) || (a[1] - b[1]) || a[2].localeCompare(b[2]);
}
function compareReadingPos(a, b) {
  const ra = rectOf(a), rb = rectOf(b);
  if (!ra || !rb) return 0;
  if (Math.abs(ra.y - rb.y) > 90) return ra.y - rb.y;
  return ra.x - rb.x;
}
function stepHeadingFor(els) {
  const primary = els[0];
  if (!primary) return 'Step';
  const lines = textLines(primary);
  return clip(lines[0] || TYPE_NAME[primary.type] || primary.type, 72);
}
function stepCaptionFor(els) {
  const primary = els[0];
  if (!primary) return '';
  const lines = textLines(primary);
  if (lines.length > 1) return clip(lines.slice(1).join(' '), 220);
  if (els.length > 1) return `Showing ${els.length} grouped items.`;
  return '';
}
function buildAutoTourSteps() {
  const all = [...S.elements.values()];
  const boxes = all.filter((e) => e.type !== 'arrow' && e.type !== 'draw');
  if (!boxes.length) return [];

  // 1. Explicit step badges take top priority.
  const stepped = boxes.filter((e) => e.step != null && String(e.step).trim() !== '');
  if (stepped.length) {
    const groups = new Map();
    for (const el of stepped) {
      const k = String(el.step).trim();
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(el);
    }
    return [...groups.entries()]
      .sort(([ka, ea], [kb, eb]) => compareStepKeys(stepSortKey(ka), stepSortKey(kb)) || compareReadingPos(ea[0], eb[0]))
      .map(([label, els]) => {
        els.sort(compareReadingPos);
        return {
          ids: els.map((e) => e.id),
          title: `${label}. ${stepHeadingFor(els)}`,
          caption: stepCaptionFor(els),
        };
      });
  }

  // 2. Follow connected arrow graph if arrows connect elements.
  const boxMap = new Map(boxes.map((e) => [e.id, e]));
  const arrows = all.filter((e) => e.type === 'arrow' && e.from?.id && e.to?.id && boxMap.has(e.from.id) && boxMap.has(e.to.id) && e.from.id !== e.to.id);
  if (arrows.length) {
    const out = new Map(), inDeg = new Map();
    for (const a of arrows) {
      if (!out.has(a.from.id)) out.set(a.from.id, []);
      out.get(a.from.id).push(a);
      inDeg.set(a.to.id, (inDeg.get(a.to.id) || 0) + 1);
      if (!inDeg.has(a.from.id)) inDeg.set(a.from.id, 0);
    }
    for (const list of out.values()) list.sort((p, q) => compareReadingPos(boxMap.get(p.to.id), boxMap.get(q.to.id)));
    const involved = [...inDeg.keys()].map((id) => boxMap.get(id)).filter(Boolean).sort(compareReadingPos);
    const visited = new Set();
    const order = [];
    const visitFrom = (startId) => {
      const queue = [startId];
      while (queue.length) {
        const cur = queue.shift();
        if (visited.has(cur)) continue;
        visited.add(cur);
        order.push(cur);
        for (const edge of out.get(cur) || []) {
          if (!visited.has(edge.to.id)) queue.push(edge.to.id);
        }
      }
    };
    for (const el of involved) if ((inDeg.get(el.id) || 0) === 0 && !visited.has(el.id)) visitFrom(el.id);
    for (const el of involved) if (!visited.has(el.id)) visitFrom(el.id);
    return order.map((id) => {
      const el = boxMap.get(id);
      return { ids: [id], title: stepHeadingFor([el]), caption: stepCaptionFor([el]) };
    });
  }

  // 3. Fallback: top-level elements (frames & loose cards) in reading order.
  const frames = boxes.filter((e) => e.type === 'frame');
  const top = boxes.filter((e) => !frames.some((f) => f !== e && contains(f, e) && f.w * f.h > e.w * e.h));
  top.sort(compareReadingPos);
  return top.map((el) => ({ ids: [el.id], title: stepHeadingFor([el]), caption: stepCaptionFor([el]) }));
}

function liveSavedTour() {
  if (!S.tour?.steps?.length) return null;
  const steps = S.tour.steps
    .map((s) => ({ ...s, ids: (s.ids || []).filter((id) => S.elements.has(id)) }))
    .filter((s) => s.ids.length);
  if (!steps.length) return null;
  return { ...S.tour, steps };
}
function currentTourIds() {
  const st = S.tourState;
  if (!st?.active) return new Set();
  const step = st.steps[st.index];
  return new Set(step?.ids || []);
}
function activeTourArrowIds() {
  const st = S.tourState;
  const set = new Set();
  if (!st?.active) return set;
  const cur = new Set(st.steps[st.index]?.ids || []);
  const prev = new Set(st.steps[st.index - 1]?.ids || []);
  const next = new Set(st.steps[st.index + 1]?.ids || []);
  for (const el of S.elements.values()) {
    if (el.type !== 'arrow' || !el.from?.id || !el.to?.id) continue;
    const fromCur = cur.has(el.from.id), toCur = cur.has(el.to.id);
    if ((prev.has(el.from.id) && toCur) || (fromCur && next.has(el.to.id)) || (fromCur && toCur)) {
      set.add(el.id);
    }
  }
  return set;
}
function tourTransitionHint(st) {
  const cur = new Set(st.steps[st.index]?.ids || []);
  const next = new Set(st.steps[st.index + 1]?.ids || []);
  if (!next.size) return '';
  for (const el of S.elements.values()) {
    if (el.type === 'arrow' && el.text && cur.has(el.from?.id) && next.has(el.to?.id)) {
      return `Next: “${el.text}” →`;
    }
  }
  return '';
}

function renderTourBar() {
  const bar = $('#tourBar'), btn = $('#tourBtn'), dot = $('#tourDot');
  const saved = liveSavedTour();
  const st = S.tourState;
  const active = !!st?.active && st.steps.length > 0;
  document.body.classList.toggle('tour-on', active);
  btn?.setAttribute('aria-pressed', String(active));
  if (dot) dot.hidden = !saved || active;
  if (!bar) return;
  bar.hidden = !active;
  if (!active) return;

  const step = st.steps[st.index] || st.steps[0];
  const avEl = $('#tourAv');
  if (st.author && !st.auto && !isGenericAgent(st.author)) {
    avEl.innerHTML = avatar(st.author);
    avEl.hidden = false;
  } else {
    avEl.innerHTML = '';
    avEl.hidden = true;
  }
  $('#tourTitle').textContent = st.title || (st.auto ? 'Board reading flow' : 'Guided walkthrough');
  $('#tourCount').textContent = `${st.index + 1} / ${st.steps.length}`;
  const stepEls = step.ids.map((id) => S.elements.get(id)).filter(Boolean);
  $('#tourStepTitle').textContent = step.title || stepHeadingFor(stepEls);
  const cap = $('#tourCaption');
  const capText = step.caption || '';
  cap.textContent = capText;
  cap.hidden = !capText;

  const hint = tourTransitionHint(st);
  const hintEl = $('#tourEdgeHint');
  hintEl.textContent = hint;
  hintEl.hidden = !hint;

  const dots = $('#tourDots');
  dots.innerHTML = st.steps.map((s, i) =>
    `<button type="button" class="tour-dot-btn${i === st.index ? ' on' : ''}" data-tour-idx="${i}" role="tab" aria-selected="${i === st.index}" title="${esc(s.title || `Step ${i + 1}`)}"></button>`
  ).join('');
  $('#tourPrev').disabled = st.index <= 0;
  const isLast = st.index >= st.steps.length - 1;
  $('#tourNext').textContent = isLast ? 'Done ✓' : 'Next →';
}

function syncTourUi() {
  if (S.tourState?.active) {
    const st = S.tourState;
    const valid = st.steps
      .map((s) => ({ ...s, ids: s.ids.filter((id) => S.elements.has(id)) }))
      .filter((s) => s.ids.length);
    if (!valid.length) {
      S.tourState = null;
    } else {
      st.steps = valid;
      if (st.index >= valid.length) st.index = valid.length - 1;
    }
  }
  renderTourBar();
}

function focusTourStep(step, animate = true) {
  if (!step) return;
  const els = step.ids.map((id) => S.elements.get(id)).filter(Boolean);
  if (!els.length) return;
  const b = boundsOf(els);
  if (b) fitTo(b, 1.25, animate);
}

function startTour({ index = 0, focus = true, targetId = null } = {}) {
  const saved = liveSavedTour();
  let steps, title, author, auto;
  if (saved && (!targetId || saved.steps.some((s) => s.ids.includes(targetId)))) {
    steps = saved.steps;
    title = saved.title || 'Guided walkthrough';
    author = saved.author || null;
    auto = false;
  } else {
    steps = buildAutoTourSteps();
    title = 'Board reading flow';
    author = null;
    auto = true;
  }
  if (!steps.length) {
    toast('Add elements to the board to start a guided tour');
    return;
  }
  let idx = Math.max(0, Math.min(steps.length - 1, index));
  if (targetId) {
    const found = steps.findIndex((s) => s.ids.includes(targetId));
    if (found >= 0) idx = found;
  }
  S.selection.clear();
  S.tourState = { active: true, steps, index: idx, title, author, auto };
  renderAll();
  if (focus) focusTourStep(steps[idx], true);
}

function goTour(idx) {
  const st = S.tourState;
  if (!st?.active) return;
  if (idx >= st.steps.length) { stopTour(); return; }
  if (idx < 0) return;
  S.selection.clear();
  st.index = idx;
  renderAll();
  focusTourStep(st.steps[idx], true);
}

function stopTour() {
  if (!S.tourState?.active) return;
  S.tourState = null;
  renderAll();
}

function onTourEvent(tour, start, author) {
  S.tour = tour;
  if (!tour) {
    if (S.tourState?.active && !S.tourState.auto) S.tourState = null;
    renderAll();
    return;
  }
  startTour({ index: 0, focus: !!start });
  if (!start && author && author !== 'you') {
    toast(`${author} added a guided walkthrough (${tour.steps.length} steps)`, () => focusTourStep(S.tourState?.steps?.[0], true));
  }
}

$('#tourBtn').onclick = () => { if (S.tourState?.active) stopTour(); else startTour(); };
$('#tourClose').onclick = stopTour;
$('#tourPrev').onclick = () => goTour((S.tourState?.index || 0) - 1);
$('#tourNext').onclick = () => goTour((S.tourState?.index || 0) + 1);
$('#tourDots').onclick = (e) => {
  const b = e.target.closest('[data-tour-idx]');
  if (b) goTour(Number(b.dataset.tourIdx));
};
