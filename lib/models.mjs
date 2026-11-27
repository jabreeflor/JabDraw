// Discovers and normalizes selectable models per agent harness.
// Reads local harness configs/caches synchronously so API requests stay fast,
// and optionally refreshes live CLI catalogs (e.g. `agy models`) in the background.
import { execFile } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CONTROL_RE = /[\r\n\0]/;

export const DEFAULT_CLAUDE_MODELS = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
  { id: 'fable', label: 'Fable' },
];

export const DEFAULT_CODEX_MODELS = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1-Terra' },
  { id: 'gpt-6-astra', label: 'GPT-6-Astra' },
  { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
];

export const DEFAULT_PI_MODELS = [
  { id: 'anthropic/claude-opus-4-6', label: 'Claude Opus' },
  { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet' },
  { id: 'openai/gpt-5', label: 'GPT-5' },
  { id: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
];

export const DEFAULT_OPENCODE_MODELS = [
  { id: 'opencode/big-pickle', label: 'Big Pickle' },
  { id: 'opencode/hy4-flash-free', label: 'HY4 Flash Free' },
  { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek v4.1 Flash' },
];

export const DEFAULT_AGY_MODELS = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-argon-high', label: 'Gemini 4 Argon (High)' },
  { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
  { id: 'gemini-3.8-flash-low', label: 'Gemini 3.8 Flash (Low)' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  { id: 'gpt-oss-120b-medium', label: 'GPT-OSS 120B (Medium)' },
];

export function normalizeModel(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || s.length > 160 || CONTROL_RE.test(s)) return '';
  return s;
}

export function validModel(v) {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 160 && !CONTROL_RE.test(v);
}

export function normalizeModelList(raw = []) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = normalizeModel(typeof item === 'string' ? item : item?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof item === 'object' && item?.label && typeof item.label === 'string'
      ? item.label.trim()
      : id;
    out.push({ id, label: label || id });
  }
  return out;
}

function addModel(list, seen, id, label) {
  const norm = normalizeModel(id);
  if (!norm || seen.has(norm)) return;
  seen.add(norm);
  list.push({ id: norm, label: (typeof label === 'string' && label.trim()) ? label.trim() : norm });
}

export function detectClaudeModels(claudeDir = join(homedir(), '.claude')) {
  const list = [];
  const seen = new Set();
  try {
    const file = join(claudeDir, 'settings.json');
    if (existsSync(file)) {
      const cfg = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(cfg.availableModels)) {
        for (const m of cfg.availableModels) {
          if (typeof m === 'string') addModel(list, seen, m, m);
          else if (m && typeof m === 'object') addModel(list, seen, m.id || m.name, m.label || m.name || m.id);
        }
      }
      if (typeof cfg.model === 'string') {
        const match = DEFAULT_CLAUDE_MODELS.find((d) => d.id === cfg.model.trim());
        addModel(list, seen, cfg.model, match?.label || cfg.model);
      }
    }
  } catch {}
  for (const m of DEFAULT_CLAUDE_MODELS) addModel(list, seen, m.id, m.label);
  return list;
}

export function detectCodexModels(codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')) {
  const list = [];
  const seen = new Set();
  try {
    const cfgFile = join(codexHome, 'config.toml');
    if (existsSync(cfgFile)) {
      const raw = readFileSync(cfgFile, 'utf8');
      const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(raw);
      if (m?.[1]) addModel(list, seen, m[1], m[1]);
    }
  } catch {}
  try {
    const file = join(codexHome, 'models_cache.json');
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      for (const m of data.models || []) {
        const id = m?.slug || m?.id;
        if (!id || /review/i.test(id)) continue;
        if (m?.visibility === 'hide') continue;
        // If we already added it from config.toml with raw id, upgrade its label.
        const existing = list.find((x) => x.id === id);
        if (existing && m.display_name) existing.label = m.display_name;
        else addModel(list, seen, id, m.display_name || id);
      }
    }
  } catch {}
  if (!list.length) {
    for (const m of DEFAULT_CODEX_MODELS) addModel(list, seen, m.id, m.label);
  }
  return list;
}

export function detectPiModels(piDir = join(homedir(), '.pi', 'agent')) {
  const list = [];
  const seen = new Set();
  let defaultProvider = '';
  let defaultModel = '';
  try {
    const settingsFile = join(piDir, 'settings.json');
    if (existsSync(settingsFile)) {
      const s = JSON.parse(readFileSync(settingsFile, 'utf8'));
      defaultProvider = String(s.defaultProvider || '').trim();
      defaultModel = String(s.defaultModel || '').trim();
      if (defaultModel) {
        const full = defaultModel.includes('/') || !defaultProvider ? defaultModel : `${defaultProvider}/${defaultModel}`;
        addModel(list, seen, full, defaultModel);
      }
      if (Array.isArray(s.enabledModels)) {
        for (const m of s.enabledModels) addModel(list, seen, m, m);
      }
    }
  } catch {}
  try {
    const storeFile = join(piDir, 'models-store.json');
    if (existsSync(storeFile)) {
      const store = JSON.parse(readFileSync(storeFile, 'utf8'));
      const providers = Object.keys(store || {});
      // Put the user's defaultProvider first for fast access.
      providers.sort((a, b) => (a === defaultProvider ? -1 : b === defaultProvider ? 1 : a.localeCompare(b)));
      for (const prov of providers) {
        const models = store[prov]?.models;
        if (!Array.isArray(models)) continue;
        for (const m of models) {
          if (!m?.id) continue;
          const id = `${prov}/${m.id}`;
          const label = prov === defaultProvider ? (m.name || m.id) : `${m.name || m.id} (${prov})`;
          const existing = list.find((x) => x.id === id);
          if (existing) existing.label = label;
          else addModel(list, seen, id, label);
          if (list.length >= 40) break;
        }
        if (list.length >= 40) break;
      }
    }
  } catch {}
  if (!list.length) {
    for (const m of DEFAULT_PI_MODELS) addModel(list, seen, m.id, m.label);
  }
  return list;
}

