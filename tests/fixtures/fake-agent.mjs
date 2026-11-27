#!/usr/bin/env node
// A stand-in for Claude/Codex/Pi/agy in the e2e tests. jdraw launches it exactly like
// a real harness (see tests/fixtures/jdraw.config.json) and it talks to jdraw the
// same way, through the agent tools. What it does is scripted by the prompt:
//   ASK   -> asks "Which colour?" with canvas_ask, then adds a note in that colour
//   SLOW  -> keeps working until the human writes, then answers "heard: <message>"
//   HANG  -> runs until stopped
//   FAIL  -> exits with an error
//   else  -> adds a note "fake note" next to what was tagged
// Its final stdout is its last message in the thread, like `claude -p`.
import { writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : undefined; };
const agent = arg('--agent') || process.env.JDRAW_AGENT;
const model = arg('--model') || '';
const resumed = argv.includes('--resume');
const titleModel = arg('--title-model');
const outFile = arg('-o');
// --agy-json: behave like `agy -p --output-format json`: pick its own conversation id
// (or take --conversation when resuming) and print one JSON object with the reply.
const agyJson = argv.includes('--agy-json');
const session = agyJson ? (arg('--conversation') || crypto.randomUUID()) : arg('--session');
const prompt = argv[argv.length - 1];

