// Spatial awareness, overlap/spill detection, open-space suggestions, and
// compact ASCII layout maps so models can understand what is on the canvas
// before placing or editing elements.

const NON_BOX_TYPES = new Set(['arrow', 'draw']);

export function round1(n) {
  return Math.round(Number(n) * 10) / 10;
}

export function boxSummary(r) {
  return {
    x: round1(r.x),
    y: round1(r.y),
    w: round1(r.w),
    h: round1(r.h),
    right: round1(r.x + r.w),
    bottom: round1(r.y + r.h),
  };
}

export function rectIntersection(a, b, minSize = 2) {
  if (!a || !b) return null;
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < minSize || h < minSize) return null;
  return { x: round1(x1), y: round1(y1), w: round1(w), h: round1(h), area: Math.round(w * h) };
}

export function rectContains(outer, inner, tol = 2) {
  if (!outer || !inner) return false;
  return (
    inner.x >= outer.x - tol
    && inner.y >= outer.y - tol
    && inner.x + inner.w <= outer.x + outer.w + tol
    && inner.y + inner.h <= outer.y + outer.h + tol
  );
}

function rectsTouchOrOverlap(a, b, pad = 0) {
  return (
    a.x < b.x + b.w + pad
    && a.x + a.w + pad > b.x
    && a.y < b.y + b.h + pad
    && a.y + a.h + pad > b.y
  );
}

function sandboxStateOf(b, frame) {
  if (!frame.session) return frame.sandbox ? 'unassigned' : 'idle';
  const t = b.tasks.get(frame.session);
  if (!t) return 'idle';
  const fam = [];
  const walk = (id) => {
    const cur = b.tasks.get(id);
    if (!cur || fam.includes(cur)) return;
    fam.push(cur);
    for (const c of b.tasks.values()) if (c.parentTask === id) walk(c.id);
  };
  walk(frame.session);
  if (fam.some((x) => x.status === 'waiting')) return 'needs you';
  const map = { queued: 'working', running: 'working', waiting: 'needs you', done: 'done', failed: 'failed', cancelled: 'stopped' };
  return map[t.status] || 'idle';
}

function sandboxOwnerOf(b, frame) {
  if (!frame.session) return frame.sandbox ? 'unassigned' : null;
  const t = b.tasks.get(frame.session);
  if (!t) return null;
  if (Array.isArray(t.agents) && t.agents.length > 1) return t.agents.join(' + ');
  return t.agent ? `${t.agent} #${t.n || 1}` : null;
}

/**
 * Finds a guaranteed collision-free (x, y) position for a box of size w×h.
 * When container is given, searches inside the container (allowing it to grow downward).
 */
export function findFreeSpot(store, b, w, h, { container = null, gap = 40, pad = 40, topPad = 70, extraRects = [], skipIds = null } = {}) {
  const skip = skipIds instanceof Set ? skipIds : new Set(skipIds || []);
  const obstacles = [];
  for (const el of b.elements.values()) {
    if (skip.has(el.id) || NON_BOX_TYPES.has(el.type)) continue;
    const r = store.rectOf(b, el);
    if (!r) continue;
    if (container) {
      if (el.id === container.id) continue;
      // Ignore ancestor frames that wrap the container.
      if (el.type === 'frame' && rectContains(r, container, 2)) continue;
      // Include non-frame elements inside or overlapping container, and child sandboxes inside container.
      if (el.type === 'frame' && !store.isSandboxFrame(b, el) && rectContains(r, container, 2)) continue;
      if (!rectsTouchOrOverlap(container, r, gap)) continue;
      if (el.type === 'frame' && !store.isSandboxFrame(b, el)) continue;
      obstacles.push(r);
    } else {
      obstacles.push(r);
    }
  }
  for (const r of extraRects) if (r) obstacles.push(r);

  const collides = (x, y) => {
    const cand = { x, y, w, h };
    for (const o of obstacles) {
      if (rectsTouchOrOverlap(cand, o, Math.max(8, Math.min(20, gap / 2)))) return o;
    }
    return null;
  };

  if (container) {
    const minX = Math.round(container.x + pad);
    const maxX = Math.round(container.x + container.w - pad - w);
    const startY = Math.round(container.y + topPad);

    // Try scanning rows top-to-bottom inside the container.
    let y = startY;
    for (let rowGuard = 0; rowGuard < 60; rowGuard++) {
      let x = minX;
      let nextRowY = Infinity;
      for (let colGuard = 0; colGuard < 40; colGuard++) {
        const hit = collides(x, y);
        if (!hit) return { x: round1(x), y: round1(y) };
        nextRowY = Math.min(nextRowY, Math.round(hit.y + hit.h + gap));
        x = Math.round(hit.x + hit.w + gap);
        if (x > maxX) break;
      }
      y = Number.isFinite(nextRowY) && nextRowY > y ? nextRowY : y + h + gap;
    }
    // Fallback below all obstacles inside container.
    const maxBottom = obstacles.reduce((m, o) => Math.max(m, o.y + o.h), container.y + topPad - gap);
    return { x: round1(minX), y: round1(maxBottom + gap) };
  }

  // Board-level placement: start to the right of existing content.
  if (!obstacles.length) return { x: 0, y: 0 };
  const bb = store.bounds(b);
  const startX = bb ? Math.round(bb.x + bb.w + Math.max(80, gap * 2)) : 0;
  const startY = bb ? Math.round(bb.y) : 0;
  let x = startX;
  let y = startY;
  for (let i = 0; i < 40; i++) {
    const hit = collides(x, y);
    if (!hit) return { x: round1(x), y: round1(y) };
    x = Math.round(hit.x + hit.w + gap);
  }
  return { x: round1(startX), y: round1((bb ? bb.y + bb.h : 0) + 120) };
}

