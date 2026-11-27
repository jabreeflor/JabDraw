import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAW_SIZES,
  HIGHLIGHT_SIZES,
  isHighlight,
  drawSizeKeyOf,
  strokeSizeOf,
  drawDashOf,
  drawFillOf,
  drawOpacityOf,
  drawBounds,
  isClosedStroke,
  getStrokeOutlinePoints,
  getSvgPathFromOutline,
  getSmoothPath,
  buildDrawRenderData,
  simplifyPoints,
  makeStraightPoints,
  scaleDrawPoints,
  drawIntersectsSegment,
  rectIntersectsSegment,
} from '../../public/draw.js';

test('size, dash, fill, and opacity accessors handle defaults, highlight, and legacy fields', () => {
  assert.equal(isHighlight({ type: 'draw' }), false);
  assert.equal(isHighlight({ type: 'draw', brush: 'highlight' }), true);

  assert.equal(strokeSizeOf({ type: 'draw' }), DRAW_SIZES.m);
  assert.equal(strokeSizeOf({ type: 'draw', size: 'xl' }), DRAW_SIZES.xl);
  assert.equal(strokeSizeOf({ type: 'draw', brush: 'highlight', size: 'l' }), HIGHLIGHT_SIZES.l);
  assert.equal(drawSizeKeyOf({ type: 'draw', strokeWidth: 6 }), 'l');

  assert.equal(drawDashOf({ type: 'draw' }), 'draw');
  assert.equal(drawDashOf({ type: 'draw', dashed: true }), 'dashed');
  assert.equal(drawDashOf({ type: 'draw', dash: 'dotted' }), 'dotted');
  assert.equal(drawDashOf({ type: 'draw', brush: 'highlight', dash: 'dashed' }), 'solid');

  assert.equal(drawFillOf({ type: 'draw', fill: 'semi' }), 'semi');
  assert.equal(drawFillOf({ type: 'draw', brush: 'highlight', fill: 'solid' }), 'none');

  assert.equal(drawOpacityOf({ type: 'draw' }), 1);
  assert.equal(drawOpacityOf({ type: 'draw', brush: 'highlight' }), 0.42);
  assert.equal(drawOpacityOf({ type: 'draw', opacity: 0.5 }), 0.5);
});

test('organic freehand outline handles curves, dots, and stylus pressure', () => {
  const curve = [];
  for (let i = 0; i <= 20; i++) curve.push([i * 10, Math.sin(i * 0.4) * 30, 0.2 + (i / 20) * 0.7]);
  const outline = getStrokeOutlinePoints(curve, { size: 6 });
  assert.ok(outline.length > 20);
  const path = getSvgPathFromOutline(outline);
  assert.ok(path.startsWith('M'));
  assert.ok(path.includes('Q'));
  assert.ok(path.endsWith('Z'));

  // Single-click dot produces a circular outline polygon around the point
  const dot = getStrokeOutlinePoints([[100, 200], [100, 200]], { size: 5 });
  assert.ok(dot.length >= 10);
  const bb = drawBounds(dot);
  assert.ok(bb.w > 4 && bb.h > 4);
  assert.ok(Math.abs((bb.x + bb.w / 2) - 100) < 1);
  assert.ok(Math.abs((bb.y + bb.h / 2) - 200) < 1);
});

