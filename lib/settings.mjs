// Persistent user settings (per-agent tool permissions & default models) stored alongside boards in DATA_DIR.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SETTINGS_FILE } from './paths.mjs';
import { normalizeModel, validModel } from './models.mjs';

function validAccess(v) {
  return v === 'full' || v === 'canvas';
}

export function loadSettings(file = SETTINGS_FILE) {
  if (!existsSync(file)) return { agentAccess: {}, agentModels: {} };
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const agentAccess = {};
    if (raw && typeof raw.agentAccess === 'object' && raw.agentAccess) {
      for (const [k, v] of Object.entries(raw.agentAccess)) {
        const name = String(k || '').trim().toLowerCase();
        if (name && validAccess(v)) agentAccess[name] = v;
      }
    }
    const agentModels = {};
    if (raw && typeof raw.agentModels === 'object' && raw.agentModels) {
      for (const [k, v] of Object.entries(raw.agentModels)) {
        const name = String(k || '').trim().toLowerCase();
        const model = normalizeModel(v);
        if (name && model) agentModels[name] = model;
      }
    }
    return { agentAccess, agentModels };
  } catch {
    return { agentAccess: {}, agentModels: {} };
  }
}

export function saveSettings(patch = {}, file = SETTINGS_FILE) {
  const cur = loadSettings(file);
  const next = {
    agentAccess: { ...cur.agentAccess },
    agentModels: { ...cur.agentModels },
  };
  if (patch && typeof patch.agentAccess === 'object' && patch.agentAccess) {
    for (const [k, v] of Object.entries(patch.agentAccess)) {
      const name = String(k || '').trim().toLowerCase();
      if (!name) continue;
      if (v === null) delete next.agentAccess[name];
      else if (validAccess(v)) next.agentAccess[name] = v;
      else throw new Error(`Invalid access mode "${v}" for agent "${name}" (use "full" or "canvas")`);
    }
  }
  if (patch && typeof patch.agentModels === 'object' && patch.agentModels) {
    for (const [k, v] of Object.entries(patch.agentModels)) {
      const name = String(k || '').trim().toLowerCase();
      if (!name) continue;
      if (v === null || v === '') delete next.agentModels[name];
      else if (validModel(v)) next.agentModels[name] = v.trim();
      else throw new Error(`Invalid model "${v}" for agent "${name}"`);
    }
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, file);
  return next;
}

export function agentAccessFor(agent, fallback = 'full', file = SETTINGS_FILE) {
  const name = String(agent || '').trim().toLowerCase();
  const s = loadSettings(file);
  if (name && validAccess(s.agentAccess[name])) return s.agentAccess[name];
  return validAccess(fallback) ? fallback : 'full';
}

export function agentAccessMap(agents = [], fallback = 'full', file = SETTINGS_FILE) {
  const s = loadSettings(file);
  const def = validAccess(fallback) ? fallback : 'full';
  const out = {};
  for (const a of agents) {
    const name = String(a || '').trim().toLowerCase();
    if (!name) continue;
    out[name] = validAccess(s.agentAccess[name]) ? s.agentAccess[name] : def;
  }
  return out;
}

export function agentModelFor(agent, fallback = '', file = SETTINGS_FILE) {
  const name = String(agent || '').trim().toLowerCase();
  const s = loadSettings(file);
  if (name && s.agentModels[name]) return s.agentModels[name];
  return normalizeModel(fallback);
}

export function agentModelMap(agents = [], fallbacks = {}, file = SETTINGS_FILE) {
  const s = loadSettings(file);
  const out = {};
  for (const a of agents) {
    const name = String(a || '').trim().toLowerCase();
    if (!name) continue;
    out[name] = s.agentModels[name] || normalizeModel(fallbacks?.[name]) || '';
  }
  return out;
}
