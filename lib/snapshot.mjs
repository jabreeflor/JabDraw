// Pure-JS, zero-dependency visual PNG snapshot renderer for jdraw boards.
// Produces a crisp, coordinate-labeled diagram of the canvas (with sandboxes,
// elements, arrows, step badges, open-space hints, and red overlap/spill
// highlights) so multimodal agents can literally see the canvas layout.
import { deflateSync } from 'node:zlib';
import { analyzeLayout, boxSummary, rectContains } from './layout.mjs';

// ---- PNG encoder (CRC32 + IHDR/IDAT/IEND) ------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = data.length;
  const out = Buffer.allocUnsafe(len + 12);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + len)), 8 + len);
  return out;
}
export function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  // Use PNG Sub filter (1) on each scanline for tight compression of flat UI fills.
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    const srcOff = y * stride;
    raw[rowOff] = 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[srcOff + x - 4] : 0;
      raw[rowOff + 1 + x] = (rgba[srcOff + x] - left) & 0xff;
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Compact 5x7 ASCII bitmap font (32..126) ---------------------------------
// Each glyph is 7 rows of 5-bit patterns (bit 4 = leftmost pixel).
const FONT_5X7 = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '!': [4, 4, 4, 4, 4, 0, 4],
  '"': [10, 10, 0, 0, 0, 0, 0],
  '#': [10, 31, 10, 10, 31, 10, 0],
  '$': [4, 15, 20, 14, 5, 30, 4],
  '%': [24, 25, 2, 4, 8, 19, 3],
  '&': [12, 18, 20, 8, 21, 18, 13],
  "'": [4, 4, 8, 0, 0, 0, 0],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  '*': [0, 4, 21, 14, 21, 4, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  ',': [0, 0, 0, 0, 4, 4, 8],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 6, 6],
  '/': [1, 1, 2, 4, 8, 16, 16],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 2, 4, 8, 31],
  '3': [31, 2, 4, 2, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  ':': [0, 6, 6, 0, 6, 6, 0],
  ';': [0, 6, 6, 0, 6, 4, 8],
  '<': [2, 4, 8, 16, 8, 4, 2],
  '=': [0, 0, 31, 0, 31, 0, 0],
  '>': [8, 4, 2, 1, 2, 4, 8],
  '?': [14, 17, 1, 2, 4, 0, 4],
  '@': [14, 17, 23, 21, 23, 16, 14],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 18, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 27, 17],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  '[': [14, 8, 8, 8, 8, 8, 14],
  '\\': [16, 16, 8, 4, 2, 1, 1],
  ']': [14, 2, 2, 2, 2, 2, 14],
  '^': [4, 10, 17, 0, 0, 0, 0],
  _: [0, 0, 0, 0, 0, 0, 31],
  '`': [8, 4, 2, 0, 0, 0, 0],
  a: [0, 0, 14, 1, 15, 17, 15],
  b: [16, 16, 22, 25, 17, 17, 30],
  c: [0, 0, 14, 16, 16, 17, 14],
  d: [1, 1, 13, 19, 17, 17, 15],
  e: [0, 0, 14, 17, 31, 16, 14],
  f: [6, 9, 8, 28, 8, 8, 8],
  g: [0, 0, 15, 17, 15, 1, 14],
  h: [16, 16, 22, 25, 17, 17, 17],
  i: [4, 0, 12, 4, 4, 4, 14],
  j: [2, 0, 6, 2, 2, 18, 12],
  k: [16, 16, 18, 20, 24, 20, 18],
  l: [12, 4, 4, 4, 4, 4, 14],
  m: [0, 0, 26, 21, 21, 17, 17],
  n: [0, 0, 22, 25, 17, 17, 17],
  o: [0, 0, 14, 17, 17, 17, 14],
  p: [0, 0, 30, 17, 30, 16, 16],
  q: [0, 0, 15, 17, 15, 1, 1],
  r: [0, 0, 22, 25, 16, 16, 16],
  s: [0, 0, 14, 16, 14, 1, 30],
  t: [8, 8, 28, 8, 8, 9, 6],
  u: [0, 0, 17, 17, 17, 19, 13],
  v: [0, 0, 17, 17, 17, 10, 4],
  w: [0, 0, 17, 17, 21, 21, 10],
  x: [0, 0, 17, 10, 4, 10, 17],
  y: [0, 0, 17, 17, 15, 1, 14],
  z: [0, 0, 31, 2, 4, 8, 31],
  '{': [6, 8, 8, 16, 8, 8, 6],
  '|': [4, 4, 4, 4, 4, 4, 4],
  '}': [12, 2, 2, 1, 2, 2, 12],
  '~': [0, 0, 8, 21, 2, 0, 0],
};

