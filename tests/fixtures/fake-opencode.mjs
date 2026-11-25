// Exercise the real launcher's JSON parsing and resume protocol without a model.
import assert from 'node:assert/strict';
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const perm = config.agent[`jdraw-${process.env.JDRAW_TASK}`].permission['*'];
assert.ok(['allow', 'deny'].includes(perm));
assert.equal(config.mcp.jdraw.command.at(-1), process.env.JDRAW_TASK);
const args = process.argv.slice(2);
const resumed = args[0] === '--session';
const sessionID = resumed ? args[1] : `ses_${process.env.JDRAW_TASK}`;
const emit = (type, data) => console.log(JSON.stringify({ type, sessionID, ...data }));
emit('step_start', {});
// Ensure the session survives output larger than the diagnostic tail.
emit('tool_use', { part: { state: { output: 'x'.repeat(25000) } } });
if (args.at(-1).includes('FAIL')) emit('error', { error: { data: { message: 'Provider unavailable' } } });
else if (args.at(-1).includes('PERM')) emit('text', { part: { text: `perm:${perm}` } });
else emit('text', { part: { text: resumed ? `Resumed ${sessionID}` : 'OpenCode answered' } });
