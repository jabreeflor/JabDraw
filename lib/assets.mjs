// Content-addressed media storage under <data>/assets.
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';

import { ASSET_DIR } from './paths.mjs';
export { ASSET_DIR };
const OK_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.mov', '.m4v', '.mp3', '.wav', '.ogg', '.m4a']);
export const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v']);
export const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a']);

function sniff(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.slice(0, 3).toString() === 'GIF') return '.gif';
  if (buf.slice(8, 12).toString() === 'WEBP') return '.webp';
  if (buf.slice(0, 256).toString().includes('<svg')) return '.svg';
  if (buf.slice(4, 8).toString() === 'ftyp') return buf.slice(8, 12).toString().startsWith('qt') ? '.mov' : '.mp4';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return '.webm';
  if (buf.slice(0, 3).toString() === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return '.mp3';
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WAVE') return '.wav';
  if (buf.slice(0, 4).toString() === 'OggS') return '.ogg';
  return null;
}

export function saveAsset(buf, nameHint = '') {
  const ext = sniff(buf) || extname(nameHint).toLowerCase();
  if (!OK_EXT.has(ext)) throw new Error('Supported: png, jpg, gif, webp, svg images; mp4, webm, mov video; mp3, wav, ogg, m4a audio');
  mkdirSync(ASSET_DIR, { recursive: true });
  const name = createHash('sha256').update(buf).digest('hex').slice(0, 16) + ext;
  const file = join(ASSET_DIR, name);
  if (!existsSync(file)) writeFileSync(file, buf);
  return { url: `/assets/${name}`, file };
}
