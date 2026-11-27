// Fast, ephemeral session naming via each harness's smaller attached model.
// Runs in parallel with (and never blocks) the main agent session.
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openCodeOutput } from './opencode.mjs';
import { TASK_LOG_DIR } from './paths.mjs';

const DEFAULT_TITLE_TIMEOUT_MS = 25_000;

export function titlePrompt(text, targets = []) {
  const snippet = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  const ctx = targets.length ? `\nTagged elements: ${targets.slice(0, 4).join(', ')}` : '';
  return [
    'Write a short one-sentence title (4 to 9 words, max 60 characters) summarizing this canvas session.',
    'Return ONLY the plain title text. No emojis, no quotes, no markdown, no prefix, no trailing period.',
    '',
    `Task: ${snippet}${ctx}`,
  ].join('\n');
}

export function cleanTitle(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  let t = lines[0]
    .replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')
    .replace(/^(title|session|name)\s*:\s*/i, '')
    .replace(/^[-*•#>\d.)\s]+/, '')
    .replace(/[*_`]+/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.!?:;,\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length < 2) return '';
  if (t.length > 68) t = t.slice(0, 66).replace(/\s\S*$/, '').trim() + '…';
  return t;
}

// Detect the best small/fast model attached to Codex from its local model cache when available.
export function detectCodexSmallModel(codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  try {
    const file = join(codexHome, 'models_cache.json');
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const slugs = (data.models || []).map((m) => m?.slug).filter(Boolean);
      const preferred = [
        (s) => /mini/i.test(s) && !/review/i.test(s),
        (s) => /nano/i.test(s),
        (s) => /luna/i.test(s), // e.g. gpt-6-luna ("Fast and affordable model for easier tasks")
        (s) => /spark|flash|lite|fast/i.test(s),
      ];
      for (const match of preferred) {
        const hit = slugs.find(match);
        if (hit) return hit;
      }
    }
  } catch {}
  return 'gpt-6-luna';
}

// Detect a small/fast model for Pi based on the user's configured default provider.
export function detectPiSmallModel(piDir = join(homedir(), '.pi', 'agent')) {
  try {
    const file = join(piDir, 'settings.json');
    if (existsSync(file)) {
      const s = JSON.parse(readFileSync(file, 'utf8'));
      const prov = String(s.defaultProvider || '').toLowerCase();
      if (prov === 'google' || prov === 'gemini') return 'gemini-flash-lite-latest';
      if (prov === 'openai') return 'mini';
      if (prov === 'anthropic') return 'haiku';
      if (prov === 'opencode-go') return 'claude-haiku-5-5';
    }
  } catch {}
  return 'haiku';
}

// Detect OpenCode's configured small_model (or local small model), falling back to a fast model.
export function detectOpenCodeSmallModel(configPath = join(homedir(), '.config', 'opencode', 'opencode.json')) {
  try {
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
      if (cfg.small_model) return String(cfg.small_model);
      if (cfg.model && /flash|haiku|mini|lite|nano|gemma|small|4b|3b|7b|8b|ollama\//i.test(cfg.model)) {
        return String(cfg.model);
      }
    }
  } catch {}
  return 'opencode/hy4-flash-free';
}

export function resolveTitleModel(agent, h = {}) {
  if (h.titleModel === false) return null;
  if (typeof h.titleModel === 'string' && h.titleModel.trim()) return h.titleModel.trim();
  switch (agent) {
    case 'claude': return 'haiku';
    case 'codex': return detectCodexSmallModel();
    case 'pi': return detectPiSmallModel();
    case 'opencode': return detectOpenCodeSmallModel();
    case 'agy': return 'gemini-3.8-flash-low';
    default: return null;
  }
}

export function shortModelLabel(model) {
  if (!model) return '';
  const s = String(model).trim();
  const slash = s.lastIndexOf('/');
  return slash >= 0 ? s.slice(slash + 1) : s;
}

export function titleArgsFor(agent, h, { prompt, titleModel, lastFile }) {
  const raw = h.titleArgs;
  if (!Array.isArray(raw) || !raw.length) return null;
  const model = titleModel || '';
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    // Drop flag + placeholder pair if no titleModel was resolved.
    if ((a === '--model' || a === '-m') && raw[i + 1] === '{titleModel}' && !model) {
      i++;
      continue;
    }
    out.push(
      a
        .replaceAll('{prompt}', prompt)
        .replaceAll('{titleModel}', model)
        .replaceAll('{lastFile}', lastFile)
        .replaceAll('{agent}', agent),
    );
  }
  return out;
}

/**
 * Generates a short session title using the harness's smaller attached model.
 * Resolves to { title, model, ms } or null if unavailable/failed.
 */
export function generateSessionTitle({ agent, harness, text, targetSummaries = [], workdir, taskId, timeoutMs = DEFAULT_TITLE_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    if (!harness || harness.autoTitle === false) return resolve(null);
    const titleModel = resolveTitleModel(agent, harness);
    const prompt = titlePrompt(text, targetSummaries);
    const lastFile = join(TASK_LOG_DIR, `${taskId}.title.txt`);
    const args = titleArgsFor(agent, harness, { prompt, titleModel, lastFile });
    if (!args) return resolve(null);

    try { if (existsSync(lastFile)) unlinkSync(lastFile); } catch {}
    const started = Date.now();
    const env = {
      ...process.env,
      ...(harness.env || {}),
      ...(harness.outputFormat === 'opencode'
        ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { '*': 'deny' } }) }
        : {}),
    };

    let child;
    try {
      child = spawn(harness.cmd, args, { cwd: workdir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return resolve(null);
    }

    let out = '';
    const structured = harness.outputFormat === 'opencode' ? openCodeOutput(() => {}) : null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      if (structured) structured.write(d);
      else out += d;
    });
    child.stderr.on('data', () => {});

    let done = false;
    const finish = (code, err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const parsed = structured?.finish();
      let raw = '';
      try {
        if (existsSync(lastFile)) {
          raw = readFileSync(lastFile, 'utf8').trim();
          unlinkSync(lastFile);
        }
      } catch {}
      if (!raw && (harness.titleJsonResult || harness.jsonResult)) {
        const key = harness.titleJsonResult || harness.jsonResult;
        const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
        const obj = parse(out.trim()) || parse(out.trim().split('\n').pop());
        if (obj && obj[key] != null) raw = String(obj[key]).trim();
      }
      if (!raw) raw = parsed ? parsed.text : out.trim();
      if (err || code !== 0 || parsed?.error) return resolve(null);
      const title = cleanTitle(raw);
      if (!title) return resolve(null);
      resolve({ title, model: shortModelLabel(titleModel) || agent, fullModel: titleModel || agent, ms: Date.now() - started });
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      finish(1, new Error('title timeout'));
    }, timeoutMs);

    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}
