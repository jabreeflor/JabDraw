// Freehand drawing geometry engine (tldraw / perfect-freehand style).
// Zero-dependency ES module shared between the browser canvas and Node unit tests.

export const DRAW_SIZES = { s: 2, m: 3.5, l: 6, xl: 11 };
export const HIGHLIGHT_SIZES = { s: 12, m: 20, l: 30, xl: 44 };
export const DRAW_SIZE_KEYS = ['s', 'm', 'l', 'xl'];
export const DRAW_DASHES = ['draw', 'solid', 'dashed', 'dotted'];
export const DRAW_FILLS = ['none', 'semi', 'solid'];

const PI = Math.PI;
const round2 = (n) => Math.round(n * 100) / 100;
const round1 = (n) => Math.round(n * 10) / 10;

export function isHighlight(el) {
  return el?.brush === 'highlight';
}

export function drawSizeKeyOf(el) {
  if (DRAW_SIZE_KEYS.includes(el?.size)) return el.size;
  if (Number.isFinite(el?.strokeWidth)) {
    const table = isHighlight(el) ? HIGHLIGHT_SIZES : DRAW_SIZES;
    let best = 'm', bestDiff = Infinity;
    for (const k of DRAW_SIZE_KEYS) {
      const d = Math.abs(table[k] - el.strokeWidth);
      if (d < bestDiff) { bestDiff = d; best = k; }
    }
    return best;
  }
  return 'm';
}

export function strokeSizeOf(el) {
  const table = isHighlight(el) ? HIGHLIGHT_SIZES : DRAW_SIZES;
  if (DRAW_SIZE_KEYS.includes(el?.size)) return table[el.size];
  if (Number.isFinite(el?.strokeWidth) && el.strokeWidth > 0) return el.strokeWidth;
  return table.m;
}

export function drawDashOf(el) {
  if (isHighlight(el)) return 'solid';
  if (DRAW_DASHES.includes(el?.dash)) return el.dash;
  if (el?.dashed) return 'dashed';
  return 'draw';
}

export function drawFillOf(el) {
  if (isHighlight(el)) return 'none';
  return DRAW_FILLS.includes(el?.fill) ? el.fill : 'none';
}

export function drawOpacityOf(el) {
  if (Number.isFinite(el?.opacity)) return Math.max(0.05, Math.min(1, el.opacity));
  return isHighlight(el) ? 0.42 : 1;
}

export function drawBounds(points, pad = 0) {
  if (!points?.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of points) {
    if (p[0] < x1) x1 = p[0];
    if (p[1] < y1) y1 = p[1];
    if (p[0] > x2) x2 = p[0];
    if (p[1] > y2) y2 = p[1];
  }
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

export function pathLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return len;
}

export function isClosedStroke(points, size = 3.5) {
  if (!points || points.length < 4) return false;
  const len = pathLength(points);
  if (len < Math.max(36, size * 6)) return false;
  const first = points[0], last = points[points.length - 1];
  const gap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const b = drawBounds(points);
  const diag = b ? Math.hypot(b.w, b.h) : 0;
  const threshold = Math.max(28, Math.min(72, diag * 0.24, size * 5 + 18));
  return gap <= threshold;
}

// ---- Streamline + variable-width organic outline (perfect-freehand algorithm) ----

function hasRealPressure(points) {
  for (const p of points) {
    if (p.length >= 3 && Number.isFinite(p[2]) && p[2] > 0 && Math.abs(p[2] - 0.5) > 0.01) return true;
  }
  return false;
}