export function detectOpenCodeModels(configPath = join(homedir(), '.config', 'opencode', 'opencode.json')) {
  const list = [];
  const seen = new Set();
  try {
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
      if (typeof cfg.model === 'string') addModel(list, seen, cfg.model, cfg.model);
      if (typeof cfg.small_model === 'string') addModel(list, seen, cfg.small_model, cfg.small_model);
      if (cfg.provider && typeof cfg.provider === 'object') {
        for (const [prov, pCfg] of Object.entries(cfg.provider)) {
          const models = pCfg?.models;
          if (!models || typeof models !== 'object') continue;
          for (const [mid, mCfg] of Object.entries(models)) {
            const id = mid.includes('/') ? mid : `${prov}/${mid}`;
            const label = mCfg?.name ? `${mCfg.name} (${prov})` : id;
            const existing = list.find((x) => x.id === id);
            if (existing && mCfg?.name) existing.label = label;
            else addModel(list, seen, id, label);
          }
        }
      }
    }
  } catch {}
  if (liveCache.opencode?.length) {
    for (const m of liveCache.opencode) {
      addModel(list, seen, m.id, m.label);
      if (list.length >= 40) break;
    }
  }
  if (!list.length) {
    for (const m of DEFAULT_OPENCODE_MODELS) addModel(list, seen, m.id, m.label);
  }
  return list;
}

const liveCache = { agy: null, opencode: null };

export function parseAgyModelsOutput(stdout) {
  const list = [];
  const seen = new Set();
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const parts = line.split(/\t+/);
    if (parts.length >= 2) {
      addModel(list, seen, parts[0], parts.slice(1).join(' '));
    }
  }
  return list;
}

export function detectAgyModels() {
  if (liveCache.agy?.length) return liveCache.agy.map((m) => ({ ...m }));
  return DEFAULT_AGY_MODELS.map((m) => ({ ...m }));
}

export function warmLiveModels(harnesses = {}, onUpdate) {
  const tasks = [];
  if (harnesses.agy?.cmd === 'agy' && !Array.isArray(harnesses.agy?.models)) {
    tasks.push(new Promise((resolve) => {
      execFile('agy', ['models'], { timeout: 8000, maxBuffer: 512 * 1024 }, (err, stdout) => {
        if (!err && stdout) {
          const parsed = parseAgyModelsOutput(stdout);
          if (parsed.length) {
            liveCache.agy = parsed;
            if (typeof onUpdate === 'function') onUpdate('agy', parsed);
          }
        }
        resolve();
      });
    }));
  }
  if (harnesses.opencode?.cmd === 'opencode' && !Array.isArray(harnesses.opencode?.models)) {
    tasks.push(new Promise((resolve) => {
      execFile('opencode', ['models'], { timeout: 8000, maxBuffer: 512 * 1024 }, (err, stdout) => {
        if (!err && stdout) {
          const parsed = [];
          const seen = new Set();
          for (const raw of String(stdout).split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || !line.includes('/')) continue;
            addModel(parsed, seen, line, line);
            if (parsed.length >= 40) break;
          }
          if (parsed.length) {
            liveCache.opencode = parsed;
            if (typeof onUpdate === 'function') onUpdate('opencode', parsed);
          }
        }
        resolve();
      });
    }));
  }
  return Promise.all(tasks);
}

export function modelsForHarness(agent, harness = {}) {
  const list = Array.isArray(harness?.models) && harness.models.length
    ? normalizeModelList(harness.models)
    : agent === 'claude' ? detectClaudeModels()
      : agent === 'codex' ? detectCodexModels()
        : agent === 'pi' ? detectPiModels()
          : agent === 'opencode' ? detectOpenCodeModels()
            : agent === 'agy' ? detectAgyModels()
              : [];
  const def = normalizeModel(harness?.defaultModel);
  if (def && !list.some((m) => m.id === def)) {
    list.unshift({ id: def, label: def });
  }
  return list;
}

const FAST_MODEL_RE = /(^|[-_/:.])(haiku|flash|mini|nano|lite|luna|fast|small|spark|gemma\d*|(?:e?[1-9]|1[0-4])b)(?=$|[-_/:.])/i;

export function isFastModel(id) {
  const s = normalizeModel(id);
  return !!s && FAST_MODEL_RE.test(s);
}

export function defaultModelForHarness(agent, harness = {}, titleModel = null) {
  const explicit = normalizeModel(harness?.defaultModel);
  if (explicit) return explicit;
  const list = modelsForHarness(agent, harness);
  const skip = normalizeModel(titleModel);
  const hit = list.find((m) => (!skip || m.id !== skip) && !isFastModel(m.id));
  return hit?.id || '';
}

export function availableModelsMap(harnesses = {}) {
  const out = {};
  for (const [agent, h] of Object.entries(harnesses)) {
    out[agent] = modelsForHarness(agent, h);
  }
  return out;
}