// ---- Palette matching jdraw's real canvas colors -----------------------------
const FILL_COLORS = {
  yellow: [254, 243, 199, 255],
  orange: [255, 237, 213, 255],
  pink: [252, 231, 243, 255],
  red: [254, 226, 226, 255],
  purple: [243, 232, 255, 255],
  blue: [219, 234, 254, 255],
  teal: [204, 251, 241, 255],
  green: [220, 252, 231, 255],
  gray: [241, 245, 249, 255],
  white: [255, 255, 255, 255],
  black: [30, 41, 59, 255],
};
const BORDER_COLORS = {
  yellow: [217, 169, 64, 255],
  orange: [234, 138, 60, 255],
  pink: [219, 112, 164, 255],
  red: [220, 88, 88, 255],
  purple: [168, 115, 218, 255],
  blue: [96, 150, 230, 255],
  teal: [56, 178, 168, 255],
  green: [74, 178, 112, 255],
  gray: [148, 163, 184, 255],
  white: [148, 163, 184, 255],
  black: [15, 23, 42, 255],
};
const SANDBOX_STATE_COLORS = {
  working: { stroke: [37, 99, 235, 255], fill: [239, 246, 255, 190], pill: [37, 99, 235, 255] },
  done: { stroke: [22, 163, 74, 255], fill: [240, 253, 244, 190], pill: [22, 163, 74, 255] },
  'needs you': { stroke: [217, 119, 6, 255], fill: [255, 251, 235, 190], pill: [217, 119, 6, 255] },
  failed: { stroke: [220, 38, 38, 255], fill: [254, 242, 242, 190], pill: [220, 38, 38, 255] },
  stopped: { stroke: [100, 116, 139, 255], fill: [248, 250, 252, 190], pill: [100, 116, 139, 255] },
  unassigned: { stroke: [100, 116, 139, 255], fill: [248, 250, 252, 190], pill: [100, 116, 139, 255] },
  idle: { stroke: [100, 116, 139, 255], fill: [248, 250, 252, 190], pill: [100, 116, 139, 255] },
};
const ARTIFACT_HEADER_COLORS = {
  html: [79, 70, 229, 255],
  embed: [124, 58, 237, 255],
  image: [13, 148, 136, 255],
  video: [225, 29, 72, 255],
  audio: [217, 119, 6, 255],
};

function parseColor(raw, fallback = [255, 255, 255, 255]) {
  if (!raw || typeof raw !== 'string') return fallback;
  const k = raw.trim().toLowerCase();
  if (FILL_COLORS[k]) return FILL_COLORS[k];
  const hex = k.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hex) {
    const s = hex[1];
    if (s.length === 3) {
      return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16), 255];
    }
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), 255];
  }
  return fallback;
}

function borderFor(raw, fallback = [148, 163, 184, 255]) {
  if (!raw || typeof raw !== 'string') return fallback;
  const k = raw.trim().toLowerCase();
  if (BORDER_COLORS[k]) return BORDER_COLORS[k];
  const c = parseColor(k, null);
  if (c) return [Math.max(0, c[0] - 50), Math.max(0, c[1] - 50), Math.max(0, c[2] - 50), 255];
  return fallback;
}

// ---- Lightweight RGBA Software Rasterizer ------------------------------------
class Raster {
  constructor(width, height, bg = [248, 248, 246, 255]) {
    this.w = width;
    this.h = height;
    this.buf = new Uint8Array(width * height * 4);
    this.clip = { x1: 0, y1: 0, x2: width, y2: height };
    this.fillRect(0, 0, width, height, bg);
  }

  setClip(x1, y1, x2, y2) {
    this.clip = {
      x1: Math.max(0, Math.floor(x1)),
      y1: Math.max(0, Math.floor(y1)),
      x2: Math.min(this.w, Math.ceil(x2)),
      y2: Math.min(this.h, Math.ceil(y2)),
    };
  }
  resetClip() {
    this.clip = { x1: 0, y1: 0, x2: this.w, y2: this.h };
  }

  px(x, y, c) {
    const ix = x | 0, iy = y | 0;
    if (ix < this.clip.x1 || ix >= this.clip.x2 || iy < this.clip.y1 || iy >= this.clip.y2) return;
    const off = (iy * this.w + ix) * 4;
    const a = c[3] ?? 255;
    if (a >= 255) {
      this.buf[off] = c[0]; this.buf[off + 1] = c[1]; this.buf[off + 2] = c[2]; this.buf[off + 3] = 255;
    } else if (a > 0) {
      const inv = 255 - a;
      this.buf[off] = (c[0] * a + this.buf[off] * inv) / 255;
      this.buf[off + 1] = (c[1] * a + this.buf[off + 1] * inv) / 255;
      this.buf[off + 2] = (c[2] * a + this.buf[off + 2] * inv) / 255;
      this.buf[off + 3] = 255;
    }
  }