function shortLabel(el) {
  const raw = String(el.text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return el.id;
  return raw.length > 26 ? `${raw.slice(0, 24)}..` : raw;
}

const MAP_TOKENS = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Generates a compact ASCII minimap with world-coordinate axes so even
 * text-only models and CLI users immediately understand the 2D board geometry.
 */
export function buildAsciiMap(store, b, { region = null, overlaps = [], maxCols = 58, maxRows = 20 } = {}) {
  const items = [];
  for (const el of b.elements.values()) {
    if (NON_BOX_TYPES.has(el.type)) continue;
    const r = store.rectOf(b, el);
    if (!r || r.w <= 0 || r.h <= 0) continue;
    if (region && !rectsTouchOrOverlap(region, r, 0)) continue;
    items.push({ el, r, isFrame: el.type === 'frame', isSandbox: store.isSandboxFrame(b, el) });
  }
  if (!items.length) return '(empty canvas)';

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  if (region) {
    minX = region.x; minY = region.y; maxX = region.x + region.w; maxY = region.y + region.h;
  } else {
    for (const { r } of items) {
      minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w); maxY = Math.max(maxY, r.y + r.h);
    }
  }
  const worldW = Math.max(100, maxX - minX);
  const worldH = Math.max(100, maxY - minY);
  // Keep approximate aspect ratio (terminal chars are ~2x taller than wide).
  const aspect = (worldH / worldW) * 0.5;
  let cols = maxCols;
  let rows = Math.max(8, Math.min(maxRows, Math.round(cols * aspect)));
  if (rows === maxRows && cols * aspect > maxRows) {
    cols = Math.max(24, Math.min(maxCols, Math.round(rows / aspect)));
  }

  const grid = Array.from({ length: rows }, () => Array(cols).fill('.'));
  const toCol = (x) => Math.max(0, Math.min(cols - 1, Math.floor(((x - minX) / worldW) * (cols - 1))));
  const toRow = (y) => Math.max(0, Math.min(rows - 1, Math.floor(((y - minY) / worldH) * (rows - 1))));

  // Draw frames/sandboxes first (outlines only).
  const frames = items.filter((i) => i.isFrame).sort((a, c) => c.r.w * c.r.h - a.r.w * a.r.h);
  for (const { r, isSandbox } of frames) {
    const c1 = toCol(r.x), c2 = toCol(r.x + r.w);
    const r1 = toRow(r.y), r2 = toRow(r.y + r.h);
    const hCh = isSandbox ? '=' : '-';
    const vCh = isSandbox ? ':' : '|';
    for (let c = c1; c <= c2; c++) { grid[r1][c] = hCh; grid[r2][c] = hCh; }
    for (let rr = r1; rr <= r2; rr++) { grid[rr][c1] = vCh; grid[rr][c2] = vCh; }
    grid[r1][c1] = '+'; grid[r1][c2] = '+'; grid[r2][c1] = '+'; grid[r2][c2] = '+';
  }

  // Draw non-frame elements with single-char tokens.
  const boxes = items.filter((i) => !i.isFrame).sort((a, c) => (a.el.z || 0) - (c.el.z || 0));
  const legend = [];
  for (let i = 0; i < boxes.length; i++) {
    const { el, r } = boxes[i];
    const tok = i < MAP_TOKENS.length ? MAP_TOKENS[i] : '*';
    const c1 = toCol(r.x), c2 = toCol(r.x + r.w);
    const r1 = toRow(r.y), r2 = toRow(r.y + r.h);
    for (let rr = r1; rr <= r2; rr++) {
      for (let cc = c1; cc <= c2; cc++) {
        grid[rr][cc] = tok;
      }
    }
    if (i < 24) {
      legend.push(`${tok}=${el.id}(${el.type} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.w)}x${Math.round(r.h)} "${shortLabel(el)}")`);
    }
  }

  // Mark overlaps with '!'.
  for (const ov of overlaps) {
    if (!ov.overlap) continue;
    const c1 = toCol(ov.overlap.x), c2 = toCol(ov.overlap.x + ov.overlap.w);
    const r1 = toRow(ov.overlap.y), r2 = toRow(ov.overlap.y + ov.overlap.h);
    for (let rr = r1; rr <= r2; rr++) {
      for (let cc = c1; cc <= c2; cc++) grid[rr][cc] = '!';
    }
  }

  const xLeft = String(Math.round(minX));
  const xMid = String(Math.round((minX + maxX) / 2));
  const xRight = String(Math.round(maxX));
  const padLeft = 7;
  const header = ' '.repeat(padLeft) + xLeft
    + ' '.repeat(Math.max(1, Math.floor(cols / 2) - xLeft.length - Math.floor(xMid.length / 2))) + xMid
    + ' '.repeat(Math.max(1, cols - Math.floor(cols / 2) - Math.ceil(xMid.length / 2) - xRight.length)) + xRight;

  const lines = [header];
  for (let rr = 0; rr < rows; rr++) {
    const wy = Math.round(minY + (rr / Math.max(1, rows - 1)) * worldH);
    const label = rr === 0 || rr === rows - 1 || rr === Math.floor(rows / 2) ? String(wy).padStart(padLeft - 1) : ' '.repeat(padLeft - 1);
    lines.push(`${label} ${grid[rr].join('')}`);
  }
  lines.push('Legend: +=/sandbox +-frame !=OVERLAP ' + legend.join(' | ') + (boxes.length > 24 ? ` (+${boxes.length - 24} more)` : ''));
  return lines.join('\n');
}

