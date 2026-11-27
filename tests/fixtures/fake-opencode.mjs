// Exercise the real launcher's JSON parsing and resume protocol without a model.
import assert from 'node:assert/strict';
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const args = process.argv.slice(2);
const titleIdx = args.indexOf('--title-model');
if (titleIdx > -1) {
  assert.equal(config.permission['*'], 'deny');
  const prompt = args.at(-1);
  const rawTask = (/^Task:\s*(.+)$/m.exec(prompt) || [])[1] || prompt;
  const words = rawTask.replace(/(^|\s)@[\w-]+/g, ' ').replace(/[^a-z0-9\s]/gi, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 8);
  const title = words.length
    ? words[0][0].toUpperCase() + words[0].slice(1).toLowerCase() + (words.length > 1 ? ' ' + words.slice(1).map((w) => w.toLowerCase()).join(' ') : '')
    : 'Canvas session';
  console.log(JSON.stringify({ type: 'text', part: { text: title } }));
  process.exit(0);
}
const perm = config.agent[`jdraw-${process.env.JDRAW_TASK}`].permission['*'];
assert.ok(['allow', 'deny'].includes(perm));
assert.equal(config.mcp.jdraw.command.at(-1), process.env.JDRAW_TASK);
const resumed = args[0] === '--session';
const sessionID = resumed ? args[1] : `ses_${process.env.JDRAW_TASK}`;
const emit = (type, data) => console.log(JSON.stringify({ type, sessionID, ...data }));
emit('step_start', {});
// Ensure the session survives output larger than the diagnostic tail.
emit('tool_use', { part: { state: { output: 'x'.repeat(25000) } } });
const prompt = args.at(-1);
const askMatch = /^.+ asks:\n([\s\S]*?)\n\n(?:Elements they tagged:|No elements were tagged)/m.exec(prompt);
const taskAsk = askMatch ? askMatch[1] : prompt;
if (taskAsk.includes('FAIL')) emit('error', { error: { data: { message: 'Provider unavailable' } } });
else if (taskAsk.includes('PERM')) emit('text', { part: { text: `perm:${perm}` } });
else emit('text', { part: { text: resumed ? `Resumed ${sessionID}` : 'OpenCode answered' } });
