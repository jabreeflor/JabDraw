import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ASSET_DIR, saveAsset } from './assets.mjs';
import { TYPES, validBoard } from './store.mjs';

export const BOARD_FILE_LIMIT = 128 * 1024 * 1024;
const FORMAT = 'jdraw-board';
const VERSION = 1;
const ASSET = /^\/assets\/([a-f0-9]{16}\.(?:png|jpe?g|gif|webp|svg|mp4|webm|mov|m4v|mp3|wav|ogg|m4a))$/;
const MEDIA = new Set(['image', 'video', 'audio']);
const record = (value) => value != null && typeof value === 'object' && !Array.isArray(value);
const string = (value) => typeof value === 'string';
const coords = (value) => Number.isFinite(value?.x) && Number.isFinite(value?.y);
const endpoint = (value) => record(value) && (string(value.id) || coords(value));
const sizeError = () => new Error('Board files must be 128 MiB or smaller');

function rewriteMedia(el, transform) {
  if (!MEDIA.has(el.type)) return;
  for (const key of ['src', 'poster']) {
    if (el[key]) el[key] = transform(el[key]);
  }
}

export function exportBoard(board) {
  const assets = {};
  let assetBytes = 0;
  let omittedFolders = 0;
  const elements = [...board.elements.values()].map((original) => {
    const { dir, ...el } = original;
    if (el.type === 'html' && dir && !el.files) {
      omittedFolders++;
      el.html = '<p>This artifact uses a folder on the original machine.</p>';
    }
    rewriteMedia(el, (src) => {
      const file = ASSET.exec(src)?.[1];
      if (!file || Object.hasOwn(assets, file)) return src;
      const path = join(ASSET_DIR, file);
      const info = statSync(path, { throwIfNoEntry: false });
      if (!info?.isFile()) throw new Error(`Board media is missing: ${file}`);
      assetBytes += 4 * Math.ceil(info.size / 3);
      if (assetBytes > BOARD_FILE_LIMIT) throw sizeError();
      assets[file] = readFileSync(path).toString('base64');
      return src;
    });
    return el;
  });
  const body = JSON.stringify({
    format: FORMAT,
    version: VERSION,
    name: board.name,
    elements,
    assets,
    ...(board.tour ? { tour: board.tour } : {}),
  });
  if (Buffer.byteLength(body) > BOARD_FILE_LIMIT) throw sizeError();
  return { body, omittedFolders };
}

export function importBoardFile(file) {
  if (!record(file) || file.format !== FORMAT) throw new Error('Choose a board file exported from jdraw');
  if (file.version !== VERSION) throw new Error('This jdraw board file version is unsupported');
  if (!validBoard(file.name) || !Array.isArray(file.elements) || !record(file.assets)) throw new Error('Invalid jdraw board file');

  const ids = new Set();
  const media = new Map();
  for (const el of file.elements) {
    if (!record(el) || !string(el.id) || !el.id || ids.has(el.id) || !TYPES.includes(el.type)) {
      throw new Error('Board file has an invalid or duplicate element');
    }
    if (el.text != null && !string(el.text)) throw new Error('Board file has invalid element text');
    if (el.type === 'draw') {
      if (!Array.isArray(el.points) || !el.points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && (p.length < 3 || Number.isFinite(p[2])))) {
        throw new Error('Board file has an invalid drawing');
      }
    } else if (el.type === 'arrow') {
      if (!endpoint(el.from) || !endpoint(el.to)) throw new Error('Board file has an invalid arrow');
    } else if (!coords(el) || !Number.isFinite(el.w) || !Number.isFinite(el.h)) {
      throw new Error('Board file has invalid element bounds');
    }
    if (el.type === 'html') {
      if (el.dir || (el.html != null && !string(el.html)) ||
        (el.files != null && (!record(el.files) || !Object.values(el.files).every(string)))) {
        throw new Error('Board file has an invalid HTML artifact');
      }
    }
    if (el.type === 'embed' && (!string(el.url) || !/^https?:\/\//i.test(el.url))) throw new Error('Board file has an invalid embed URL');
    if (MEDIA.has(el.type)) {
      for (const src of [el.src, el.poster]) {
        if (src == null || src === '') continue;
        if (!string(src)) throw new Error('Board file has an invalid media URL');
        if (/^(https?:\/\/|data:(?:image|audio|video)\/)/i.test(src)) continue;
        const asset = ASSET.exec(src)?.[1];
        const data = asset && Object.hasOwn(file.assets, asset) && file.assets[asset];
        if (!string(data) || !data.length) throw new Error('Board file is missing embedded media or has an invalid media URL');
        media.set(src, { asset, data });
      }
      // Only src and poster are used for media. The Open button prefers url when present.
      delete el.url;
    }
    delete el.dir;
    ids.add(el.id);
  }

  const assets = new Map();
  for (const [src, { asset, data }] of media) {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data) throw new Error('Board file has invalid embedded media');
    assets.set(src, { asset, bytes });
  }
  for (const entry of assets.values()) entry.url = saveAsset(entry.bytes, entry.asset).url;
  for (const el of file.elements) rewriteMedia(el, (src) => assets.get(src)?.url ?? src);
  const tour = record(file.tour) ? file.tour : null;
  return { name: file.name, elements: file.elements, ...(tour ? { tour } : {}) };
}