test('closed stroke detection and buildDrawRenderData produce fill, dash, and highlight output', () => {
  // Draw a closed square-like loop
  const loop = [[0, 0], [100, 0], [100, 100], [0, 100], [5, 8]];
  assert.equal(isClosedStroke(loop, 3.5), true);

  // Open line is not closed
  const line = [[0, 0], [50, 10], [120, 20], [200, 0]];
  assert.equal(isClosedStroke(line, 3.5), false);

  const drawData = buildDrawRenderData({ type: 'draw', points: loop, dash: 'draw', fill: 'semi', size: 'l' });
  assert.equal(drawData.isOutlineFill, true);
  assert.equal(drawData.closed, true);
  assert.equal(drawData.fillMode, 'semi');
  assert.ok(drawData.fillPath.endsWith('Z'));
  assert.ok(drawData.strokePath.endsWith('Z'));

  const dashedData = buildDrawRenderData({ type: 'draw', points: line, dash: 'dashed', size: 'm' });
  assert.equal(dashedData.isOutlineFill, false);
  assert.ok(dashedData.dashArray.length > 0);
  assert.equal(dashedData.fillPath, '');

  const dottedData = buildDrawRenderData({ type: 'draw', points: line, dash: 'dotted', size: 's' });
  assert.ok(dottedData.dashArray.startsWith('0.1 '));

  const hlData = buildDrawRenderData({ type: 'draw', points: line, brush: 'highlight', size: 'm' });
  assert.equal(hlData.isHighlight, true);
  assert.equal(hlData.isOutlineFill, false);
  assert.equal(hlData.opacity, 0.42);
  assert.equal(hlData.strokeWidth, HIGHLIGHT_SIZES.m);
});

test('simplifyPoints reduces collinear noise while preserving curves and pressure', () => {
  const noisyLine = [];
  for (let i = 0; i <= 30; i++) noisyLine.push([i * 10, 0, 0.65]);
  const simplified = simplifyPoints(noisyLine, 0.5);
  assert.equal(simplified.length, 2);
  assert.deepEqual(simplified[0], [0, 0, 0.65]);
  assert.deepEqual(simplified[1], [300, 0, 0.65]);

  const sine = [];
  for (let i = 0; i <= 10; i++) sine.push([400 + i * 20, 400 + Math.sin(i) * 40, 0.5]);
  assert.ok(simplifyPoints(sine, 0.5).length > 6);
});

test('makeStraightPoints and scaleDrawPoints behave cleanly including degenerate lines', () => {
  const straight = makeStraightPoints({ x: 0, y: 0 }, { x: 100, y: 0 });
  assert.ok(straight.length >= 3);
  assert.deepEqual(straight[0].slice(0, 2), [0, 0]);
  assert.deepEqual(straight.at(-1).slice(0, 2), [100, 0]);

  const scaled = scaleDrawPoints([[10, 20, 0.7], [110, 70, 0.4]], { x: 10, y: 20, w: 100, h: 50 }, { x: 20, y: 40, w: 200, h: 100 });
  assert.deepEqual(scaled, [[20, 40, 0.7], [220, 140, 0.4]]);

  // Horizontal line (h = 0) scales without NaN
  const flat = scaleDrawPoints([[0, 10], [100, 10]], { x: 0, y: 10, w: 100, h: 0 }, { x: 0, y: 10, w: 200, h: 40 });
  assert.ok(flat.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
});

test('eraser geometric hit-testing detects crossings, near-misses, dots, and rects', () => {
  const stroke = { type: 'draw', points: [[0, 0], [100, 0], [100, 100]], size: 'm' };
  assert.equal(drawIntersectsSegment(stroke, { x: 50, y: -20 }, { x: 50, y: 20 }, 6), true);
  assert.equal(drawIntersectsSegment(stroke, { x: 50, y: 40 }, { x: 50, y: 80 }, 6), false);

  const dot = { type: 'draw', points: [[50, 50], [50, 50]], size: 'xl' };
  assert.equal(drawIntersectsSegment(dot, { x: 45, y: 50 }, { x: 55, y: 50 }, 4), true);
  assert.equal(drawIntersectsSegment(dot, { x: 0, y: 0 }, { x: 20, y: 0 }, 4), false);

  assert.equal(rectIntersectsSegment({ x: 100, y: 100, w: 80, h: 60 }, { x: 80, y: 130 }, { x: 200, y: 130 }, 4), true);
  assert.equal(rectIntersectsSegment({ x: 100, y: 100, w: 80, h: 60 }, { x: 0, y: 0 }, { x: 50, y: 50 }, 4), false);
  assert.ok(getSmoothPath([[10, 10], [10, 10]]).startsWith('M10,10'));
});