// Fast small-model session naming mode used by jdraw's auto-title pipeline.
if (titleModel) {
  const rawTask = (/^Task:\s*(.+)$/m.exec(prompt) || [])[1] || prompt;
  const delayMs = rawTask.includes('SLOW_TITLE') ? 450 : Number(process.env.JDRAW_TITLE_DELAY_MS || 0);
  if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  const words = rawTask
    .replace(/\bSLOW_TITLE\b/g, ' ')
    .replace(/(^|\s)@[\w-]+/g, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
  const sentence = words.length
    ? words[0][0].toUpperCase() + words[0].slice(1).toLowerCase() + (words.length > 1 ? ' ' + words.slice(1).map((w) => w.toLowerCase()).join(' ') : '')
    : 'Canvas session';
  if (outFile) writeFileSync(outFile, sentence);
  else if (agyJson) process.stdout.write(JSON.stringify({ conversation_id: crypto.randomUUID(), status: 'SUCCESS', response: sentence }) + '\n');
  else process.stdout.write(`${sentence}\n`);
  process.exit(0);
}

if (agyJson) {
  const lines = [];
  console.log = (...a) => lines.push(a.join(' '));
  process.on('exit', (code) => {
    if (code === 0) process.stdout.write(JSON.stringify({ conversation_id: session, status: 'SUCCESS', response: lines.join('\n') + '\n', num_turns: 1 }) + '\n');
  });
}
const task = process.env.JDRAW_TASK;
const base = process.env.JDRAW_URL;
const board = (/board "([\w-]+)"/.exec(prompt) || [])[1];

async function tool(name, args = {}) {
  const r = await fetch(`${base}/api/tools/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-canvas-agent': agent, 'x-jdraw-task': task },
    body: JSON.stringify({ board, ...args }),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error);
  return body;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const target = (/^- ([\w-]+) \(/m.exec(prompt) || [])[1];
const askMatch = /^.+ asks:\n([\s\S]*?)\n\n(?:Elements they tagged:|No elements were tagged)/m.exec(prompt);
const taskAsk = askMatch ? askMatch[1] : prompt;

async function addNote(text, color = 'yellow', dy = 0) {
  let x = 0, y = dy;
  if (target) { const t = (await tool('canvas_read', { ids: [target] })).elements[0]; if (t) { x = t.x + t.w + 40; y = t.y + dy; } }
  return (await tool('canvas_add', { elements: [{ type: 'note', text, color, x, y }] })).added[0].id;
}

if (resumed) {
  const said = (prompt.match(/^> (.*)$/m) || [])[1] || '';
  if (said.includes('CHECK_CONTEXT')) {
    console.log(JSON.stringify({ resumed: true, promptHasUpdates: prompt.includes('Updates from other agent transcripts'), prompt }));
  } else {
    console.log(`resumed ${session}: ${said}`);
  }
} else if (taskAsk.includes('CHECK_CONTEXT')) {
  const read = await tool('canvas_read');
  const query = (/CHECK_CONTEXT(?:\s+(.+))?/.exec(taskAsk) || [])[1]?.trim();
  const searched = await tool('canvas_transcripts', query ? { query, allBoards: query.includes('ALL_BOARDS') } : {});
  console.log(JSON.stringify({
    promptHasPrior: prompt.includes('Prior agent transcripts'),
    prompt,
    readTranscriptCount: read.transcriptCount,
    readSessions: (read.transcripts || []).map((t) => ({ id: t.id, session: t.session, title: t.title, messages: t.messages })),
    searchedCount: searched.count,
    searchedIds: (searched.transcripts || []).map((t) => t.id),
  }));
} else if (taskAsk.includes('LINKS')) {
  console.log(
    'PR #20 is open: https://github.com/jabreeflor/jdraw/pull/20. ' +
    'See [PR details](https://github.com/jabreeflor/jdraw/pull/20#discussion_r1), ' +
    'keep `https://example.com/code` as code, and ignore [bad](javascript:alert(1)).'
  );
} else if (taskAsk.includes('ECHO_MODEL')) {
  console.log(`model:${model || 'default'}`);
} else if (taskAsk.includes('COLLAB')) {
  const roles = {
    claude: { color: 'orange', dy: 0, msg: 'Owning architecture & system boundaries for the canvas.' },
    codex: { color: 'green', dy: 200, msg: 'Building the interactive implementation & data flow.' },
    agy: { color: 'purple', dy: 400, msg: 'Polishing UX, spatial layout & multi-agent feedback.' },
    pi: { color: 'blue', dy: 600, msg: 'Auditing edge cases & verifying canvas state.' },
  };
  const role = roles[agent] || { color: 'yellow', dy: 0, msg: `${agent} joining the collaboration.` };
  await tool('canvas_reply', { text: `[${agent}] ${role.msg}` });
  const heardPeers = [];
  for (let i = 0; i < 20; i++) {
    const r = await tool('canvas_read');
    if (Array.isArray(r.peerMessages)) {
      for (const pm of r.peerMessages) heardPeers.push(pm.from);
    }
    if (heardPeers.length > 0) break;
    await sleep(150);
  }
  const peersTxt = heardPeers.length ? ` (synced with ${[...new Set(heardPeers)].join(', ')})` : '';
  const id = await addNote(`${agent}: ${role.msg}`, role.color, role.dy);
  await tool('canvas_focus', { ids: [id] });
  console.log(`${agent} finished${peersTxt}${model ? ` [${model}]` : ''}`);
} else if (taskAsk.includes('FAIL')) {
  console.error('fake agent: something broke');
  process.exit(3);
} else if (taskAsk.includes('HANG')) {
  await tool('canvas_reply', { text: 'starting a long job' });
  await sleep(120000);
} else if (taskAsk.includes('ASK')) {
  const { answer } = await tool('canvas_ask', { question: 'Which colour?', timeout_sec: 60 });
  await addNote('asked note', answer || 'gray');
  console.log(`Made it ${answer}`);
} else if (taskAsk.includes('SLOW')) {
  await tool('canvas_reply', { text: 'working on it' });
  let heard = null;
  for (let i = 0; i < 100 && !heard; i++) {
    const r = await tool('canvas_read');
    if (r.humanMessages) heard = r.humanMessages[0];
    else await sleep(200);
  }
  await tool('canvas_reply', { text: `heard: ${heard}` });
  console.log('Done after hearing you');
} else {
  await sleep(1500); // long enough for the UI to show it working
  const id = await addNote('fake note');
  await tool('canvas_focus', { ids: [id] });
  console.log(`Added fake note ${id} in session ${session || 'new'}`);
}