function getStrokePoints(rawPoints, { streamline = 0.5, size = 3.5 } = {}) {
  if (!rawPoints?.length) return [];
  const t = 0.15 + (1 - streamline) * 0.85;
  const pts = rawPoints.map((p) => [p[0], p[1], Number.isFinite(p[2]) ? p[2] : 0.5]);

  if (pts.length === 1) {
    pts.push([pts[0][0] + 0.01, pts[0][1] + 0.01, pts[0][2]]);
  }

  const out = [{
    x: pts[0][0],
    y: pts[0][1],
    pressure: pts[0][2],
    vx: 1,
    vy: 0,
    distance: 0,
    runningLength: 0,
  }];

  let prev = out[0];
  let runningLength = 0;

  for (let i = 1; i < pts.length; i++) {
    const isLast = i === pts.length - 1;
    const rawDist = Math.hypot(pts[i][0] - prev.x, pts[i][1] - prev.y);
    const segT = rawDist > 18 ? Math.min(1, t + (1 - t) * Math.min(1, (rawDist - 18) / 36)) : t;
    const x = isLast ? pts[i][0] : prev.x + (pts[i][0] - prev.x) * segT;
    const y = isLast ? pts[i][1] : prev.y + (pts[i][1] - prev.y) * segT;
    const dx = x - prev.x;
    const dy = y - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.0001) continue;
    runningLength += dist;
    const pt = {
      x,
      y,
      pressure: pts[i][2],
      vx: dx / dist,
      vy: dy / dist,
      distance: dist,
      runningLength,
    };
    out.push(pt);
    prev = pt;
  }

  if (out.length > 1) {
    out[0].vx = out[1].vx;
    out[0].vy = out[1].vy;
  }

  // Ensure minimum 2 points for downstream cap/taper math
  if (out.length === 1) {
    out.push({ ...out[0], x: out[0].x + 0.01, runningLength: 0.01, distance: 0.01 });
  }
  return out;
}

function getStrokeRadius(size, thinning, pressure) {
  const eased = pressure;
  return Math.max(0.5, size * (0.5 - thinning * (0.5 - eased)));
}

function dotPolygon(cx, cy, radius, segments = 14) {
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * PI * 2;
    pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return pts;
}

