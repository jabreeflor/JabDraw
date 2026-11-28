// The agent-facing tool set. The same definitions back the MCP endpoint
// (/mcp), the REST tool endpoint (/api/tools/:name) and the `canvas` CLI,
// so every harness gets identical behaviour.
import { readFileSync, existsSync } from 'node:fs';
import { saveAsset } from './assets.mjs';
import { TYPES, taskAgents } from './store.mjs';
import { boardTranscriptSummary, formatTranscript, hasTaskLog, listTranscripts, sessionLabel } from './transcripts.mjs';
import { analyzeLayout, boxSummary, inspectMutation, rectContains } from './layout.mjs';
import { renderBoardSnapshot } from './snapshot.mjs';

export const MCP_IMAGES = Symbol('jdraw.mcpImages');

export const GUIDE = `jdraw is a shared infinite canvas. A human is looking at it live in a browser while you edit it.
Coordinates are world pixels: x grows right, y grows down. Every element has an id.

Element types (fields beyond id/type/x/y/w/h):
- note: sticky note. text, color.
- text: free text. text, fontSize, color.
- rect / ellipse: shapes. text (centered label), color (fill), stroke.
- frame: an artboard / screen (e.g. 1280x800 Mac window, 390x844 phone). text = frame title. Put children inside it using "parent": frameId and x/y relative to the frame.
- html: a live, fully interactive artifact: a real web page on its own origin, so scripts, ES modules, CDN libraries, canvas/WebGL, audio, forms, localStorage, fetch and fullscreen all work, and the human can click, type and play in it right on the canvas. Give ONE of:
    html: "<!doctype html>..." (single page or fragment),
    files: {"index.html": "...", "app.js": "...", "style.css": "..."} (multi-file app; relative links work),
    dir: "/absolute/folder" (serve a folder from disk, e.g. a build output; edits show on reload).
  text = title. Best tool for high-fidelity UI: real prototypes, not pictures of them. Its uncaught errors and console.error/warn show up under "console" in canvas_read: check after adding or changing one, and fix what broke.
- embed: any live web page by url (a localhost dev server, a Figma/YouTube embed link). text = title.
- image: src (http(s) URL) or path (local file to import). text = caption.
- video: src (URL) or path (local mp4/webm/mov to import). Optional autoplay, loop, muted, poster, controls (default true). text = title.
- audio: src or path (mp3/wav/ogg/m4a). text = title.
- arrow: from / to = element id or {x, y}. Optional text (rendered as a readable pill label), color, dashed (boolean, good for secondary/optional links), strokeWidth (number, default 2; use 3 for primary paths), curve (number in px to arc around cards; opposite arrows between the same two elements auto-curve), startHead / endHead (booleans; default endHead true).
- draw: freehand drawing or highlight. points [[x,y],...] (or [[x,y,pressure],...]), color, size ("s"|"m"|"l"|"xl"), dash ("draw"|"solid"|"dashed"|"dotted"), fill ("none"|"semi"|"solid"), opacity (0.1..1), brush ("draw"|"highlight").
Colors: yellow, orange, pink, red, purple, blue, teal, green, gray, white, black, or any CSS color.
Fonts: text on notes, text, shapes, frame titles and arrow labels is hand-drawn by default. Set font: "draw" | "sans" | "serif" | "mono" on any of them to change it (e.g. "mono" for code, "sans" for crisp UI copy). Hand-drawn text runs a little narrower than sans, so it fits wherever sans does.
Reading-order badges (step): set step (e.g. 1, 2, 3 or "Start") on any note, shape, text, frame, or artifact to render a crisp numbered/labeled corner badge so the human immediately sees where to read first and next.

Making boards easy to read (important whenever adding multiple elements, diagrams, proposals, or reviews):
- Lay out content along a clear reading direction (left-to-right or top-to-bottom) with generous gaps (80–160px between cards/columns) and clear section titles or frames — avoid dumping ungrouped cards in a pile.
- Connect related ideas, flows, and sections with labeled arrows (short verb/transition labels like "triggers", "next", "if error", "feeds into"). Use color or strokeWidth: 3 for the main reading path, dashed: true for optional/reference links, and curve (e.g. 40 or -40) so arrows arc cleanly past other cards.
- Add step badges ("Start", 1, 2, 3…) to key entry points and sequential sections so the reading order is obvious even when zoomed out.
- For multi-part layouts or explanations (3+ stops), publish a guided walkthrough with canvas_tour (each step points to element ids with a short title and 1–2 sentence caption) so the human can step through your board with Next/Prev.

Sessions: the human can tag one or more agents on the canvas (e.g. "@claude @codex turn these notes into a flow"). Multiple tagged agents share ONE collaborative thread and work in parallel on the same board. When asked to "check the canvas", call canvas_tasks and claim a session by setting it "running". While you work, new messages from the human arrive as "humanMessages" and messages from teammates arrive as "peerMessages" (both combined in "threadMessages"): read them and coordinate so you build on each other's work. Talk back or coordinate with canvas_reply (mention @teammate to hand off); ask the human with canvas_ask (waits for the answer). Finish with canvas_task_update "done" and a short result. Use canvas_tag (with "agent" or "agents") to start a session for other agents.

Sandboxes: each piece of work can have its own part of the canvas. Call canvas_sandbox from your session to claim yours: a frame titled with the work, outlined in your session's state. Things you add without x/y or with "parent": sandboxId land inside it, and the sandbox grows automatically (shifting sibling sandboxes out of the way so work never collides). Sessions you start with canvas_tag get their sandbox nested inside yours. Only the agents in that piece of work and the human can change what is inside a sandbox, so leave other sessions' sandboxes alone (ask in their thread instead).
Once your session has a sandbox, ALL of its work goes inside it: notes, plans, screenshots, artifacts, results and PR links. Place things with "parent": sandboxId and x/y relative to the sandbox, or omit x/y. Never place your work by absolute coordinates outside it (not right of the board, not just below the sandbox): anything that would land outside is moved inside and reported under "relocated" in the result. A session started by canvas_tag from a session with a sandbox gets its own sandbox inside that one automatically on its first canvas_add.

Spatial awareness & avoiding overlaps:
- canvas_read returns BOTH a rendered visual PNG snapshot of the canvas (with coordinate rulers, element IDs, sandbox borders, open-space hints, and red OVERLAP / orange SPILL highlights) AND a structured "layout" object (mySandbox, sandboxes, overlaps, spills, openRegions, asciiMap).
- NEVER guess arbitrary coordinates on an occupied board. Before placing elements, check the snapshot and layout.openRegions, omit x/y to auto-place without overlapping, or place with "parent": sandboxId.
- canvas_add and canvas_update immediately report "warnings" (and a zoomed-in snapshot) if anything overlaps another element or spills out of a frame/sandbox — fix those collisions with canvas_update right away.
- Call canvas_snapshot (whole board, or zoomed to a sandbox / ids / region) after building or rearranging a layout to visually verify everything is clean and readable.

Transcripts & design history: every agent session and canvas comment on a board preserves its transcript (conversation thread plus any harness run log). canvas_read includes the board's recent transcripts automatically so you already have context on prior design decisions. Use canvas_transcripts to read or search all transcripts across every agent, finished/active sessions, comments, resolved threads, raw run logs (includeLogs: true), or other boards (allBoards: true), and canvas_thread for a single session's complete conversation and run log. Whenever the human asks about a past design decision, rationale, or earlier agent work, consult the transcripts.

Working style:
- Call canvas_read first to see what exists visually and structurally, what the human has selected, where they are looking, and prior agent transcripts.
- Omit x/y to auto-place cleanly without overlapping, or lay things out deliberately inside frames/sandboxes using "parent": frameId and layout.openRegions (with a sandbox, layout.openRegions only lists space inside it: layout.mySandbox.nextOpen gives the next free spot, as absolute x/y and as relX/relY for "parent").
- Use canvas_changes(since=version) to see what changed since you last looked, including the human's edits.
- After adding or arranging a layout, check any warnings and use canvas_snapshot to verify there are no overlaps or spills, then call canvas_focus with its ids (or canvas_tour for a multi-step walkthrough).
- Prefer updating existing elements over duplicating them. Do not delete the human's work unless asked.`;

