#!/usr/bin/env node
// Registers jdraw as an MCP server named "jdraw" with each harness.
//   npm run connect                  -> every harness found on PATH
//   npm run connect -- claude agy    -> just these
//   npm run connect -- --dry-run     -> print the commands only
//   npm run connect -- --remove      -> unregister
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = process.cwd();
const bridge = join(ROOT, 'bin', 'jdraw-mcp.mjs');
const node = 'node'; // resolved from PATH so Node upgrades don't break it
const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const remove = args.includes('--remove');
let wanted = args.filter((a) => !a.startsWith('--'));

const HARNESSES = {
  opencode: true,
  // Claude Code: user scope, so jdraw is there in every project.
  claude: (n) => remove ? ['claude', ['mcp', 'remove', '-s', 'user', n]] : ['claude', ['mcp', 'add', '-s', 'user', n, '--', node, bridge, '--agent', 'claude']],
  codex: (n) => remove ? ['codex', ['mcp', 'remove', n]] : ['codex', ['mcp', 'add', n, '--', node, bridge, '--agent', 'codex']],
  pi: (n) => remove ? ['pi', ['mcp', 'remove', n]] : ['pi', ['mcp', 'add', n, '--', node, bridge, '--agent', 'pi']],
  // Antigravity: flags must come before the name; `--` lets the bridge's own flags through.
  agy: (n) => remove ? ['agy', ['mcp', 'remove', n]] : ['agy', ['mcp', 'add', n, '--', node, bridge, '--agent', 'agy']],
};

const onPath = (bin) => { try { execFileSync('which', [bin], { stdio: 'ignore' }); return true; } catch { return false; } };
if (!wanted.length) wanted = Object.keys(HARNESSES).filter(onPath);

for (const h of wanted) {
  if (!HARNESSES[h]) { console.log(`✗ ${h}: unknown (supported: ${Object.keys(HARNESSES).join(', ')})`); continue; }
  if (h === 'opencode') {
    // OpenCode 1.x has no `mcp remove` or global add flag. Preserve all other
    // settings; leave JSONC files untouched rather than stripping comments.
    const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
    const file = join(dir, 'opencode.json');
    const entry = { type: 'local', command: [node, bridge, '--agent', 'opencode'], enabled: true, timeout: 1800000 };
    if (dry) { console.log(`${remove ? 'Remove mcp.jdraw from' : 'Set mcp.jdraw in'} ${file}${remove ? '' : ` to ${JSON.stringify(entry)}`}`); continue; }
    try {
      const version = execFileSync('opencode', ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
      if (!/^1\./.test(version)) throw new Error(`OpenCode ${version} is unsupported; connection setup requires OpenCode 1.x.`);
      if (existsSync(join(dir, 'opencode.jsonc'))) throw new Error('Edit mcp.jdraw in opencode.jsonc manually (JSONC is left untouched). See README.md.');
      const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
      if (!config || Array.isArray(config) || typeof config !== 'object' || ('mcp' in config && (!config.mcp || typeof config.mcp !== 'object' || Array.isArray(config.mcp)))) throw new Error('Invalid OpenCode config object');
      if (remove) { if (config.mcp) delete config.mcp.jdraw; }
      else { config.mcp ||= {}; config.mcp.jdraw = entry; }
      if (!remove || existsSync(file)) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
      }
      console.log(`✓ opencode: ${remove ? 'removed' : 'added'} MCP server "jdraw"`);
    } catch (e) { console.log(`✗ opencode: ${e.message}`); process.exitCode = 1; }
    continue;
  }
  const [bin, a] = HARNESSES[h]('jdraw');
  const shown = `${bin} ${a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ')}`;
  if (dry) { console.log(shown); continue; }
  try {
    execFileSync(bin, a, { cwd: REPO, stdio: 'pipe' });
    console.log(`✓ ${h}: ${remove ? 'removed' : 'added'} MCP server "jdraw"`);
  } catch (e) {
    console.log(`✗ ${h}: ${String(e.stderr || e.message).trim().split('\n')[0]}\n    ran: ${shown}`);
  }
}