export function getStrokeOutlinePoints(rawPoints, options = {}) {
  const size = options.size ?? 4;
  const thinning = options.thinning ?? 0.52;
  const smoothing = options.smoothing ?? 0.5;
  const streamline = options.streamline ?? 0.5;
  const simulatePressure = options.simulatePressure ?? !hasRealPressure(rawPoints || []);

  const strokePoints = getStrokePoints(rawPoints, { streamline, size });
  if (!strokePoints.length) return [];

  const totalLength = strokePoints[strokePoints.length - 1].runningLength;
  const minDistance = Math.pow(size * smoothing, 2);

  // Dot / tap: render a clean organic circle
  if (totalLength < Math.max(2, size * 0.55) || strokePoints.length < 2) {
    const first = strokePoints[0];
    const r = Math.max(1.2, size * 0.55);
    return dotPolygon(first.x, first.y, r);
  }

  const taperStart = Math.min(size * 1.4, totalLength * 0.25);
  const taperEnd = Math.min(size * 1.6, totalLength * 0.25);

  const leftPts = [];
  const rightPts = [];

  let prevPressure = strokePoints[0].pressure;
  if (simulatePressure) {
    // Seed initial pressure from first few points
    prevPressure = 0.5;
    for (let i = 0; i < Math.min(10, strokePoints.length); i++) {
      const sp = Math.min(1, strokePoints[i].distance / (size * 1.6));
      const rp = Math.min(1, 1 - sp);
      prevPressure = Math.min(1, prevPressure + (rp - prevPressure) * (sp * 0.275));
    }
  }

  let radius = getStrokeRadius(size, thinning, prevPressure);
  let prevLeft = null;
  let prevRight = null;
  let prevVx = strokePoints[0].vx;
  let prevVy = strokePoints[0].vy;

  for (let i = 0; i < strokePoints.length; i++) {
    const pt = strokePoints[i];
    const isLast = i === strokePoints.length - 1;
    let pressure = pt.pressure;

    if (simulatePressure) {
      const sp = Math.min(1, pt.distance / (size * 1.6));
      const rp = Math.min(1, 1 - sp);
      pressure = Math.min(1, prevPressure + (rp - prevPressure) * (sp * 0.275));
      prevPressure = pressure;
    }

    let r = getStrokeRadius(size, thinning, pressure);
    const ts = taperStart > 0 && pt.runningLength < taperStart
      ? 0.45 + 0.55 * (pt.runningLength / taperStart)
      : 1;
    const te = taperEnd > 0 && totalLength - pt.runningLength < taperEnd
      ? 0.35 + 0.65 * ((totalLength - pt.runningLength) / taperEnd)
      : 1;
    r = Math.max(0.55, r * Math.min(ts, te));
    radius = r;

    // Average tangent with next point for smoother normals
    let vx = pt.vx;
    let vy = pt.vy;
    if (i > 0 && !isLast) {
      const next = strokePoints[i + 1];
      const ax = vx + next.vx;
      const ay = vy + next.vy;
      const al = Math.hypot(ax, ay);
      if (al > 0.001) { vx = ax / al; vy = ay / al; }
    }

    // Perpendicular normal (rotated 90deg)
    const nx = -vy * r;
    const ny = vx * r;

    // Sharp corner detection: add a rounded elbow instead of twisting
    const dot = prevVx * pt.vx + prevVy * pt.vy;
    if (i > 0 && dot < 0 && !isLast) {
      const baseAngle = Math.atan2(prevVy, prevVx);
      const steps = 6;
      for (let s = 1; s <= steps; s++) {
        const a = baseAngle + (PI * s) / steps;
        const ox = Math.cos(a) * r;
        const oy = Math.sin(a) * r;
        leftPts.push([pt.x - oy, pt.y + ox]);
        rightPts.push([pt.x + oy, pt.y - ox]);
      }
      prevLeft = leftPts[leftPts.length - 1];
      prevRight = rightPts[rightPts.length - 1];
    } else {
      const lx = pt.x + nx;
      const ly = pt.y + ny;
      const rx = pt.x - nx;
      const ry = pt.y - ny;

      if (isLast || !prevLeft || ((lx - prevLeft[0]) ** 2 + (ly - prevLeft[1]) ** 2) >= minDistance) {
        leftPts.push([lx, ly]);
        prevLeft = [lx, ly];
      }
      if (isLast || !prevRight || ((rx - prevRight[0]) ** 2 + (ry - prevRight[1]) ** 2) >= minDistance) {
        rightPts.push([rx, ry]);
        prevRight = [rx, ry];
      }
    }

    prevVx = pt.vx;
    prevVy = pt.vy;
  }

  // Rounded start cap (arcs around the tail from rightPts[0] back to leftPts[0])
  const first = strokePoints[0];
  const last = strokePoints[strokePoints.length - 1];
  const startCap = [];
  if (leftPts.length && rightPts.length) {
    const startAngle = Math.atan2(rightPts[0][1] - first.y, rightPts[0][0] - first.x);
    const startR = Math.hypot(rightPts[0][0] - first.x, rightPts[0][1] - first.y);
    const capSteps = 8;
    for (let s = 1; s < capSteps; s++) {
      const a = startAngle - (PI * s) / capSteps;
      startCap.push([first.x + Math.cos(a) * startR, first.y + Math.sin(a) * startR]);
    }
  }

  // Rounded end cap (arcs around the tip from leftPts[last] to rightPts[last])
  const endCap = [];
  if (leftPts.length && rightPts.length) {
    const lp = leftPts[leftPts.length - 1];
    const endAngle = Math.atan2(lp[1] - last.y, lp[0] - last.x);
    const endR = Math.max(radius, Math.hypot(lp[0] - last.x, lp[1] - last.y));
    const capSteps = 8;
    for (let s = 1; s < capSteps; s++) {
      const a = endAngle - (PI * s) / capSteps;
      endCap.push([last.x + Math.cos(a) * endR, last.y + Math.sin(a) * endR]);
    }
  }

  return [...leftPts, ...endCap, ...rightPts.reverse(), ...startCap];
}