  fillRect(x, y, w, h, c) {
    const x1 = Math.max(this.clip.x1, Math.round(x));
    const y1 = Math.max(this.clip.y1, Math.round(y));
    const x2 = Math.min(this.clip.x2, Math.round(x + w));
    const y2 = Math.min(this.clip.y2, Math.round(y + h));
    if (x2 <= x1 || y2 <= y1) return;
    const a = c[3] ?? 255;
    if (a >= 255) {
      for (let py = y1; py < y2; py++) {
        let off = (py * this.w + x1) * 4;
        for (let px = x1; px < x2; px++, off += 4) {
          this.buf[off] = c[0]; this.buf[off + 1] = c[1]; this.buf[off + 2] = c[2]; this.buf[off + 3] = 255;
        }
      }
    } else if (a > 0) {
      const inv = 255 - a;
      for (let py = y1; py < y2; py++) {
        let off = (py * this.w + x1) * 4;
        for (let px = x1; px < x2; px++, off += 4) {
          this.buf[off] = (c[0] * a + this.buf[off] * inv) / 255;
          this.buf[off + 1] = (c[1] * a + this.buf[off + 1] * inv) / 255;
          this.buf[off + 2] = (c[2] * a + this.buf[off + 2] * inv) / 255;
          this.buf[off + 3] = 255;
        }
      }
    }
  }

  strokeRect(x, y, w, h, c, thickness = 1) {
    const t = Math.max(1, Math.round(thickness));
    this.fillRect(x, y, w, t, c);
    this.fillRect(x, y + h - t, w, t, c);
    this.fillRect(x, y, t, h, c);
    this.fillRect(x + w - t, y, t, h, c);
  }

  strokeDashedRect(x, y, w, h, c, thickness = 2, dash = 8, gap = 5) {
    const x1 = Math.round(x), y1 = Math.round(y), x2 = Math.round(x + w), y2 = Math.round(y + h);
    const t = Math.max(1, Math.round(thickness));
    const step = dash + gap;
    for (let px = x1; px < x2; px += step) {
      const len = Math.min(dash, x2 - px);
      this.fillRect(px, y1, len, t, c);
      this.fillRect(px, y2 - t, len, t, c);
    }
    for (let py = y1; py < y2; py += step) {
      const len = Math.min(dash, y2 - py);
      this.fillRect(x1, py, t, len, c);
      this.fillRect(x2 - t, py, t, len, c);
    }
  }

  fillHatchRect(x, y, w, h, bg, stripe, spacing = 8) {
    this.fillRect(x, y, w, h, bg);
    const x1 = Math.max(this.clip.x1, Math.round(x));
    const y1 = Math.max(this.clip.y1, Math.round(y));
    const x2 = Math.min(this.clip.x2, Math.round(x + w));
    const y2 = Math.min(this.clip.y2, Math.round(y + h));
    for (let py = y1; py < y2; py++) {
      for (let px = x1; px < x2; px++) {
        if (((px + py) % spacing + spacing) % spacing < 2) this.px(px, py, stripe);
      }
    }
  }

  fillEllipse(cx, cy, rx, ry, fillC, strokeC = null) {
    if (rx < 1 || ry < 1) return;
    const x1 = Math.max(this.clip.x1, Math.floor(cx - rx - 1));
    const x2 = Math.min(this.clip.x2, Math.ceil(cx + rx + 1));
    const y1 = Math.max(this.clip.y1, Math.floor(cy - ry - 1));
    const y2 = Math.min(this.clip.y2, Math.ceil(cy + ry + 1));
    const invRx2 = 1 / (rx * rx);
    const invRy2 = 1 / (ry * ry);
    const innerRx = Math.max(0.5, rx - 1.5);
    const innerRy = Math.max(0.5, ry - 1.5);
    const invIRx2 = 1 / (innerRx * innerRx);
    const invIRy2 = 1 / (innerRy * innerRy);
    for (let py = y1; py < y2; py++) {
      const dy = py - cy;
      const dy2 = dy * dy;
      for (let px = x1; px < x2; px++) {
        const dx = px - cx;
        const d = dx * dx * invRx2 + dy2 * invRy2;
        if (d <= 1) {
          if (strokeC && dx * dx * invIRx2 + dy2 * invIRy2 > 1) this.px(px, py, strokeC);
          else this.px(px, py, fillC);
        }
      }
    }
  }