/**
 * Full spatial layout analysis for a board (used by canvas_read, canvas_snapshot,
 * and mutation feedback).
 */
export function analyzeLayout(store, b, { task = null, focusIds = null, includeAscii = true, region = null } = {}) {
  const focusSet = focusIds ? new Set(focusIds) : null;
  const all = [...b.elements.values()].sort((p, q) => (p.z || 0) - (q.z || 0));
  const rects = new Map();
  for (const el of all) {
    const r = store.rectOf(b, el);
    if (r) rects.set(el.id, r);
  }

  const frames = all.filter((e) => e.type === 'frame' && rects.has(e.id));
  const sandboxes = frames.filter((e) => store.isSandboxFrame(b, e));
  const nonFrames = all.filter((e) => e.type !== 'frame' && !NON_BOX_TYPES.has(e.type) && rects.has(e.id));

  // Innermost containing frame and sandbox for every element.
  const parentFrame = new Map();
  const parentSandbox = new Map();
  for (const el of all) {
    const r = rects.get(el.id);
    if (!r) continue;
    let bestF = null, bestS = null;
    for (const f of frames) {
      if (f.id === el.id) continue;
      const fr = rects.get(f.id);
      if (rectContains(fr, r, 2) && (el.type !== 'frame' || fr.w * fr.h > r.w * r.h)) {
        if (!bestF || fr.w * fr.h < rects.get(bestF.id).w * rects.get(bestF.id).h) bestF = f;
        if (store.isSandboxFrame(b, f) && (!bestS || fr.w * fr.h < rects.get(bestS.id).w * rects.get(bestS.id).h)) bestS = f;
      }
    }
    if (bestF) parentFrame.set(el.id, bestF.id);
    if (bestS) parentSandbox.set(el.id, bestS.id);
  }

  // 1. Overlaps between non-frame elements, and between non-nested sandboxes.
  const allOverlaps = [];
  for (let i = 0; i < nonFrames.length; i++) {
    const a = nonFrames[i];
    const ra = rects.get(a.id);
    for (let j = i + 1; j < nonFrames.length; j++) {
      const c = nonFrames[j];
      const rc = rects.get(c.id);
      const ov = rectIntersection(ra, rc, 2);
      if (!ov) continue;
      if (focusSet && !focusSet.has(a.id) && !focusSet.has(c.id)) continue;
      allOverlaps.push({
        a: a.id,
        b: c.id,
        aType: a.type,
        bType: c.type,
        overlap: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
        _area: ov.area,
      });
    }
  }
  for (let i = 0; i < sandboxes.length; i++) {
    const a = sandboxes[i];
    const ra = rects.get(a.id);
    for (let j = i + 1; j < sandboxes.length; j++) {
      const c = sandboxes[j];
      const rc = rects.get(c.id);
      if (rectContains(ra, rc, 2) || rectContains(rc, ra, 2)) continue;
      const ov = rectIntersection(ra, rc, 2);
      if (!ov) continue;
      if (focusSet && !focusSet.has(a.id) && !focusSet.has(c.id)) continue;
      allOverlaps.push({
        a: a.id,
        b: c.id,
        aType: 'sandbox',
        bType: 'sandbox',
        overlap: { x: ov.x, y: ov.y, w: ov.w, h: ov.h },
        _area: ov.area,
      });
    }
  }
  allOverlaps.sort((p, q) => q._area - p._area);
  const overlapCount = allOverlaps.length;
  const overlaps = allOverlaps.slice(0, 30).map(({ _area, ...rest }) => rest);

  // 2. Spills: non-frame elements protruding across a frame/sandbox boundary.
  const allSpills = [];
  const spilledByFrame = new Map();
  for (const el of nonFrames) {
    const r = rects.get(el.id);
    for (const f of frames) {
      const fr = rects.get(f.id);
      const ov = rectIntersection(fr, r, 2);
      if (!ov) continue;
      if (rectContains(fr, r, 2) || rectContains(r, fr, 2)) continue;
      if (!spilledByFrame.has(f.id)) spilledByFrame.set(f.id, []);
      spilledByFrame.get(f.id).push(el.id);
      if (focusSet && !focusSet.has(el.id) && !focusSet.has(f.id)) continue;
      const overflow = {};
      if (r.x < fr.x - 1) overflow.left = Math.round(fr.x - r.x);
      if (r.y < fr.y - 1) overflow.top = Math.round(fr.y - r.y);
      if (r.x + r.w > fr.x + fr.w + 1) overflow.right = Math.round(r.x + r.w - (fr.x + fr.w));
      if (r.y + r.h > fr.y + fr.h + 1) overflow.bottom = Math.round(r.y + r.h - (fr.y + fr.h));
      allSpills.push({
        elementId: el.id,
        elementType: el.type,
        frameId: f.id,
        frameTitle: f.text || f.id,
        isSandbox: store.isSandboxFrame(b, f),
        overflow,
      });
    }
  }
  const spillCount = allSpills.length;
  const spills = allSpills.slice(0, 30);

  // 3. Sandbox summaries.
  const sandboxSummaries = sandboxes.map((f) => {
    const fr = rects.get(f.id);
    const children = nonFrames.filter((e) => parentSandbox.get(e.id) === f.id);
    const childBounds = children.length ? store.bounds(b, children) : null;
    const spilledIds = spilledByFrame.get(f.id) || [];
    return {
      id: f.id,
      title: f.text || f.id,
      ...boxSummary(fr),
      owner: sandboxOwnerOf(b, f),
      state: sandboxStateOf(b, f),
      mine: !!(task && f.session === task),
      ...(parentSandbox.get(f.id) ? { parentSandbox: parentSandbox.get(f.id) } : {}),
      childCount: children.length,
      ...(childBounds ? { usedBounds: boxSummary(childBounds) } : {}),
      ...(spilledIds.length ? { spilledIds } : {}),
    };
  });

  // 4. Current agent's sandbox & open placement regions.
  const home = task ? store.sandboxFor(b, task) : null;
  let mySandbox = null;
  const openRegions = {};
  if (home) {
    const hr = rects.get(home.id);
    const inside = [...b.elements.values()].filter(
      (e) => e.id !== home.id && !NON_BOX_TYPES.has(e.type) && rectContains(hr, rects.get(e.id), 2)
        && !(e.type === 'frame' && !store.isSandboxFrame(b, e)),
    );
    const used = inside.length ? store.bounds(b, inside) : null;
    const belowSpot = findFreeSpot(store, b, 240, 180, { container: hr, gap: 40, pad: 40, topPad: 70 });
    const rightX = used ? round1(used.x + used.w + 40) : round1(hr.x + 40);
    const rightY = used ? round1(used.y) : round1(hr.y + 70);
    mySandbox = {
      id: home.id,
      title: home.text || home.id,
      ...boxSummary(hr),
      childCount: inside.length,
      ...(used ? { usedBounds: boxSummary(used) } : {}),
      nextOpen: {
        below: { x: belowSpot.x, y: belowSpot.y, relX: round1(belowSpot.x - hr.x), relY: round1(belowSpot.y - hr.y) },
        rightOf: { x: rightX, y: rightY, relX: round1(rightX - hr.x), relY: round1(rightY - hr.y) },
      },
    };
    openRegions.insideMySandbox = {
      sandboxId: home.id,
      x: belowSpot.x,
      y: belowSpot.y,
      relX: round1(belowSpot.x - hr.x),
      relY: round1(belowSpot.y - hr.y),
      note: `Omit x/y or use parent: "${home.id}" — your sandbox grows automatically and shifts sibling sandboxes out of the way.`,
    };
  }

  const bb = store.bounds(b);
  // A session with a sandbox works inside it, so only open space inside it is offered.
  if (bb && !home) {
    openRegions.rightOfBoard = {
      x: round1(bb.x + bb.w + 120),
      y: round1(bb.y),
      note: 'Open space to the right of all existing elements.',
    };
    openRegions.belowBoard = {
      x: round1(bb.x),
      y: round1(bb.y + bb.h + 120),
      note: 'Open space below all existing elements.',
    };
  } else if (!home) {
    openRegions.origin = { x: 0, y: 0, note: 'Canvas is empty; start near (0, 0).' };
  }

  return {
    bounds: bb ? boxSummary(bb) : null,
    elementCount: all.length,
    ...(mySandbox ? { mySandbox } : {}),
    ...(sandboxSummaries.length ? { sandboxes: sandboxSummaries } : {}),
    overlapCount,
    overlaps,
    spillCount,
    spills,
    openRegions,
    ...(includeAscii ? { asciiMap: buildAsciiMap(store, b, { region, overlaps }) } : {}),
  };
}