const boardProp = { type: 'string', description: 'Board name (default: the most recently edited board).' };

const elementSchema = {
  type: 'object',
  description: 'An element. Required: type. Optional: id, x, y, w, h, text, color, stroke, fontSize, font, step, html, src, path, from, to, dashed, strokeWidth, curve, startHead, endHead, points, parent.',
  properties: {
    type: { type: 'string', enum: TYPES },
    id: { type: 'string', description: 'Optional stable id you choose (e.g. "home-screen").' },
    x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
    text: { type: 'string' },
    color: { type: 'string' },
    stroke: { type: 'string' },
    fontSize: { type: 'number' },
    font: { type: 'string', enum: ['draw', 'sans', 'serif', 'mono'], description: 'Typeface for the element\'s text. Default "draw" (hand-drawn).' },
    step: { oneOf: [{ type: 'number' }, { type: 'string' }], description: 'Reading-order badge shown on the corner of the element (e.g. 1, 2, 3 or "Start").' },
    html: { type: 'string', description: 'html artifact: a full page or fragment.' },
    files: { type: 'object', description: 'html artifact: {"index.html": "...", "app.js": "..."}; relative paths between them work.', additionalProperties: { type: 'string' } },
    dir: { type: 'string', description: 'html artifact: absolute path of a folder to serve (index.html is the entry).' },
    url: { type: 'string', description: 'embed: page to show live.' },
    src: { type: 'string', description: 'image/video/audio: http(s) URL.' },
    path: { type: 'string', description: 'image/video/audio: absolute local file to import.' },
    autoplay: { type: 'boolean' }, loop: { type: 'boolean' }, muted: { type: 'boolean' }, poster: { type: 'string' },
    parent: { type: 'string', description: 'Frame id; x/y become relative to that frame.' },
    from: { description: 'Arrow start: element id or {x,y}.' },
    to: { description: 'Arrow end: element id or {x,y}.' },
    dashed: { type: 'boolean', description: 'Arrow: dashed stroke (good for secondary/optional links).' },
    curve: { type: 'number', description: 'Arrow: perpendicular bend offset in px (positive or negative) to curve cleanly around cards.' },
    startHead: { type: 'boolean', description: 'Arrow: draw an arrowhead at the start end too (bidirectional).' },
    endHead: { type: 'boolean', description: 'Arrow: draw an arrowhead at the target end (default true; set false for a plain connector).' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
    size: { type: 'string', enum: ['s', 'm', 'l', 'xl'], description: 'Draw stroke size.' },
    strokeWidth: { type: 'number', description: 'Explicit stroke width in world px (arrows & draw).' },
    dash: { type: 'string', enum: ['draw', 'solid', 'dashed', 'dotted'], description: 'Draw stroke style.' },
    fill: { type: 'string', enum: ['none', 'semi', 'solid'], description: 'Fill for closed draw shapes.' },
    opacity: { type: 'number', description: 'Draw opacity (0.1 to 1).' },
    brush: { type: 'string', enum: ['draw', 'highlight'], description: 'Brush kind: pen draw or translucent highlight.' },
    closed: { type: 'boolean', description: 'Whether a draw stroke is closed for fill.' },
  },
  required: ['type'],
};

function compact(el, full) {
  const out = { id: el.id, type: el.type };
  for (const [k, v] of Object.entries(el)) {
    if (v == null || k === 'createdAt' || k === 'updatedAt') continue;
    if (!full && k === 'html' && v.length > 1500) { out.html = v.slice(0, 1500) + `… [${v.length} chars, read with ids+full]`; continue; }
    if (!full && k === 'points' && v.length > 20) { out.points = `[${v.length} points]`; continue; }
    if (!full && k === 'src' && v.startsWith('data:')) { out.src = '[inline image]'; continue; }
    if (!full && k === 'files') { out.files = Object.fromEntries(Object.entries(v).map(([f, c]) => [f, c.length > 400 ? `${c.slice(0, 400)}… [${c.length} chars]` : c])); continue; }
    out[k] = v;
  }
  return out;
}

// Copies a local image/video/audio file into the canvas's assets.
function importMedia(el) {
  if (!el.path || !['image', 'video', 'audio'].includes(el.type)) return el;
  if (!existsSync(el.path)) throw new Error(`File not found: ${el.path}`);
  const { url } = saveAsset(readFileSync(el.path), el.path);
  const { path, ...rest } = el;
  return { ...rest, src: url };
}
function withErrors(b, el, out) {
  const logs = b.artifactLogs.get(el.id);
  if (logs?.length) out.console = logs.slice(-8).map((l) => `${l.level}: ${l.msg}${l.count > 1 ? ` (x${l.count})` : ''}`);
  return out;
}

// A session handed work by another session (canvas_tag) always gets its own sandbox inside
// the parent's before it adds anything, so delegated work never lands loose on the board.
function autoClaimSandbox(store, boardName, b, elements, ctx) {
  if (!ctx.task || !ctx.author || ctx.author === 'you') return null;
  const t = b.tasks.get(ctx.task);
  if (!t?.parentTask || store.sandboxFor(b, ctx.task) || !store.sandboxFor(b, t.parentTask)) return null;
  const makesThings = elements.some((el) => el && el.type !== 'arrow' && el.type !== 'draw' && !(el.parent && b.elements.has(String(el.parent))));
  if (!makesThings) return null;
  const r = store.claimSandbox(boardName, ctx.task, { author: ctx.author });
  return { id: r.sandbox, x: r.x, y: r.y, w: r.w, h: r.h, note: 'This session had no sandbox yet, so one was claimed inside the session that handed you this work. Your elements were placed in it.' };
}

// Tells the agent which of its elements were moved into its sandbox, and how to avoid it.
function relocationReport(b, res) {
  if (!res.relocated?.length) return {};
  const home = b.elements.get(res.sandbox);
  const title = home?.text || res.sandbox;
  return {
    relocated: res.relocated,
    sandboxNote: `${res.relocated.length} element(s) would have landed outside your sandbox "${title}" (id "${res.sandbox}", ${home ? `${Math.round(home.x)},${Math.round(home.y)} ${Math.round(home.w)}x${Math.round(home.h)}` : ''}), so they were moved inside it (see "relocated" for where). All of this session's work stays in its sandbox: place things with "parent": "${res.sandbox}" and x/y relative to it, or omit x/y. The sandbox grows to fit.`,
  };
}

export const tools = [
  {
    name: 'canvas_read',
    description: 'Read the shared canvas: a visual PNG snapshot (when non-empty), spatial layout summary (sandboxes, overlaps, spills, openRegions, ASCII map), every element (sorted back-to-front), the human\'s current selection and viewport, the board\'s agent transcripts, and the board version. Call this before editing.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        ids: { type: 'array', items: { type: 'string' }, description: 'Only these elements.' },
        sandbox: { type: 'string', description: 'Optional sandbox or frame id to focus the visual snapshot and filter elements to its contents.' },
        image: { type: 'boolean', description: 'Include a rendered visual PNG snapshot of the canvas (default true when non-empty).' },
        full: { type: 'boolean', description: 'Do not truncate long html/points or transcripts.' },
      },
    },
    run(store, a, ctx) {
      const b = store.board(a.board);
      let els = [...b.elements.values()].sort((p, q) => (p.z || 0) - (q.z || 0));
      if (a.ids?.length) {
        els = els.filter((e) => a.ids.includes(e.id));
      } else if (a.sandbox) {
        const frame = b.elements.get(String(a.sandbox));
        if (frame) {
          const fr = store.rectOf(b, frame);
          els = els.filter((e) => e.id === frame.id || (e.type !== 'arrow' && rectContains(fr, store.rectOf(b, e), 2)));
        }
      }
      const { transcriptCount, transcripts } = boardTranscriptSummary(store, b.name, { ids: a.ids, full: !!a.full });
      const wantImage = ctx.includeImages !== false && a.image !== false && b.elements.size > 0;
      const snap = wantImage
        ? renderBoardSnapshot(store, b.name, {
            sandbox: a.sandbox || null,
            ids: a.ids?.length ? a.ids : null,
            task: ctx.task || null,
          })
        : null;
      const layout = snap ? snap.layout : analyzeLayout(store, b, { task: ctx.task || null, includeAscii: true });
      const out = {
        board: b.name,
        version: b.version,
        count: b.elements.size,
        bounds: store.bounds(b),
        humanSelection: b.presence.selection,
        humanViewport: b.presence.viewport,
        layout,
        ...(b.tour ? { tour: b.tour } : {}),
        elements: els.map((e) => withErrors(b, e, compact(e, a.full))),
        transcriptCount,
        transcripts,
      };
      if (snap) out[MCP_IMAGES] = [{ data: snap.base64, mimeType: 'image/png' }];
      return out;
    },
  },
  {
    name: 'canvas_snapshot',
    description: 'Render a visual PNG snapshot and spatial layout report of the canvas (or zoom into a specific sandbox, frame, element ids, or world region), with world-coordinate rulers, element IDs, sandbox borders, open-space hints, and red OVERLAP / orange SPILL highlights. Use this to visually inspect the board or verify your layout after edits.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        sandbox: { type: 'string', description: 'Frame or sandbox id to zoom into (shows its contents and any spilling elements).' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Zoom to frame these element ids.' },
        region: {
          type: 'object',
          description: 'Custom world region to render.',
          properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
          required: ['x', 'y', 'w', 'h'],
        },
        width: { type: 'number', description: 'Image width in pixels (default 1120, range 360-1600).' },
        height: { type: 'number', description: 'Image height in pixels (default 760, range 260-1200).' },
        showOpenSpace: { type: 'boolean', description: 'Show green FREE open-space hints (default true).' },
      },
    },
    run(store, a, ctx) {
      const b = store.board(a.board);
      const snap = renderBoardSnapshot(store, b.name, {
        sandbox: a.sandbox || null,
        ids: a.ids?.length ? a.ids : null,
        region: a.region || null,
        width: a.width,
        height: a.height,
        task: ctx.task || null,
        showOpenSpace: a.showOpenSpace !== false,
      });
      const qs = new URLSearchParams({ board: b.name });
      if (a.sandbox) qs.set('sandbox', String(a.sandbox));
      if (a.ids?.length) qs.set('ids', a.ids.join(','));
      const out = {
        board: b.name,
        version: b.version,
        width: snap.width,
        height: snap.height,
        viewport: snap.viewport,
        snapshotUrl: `/api/snapshot?${qs}`,
        layout: snap.layout,
      };
      out[MCP_IMAGES] = [{ data: snap.base64, mimeType: 'image/png' }];
      return out;
    },
  },
  {
    name: 'canvas_add',
    description: 'Add one or more elements to the canvas. Returns their ids, positions, and any overlap/spill warnings. Omit x/y to auto-place without overlapping; use parent to position inside a frame or sandbox.',
    inputSchema: { type: 'object', properties: { board: boardProp, elements: { type: 'array', items: elementSchema } }, required: ['elements'] },
    run(store, a, ctx) {
      if (!Array.isArray(a.elements) || !a.elements.length) throw new Error('elements must be a non-empty array');
      const boardName = a.board || store.defaultBoard();
      const b = store.board(boardName);
      const claimed = autoClaimSandbox(store, boardName, b, a.elements, ctx);
      const homeBefore = ctx.task ? store.sandboxFor(b, ctx.task) : null;
      const prevSize = homeBefore ? { w: homeBefore.w, h: homeBefore.h } : null;
      const res = store.apply(boardName, a.elements.map((el) => ({ op: 'add', element: importMedia(el) })), ctx);
      const added = res.ops.filter((o) => o.op === 'add').map((o) => ({ id: o.id, type: o.element.type, x: o.element.x, y: o.element.y, w: o.element.w, h: o.element.h }));
      const homeAfter = ctx.task ? store.sandboxFor(b, ctx.task) : null;
      const sandboxGrew = !!(homeAfter && prevSize && (homeAfter.w !== prevSize.w || homeAfter.h !== prevSize.h));
      const issue = inspectMutation(store, b, added.map((x) => x.id), { task: ctx.task || null });
      const out = {
        version: res.version,
        added,
        ...(claimed ? { sandboxClaimed: claimed } : {}),
        ...(sandboxGrew ? { sandbox: { id: homeAfter.id, ...boxSummary(homeAfter), grew: true } } : {}),
        ...relocationReport(b, res),
        ...(issue ? {
          warnings: issue.warnings,
          overlaps: issue.overlaps,
          spills: issue.spills,
          suggestedOpenRegions: issue.suggestedOpenRegions,
          advice: issue.advice,
        } : {}),
      };
      if (issue && ctx.includeImages !== false) {
        const focusIds = [...new Set([
          ...added.map((x) => x.id),
          ...issue.overlaps.flatMap((o) => [o.a, o.b]),
          ...issue.spills.flatMap((s) => [s.elementId, s.frameId]),
        ])];
        const snap = renderBoardSnapshot(store, boardName, { ids: focusIds, width: 960, height: 640, task: ctx.task || null });
        out[MCP_IMAGES] = [{ data: snap.base64, mimeType: 'image/png' }];
      }
      return out;
    },
  },
  {
    name: 'canvas_update',
    description: 'Change existing elements. Each update is {id, ...fields to change}. Set a field to null to remove it. Reports warnings if updated elements overlap or spill.',
    inputSchema: {
      type: 'object',
      properties: { board: boardProp, updates: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: true } } },
      required: ['updates'],
    },
    run(store, a, ctx) {
      if (!Array.isArray(a.updates) || !a.updates.length) throw new Error('updates must be a non-empty array');
      const boardName = a.board || store.defaultBoard();
      const b = store.board(boardName);
      const ops = a.updates.map(({ id, ...patch }) => {
        if (patch.path) {
          const cur = b.elements.get(String(id));
          patch.src = importMedia({ type: cur?.type || 'image', path: patch.path }).src;
          delete patch.path;
        }
        return { op: 'update', id: String(id), patch };
      });
      const res = store.apply(boardName, ops, ctx);
      const updated = res.ops.map((o) => o.id);
      const touched = a.updates.map((u) => String(u.id));
      const issue = inspectMutation(store, b, touched, { task: ctx.task || null });
      const out = {
        version: res.version,
        updated,
        ...relocationReport(b, res),
        ...(issue ? {
          warnings: issue.warnings,
          overlaps: issue.overlaps,
          spills: issue.spills,
          suggestedOpenRegions: issue.suggestedOpenRegions,
          advice: issue.advice,
        } : {}),
      };
      if (issue && ctx.includeImages !== false) {
        const focusIds = [...new Set([
          ...touched,
          ...issue.overlaps.flatMap((o) => [o.a, o.b]),
          ...issue.spills.flatMap((s) => [s.elementId, s.frameId]),
        ])];
        const snap = renderBoardSnapshot(store, boardName, { ids: focusIds, width: 960, height: 640, task: ctx.task || null });
        out[MCP_IMAGES] = [{ data: snap.base64, mimeType: 'image/png' }];
      }
      return out;
    },
  },
  {
    name: 'canvas_delete',
    description: 'Delete elements by id (arrows attached to them go too).',
    inputSchema: { type: 'object', properties: { board: boardProp, ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] },
    run(store, a, ctx) {
      const res = store.apply(a.board || store.defaultBoard(), (a.ids || []).map((id) => ({ op: 'delete', id: String(id) })), ctx);
      return { version: res.version, deleted: res.ops.map((o) => o.id) };
    },
  },
  {
    name: 'canvas_changes',
    description: 'What changed since a board version (from an earlier read/add). Shows who made each change: "you" is the human.',
    inputSchema: { type: 'object', properties: { board: boardProp, since: { type: 'number' } }, required: ['since'] },
    run(store, a) {
      const r = store.changesSince(a.board || store.defaultBoard(), Number(a.since) || 0);
      return {
        version: r.version,
        truncated: r.truncated,
        changes: r.ops.map(({ before, element, patch, ...o }) => ({ ...o, ...(element ? { element: compact(element) } : {}), ...(patch ? { patch: compact(patch) } : {}) })),
      };
    },
  },
  {
    name: 'canvas_selection',
    description: 'The elements the human currently has selected in the browser (full detail), plus their viewport. Use when they say "this" or "the selected one".',
    inputSchema: { type: 'object', properties: { board: boardProp } },
    run(store, a) {
      const b = store.board(a.board);
      return {
        version: b.version,
        viewport: b.presence.viewport,
        selected: b.presence.selection.map((id) => b.elements.get(id)).filter(Boolean).map((e) => withErrors(b, e, compact(e, true))),
      };
    },
  },
  {
    name: 'canvas_focus',
    description: 'Pan and zoom the human\'s view to show the given elements, and flash them.',
    inputSchema: { type: 'object', properties: { board: boardProp, ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] },
    run(store, a, ctx) {
      const b = store.board(a.board);
      store.emit(b.name, { type: 'focus', ids: a.ids, author: ctx.author });
      return { ok: true };
    },
  },
  {
    name: 'canvas_tour',
    description: 'Publish (or clear) an interactive guided walkthrough of the board so the human can step through your work with Next/Prev and read short explanations at each stop. Great for multi-part diagrams, flows, and reviews.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        title: { type: 'string', description: 'Short walkthrough title (e.g. "Checkout flow").' },
        steps: {
          type: 'array',
          description: 'Ordered stops in reading order.',
          items: {
            type: 'object',
            properties: {
              ids: { type: 'array', items: { type: 'string' }, description: 'Element ids to frame and spotlight on this stop.' },
              id: { type: 'string', description: 'Shorthand for a single element id.' },
              title: { type: 'string', description: 'Short heading for this stop.' },
              caption: { type: 'string', description: '1–2 sentence explanation of what to read here and why it matters.' },
            },
          },
        },
        start: { type: 'boolean', description: 'If true, immediately glide the human\'s camera to step 1 (default false: shows the walkthrough bar ready to start).' },
        clear: { type: 'boolean', description: 'Remove the board\'s saved walkthrough.' },
      },
    },
    run(store, a, ctx) {
      const board = a.board || store.defaultBoard();
      const tour = store.setTour(board, a.clear ? { clear: true } : { title: a.title, steps: a.steps }, { author: ctx.author, start: !!a.start, task: ctx.task });
      return { ok: true, tour };
    },
  },
  {
    name: 'canvas_tasks',
    description: 'Sessions the human (or another agent) started for you by tagging you on the canvas, e.g. "@codex tighten this layout" or "@claude @codex collaborate on this". Lists your open ones with their threads. Claim one by setting it "running" with canvas_task_update; then talk to the human and teammates with canvas_reply / canvas_ask. For reading past sessions or other agents\' design discussions, use canvas_transcripts (or pass all: true).',
    inputSchema: { type: 'object', properties: { board: boardProp, all: { type: 'boolean', description: 'Every session for every agent, any status.' } } },
    run(store, a, ctx) {
      const board = a.board || store.defaultBoard();
      let list = store.taskList(board);
      if (!a.all) {
        list = list.filter((t) => {
          const agents = taskAgents(t);
          const mine = agents.includes(ctx.author) || t.agent === 'any';
          const myStatus = t.participants?.[ctx.author]?.status || t.status;
          return t.status !== 'comment' && mine
            && (['queued', 'running', 'waiting'].includes(myStatus) || store.hasUndelivered(board, t.id, ctx.author))
            && (!t.dispatch || t.id === ctx.task);
        });
      }
      const b = store.board(board);
      return {
        sessions: list.map((t) => {
          const agents = taskAgents(t);
          const label = agents.length > 1 ? agents.join(' + ') : sessionLabel(t);
          return {
            id: t.id,
            agent: t.agent,
            agents,
            session: label,
            title: t.title,
            status: t.status,
            resolved: !!t.resolved,
            participants: Object.fromEntries(agents.map((ag) => [ag, t.participants?.[ag]?.status || t.status])),
            by: t.by,
            updatedAt: t.updatedAt,
            hasLog: hasTaskLog(store.dataDir, t.id),
            targets: t.targets.map((id) => compact(b.elements.get(id) || { id, type: 'deleted' })),
            thread: t.messages.map((m) => ({ from: m.from, text: m.text })),
          };
        }),
      };
    },
  },
  {
    name: 'canvas_task_update',
    description: 'Set a session\'s status: "running" when you start (this claims it, so the human\'s messages reach you), "done" or "failed" when finished. A result is posted to the thread.',
    inputSchema: {
      type: 'object',
      properties: { board: boardProp, id: { type: 'string', description: 'Session id (defaults to yours).' }, status: { type: 'string', enum: ['running', 'done', 'failed'] }, result: { type: 'string' } },
      required: ['status'],
    },
    run(store, a, ctx) {
      const board = a.board || store.defaultBoard();
      const id = a.id || ctx.task;
      if (!id) throw new Error('Which session? Pass id (see canvas_tasks).');
      const existing = store.board(board).tasks.get(id);
      const agents = taskAgents(existing);
      const patch = { status: a.status, ...(a.status === 'running' ? { claimedBy: ctx.session || ctx.author } : { endedAt: Date.now() }) };
      const t = agents.includes(ctx.author)
        ? store.updateParticipant(board, id, ctx.author, patch)
        : store.updateTask(board, id, patch);
      if (a.result) store.addMessage(board, id, { from: ctx.author, text: a.result, final: a.status !== 'running' });
      return { ok: true, session: { id: t.id, status: t.status } };
    },
  },
  {
    name: 'canvas_reply',
    description: 'Post a message to the human (and any collaborating teammates) in your session thread: progress, coordination, an answer to what they wrote, or what you did. Keep it short. Does not wait.',
    inputSchema: { type: 'object', properties: { board: boardProp, id: { type: 'string', description: 'Session id (defaults to yours).' }, text: { type: 'string' } }, required: ['text'] },
    run(store, a, ctx) {
      const id = a.id || ctx.task;
      if (!id) throw new Error('Which session? Pass id (see canvas_tasks).');
      store.addMessage(a.board || store.defaultBoard(), id, { from: ctx.author, text: a.text });
      return { ok: true };
    },
  },
  {
    name: 'canvas_ask',
    description: 'Ask the human a question in your session thread and wait for their answer (up to timeout_sec, default 600). Use when you need a decision before going on.',
    inputSchema: {
      type: 'object',
      properties: { board: boardProp, id: { type: 'string', description: 'Session id (defaults to yours).' }, question: { type: 'string' }, timeout_sec: { type: 'number' } },
      required: ['question'],
    },
    async run(store, a, ctx) {
      const board = a.board || store.defaultBoard();
      const id = a.id || ctx.task;
      if (!id) throw new Error('Which session? Pass id (see canvas_tasks).');
      store.takeUndelivered(board, id, ctx.author);
      store.addMessage(board, id, { from: ctx.author, text: a.question });
      const existing = store.board(board).tasks.get(id);
      const isParticipant = taskAgents(existing).includes(ctx.author);
      if (isParticipant) store.updateParticipant(board, id, ctx.author, { status: 'waiting' });
      else store.updateTask(board, id, { status: 'waiting' });
      const answer = await store.waitForHuman(board, id, Math.min(1800, Math.max(10, Number(a.timeout_sec) || 600)) * 1000, ctx.author);
      const cur = store.board(board).tasks.get(id);
      const curSt = isParticipant ? cur?.participants?.[ctx.author]?.status : cur?.status;
      if (curSt === 'waiting') {
        if (isParticipant) store.updateParticipant(board, id, ctx.author, { status: 'running' });
        else store.updateTask(board, id, { status: 'running' });
      }
      return answer ? { answer: answer.text } : { answer: null, note: 'No answer yet. Make a sensible choice, say which in canvas_reply, and carry on.' };
    },
  },
  {
    name: 'canvas_thread',
    description: 'The full conversation transcript of a session or comment thread (defaults to yours), including messages from the human and all collaborating teammates, with optional raw harness run log.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        id: { type: 'string' },
        includeLog: { type: 'boolean', description: 'Include raw harness run log (stdout/stderr) if available.' },
        full: { type: 'boolean', description: 'Do not truncate long run logs (messages are always full).' },
      },
    },
    run(store, a, ctx) {
      const boardName = a.board || store.defaultBoard();
      const id = a.id || ctx.task;
      const t = id && store.board(boardName).tasks.get(id);
      if (!t) throw new Error('Session not found');
      const agents = taskAgents(t);
      const { messages, ...meta } = formatTranscript(store, boardName, t, {
        full: true,
        includeLog: !!a.includeLog,
        maxLogChars: a.full ? 60000 : 12000,
      });
      return {
        ...meta,
        agents,
        participants: Object.fromEntries(agents.map((ag) => [ag, t.participants?.[ag]?.status || t.status])),
        thread: messages,
      };
    },
  },
  {
    name: 'canvas_transcripts',
    description: 'Read or search all agent session and comment transcripts across every agent (finished, active, failed, and resolved), optionally including raw harness run logs or searching across all boards. Use this to recall prior design decisions, rationale, or earlier agent discussions.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        allBoards: { type: 'boolean', description: 'Search/read transcripts across every board instead of only one.' },
        agent: { type: 'string', description: 'Filter by agent name (e.g. claude, codex, agy, pi, opencode, or "comment").' },
        elementId: { type: 'string', description: 'Filter to transcripts targeting or mentioning this element id.' },
        query: { type: 'string', description: 'Case-insensitive keyword search across titles, messages, targets, and raw run logs.' },
        includeLogs: { type: 'boolean', description: 'Include raw harness run logs (stdout/stderr) when available.' },
        full: { type: 'boolean', description: 'Do not truncate long messages or run logs.' },
        limit: { type: 'number', description: 'Maximum number of transcripts to return (default 25, max 200).' },
      },
    },
    run(store, a) {
      return listTranscripts(store, {
        board: a.board,
        allBoards: !!a.allBoards,
        agent: a.agent,
        elementId: a.elementId,
        query: a.query,
        includeLogs: !!a.includeLogs,
        full: !!a.full,
        limit: a.limit,
      });
    },
  },
  {
    name: 'canvas_tag',
    description: 'Hand work to one or more agents (claude, codex, pi, opencode, agy): starts a single-agent or multi-agent collaborative session in the background.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        agent: { type: 'string', description: 'Single agent to tag (or use "agents" to collaborate with multiple agents).' },
        agents: { type: 'array', items: { type: 'string' }, description: 'Multiple agents to start together in one shared collaborative thread.' },
        prompt: { type: 'string' },
        targets: { type: 'array', items: { type: 'string' } },
        access: { type: 'string', enum: ['full', 'canvas'], description: 'Tool access: "full" (shell, web, files, canvas; default) or "canvas" (canvas + read-only).' },
        model: { type: 'string', description: 'Optional model id or alias override for this session.' },
        models: { type: 'object', description: 'Optional per-agent model overrides, e.g. {"claude": "opus", "codex": "gpt-6.2-sol"}.', additionalProperties: { type: 'string' } },
      },
      required: ['prompt'],
    },
    run(store, a, ctx) {
      const t = store.createTask(a.board || store.defaultBoard(), {
        agent: a.agent,
        agents: a.agents,
        prompt: a.prompt,
        targets: a.targets || [],
        by: ctx.author,
        parentTask: ctx.task || undefined,
        access: a.access,
        ...(a.model !== undefined ? { model: a.model } : {}),
        ...(a.models !== undefined ? { models: a.models } : {}),
      });
      const list = taskAgents(t);
      return { session: t.id, agents: list, name: list.length > 1 ? list.join(' + ') : `${t.agent} #${t.n}`, status: t.status };
    },
  },
  {
    name: 'canvas_sandbox',
    description: 'Claim your session\'s own part of the canvas (a sandbox). Returns its frame id; calling again returns the same one. Afterwards, things you add without x/y land inside it and it grows to fit. If another session handed you this work, your sandbox sits inside theirs. Only the agents in this piece of work and the human can edit inside it.',
    inputSchema: {
      type: 'object',
      properties: {
        board: boardProp,
        id: { type: 'string', description: 'Session id (defaults to yours).' },
        title: { type: 'string', description: 'What the work is, shown on the sandbox (defaults to the session title).' },
        w: { type: 'number' }, h: { type: 'number' },
      },
    },
    run(store, a, ctx) {
      const id = a.id || ctx.task;
      if (!id) throw new Error('canvas_sandbox needs a session: run it from a tagged session, or pass id (see canvas_tasks).');
      return { ...store.claimSandbox(a.board || store.defaultBoard(), id, { title: a.title, w: a.w, h: a.h, author: ctx.author }), note: 'Add your work inside it: omit x/y, or use "parent" with this id.' };
    },
  },
  {
    name: 'canvas_boards',
    description: 'List boards. Any new board name passed to another tool is created on first write.',
    inputSchema: { type: 'object', properties: {} },
    run(store) { return { boards: store.listBoards() }; },
  },
];