  drawLine(x0, y0, x1, y1, c, thickness = 1, dashed = false) {
    const dx = x1 - x0, dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
    const r = Math.floor(thickness / 2);
    for (let i = 0; i <= steps; i++) {
      if (dashed && Math.floor(i / 6) % 2 === 1) continue;
      const x = Math.round(x0 + (dx * i) / steps);
      const y = Math.round(y0 + (dy * i) / steps);
      if (r <= 0) this.px(x, y, c);
      else this.fillRect(x - r, y - r, thickness, thickness, c);
    }
  }

  drawQuadCurve(x0, y0, cx, cy, x1, y1, c, thickness = 1, dashed = false) {
    const dist = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
    const steps = Math.max(8, Math.min(400, Math.ceil(dist / 2)));
    let px = x0, py = y0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const mt = 1 - t;
      const nx = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
      const ny = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
      if (!dashed || Math.floor(i / 4) % 2 === 0) this.drawLine(px, py, nx, ny, c, thickness, false);
      px = nx; py = ny;
    }
  }

  drawArrowHead(tipX, tipY, fromX, fromY, c, size = 7) {
    const ang = Math.atan2(tipY - fromY, tipX - fromX);
    const a1 = ang + Math.PI * 0.82;
    const a2 = ang - Math.PI * 0.82;
    this.drawLine(tipX, tipY, tipX + Math.cos(a1) * size, tipY + Math.sin(a1) * size, c, 2);
    this.drawLine(tipX, tipY, tipX + Math.cos(a2) * size, tipY + Math.sin(a2) * size, c, 2);
  }

  measureText(text, scale = 1) {
    const s = sanitizeAscii(text);
    return s.length ? s.length * 6 * scale - scale : 0;
  }

  drawText(x, y, text, c, scale = 1, maxWidth = Infinity) {
    const s = sanitizeAscii(text);
    if (!s || maxWidth < 5 * scale) return;
    const charW = 6 * scale;
    const maxChars = Number.isFinite(maxWidth) ? Math.floor((maxWidth + scale) / charW) : s.length;
    const shown = s.length > maxChars
      ? (maxChars >= 4 ? `${s.slice(0, maxChars - 2)}..` : s.slice(0, Math.max(0, maxChars)))
      : s;
    let cx = Math.round(x);
    const cy = Math.round(y);
    for (let i = 0; i < shown.length; i++) {
      const glyph = FONT_5X7[shown[i]] || FONT_5X7['?'];
      for (let row = 0; row < 7; row++) {
        const bits = glyph[row];
        if (!bits) continue;
        for (let col = 0; col < 5; col++) {
          if (bits & (16 >> col)) {
            if (scale === 1) this.px(cx + col, cy + row, c);
            else this.fillRect(cx + col * scale, cy + row * scale, scale, scale, c);
          }
        }
      }
      cx += charW;
    }
  }

  drawPill(x, y, text, bg, fg = [255, 255, 255, 255], scale = 1, maxWidth = Infinity) {
    const padX = 4 * scale;
    const padY = 2 * scale;
    const availTextW = Math.max(0, maxWidth - padX * 2);
    const s = sanitizeAscii(text);
    const charW = 6 * scale;
    const maxChars = Number.isFinite(availTextW) ? Math.floor((availTextW + scale) / charW) : s.length;
    if (maxChars <= 0) return 0;
    const shown = s.length > maxChars
      ? (maxChars >= 4 ? `${s.slice(0, maxChars - 2)}..` : s.slice(0, maxChars))
      : s;
    const tw = shown.length * charW - scale;
    const pw = tw + padX * 2;
    const ph = 7 * scale + padY * 2;
    this.fillRect(x, y, pw, ph, bg);
    this.drawText(x + padX, y + padY, shown, fg, scale);
    return pw;
  }
}

function sanitizeAscii(raw) {
  return String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u00b7/g, '.')
    .replace(/\u2026/g, '..')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function niceStep(range, targetTicks = 7) {
  const rough = range / Math.max(2, targetTicks);
  const pow = 10 ** Math.floor(Math.log10(Math.max(1, rough)));
  const norm = rough / pow;
  const nice = norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10;
  return Math.max(50, nice * pow);
}

/**
 * Renders a visual PNG snapshot of a board (or a zoomed-in sandbox / ids / region).
 * Returns { png: Buffer, base64: string, width, height, viewport, layout }.
 */