/**
 * Inspects newly added/updated elements for overlaps or boundary spills and
 * builds crisp, actionable warnings + suggested non-overlapping coordinates.
 */
export function inspectMutation(store, b, touchedIds, { task = null } = {}) {
  if (!touchedIds?.length) return null;
  const layout = analyzeLayout(store, b, { task, focusIds: touchedIds, includeAscii: false });
  if (!layout.overlapCount && !layout.spillCount) return null;

  const warnings = [];
  for (const ov of layout.overlaps.slice(0, 8)) {
    const ea = b.elements.get(ov.a);
    const eb = b.elements.get(ov.b);
    const ra = ea ? store.rectOf(b, ea) : null;
    const rb = eb ? store.rectOf(b, eb) : null;
    const aDesc = ra ? `${ov.a} (${Math.round(ra.x)},${Math.round(ra.y)} ${Math.round(ra.w)}x${Math.round(ra.h)})` : ov.a;
    const bDesc = rb ? `${ov.b} (${Math.round(rb.x)},${Math.round(rb.y)} ${Math.round(rb.w)}x${Math.round(rb.h)})` : ov.b;
    warnings.push(`Overlap: ${aDesc} overlaps ${bDesc} by ${Math.round(ov.overlap.w)}x${Math.round(ov.overlap.h)}px.`);
  }
  for (const sp of layout.spills.slice(0, 8)) {
    const sides = Object.entries(sp.overflow).map(([k, v]) => `${k} +${v}px`).join(', ');
    warnings.push(`Spill: "${sp.elementId}" protrudes outside ${sp.isSandbox ? 'sandbox' : 'frame'} "${sp.frameTitle}" (${sp.frameId}) [${sides}].`);
  }

  const home = task ? store.sandboxFor(b, task) : null;
  const suggestion = home
    ? `Move colliding items with canvas_update to open space inside your sandbox "${home.id}" (e.g. x: ${layout.openRegions.insideMySandbox?.x}, y: ${layout.openRegions.insideMySandbox?.y}) or expand/reposition them.`
    : `Move colliding items with canvas_update to open space (e.g. rightOfBoard: ${layout.openRegions.rightOfBoard?.x}, ${layout.openRegions.rightOfBoard?.y} or belowBoard: ${layout.openRegions.belowBoard?.x}, ${layout.openRegions.belowBoard?.y}).`;

  return {
    warnings,
    overlaps: layout.overlaps,
    spills: layout.spills,
    suggestedOpenRegions: layout.openRegions,
    advice: suggestion,
  };
}
