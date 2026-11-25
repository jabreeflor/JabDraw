#!/usr/bin/env node
// Registers jdraw as an MCP server named "jdraw" with each harness.
//   npm run connect                  -> every harness found on PATH
//   npm run connect -- claude agy    -> just these
//   npm run connect -- --dry-run     -> print the commands only
//   npm run connect -- --remove      -> unregister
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