export const toolMap = new Map(tools.map((t) => [t.name, t]));

/**
 * Runs a tool for an agent. ctx: { author, task (session id the agent runs for), session (MCP session) }.
 * Anything the human wrote in that agent's thread since its last call is attached to the result,
 * so messages reach an agent mid-run without it having to poll.
 */
export async function runTool(store, name, args = {}, ctx = {}) {
  const tool = toolMap.get(name);
  if (!tool) throw new Error(`Unknown tool "${name}"`);
  const boardName = args.board || store.defaultBoard();
  const b = store.board(boardName);
  const full = {
    author: ctx.author || 'agent',
    clientId: null,
    task: ctx.task || null,
    session: ctx.session || null,
    includeImages: ctx.includeImages !== false,
  };
  if (!full.task && full.session) {
    const claimed = [...b.tasks.values()].find((t) => t.claimedBy === full.session && ['running', 'waiting'].includes(t.status));
    if (claimed) full.task = claimed.id;
  }
  store.touchAgent(b, ctx.author, { task: !!full.task });
  const result = await tool.run(store, args, full);
  if (full.task && b.tasks.has(full.task) && name !== 'canvas_ask') {
    const fresh = store.takeUndelivered(boardName, full.task, full.author);
    if (fresh.length) {
      const humanMsgs = fresh.filter((m) => m.from === 'you');
      const peerMsgs = fresh.filter((m) => m.from !== 'you' && m.from !== 'system');
      const note = humanMsgs.length && peerMsgs.length
        ? `The human and teammate(s) wrote in shared thread ${full.task} while you work. Read them, coordinate with teammates, and reply with canvas_reply.`
        : peerMsgs.length
          ? `Teammate(s) (${[...new Set(peerMsgs.map((m) => `@${m.from}`))].join(', ')}) posted in shared thread ${full.task}. Read their update to coordinate and avoid duplicating work.`
          : `The human wrote to you in thread ${full.task} while you work. Read it, adjust what you're doing, and answer with canvas_reply.`;
      const out = {
        ...result,
        ...(humanMsgs.length ? { humanMessages: humanMsgs.map((m) => m.text) } : {}),
        ...(peerMsgs.length ? { peerMessages: peerMsgs.map((m) => ({ from: m.from, text: m.text })) } : {}),
        threadMessages: fresh.map((m) => ({ from: m.from, text: m.text })),
        note,
      };
      if (result?.[MCP_IMAGES]) out[MCP_IMAGES] = result[MCP_IMAGES];
      return out;
    }
  }
  return result;
}