export function renderBoardSnapshot(store, boardName, {
  sandbox = null,
  ids = null,
  region = null,
  width = 1120,
  height = 760,
  task = null,
  showOpenSpace = true,
} = {}) {
  const b = store.board(boardName);
  const W = Math.max(360, Math.min(1600, Math.round(Number(width) || 1120)));
  const H = Math.max(260, Math.min(1200, Math.round(Number(height) || 760)));

  // Determine target world region.
  let viewRect = null;
  if (region && Number.isFinite(region.x) && Number.isFinite(region.y) && region.w > 0 && region.h > 0) {
    viewRect = { x: Number(region.x), y: Number(region.y), w: Number(region.w), h: Number(region.h) };
  } else if (sandbox) {
    const f = b.elements.get(String(sandbox));
    if (f) {
      const fr = store.rectOf(b, f);
      // Include elements touching/spilling out of this sandbox so spills are clearly visible!
      const related = [f];
      for (const el of b.elements.values()) {
        if (el.id === f.id || el.type === 'arrow' || el.type === 'draw') continue;
        const er = store.rectOf(b, el);
        if (!er) continue;
        if (er.x < fr.x + fr.w + 80 && er.x + er.w > fr.x - 80 && er.y < fr.y + fr.h + 80 && er.y + er.h > fr.y - 80) {
          if (el.type !== 'frame' || !rectContains(er, fr, 2)) related.push(el);
        }
      }
      viewRect = store.bounds(b, related) || fr;
    }
  } else if (Array.isArray(ids) && ids.length) {
    const subset = ids.map((id) => b.elements.get(String(id))).filter(Boolean);
    if (subset.length) viewRect = store.bounds(b, subset);
  }
  if (!viewRect) {
    viewRect = store.bounds(b) || { x: 0, y: 0, w: 1200, h: 800 };
  }

  const layout = analyzeLayout(store, b, { task, includeAscii: true, region: region || (sandbox ? viewRect : null) });

  // Chrome dimensions.
  const HEADER_H = 34;
  const RULER_TOP_H = 22;
  const RULER_LEFT_W = 58;
  const plotX = RULER_LEFT_W;
  const plotY = HEADER_H + RULER_TOP_H;
  const plotW = W - plotX - 12;
  const plotH = H - plotY - 12;

  // Pad world bounds so edges, labels, and open-space hints breathe.
  const padW = Math.max(80, viewRect.w * 0.08);
  const padH = Math.max(80, viewRect.h * 0.08);
  const worldX = viewRect.x - padW;
  const worldY = viewRect.y - padH;
  const worldW = Math.max(200, viewRect.w + padW * 2);
  const worldH = Math.max(160, viewRect.h + padH * 2);

  const scale = Math.min(plotW / worldW, plotH / worldH);
  const offsetX = plotX + (plotW - worldW * scale) / 2 - worldX * scale;
  const offsetY = plotY + (plotH - worldH * scale) / 2 - worldY * scale;

  const toX = (wx) => offsetX + wx * scale;
  const toY = (wy) => offsetY + wy * scale;
  const visWorld = {
    x: (plotX - offsetX) / scale,
    y: (plotY - offsetY) / scale,
    w: plotW / scale,
    h: plotH / scale,
  };

  const r = new Raster(W, H, [247, 247, 245, 255]);

  // 1. Plot background & world-coordinate grid.
  r.fillRect(plotX, plotY, plotW, plotH, [252, 252, 250, 255]);
  r.setClip(plotX, plotY, plotX + plotW, plotY + plotH);

  const step = niceStep(Math.max(visWorld.w, visWorld.h), 7);
  const gxStart = Math.floor(visWorld.x / step) * step;
  const gyStart = Math.floor(visWorld.y / step) * step;
  const gridC = [234, 236, 239, 255];
  const axisC = [212, 218, 226, 255];
  for (let wx = gxStart; wx <= visWorld.x + visWorld.w + step; wx += step) {
    const sx = Math.round(toX(wx));
    r.fillRect(sx, plotY, 1, plotH, wx === 0 ? axisC : gridC);
  }
  for (let wy = gyStart; wy <= visWorld.y + visWorld.h + step; wy += step) {
    const sy = Math.round(toY(wy));
    r.fillRect(plotX, sy, plotW, 1, wy === 0 ? axisC : gridC);
  }

  // 2. Open-space hints (dashed emerald guides).
  if (showOpenSpace && layout.openRegions) {
    const hints = [];
    if (layout.openRegions.insideMySandbox) {
      const o = layout.openRegions.insideMySandbox;
      hints.push({ x: o.x, y: o.y, w: 220, h: 140, label: `FREE IN SANDBOX (${Math.round(o.x)},${Math.round(o.y)})` });
    } else if (layout.openRegions.rightOfBoard) {
      const o = layout.openRegions.rightOfBoard;
      hints.push({ x: o.x, y: o.y, w: 260, h: 160, label: `FREE (${Math.round(o.x)},${Math.round(o.y)})` });
    }
    for (const h of hints) {
      const sx = toX(h.x), sy = toY(h.y), sw = Math.max(36, h.w * scale), sh = Math.max(22, h.h * scale);
      if (sx + sw < plotX || sx > plotX + plotW || sy + sh < plotY || sy > plotY + plotH) continue;
      r.fillRect(sx, sy, sw, sh, [236, 253, 245, 160]);
      r.strokeDashedRect(sx, sy, sw, sh, [16, 185, 129, 255], 1, 5, 4);
      r.drawPill(sx, Math.max(plotY + 2, sy - 13), h.label, [16, 185, 129, 220], [255, 255, 255, 255], 1, plotX + plotW - sx - 4);
    }
  }

  const all = [...b.elements.values()].sort((p, q) => (p.z || 0) - (q.z || 0));
  const sandboxMap = new Map((layout.sandboxes || []).map((s) => [s.id, s]));

  // 3. Frames & Sandboxes (largest area first so nested sandboxes paint cleanly on top).
  const frames = all
    .filter((e) => e.type === 'frame')
    .sort((a, c) => (c.w * c.h) - (a.w * a.h));
  for (const f of frames) {
    const sx = toX(f.x), sy = toY(f.y), sw = Math.max(4, f.w * scale), sh = Math.max(4, f.h * scale);
    if (sx + sw < plotX || sx > plotX + plotW || sy + sh < plotY || sy > plotY + plotH) continue;
    const sb = sandboxMap.get(f.id);
    if (sb) {
      const pal = SANDBOX_STATE_COLORS[sb.state] || SANDBOX_STATE_COLORS.idle;
      r.fillRect(sx, sy, sw, sh, pal.fill);
      const mine = layout.mySandbox?.id === f.id;
      if (mine) r.strokeRect(sx - 2, sy - 2, sw + 4, sh + 4, [37, 99, 235, 255], 3);
      else r.strokeDashedRect(sx, sy, sw, sh, pal.stroke, 2, 7, 4);
      const tag = `${mine ? 'YOUR SANDBOX: work only in here. ' : ''}SB:${f.id} ${sb.title || ''} (${sb.state})`;
      if (sw >= 42) r.drawPill(sx + 4, Math.max(plotY + 2, sy + 4), tag, mine ? [37, 99, 235, 255] : pal.pill, [255, 255, 255, 255], 1, sw - 8);
    } else {
      r.fillRect(sx, sy, sw, sh, parseColor(f.color, [255, 255, 255, 235]));
      r.strokeRect(sx, sy, sw, sh, [148, 163, 184, 255], 1);
      if (sw >= 36) r.drawText(sx + 5, sy + 4, `${f.text || 'Frame'} [${f.id}]`, [71, 85, 105, 255], 1, sw - 10);
    }
  }

  // 4. Non-frame elements (back to front).
  for (const el of all) {
    if (el.type === 'frame' || el.type === 'arrow') continue;
    if (el.type === 'draw') {
      if (!el.points?.length) continue;
      const col = parseColor(el.color, [30, 41, 59, 255]);
      const thick = el.brush === 'highlight' ? 4 : 2;
      for (let i = 1; i < el.points.length; i++) {
        r.drawLine(toX(el.points[i - 1][0]), toY(el.points[i - 1][1]), toX(el.points[i][0]), toY(el.points[i][1]), col, thick);
      }
      continue;
    }

    const sx = toX(el.x), sy = toY(el.y), sw = Math.max(3, el.w * scale), sh = Math.max(3, el.h * scale);
    if (sx + sw < plotX || sx > plotX + plotW || sy + sh < plotY || sy > plotY + plotH) continue;

    if (el.type === 'ellipse') {
      r.fillEllipse(sx + sw / 2, sy + sh / 2, sw / 2, sh / 2, parseColor(el.color, [255, 255, 255, 255]), borderFor(el.stroke || el.color));
      if (sw >= 34 && sh >= 14) {
        r.drawText(sx + 6, sy + sh / 2 - 4, `${el.id} ${el.text || ''}`, [30, 41, 59, 255], 1, sw - 12);
      }
    } else if (el.type === 'text') {
      r.fillRect(sx, sy, sw, sh, [255, 255, 255, 140]);
      r.strokeDashedRect(sx, sy, sw, sh, [148, 163, 184, 180], 1, 3, 3);
      if (sw >= 24 && sh >= 9) {
        r.drawText(sx + 3, sy + Math.max(2, (sh - 7) / 2), `${el.text || el.id}`, [15, 23, 42, 255], 1, sw - 6);
      }
    } else if (['html', 'embed', 'image', 'video', 'audio'].includes(el.type)) {
      const hdrC = ARTIFACT_HEADER_COLORS[el.type] || [71, 85, 105, 255];
      const hdrH = Math.min(sh, Math.max(10, Math.min(18, sh * 0.25)));
      r.fillRect(sx, sy, sw, sh, [255, 255, 255, 240]);
      r.fillRect(sx, sy, sw, hdrH, hdrC);
      r.strokeRect(sx, sy, sw, sh, hdrC, 1);
      if (sw >= 32 && hdrH >= 9) {
        const stepOff = el.step != null ? r.measureText(String(el.step), 1) + 12 : 4;
        r.drawText(sx + stepOff, sy + Math.max(1, Math.floor((hdrH - 7) / 2)), `${el.type.toUpperCase()} ${el.id}`, [255, 255, 255, 255], 1, sw - stepOff - 4);
      }
      if (sw >= 42 && sh - hdrH >= 14) {
        r.drawText(sx + 5, sy + hdrH + 4, el.text || el.url || el.id, [30, 41, 59, 255], 1, sw - 10);
      }
      if (sw >= 72 && sh - hdrH >= 26) {
        r.drawText(sx + 5, sy + hdrH + 15, `(${Math.round(el.x)},${Math.round(el.y)} ${Math.round(el.w)}x${Math.round(el.h)})`, [100, 116, 139, 255], 1, sw - 10);
      }
    } else {
      // note, rect
      const fillC = parseColor(el.color, el.type === 'note' ? FILL_COLORS.yellow : FILL_COLORS.white);
      const bdrC = borderFor(el.stroke || el.color, [148, 163, 184, 255]);
      r.fillRect(sx, sy, sw, sh, fillC);
      r.strokeRect(sx, sy, sw, sh, bdrC, 1);
      const isDark = (fillC[0] * 0.299 + fillC[1] * 0.587 + fillC[2] * 0.114) < 120;
      const fg = isDark ? [248, 250, 252, 255] : [30, 41, 59, 255];
      const muted = isDark ? [203, 213, 225, 255] : [100, 116, 139, 255];
      if (sw >= 28 && sh >= 12) {
        const topOff = el.step != null ? 14 : 4;
        r.drawText(sx + 4, sy + topOff, el.id, muted, 1, sw - 8);
        if (sh >= topOff + 18 && el.text) {
          r.drawText(sx + 4, sy + topOff + 10, el.text, fg, 1, sw - 8);
        }
        if (sw >= 74 && sh >= topOff + 30) {
          r.drawText(sx + 4, sy + sh - 10, `${Math.round(el.x)},${Math.round(el.y)} ${Math.round(el.w)}x${Math.round(el.h)}`, muted, 1, sw - 8);
        }
      }
    }

    // Step badge in top-left corner.
    if (el.step != null && sw >= 16 && sh >= 12) {
      r.drawPill(sx + 2, sy + 2, String(el.step), [37, 99, 235, 255], [255, 255, 255, 255], 1, Math.max(18, sw - 4));
    }
  }

  // 5. Arrows.
  for (const el of all) {
    if (el.type !== 'arrow') continue;
    const p1 = store.endPoint(b, el.from);
    const p2 = store.endPoint(b, el.to);
    if (!p1 || !p2) continue;
    const x1 = toX(p1.x), y1 = toY(p1.y), x2 = toX(p2.x), y2 = toY(p2.y);
    const col = borderFor(el.color, [71, 85, 105, 255]);
    const thick = el.strokeWidth >= 3 ? 2 : 1;
    let tipFromX = x1, tipFromY = y1;
    if (el.curve) {
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
      const cx = mx + nx * el.curve * scale;
      const cy = my + ny * el.curve * scale;
      r.drawQuadCurve(x1, y1, cx, cy, x2, y2, col, thick, !!el.dashed);
      tipFromX = cx; tipFromY = cy;
    } else {
      r.drawLine(x1, y1, x2, y2, col, thick, !!el.dashed);
    }
    if (el.endHead !== false) r.drawArrowHead(x2, y2, tipFromX, tipFromY, col, 6);
    if (el.startHead) r.drawArrowHead(x1, y1, tipFromX, tipFromY, col, 6);
  }

  // 6. Diagnostic overlays: SPILLS (orange-red dashed) & OVERLAPS (bright red hatch).
  for (const sp of layout.spills) {
    const el = b.elements.get(sp.elementId);
    const er = el ? store.rectOf(b, el) : null;
    if (!er) continue;
    const sx = toX(er.x), sy = toY(er.y), sw = Math.max(6, er.w * scale), sh = Math.max(6, er.h * scale);
    r.strokeDashedRect(sx - 1, sy - 1, sw + 2, sh + 2, [234, 88, 12, 255], 2, 5, 3);
    if (sw >= 36) r.drawPill(sx + sw - Math.min(sw, 42), sy + 2, 'SPILL', [234, 88, 12, 255], [255, 255, 255, 255], 1, sw);
  }
  for (const ov of layout.overlaps) {
    const o = ov.overlap;
    const sx = toX(o.x), sy = toY(o.y), sw = Math.max(6, o.w * scale), sh = Math.max(6, o.h * scale);
    r.fillHatchRect(sx, sy, sw, sh, [239, 68, 68, 70], [220, 38, 38, 220], 7);
    r.strokeRect(sx, sy, sw, sh, [220, 38, 38, 255], 2);
    if (sw >= 46 && sh >= 14) {
      r.drawPill(sx + 3, sy + 3, 'OVERLAP', [220, 38, 38, 255], [255, 255, 255, 255], 1, sw - 6);
    }
  }

  // 7. Human viewport outline (if present).
  const vp = b.presence?.viewport;
  if (vp && Number.isFinite(vp.x) && Number.isFinite(vp.y) && vp.w > 0 && vp.h > 0) {
    const sx = toX(vp.x), sy = toY(vp.y), sw = vp.w * scale, sh = vp.h * scale;
    if (sw > 12 && sh > 12 && sw < plotW * 3 && sh < plotH * 3) {
      r.strokeDashedRect(sx, sy, sw, sh, [99, 102, 241, 180], 1, 4, 4);
      r.drawPill(Math.max(plotX + 2, sx + 2), Math.max(plotY + 2, sy + 2), 'HUMAN VIEW', [99, 102, 241, 210], [255, 255, 255, 255], 1, 80);
    }
  }

  // 8. Rulers & Header chrome (unclipped).
  r.resetClip();
  r.strokeRect(plotX, plotY, plotW, plotH, [203, 213, 225, 255], 1);

  // Top X ruler.
  r.fillRect(plotX, HEADER_H, plotW, RULER_TOP_H, [241, 245, 249, 255]);
  for (let wx = gxStart; wx <= visWorld.x + visWorld.w + step; wx += step) {
    const sx = Math.round(toX(wx));
    if (sx < plotX + 4 || sx > plotX + plotW - 24) continue;
    r.fillRect(sx, HEADER_H + RULER_TOP_H - 5, 1, 5, [148, 163, 184, 255]);
    r.drawText(sx + 3, HEADER_H + 7, String(Math.round(wx)), [71, 85, 105, 255], 1);
  }
  // Left Y ruler.
  r.fillRect(0, plotY, RULER_LEFT_W, plotH, [241, 245, 249, 255]);
  for (let wy = gyStart; wy <= visWorld.y + visWorld.h + step; wy += step) {
    const sy = Math.round(toY(wy));
    if (sy < plotY + 4 || sy > plotY + plotH - 10) continue;
    r.fillRect(RULER_LEFT_W - 5, sy, 5, 1, [148, 163, 184, 255]);
    const lbl = String(Math.round(wy));
    r.drawText(Math.max(3, RULER_LEFT_W - 8 - r.measureText(lbl, 1)), sy - 3, lbl, [71, 85, 105, 255], 1);
  }
  // Corner axis label.
  r.fillRect(0, HEADER_H, RULER_LEFT_W, RULER_TOP_H, [226, 232, 240, 255]);
  r.drawText(10, HEADER_H + 7, 'Y \\ X', [71, 85, 105, 255], 1);

  // Header bar.
  r.fillRect(0, 0, W, HEADER_H, [15, 23, 42, 255]);
  const bb = layout.bounds;
  const boundsTxt = bb ? `bounds (${Math.round(bb.x)},${Math.round(bb.y)})..(${Math.round(bb.right)},${Math.round(bb.bottom)})` : 'empty';
  const titleTxt = `jdraw: ${b.name}  |  ${b.elements.size} elements  |  ${boundsTxt}`;
  r.drawText(12, 13, titleTxt, [241, 245, 249, 255], 1, W - 260);

  const statusTxt = (layout.overlapCount || layout.spillCount)
    ? `${layout.overlapCount} OVERLAP${layout.overlapCount === 1 ? '' : 'S'}  ${layout.spillCount} SPILL${layout.spillCount === 1 ? '' : 'S'}`
    : 'CLEAN LAYOUT';
  const statusBg = (layout.overlapCount || layout.spillCount) ? [220, 38, 38, 255] : [22, 163, 74, 255];
  const swPill = r.measureText(statusTxt, 1) + 12;
  r.drawPill(W - swPill - 10, 11, statusTxt, statusBg, [255, 255, 255, 255], 1);

  const png = encodePng(W, H, r.buf);
  return {
    png,
    base64: png.toString('base64'),
    width: W,
    height: H,
    viewport: boxSummary(visWorld),
    layout,
  };
}
