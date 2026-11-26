// Serves html artifacts from their own origin (canvas port + 1), so each one is
// a real web page: scripts, ES modules, fetch of its own files, localStorage,
// WebGL, audio, fullscreen. Being cross-origin to the canvas keeps them from
// touching the canvas page or its API.
//
//   /a/<board>/<id>/            -> the artifact's entry page
//   /a/<board>/<id>/<file>      -> another file of a multi-file artifact
//
// An html element's content comes from one of:
//   html:  "<!doctype html>..."            a single page (or a fragment)
//   files: { "index.html": "...", "app.js": "...", "style.css": "..." }
//   dir:   "/abs/path/to/folder"             a folder on disk (served live)
import { createServer } from 'node:http';
import { existsSync, statSync, createReadStream, readFileSync } from 'node:fs';
import { join, resolve, extname, sep } from 'node:path';

export const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.csv': 'text/csv; charset=utf-8',
};

// Reports uncaught errors, console.error/warn to the canvas so agents can see them, and
// forwards pinch/⌘-scroll so zooming over an artifact zooms the canvas.
const bridge = (id) => `<script>(()=>{const id=${JSON.stringify(id)};
const send=(level,msg)=>{try{parent.postMessage({__canvasArtifact:1,id,level,msg:String(msg).slice(0,600)},'*')}catch{}};
addEventListener('error',e=>send('error',(e.message||'Resource failed: '+(e.target&&(e.target.src||e.target.href)))+(e.filename?' ('+e.filename.split('/').pop()+':'+e.lineno+')':'')),true);
addEventListener('unhandledrejection',e=>send('error','Unhandled promise rejection: '+(e.reason&&e.reason.stack||e.reason)));
addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();try{parent.postMessage({__canvasArtifact:1,id,wheel:{dy:e.deltaY,x:e.clientX,y:e.clientY}},'*')}catch{}}},{passive:false});
for(const k of ['error','warn']){const f=console[k].bind(console);console[k]=(...a)=>{send(k,a.map(x=>{try{return typeof x==='string'?x:JSON.stringify(x)}catch{return String(x)}}).join(' '));f(...a)}}})();</script>`;

function withBridge(html, id, canvasOrigin) {
  let doc = String(html);
  if (!/<html[\s>]/i.test(doc) && !/<!doctype/i.test(doc)) {
    doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${doc}</body></html>`;
  }
  const tag = bridge(id);
  return /<head[^>]*>/i.test(doc) ? doc.replace(/<head[^>]*>/i, (m) => `${m}${tag}`) : tag + doc;
}

function sendRange(req, res, file, type, extraHeaders) {
  const size = statSync(file).size;
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache', ...extraHeaders };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    start = Math.max(0, start); end = Math.min(size - 1, end);
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'content-length': size });
  createReadStream(file).pipe(res);
}

/** Streams a file with HTTP range support (needed for video seeking). */
export function serveStatic(req, res, file, headers) {
  if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
  sendRange(req, res, file, MIME[extname(file).toLowerCase()] || 'application/octet-stream', headers);
}

export function startArtifactServer(store, { port, host, canvasOrigin }) {
  const server = createServer((req, res) => {
    const hostName = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostName)) { res.writeHead(403); return res.end('Forbidden host'); }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const m = url.pathname.match(/^\/a\/([\w-]+)\/([\w-]+)(?:\/(.*))?$/);
    if (!m) { res.writeHead(404); return res.end('Not found'); }
    const [, boardName, id, rawPath = ''] = m;
    let el;
    try { el = store.board(boardName).elements.get(id); } catch { el = null; }
    if (!el || el.type !== 'html') { res.writeHead(404); return res.end('No such artifact'); }
    const path = decodeURIComponent(rawPath) || 'index.html';
    const html = (body) => { res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' }); res.end(withBridge(body, id, canvasOrigin)); };

    if (el.files && typeof el.files === 'object') {
      const entry = Object.hasOwn(el.files, path) ? el.files[path] : undefined;
      const body = entry ?? (path === 'index.html' ? Object.entries(el.files).find(([k]) => k.endsWith('.html'))?.[1] : undefined);
      if (typeof body !== 'string') { res.writeHead(404); return res.end(`No file "${path}" in this artifact`); }
      const ext = extname(path).toLowerCase() || '.html';
      if (ext === '.html' || ext === '.htm') return html(body);
      res.writeHead(200, { 'content-type': MIME[ext] || 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      const comma = body.indexOf(',');
      return res.end(body.startsWith('data:') && comma !== -1 ? Buffer.from(body.slice(comma + 1), 'base64') : body);
    }
    if (el.dir) {
      const root = resolve(el.dir);
      let file = resolve(join(root, path));
      if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); return res.end('Forbidden'); }
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (!existsSync(file)) { res.writeHead(404); return res.end(`Not found: ${path}`); }
      if (/\.html?$/i.test(file)) return html(readFileSync(file, 'utf8'));
      return serveStatic(req, res, file);
    }
    if (path !== 'index.html') { res.writeHead(404); return res.end('Single-page artifact: use "files" or "dir" for more files'); }
    return html(el.html || '');
  });
  server.listen(port, host);
  return server;
}