export function getSvgPathFromOutline(outline) {
  if (!outline || outline.length < 3) return '';
  const n = outline.length;
  const first = outline[0];
  const second = outline[1];
  let d = `M${round2(first[0])},${round2(first[1])} Q${round2(first[0])},${round2(first[1])} ${round2((first[0] + second[0]) / 2)},${round2((first[1] + second[1]) / 2)}`;
  for (let i = 1; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    d += ` Q${round2(a[0])},${round2(a[1])} ${round2((a[0] + b[0]) / 2)},${round2((a[1] + b[1]) / 2)}`;
  }
  return d + ' Z';
}

// ---- Smooth quadratic Bezier centerline path (solid / dashed / dotted / highlight / fill) ----

export function getSmoothPath(points, closed = false) {
  if (!points?.length) return '';
  if (points.length === 1) {
    const x = round2(points[0][0]), y = round2(points[0][1]);
    return `M${x},${y} L${round2(x + 0.01)},${y}`;
  }
  if (points.length === 2) {
    const [a, b] = points;
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (dist < 0.05) return `M${round2(a[0])},${round2(a[1])} L${round2(a[0] + 0.01)},${round2(a[1])}`;
    return `M${round2(a[0])},${round2(a[1])} L${round2(b[0])},${round2(b[1])}${closed ? ' Z' : ''}`;
  }
  let d = `M${round2(points[0][0])},${round2(points[0][1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const next = points[i + 1];
    const mx = (p[0] + next[0]) / 2;
    const my = (p[1] + next[1]) / 2;
    d += ` Q${round2(p[0])},${round2(p[1])} ${round2(mx)},${round2(my)}`;
  }
  const last = points[points.length - 1];
  d += ` L${round2(last[0])},${round2(last[1])}`;
  if (closed) d += ' Z';
  return d;
}

export function buildDrawRenderData(el) {
  const pts = el.points || [];
  const size = strokeSizeOf(el);
  const dash = drawDashOf(el);
  const fillMode = drawFillOf(el);
  const opacity = drawOpacityOf(el);
  const highlight = isHighlight(el);

  const hitPath = getSmoothPath(pts, false);
  const closed = fillMode !== 'none' && pts.length >= 3 && (el.closed || isClosedStroke(pts, size));
  const fillPath = closed ? getSmoothPath(pts, true) : '';

  if (dash === 'draw' && !highlight) {
    const outline = getStrokeOutlinePoints(pts, {
      size: size * 1.45,
      thinning: 0.48,
      smoothing: 0.48,
      streamline: 0.48,
    });
    const strokePath = getSvgPathFromOutline(outline);
    return {
      isOutlineFill: true,
      strokePath: strokePath || hitPath,
      hitPath,
      fillPath,
      fillMode: closed ? fillMode : 'none',
      strokeWidth: size,
      dashArray: '',
      opacity,
      isHighlight: false,
      closed,
    };
  }

  let dashArray = '';
  if (dash === 'dashed') dashArray = `${round2(size * 2.4)} ${round2(size * 2.1)}`;
  else if (dash === 'dotted') dashArray = `0.1 ${round2(size * 2.1)}`;

  return {
    isOutlineFill: false,
    strokePath: hitPath,
    hitPath,
    fillPath,
    fillMode: closed ? fillMode : 'none',
    strokeWidth: size,
    dashArray,
    opacity,
    isHighlight: highlight,
    closed,
  };
}

// ---- Ramer-Douglas-Peucker simplification (preserves pressure) ----

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

export function simplifyPoints(points, tolerance = 0.6) {
  if (!points || points.length <= 2) return points ? points.map((p) => [...p]) : [];
  const sqTol = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDistSq = 0;
    let index = -1;
    const a = points[first], b = points[last];
    for (let i = first + 1; i < last; i++) {
      const d = pointToSegmentDistSq(points[i][0], points[i][1], a[0], a[1], b[0], b[1]);
      if (d > maxDistSq) { maxDistSq = d; index = i; }
    }
    if (maxDistSq > sqTol && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  const out = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

// ---- Straight-line stroke interpolation (for Shift+drag / Shift+click) ----

export function makeStraightPoints(a, b, steps = 8) {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(2, Math.min(steps, Math.ceil(dist / 24)));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([round1(a.x + (b.x - a.x) * t), round1(a.y + (b.y - a.y) * t), 0.5]);
  }
  return pts;
}

// ---- Resizing draw points cleanly ----

export function scaleDrawPoints(origPoints, fromRect, toRect) {
  const fw = fromRect.w;
  const fh = fromRect.h;
  return origPoints.map((p) => {
    const nx = fw > 0.01 ? toRect.x + ((p[0] - fromRect.x) / fw) * toRect.w : toRect.x + toRect.w / 2;
    const ny = fh > 0.01 ? toRect.y + ((p[1] - fromRect.y) / fh) * toRect.h : toRect.y + toRect.h / 2;
    return p.length >= 3 ? [round1(nx), round1(ny), p[2]] : [round1(nx), round1(ny)];
  });
}

// ---- Eraser geometric intersection ----

function ccw(ax, ay, bx, by, cx, cy) {
  return (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
}

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy)
    && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
}

export function segmentToSegmentDist(a, b, c, d) {
  if (segmentsCross(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) return 0;
  return Math.sqrt(Math.min(
    pointToSegmentDistSq(a.x, a.y, c.x, c.y, d.x, d.y),
    pointToSegmentDistSq(b.x, b.y, c.x, c.y, d.x, d.y),
    pointToSegmentDistSq(c.x, c.y, a.x, a.y, b.x, b.y),
    pointToSegmentDistSq(d.x, d.y, a.x, a.y, b.x, b.y),
  ));
}

export function drawIntersectsSegment(el, a, b, radius = 8) {
  const pts = el?.points;
  if (!pts?.length) return false;
  const hitR = strokeSizeOf(el) / 2 + radius;
  const bb = drawBounds(pts, hitR);
  const segMinX = Math.min(a.x, b.x), segMaxX = Math.max(a.x, b.x);
  const segMinY = Math.min(a.y, b.y), segMaxY = Math.max(a.y, b.y);
  if (segMaxX < bb.x || segMinX > bb.x + bb.w || segMaxY < bb.y || segMinY > bb.y + bb.h) return false;

  if (pts.length === 1) {
    return Math.sqrt(pointToSegmentDistSq(pts[0][0], pts[0][1], a.x, a.y, b.x, b.y)) <= hitR;
  }
  for (let i = 1; i < pts.length; i++) {
    const p1 = { x: pts[i - 1][0], y: pts[i - 1][1] };
    const p2 = { x: pts[i][0], y: pts[i][1] };
    if (segmentToSegmentDist(a, b, p1, p2) <= hitR) return true;
  }
  return false;
}

export function rectIntersectsSegment(r, a, b, radius = 4) {
  if (!r) return false;
  const x1 = r.x - radius, y1 = r.y - radius, x2 = r.x + r.w + radius, y2 = r.y + r.h + radius;
  const inside = (p) => p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2;
  if (inside(a) || inside(b)) return true;
  const tl = { x: x1, y: y1 }, tr = { x: x2, y: y1 }, br = { x: x2, y: y2 }, bl = { x: x1, y: y2 };
  return segmentsCross(a.x, a.y, b.x, b.y, tl.x, tl.y, tr.x, tr.y)
    || segmentsCross(a.x, a.y, b.x, b.y, tr.x, tr.y, br.x, br.y)
    || segmentsCross(a.x, a.y, b.x, b.y, br.x, br.y, bl.x, bl.y)
    || segmentsCross(a.x, a.y, b.x, b.y, bl.x, bl.y, tl.x, tl.y);
}
