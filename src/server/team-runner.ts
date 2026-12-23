/**
 * The programs that carry one turn of a team member apart from Harbor. Harbor
 * writes them into the turn's folder as text, so a turn goes on with the
 * program it was started with, whatever happens to Harbor meanwhile.
 *
 * The runner starts the CLI, answers its hooks and its team tools on a port of
 * this computer, and appends everything that happens to `stream.jsonl`. Harbor
 * follows that file and puts answers and messages into the folder. The same
 * program exists for Node (this computer) and for Python (servers); what one
 * does the other does too.
 *
 * `job.json`: { provider, command, args, cwd, env, files, tools, guard,
 * allowed, closed, open, must, lastsMs }. In `args`, `env` and `files` the
 * runner fills in its port and its token.
 */

export const PORT_MARK = "@@HARBOR_PORT@@";
export const TOKEN_MARK = "@@HARBOR_TOKEN@@";

/** What the CLIs are told. All that carry a turn use the same words. */
export const words = {
  held: [
    "Harbor held this command back because it ",
    ". The user was asked. Do not look for another way to do the same. Go on with everything that does not depend on it, and end your turn when nothing is left; you will be told the answer.",
  ],
  closedReads: "Harbor is closed right now and cannot show this. Go on with what you have.",
  closed: "Saved. Harbor is closed right now and carries it out when it opens. Go on with your work.",
  slowReads: "Harbor did not answer in time. Go on with what you have, or try again later.",
  slow: "Saved. Harbor needs longer for it and tells you the outcome. Go on with your work.",
  full: "Harbor could not save this. The disk may be full.",
  long: "This is too long for one call. Put it into a file and tell the others where it is.",
  late: ["[팀 알림] The answer to your earlier call `", "`:\n"],
  background: [
    "These commands still run in the background of this turn:\n",
    "\nThey end together with your turn. If you still need what they bring, wait for it now. If something has to go on for longer, stop it and start it again so that it does not depend on you: detached, with its output in a file that you look at in a later turn. If you need none of them any more, just end your turn.",
  ],
  broken: "Harbor's guard could not check this. Try it once more.",
};

/** Variables of the program that started Harbor. A CLI that sees them takes
 * itself for a part of that session. */
const STRANGE =
  "^(?:HARBOR_.*|AI_AGENT|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(?:ENTRYPOINT|SESSION_.*|SSE_PORT|CHILD_.*|MESSAGING_.*|EXECPATH|STARTER_.*)|CODEX_THREAD_ID|ELECTRON_RUN_AS_NODE)$";

const head = (text: string) => text.replace("@@WORDS@@", () => JSON.stringify(JSON.stringify(words))).replace("@@STRANGE@@", () => JSON.stringify(STRANGE));

export const NODE_RUNNER = head(String.raw`'use strict';
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const WORDS = JSON.parse(@@WORDS@@);
const windows = process.platform === 'win32';
const at = (...names) => path.join(__dirname, ...names);
const read = (...names) => { try { return fs.readFileSync(at(...names), 'utf8'); } catch { return ''; } };
const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Two runners in one folder would be two CLIs in one conversation. Harbor
// takes the lock as well when it gives a turn up.
try { fs.closeSync(fs.openSync(at('lock'), 'wx', 0o600)); } catch { process.exit(0); }
// Who works here, for a Harbor that hears nothing any more.
const state = { runner: { pid: process.pid, born: Date.now() - process.uptime() * 1000 } };
const keep = () => { try { fs.writeFileSync(at('state.json'), JSON.stringify(state), { mode: 0o600 }); } catch {} };
keep();
const job = JSON.parse(read('job.json'));
const begun = Date.now();
const token = crypto.randomBytes(24).toString('hex');

// ---- The record. One write per line; a line that was cut off by a full disk
// is closed by the next one.
const stream = fs.openSync(at('stream.jsonl'), 'a', 0o600);
let torn = false;
function note(t, record) {
  const bytes = Buffer.from((torn ? '\n' : '') + JSON.stringify({ t, at: Date.now(), ...record }) + '\n');
  try {
    for (let done = 0; done < bytes.length; ) done += fs.writeSync(stream, bytes, done);
    torn = false;
  } catch { torn = true; }
  return !torn;
}
function cut(text, size) {
  if (text.length <= size) return text;
  const first = Math.floor(size * 0.7), last = text.length - Math.floor(size * 0.3);
  const lines = text.slice(first, last).split('\n').length - 1;
  return text.slice(0, first) + '…[' + (last - first) + ' characters, ' + lines + ' lines left out]…' + text.slice(last);
}
// A long line of the CLI stays readable: the texts inside become shorter.
const LONG = 64 * 1024;
function shorten(line) {
  if (Buffer.byteLength(line) <= LONG) return line;
  try {
    const value = JSON.parse(line);
    for (const [size, count] of [[8192, 4000], [2048, 1000], [512, 300], [128, 100]]) {
      const short = JSON.stringify(value, (key, v) => typeof v === 'string' ? cut(v, size) : Array.isArray(v) ? v.slice(0, count) : v);
      if (Buffer.byteLength(short) <= LONG) return short;
    }
    return JSON.stringify({ type: value.type, subtype: value.subtype });
  } catch {
    // Not JSON, or too deep.
    return cut(line, 4000);
  }
}

// ---- Time that this program was really running: a computer that sleeps does
// not make Harbor look closed, nor does it use up the time of the turn.
let awake = 0, looked = performance.now(), harbor = { text: '', at: 0 };
const away = () => awake - harbor.at > 15000;

let child, ending, over = false;
let hooked = false, turning = job.provider === 'claude', closing = false;
// Whether its last word was the answer, and when its last line came.
let answered = false, spoke = 0;
// The model speaks although no hook was called: its commands would run
// without the guard.
function unguarded(event) {
  if (event.type === 'turn.started') turning = true;
  if (job.provider === 'claude') return event.type === 'assistant' && (event.message || {}).model !== '<synthetic>';
  return turning && /^item\./.test(event.type) && (event.item || {}).type !== 'error';
}
function said(line) {
  const event = parse(line) || {};
  if (!hooked && !ending && unguarded(event)) halt('hooks');
  note('out', { s: shorten(line) });
  spoke = awake;
  if (/^(?:result|turn\.(?:completed|failed))$/.test(event.type)) answered = true;
  else if (/^(?:assistant|user|turn\.started|item\..*)$/.test(event.type) || event.subtype === 'init') answered = false;
  // Only background commands keep it open, and it was told that they end.
  if (answered && closing) halt('answered');
}
let complaints = 0;
const lastComplaints = [];
function complained(line) {
  const s = cut(line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''), 500);
  if (complaints++ < 150) note('err', { s });
  else if (lastComplaints.push(s) > 50) lastComplaints.shift();
}
// The CLI writes into files and not into pipes: what it leaves running may
// keep them open.
function follow(name, each) {
  const file = fs.openSync(at(name), 'r');
  const chunk = Buffer.allocUnsafe(256 * 1024);
  let offset = 0, parts = [], size = 0;
  const flush = () => {
    const line = Buffer.concat(parts).toString('utf8').replace(/\r$/, '');
    parts = []; size = 0;
    if (line) each(line);
  };
  return (last) => {
    for (let got; (got = fs.readSync(file, chunk, 0, chunk.length, offset)); offset += got) {
      let from = 0;
      for (let end; (end = chunk.indexOf(10, from)) >= 0 && end < got; from = end + 1) {
        parts.push(Buffer.from(chunk.subarray(from, end)));
        flush();
      }
      size += got - from;
      if (from < got && size < 64 * 1024 * 1024) parts.push(Buffer.from(chunk.subarray(from, got)));
    }
    if (last && parts.length) flush();
  };
}
let outputs = () => {}, errors = () => {};

// ---- Ending the CLI with everything it started.
function kill() {
  const pid = child && child.pid;
  if (!pid) return;
  if (windows) {
    cp.execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    setTimeout(() => child.kill(), 5000);
    return;
  }
  cp.execFile('ps', ['-A', '-o', 'pid=,ppid='], (error, out) => {
    // Its shells have process groups of their own.
    const rows = String(out || '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const all = [pid];
    for (const one of all) for (const [p, parent] of rows) if (parent === one && !all.includes(p)) all.push(p);
    const send = (signal) => { for (const p of [-pid, ...all]) try { process.kill(p, signal); } catch {} };
    send('SIGTERM');
    setTimeout(() => send('SIGKILL'), 3000);
  });
}
function halt(why) {
  if (ending || over) return;
  ending = why;
  kill();
  // It has to end now, also when the system does not say so.
  setTimeout(() => finish(null), 15000);
}
function finish(code, text) {
  if (over) return;
  over = true;
  try { outputs(true); errors(true); } catch {}
  for (const s of lastComplaints) note('err', { s });
  const now = counted();
  if (now) note('usage', { before: before && before.totals, after: now.totals, last: now.last, window: now.window, limits: now.fresh ? now.limits : undefined });
  const end = { code, why: ending, text };
  const last = (tries) => {
    beat();
    if (note('exit', end) || tries > 600) process.exit(0);
    setTimeout(last, 1000, tries + 1);
  };
  last(0);
}

// ---- Codex counts tokens over the whole conversation, and only its own
// record of it says where the count stands and what the plan has left.
let transcript = '', before;
function counted() {
  if (!transcript) return undefined;
  let file;
  try {
    file = fs.openSync(transcript, 'r');
    const { size } = fs.fstatSync(file), room = Math.min(size, 4 * 1024 * 1024);
    const bytes = Buffer.alloc(room);
    fs.readSync(file, bytes, 0, room, size - room);
    for (const line of bytes.toString('utf8').split('\n').reverse()) {
      const row = line.includes('"token_count"') ? parse(line) : undefined;
      const info = row && row.payload && row.payload.type === 'token_count' && row.payload.info;
      if (info) return { totals: info.total_token_usage, last: info.last_token_usage, window: info.model_context_window, limits: row.payload.rate_limits, fresh: Date.parse(row.timestamp) >= begun };
    }
  } catch {} finally { if (file !== undefined) fs.closeSync(file); }
  return undefined;
}

// ---- Messages for the member. They count as given from the moment they are
// taken, unless the answer that carries them does not arrive.
const ROOM = 9000;
const given = new Set(), leaving = new Set(), called = new Set();
const late = new Map();
let notices = [];
function parcel(res) {
  if (res.destroyed) return undefined;
  let names = [];
  try { names = fs.readdirSync(at('inbox')).filter((n) => n.endsWith('.json') && !leaving.has(n)).sort(); } catch {}
  const answers = notices.splice(0), taken = [];
  let size = answers.join('').length;
  for (const name of names) {
    const message = parse(read('inbox', name));
    if (!message) continue;
    if (given.has(message.id)) { leaving.add(name); continue; }
    if (size && size + message.text.length > ROOM) break;
    size += message.text.length;
    leaving.add(name);
    given.add(message.id);
    taken.push({ name, id: message.id, text: message.text });
  }
  if (!answers.length && !taken.length) return undefined;
  let settled = false;
  const settle = (arrived) => () => {
    if (settled) return;
    settled = true;
    if (!arrived) {
      notices = [...answers, ...notices];
      for (const m of taken) { leaving.delete(m.name); given.delete(m.id); }
    } else if (taken.length) note('given', { ids: taken.map((m) => m.id) });
  };
  res.once('finish', settle(true));
  res.once('close', settle(false));
  return [...answers, ...taken.map((m) => m.text)].join('\n\n');
}
function answer(res, body) {
  const text = JSON.stringify(body);
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

// ---- The guard.
const trimmed = (command) => command.replace(/\s+$/, '');
const rules = job.guard.map((r) => ({ id: r.id, why: r.why, test: new RegExp(r.pattern, 'i') }));
const allowed = new Set(job.allowed.map(trimmed));
function permitted(command) {
  if (allowed.has(command)) return true;
  try {
    for (const name of fs.readdirSync(at('allow'))) {
      const one = parse(read('allow', name));
      if (one) allowed.add(trimmed(one.command));
    }
  } catch {}
  return allowed.has(command);
}
// The rules see what a variable holds where the same text says it, as in
// d=$(mktemp -d); …; rm -rf "$d". A name that is given two things, or one that
// cannot be read here, stays as it is.
const GIVEN = /(?:^|[ \t\r\n;&|({])([A-Za-z_][A-Za-z0-9_]*)(\+?)=("[^"\n]*"|'[^'\n]*'|\$\([^()\n]*\)|\x60[^\x60\n]*\x60|[^ \t\r\n;&|()]*)(?=([ \t]*(?:[;&|\r\n#)}]|(?![\s\S])))?)/g;
const GIVEN_POWERSHELL = /(?:^|[ \t\r\n;{(])\$([A-Za-z_][A-Za-z0-9_]*)[ \t]*(\+?)=[ \t]*([^\r\n;]*)/g;
const TAKEN = /(?:^|[ \t\r\n;&|({])(?:for|read(?:[ \t]+-[A-Za-z]+)*|foreach[ \t]*\()[ \t]*\$?([A-Za-z_][A-Za-z0-9_]*)/gi;
const PLAIN = /^[^"'\x60$()<>|;&*?\[\]{}!#\r\n]{1,300}$/;
const MADE = /^(?:\$\(|\x60)[ \t]*mktemp(?![A-Za-z0-9_-])[^()\x60$]*[)\x60]$/;
const MADE_POWERSHELL = /^(?![\s\S]*\.\.)\(?(?:New-Item[^\r\n]*?)?\(?[ \t]*(?:Join-Path[ \t]+(?:-Path[ \t]+)?\(?(?:\$env:TE?MP|\[(?:System\.)?IO\.Path\]::GetTempPath\(\))\)?[ \t]+[^ \t$]|"\$env:TE?MP[\\/]{1,2}[A-Za-z0-9_])/i;
// The same in code: dir = mkdtempSync(…); …; rmSync(dir, …).
const NAMED = /(?:^|[^A-Za-z0-9_$.])([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*=(?![=>])[ \t]*((?:await[ \t]+)?(?:[A-Za-z_][A-Za-z0-9_]*\.){0,3}mkdtemp(?:Sync)?[ \t]*\()?/g;
const REMOVED = /((?:^|[^A-Za-z0-9_$])(?:rmtree|rmSync|rmdirSync|rm)[ \t]*\([ \t]*)([A-Za-z_$][A-Za-z0-9_$]*)(?=[ \t]*[,)])/g;
function filledCode(text) {
  if (!text.includes('mkdtemp')) return text;
  const made = new Map();
  for (const [, name, own] of text.matchAll(NAMED)) made.set(name, !!own && made.get(name) !== false);
  return text.replace(REMOVED, (all, before, name) => made.get(name) ? before + "'/tmp/made'" : all);
}
function filled(text) {
  const holds = new Map();
  const put = (name, value) => holds.set(name.toLowerCase(), holds.has(name.toLowerCase()) && holds.get(name.toLowerCase()) !== value ? '' : value);
  const bare = (value) => value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  for (const [, name, more, value, over] of text.matchAll(GIVEN)) {
    const one = bare(value);
    put(name, more || over === undefined ? '' : MADE.test(one) ? '/tmp/made' : PLAIN.test(one) ? one : '');
  }
  for (const [, name, more, value] of text.matchAll(GIVEN_POWERSHELL)) {
    const one = bare(value);
    // Without quotes it is a command there.
    put(name, more ? '' : MADE_POWERSHELL.test(value) ? '$env:TEMP\\made' : one !== value.trim() && PLAIN.test(one) ? one : '');
  }
  for (const [, name] of text.matchAll(TAKEN)) put(name, '');
  return text.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_:]))/g, (all, a, b) => holds.get((a || b).toLowerCase()) || all);
}
const fold = (p) => windows ? p.toLowerCase() : p;
// The place a path really means; the file itself need not exist yet.
function real(p) {
  const rest = [];
  for (let here = path.resolve(p); ; ) {
    try { return path.join(fs.realpathSync.native(here), ...rest); } catch {}
    const up = path.dirname(here);
    if (up === here) return path.resolve(p);
    rest.unshift(path.basename(here));
    here = up;
  }
}
// The closed ones first: of two entries for one folder the closed one counts.
const folders = [...job.closed.map((c) => ({ path: real(c.path), why: c.why })), ...job.open.map((p) => ({ path: real(p) }))];
function closed(file, cwd) {
  const target = fold(real(path.resolve(cwd, windows ? file.replace(/^\/([a-z])\//i, '$1:/') : file)));
  let best;
  for (const f of folders) {
    const root = fold(f.path).replace(/[\\/]+$/, '');
    if ((target === root || target.startsWith(root + path.sep)) && (!best || f.path.length > best.path.length)) best = f;
  }
  return best && best.why;
}
const patched = (patch) => [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\r?$/gm)].map((m) => m[1]);
let holds = 0;
function refusal(tool, input, body) {
  const cwd = body.cwd || job.cwd;
  const text = Array.isArray(input.command) ? input.command.join(' ') : input.command;
  const patch = tool === 'apply_patch' && typeof text === 'string';
  // A shell can be given a patch as well.
  const files = patch || (typeof text === 'string' && text.includes('*** Begin Patch')) ? patched(text) : /^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(tool) ? [input.file_path || input.notebook_path] : [];
  for (const file of files) {
    const why = file && closed(String(file), cwd);
    if (why) return why;
  }
  if (patch) note('patch', { s: cut(text, 48 * 1024) });
  if (patch || typeof text !== 'string') return '';
  const command = trimmed(text);
  // Where the shell stands counts as well, once it has left its own folder.
  const seen = (fold(real(cwd)) === fold(real(job.cwd)) ? '' : 'cd "' + cwd + '" && ') + filledCode(filled(command));
  const rule = rules.find((r) => r.test.test(seen));
  if (!rule || permitted(command)) return '';
  note('held', { id: 'h' + ++holds, command: cut(command, 200000), rule: rule.id, why: rule.why, use: body.tool_use_id });
  return WORDS.held[0] + rule.why + WORDS.held[1];
}

// ---- Hooks.
let blocks = 0, reminded = false, warned = false;
function hook(body, res) {
  const name = body.hook_event_name;
  hooked = true;
  closing = false;
  // What it said before comes first in the record.
  outputs();
  answered = false;
  if (job.provider === 'codex' && body.transcript_path && !transcript) {
    transcript = body.transcript_path;
    before = counted();
  }
  if (name === 'PreToolUse') {
    blocks = 0;
    const why = refusal(String(body.tool_name), body.tool_input || {}, body);
    return answer(res, why ? { hookSpecificOutput: { hookEventName: name, permissionDecision: 'deny', permissionDecisionReason: why } } : {});
  }
  // Helpers of the CLI have no part in the team.
  if (body.agent_id) return answer(res, {});
  if (name === 'PostToolUse' || name === 'PostToolUseFailure') {
    const text = parcel(res);
    return answer(res, text ? { hookSpecificOutput: { hookEventName: name, additionalContext: text } } : {});
  }
  if (name !== 'Stop') return answer(res, {});
  const running = (body.background_tasks || []).filter((t) => t && t.status === 'running');
  // Three in a row without any work in between are enough: the rest waits for
  // the next turn.
  if (blocks < 3) {
    let reason = parcel(res);
    if (!reason && job.must && !reminded && !job.must.tools.some((t) => called.has(t))) {
      reminded = true;
      reason = job.must.text;
    }
    if (!reason && running.length && !warned) {
      warned = true;
      reason = WORDS.background[0] + running.map((t) => '- ' + cut(String(t.command || t.description || t.type), 300)).join('\n') + WORDS.background[1];
    }
    if (reason) {
      blocks++;
      return answer(res, { decision: 'block', reason });
    }
  }
  closing = running.length > 0;
  return answer(res, {});
}

// ---- Team tools (MCP over HTTP, without sessions).
const tools = new Map(job.tools.map((t) => [t.name, t]));
const listed = job.tools.map((t) => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  annotations: { readOnlyHint: !!t.reads, destructiveHint: false, openWorldHint: false },
  // Claude Code would make the model search for the tool first.
  _meta: { 'anthropic/alwaysLoad': true },
}));
let calls = 0;
async function call(name, args, res) {
  const tool = tools.get(name);
  if (!tool) return { text: 'There is no tool "' + name + '".', failed: true };
  blocks = 0;
  outputs();
  if (tool.reads && away()) return { text: WORDS.closedReads, failed: true };
  if (JSON.stringify(args).length > 200000) return { text: WORDS.long, failed: true };
  const id = 'c' + ++calls;
  if (!note('call', { id, tool: name, args })) return { text: WORDS.full, failed: true };
  for (const from = awake; ; await sleep(50)) {
    const reply = parse(read('reply', id + '.json'));
    if (reply && !res.destroyed) {
      if (!reply.failed) called.add(name);
      return reply;
    }
    // The CLI may have stopped waiting; Harbor carries the call out all the same.
    if (res.destroyed || away() || awake - from > 50000) break;
  }
  if (tool.reads) return { text: away() ? WORDS.closedReads : WORDS.slowReads, failed: true };
  called.add(name);
  late.set(id, name);
  return { text: away() ? WORDS.closed : WORDS.slow };
}
async function rpc(request, res) {
  const { id, method, params = {} } = request;
  if (id === undefined || id === null || !method) return void res.writeHead(202).end();
  const reply = (body) => answer(res, { jsonrpc: '2.0', id, ...body });
  if (method === 'initialize') return reply({ result: { protocolVersion: String(params.protocolVersion || '2025-06-18'), capabilities: { tools: {} }, serverInfo: { name: 'team', version: '1' } } });
  if (method === 'ping') return reply({ result: {} });
  if (method === 'tools/list') return reply({ result: { tools: listed } });
  if (method !== 'tools/call') return reply({ error: { code: -32601, message: 'Method not found' } });
  const { text, failed } = await call(String(params.name), params.arguments || {}, res);
  const more = parcel(res);
  reply({ result: { content: [{ type: 'text', text: more ? text + '\n\n' + more : text }], isError: !!failed } });
}

const server = http.createServer((req, res) => {
  const known = req.headers.authorization === 'Bearer ' + token;
  const route = known ? req.url : req.url.startsWith('/' + token + '/') ? req.url.slice(token.length + 1) : '';
  // A page in a browser must not reach this.
  if ((route !== '/mcp' && route !== '/hook') || req.headers.origin) return void res.writeHead(404).end();
  if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', async () => {
    let body;
    try {
      body = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (route === '/hook') hook(body, res);
      else await rpc(body, res);
    } catch (error) {
      if (res.headersSent) return;
      if (route === '/hook' && (body || {}).hook_event_name === 'PreToolUse')
        return answer(res, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: WORDS.broken } });
      res.writeHead(body ? 500 : 400).end(String(error && error.message));
    }
  });
});
// The CLIs keep their connections; one that is closed just when they use it
// again would lose a call.
server.keepAliveTimeout = 24 * 3600 * 1000;
server.headersTimeout = 0;
server.requestTimeout = 0;

let beats = 0;
function beat() { try { fs.writeFileSync(at('alive'), String(++beats)); } catch {} }
function look(count) {
  const now = performance.now();
  awake += Math.min(now - looked, 1000);
  looked = now;
  outputs();
  errors();
  if (count % 4 === 0 && fs.existsSync(at('stop'))) halt('stop');
  if (count % 8) return;
  if (job.lastsMs && awake >= job.lastsMs) halt('deadline');
  // It has answered and does not leave.
  if (answered && awake - spoke > 60000) halt('answered');
  const text = read('harbor');
  if (text && text !== harbor.text) harbor = { text, at: awake };
  for (const [id, name] of late) {
    const reply = parse(read('reply', id + '.json'));
    if (!reply) continue;
    late.delete(id);
    notices.push(WORDS.late[0] + name + WORDS.late[1] + reply.text);
  }
  if (count % 24 === 0) beat();
}

function begin() {
  const { port } = server.address();
  const fill = (text) => text.split('@@HARBOR_PORT@@').join(port).split('@@HARBOR_TOKEN@@').join(token);
  const env = { ...process.env };
  const strange = new RegExp(@@STRANGE@@, 'i');
  for (const key of Object.keys(env)) if (strange.test(key)) delete env[key];
  for (const [key, value] of Object.entries(job.env)) env[key] = fill(value);
  // A proxy must not be asked for this computer itself.
  const direct = [env.no_proxy || env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  for (const key of Object.keys(env)) if (/^no_proxy$/i.test(key)) delete env[key];
  env.NO_PROXY = direct;
  if (!windows) env.no_proxy = direct;
  for (const [name, text] of Object.entries(job.files)) fs.writeFileSync(at(name), fill(text), { mode: 0o600 });
  const out = fs.openSync(at('cli.out'), 'a', 0o600), err = fs.openSync(at('cli.err'), 'a', 0o600);
  outputs = follow('cli.out', said);
  errors = follow('cli.err', complained);
  if (ending) return finish(null);
  // On Windows the CLI ends with this program, however it ends.
  child = cp.spawn(job.command, job.args.map(fill), { cwd: job.cwd, env, windowsHide: true, detached: !windows, stdio: [fs.openSync(at('prompt.txt'), 'r'), out, err] });
  child.on('error', (error) => { ending = 'start'; finish(null, error.message); });
  child.on('exit', (code) => finish(code));
  state.cli = { pid: child.pid, born: Date.now() };
  keep();
}

note('start', { pid: process.pid, cwd: job.cwd });
beat();
let count = 0;
setInterval(() => { if (!over) try { look(++count); } catch {} }, 125);
process.on('uncaughtException', (error) => {
  if (child) return;
  ending = 'start';
  finish(null, String(error && error.message));
});
server.listen(0, '127.0.0.1', begin);
`);

export const PYTHON_RUNNER = head(String.raw`import hmac, json, os, re, select, signal, socket, socketserver, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler
try:
    import ctypes
    LIBC = ctypes.CDLL(None) if sys.platform.startswith('linux') else None
except (ImportError, OSError):  # Some builds of Python come without it.
    LIBC = None

WORDS = json.loads(@@WORDS@@)
HERE = os.path.dirname(os.path.abspath(__file__))
WINDOWS = os.name == 'nt'  # Only the tests run there.
LOCK = threading.RLock()


def at(*names):
    return os.path.join(HERE, *names)


def read(*names):
    try:
        with open(at(*names), encoding='utf-8') as f:
            return f.read()
    except (OSError, ValueError):
        return ''


def parse(text):
    try:
        return json.loads(text)
    except (ValueError, RecursionError):
        return None


def field(value, key):
    return value.get(key) if isinstance(value, dict) else None


# When a program began, so that a number used again is not taken for it.
def born(pid):
    try:
        with open('/proc/sys/kernel/random/boot_id') as boot, open('/proc/%d/stat' % pid) as f:
            return boot.read().strip() + f.read().rsplit(')', 1)[1].split()[19]
    except (OSError, IndexError):
        pass
    try:
        return subprocess.check_output(['ps', '-o', 'lstart=', '-p', str(pid)], stderr=subprocess.DEVNULL).decode().strip()
    except (OSError, subprocess.SubprocessError):
        return ''


# Who works here, for a Harbor that hears nothing any more.
state = {'runner': {'pid': os.getpid(), 'born': born(os.getpid())}}


def keep():
    try:
        with open(at('state.json'), 'w') as f:
            json.dump(state, f)
    except OSError:
        pass


mask = os.umask(0o077)
# Two runners in one folder would be two CLIs in one conversation. Harbor takes
# the lock as well when it gives a turn up.
try:
    os.close(os.open(at('lock'), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
except OSError:
    sys.exit(0)
keep()
if not WINDOWS:
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
job = json.loads(read('job.json'))
job['cwd'] = os.path.expanduser(job['cwd'])
begun = time.time()
token = os.urandom(24).hex()


class State:
    torn = False
    # Time that this program was really running: neither a sleep of the computer
    # nor its clock uses up the time of the turn.
    awake = 0.0
    looked = time.monotonic()
    harbor = ''
    harbor_at = 0.0
    ending = None
    hooked = False
    turning = job['provider'] == 'claude'
    closing = False
    # Whether its last word was the answer, and when its last line came.
    answered = False
    spoke = 0.0
    complaints = 0
    transcript = ''
    before = None
    holds = 0
    blocks = 0
    reminded = False
    warned = False
    calls = 0
    beats = 0
    proc = None


s = State()
stream = open(at('stream.jsonl'), 'ab', 0)


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


# ---- The record. One write per line; a line that was cut off by a full disk
# is closed by the next one.
def note(t, **record):
    line = dict([('t', t), ('at', int(time.time() * 1000))] + [(k, v) for k, v in record.items() if v is not None])
    with LOCK:
        data = (('\n' if s.torn else '') + dump(line) + '\n').encode('utf-8', 'replace')
        try:
            while data:
                data = data[stream.write(data):]
            s.torn = False
        except OSError:
            s.torn = True
        return not s.torn


def cut(text, size):
    if len(text) <= size:
        return text
    first, last = int(size * 0.7), len(text) - int(size * 0.3)
    return '%s…[%d characters, %d lines left out]…%s' % (text[:first], last - first, text.count('\n', first, last), text[last:])


# A long line of the CLI stays readable: the texts inside become shorter.
LONG = 64 * 1024


def shorter(value, size, count):
    if isinstance(value, str):
        return cut(value, size)
    if isinstance(value, list):
        return [shorter(v, size, count) for v in value[:count]]
    if isinstance(value, dict):
        return dict((k, shorter(v, size, count)) for k, v in value.items())
    return value


def shorten(line):
    if len(line.encode('utf-8', 'replace')) <= LONG:
        return line
    try:
        value = json.loads(line)
        for size, count in ((8192, 4000), (2048, 1000), (512, 300), (128, 100)):
            short = dump(shorter(value, size, count))
            if len(short.encode('utf-8', 'replace')) <= LONG:
                return short
        return dump({'type': field(value, 'type'), 'subtype': field(value, 'subtype')})
    except (ValueError, RecursionError):
        # Not JSON, or too deep.
        return cut(line, 4000)


def away():
    return s.awake - s.harbor_at > 15


# The model speaks although no hook was called: its commands would run without
# the guard.
def unguarded(event):
    kind = str(field(event, 'type'))
    if kind == 'turn.started':
        s.turning = True
    if job['provider'] == 'claude':
        return kind == 'assistant' and field(field(event, 'message'), 'model') != '<synthetic>'
    return s.turning and kind.startswith('item.') and field(field(event, 'item'), 'type') != 'error'


def said(line):
    event = parse(line)
    kind = str(field(event, 'type'))
    if not s.hooked and not s.ending and unguarded(event):
        halt('hooks')
    note('out', s=shorten(line))
    s.spoke = s.awake
    if re.match(r'(?:result|turn\.(?:completed|failed))\Z', kind):
        s.answered = True
    elif re.match(r'(?:assistant|user|turn\.started|item\..*)\Z', kind) or field(event, 'subtype') == 'init':
        s.answered = False
    # Only background commands keep it open, and it was told that they end.
    if s.answered and s.closing:
        halt('answered')


last_complaints = []


def complained(line):
    text = cut(re.sub(r'\x1b\[[0-9;?]*[ -/]*[@-~]', '', line), 500)
    s.complaints += 1
    if s.complaints <= 150:
        note('err', s=text)
    else:
        last_complaints.append(text)
        del last_complaints[:-50]


# The CLI writes into files and not into pipes: what it leaves running may keep
# them open.
class Follow:
    def __init__(self, name, each):
        self.file, self.each, self.parts, self.size = open(at(name), 'rb', 0), each, [], 0

    def flush(self):
        line = b''.join(self.parts).decode('utf-8', 'replace')
        self.parts, self.size = [], 0
        if line.endswith('\r'):
            line = line[:-1]
        if line:
            self.each(line)

    def look(self, last=False):
        with LOCK:
            while True:
                chunk = self.file.read(256 * 1024)
                if not chunk:
                    break
                *lines, rest = chunk.split(b'\n')
                for line in lines:
                    self.parts.append(line)
                    self.flush()
                self.size += len(rest)
                if rest and self.size < 64 * 1024 * 1024:
                    self.parts.append(rest)
            if last and self.parts:
                self.flush()


followed = []


# ---- Ending the CLI with everything it started.
def family(pid):
    try:
        text = subprocess.check_output(['ps', '-A', '-o', 'pid=,ppid='], stderr=subprocess.DEVNULL).decode()
    except (OSError, subprocess.SubprocessError):
        return [pid]
    rows = [[int(n) for n in line.split()] for line in text.split('\n') if line.strip()]
    found = [pid]
    for one in found:
        found.extend(p for p, parent in rows if parent == one and p not in found)
    return found


def end_all(pid):
    if WINDOWS:
        subprocess.call(['taskkill', '/PID', str(pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return
    # Its shells have process groups of their own.
    members = family(pid)
    for sign in (signal.SIGTERM, signal.SIGKILL):
        for target, send in [(pid, os.killpg)] + [(p, os.kill) for p in members]:
            try:
                send(target, sign)
            except OSError:
                pass
        if sign == signal.SIGTERM:
            time.sleep(3)


def halt(why):
    if not s.ending:
        s.ending = why
        threading.Thread(target=end_all, args=(s.proc.pid,), daemon=True).start()


def finish(code, text=None):
    for one in followed:
        try:
            one.look(True)
        except OSError:
            pass
    for line in last_complaints:
        note('err', s=line)
    now = counted()
    if now:
        note('usage', before=field(s.before, 'totals'), after=now['totals'], last=now['last'], window=now['window'], limits=now['limits'] if now['fresh'] else None)
    for _ in range(600):
        beat()
        if note('exit', code=code, why=s.ending, text=text):
            break
        time.sleep(1)
    os._exit(0)


# ---- Codex counts tokens over the whole conversation, and only its own record
# of it says where the count stands and what the plan has left.
def counted():
    if not s.transcript:
        return None
    try:
        with open(s.transcript, 'rb') as f:
            f.seek(max(0, os.path.getsize(s.transcript) - 4 * 1024 * 1024))
            rows = f.read().split(b'\n')
    except OSError:
        return None
    for line in reversed(rows):
        row = parse(line.decode('utf-8', 'replace')) if b'"token_count"' in line else None
        payload = field(row, 'payload')
        info = field(payload, 'info') if field(payload, 'type') == 'token_count' else None
        if info:
            stamp = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(begun))
            return {'totals': info.get('total_token_usage'), 'last': info.get('last_token_usage'), 'window': info.get('model_context_window'), 'limits': payload.get('rate_limits'), 'fresh': str(row.get('timestamp')) >= stamp}
    return None


# ---- Messages for the member. They count as given from the moment they are
# taken, unless the answer that carries them does not arrive.
ROOM = 9000
given, leaving, called = set(), set(), set()
late, notices = {}, []


class Parcel:
    def __init__(self, gone):
        self.answers, self.taken, self.text = [], [], ''
        if gone():
            return
        with LOCK:
            self.answers = notices[:]
            del notices[:]
            size = len(''.join(self.answers))
            try:
                names = sorted(n for n in os.listdir(at('inbox')) if n.endswith('.json') and n not in leaving)
            except OSError:
                names = []
            for name in names:
                message = parse(read('inbox', name))
                if not message:
                    continue
                if message['id'] in given:
                    leaving.add(name)
                    continue
                if size and size + len(message['text']) > ROOM:
                    break
                size += len(message['text'])
                leaving.add(name)
                given.add(message['id'])
                self.taken.append((name, message['id'], message['text']))
            self.text = '\n\n'.join(self.answers + [text for _, _, text in self.taken])

    def settle(self, arrived):
        with LOCK:
            if not arrived:
                notices[:0] = self.answers
                leaving.difference_update(name for name, _, _ in self.taken)
                given.difference_update(i for _, i, _ in self.taken)
            elif self.taken:
                note('given', ids=[i for _, i, _ in self.taken])


# ---- The guard.
def trimmed(command):
    return re.sub(r'\s+$', '', command)


rules = [(r['id'], r['why'], re.compile(r['pattern'], re.I | re.A)) for r in job['guard']]
allowed = set(trimmed(c) for c in job['allowed'])


def permitted(command):
    if command not in allowed:
        try:
            for name in os.listdir(at('allow')):
                one = parse(read('allow', name))
                if one:
                    allowed.add(trimmed(one['command']))
        except OSError:
            pass
    return command in allowed


# The rules see what a variable holds where the same text says it, as in
# d=$(mktemp -d); …; rm -rf "$d". A name that is given two things, or one that
# cannot be read here, stays as it is.
GIVEN = re.compile(r'''(?:^|[ \t\r\n;&|({])([A-Za-z_][A-Za-z0-9_]*)(\+?)=("[^"\n]*"|'[^'\n]*'|\$\([^()\n]*\)|\x60[^\x60\n]*\x60|[^ \t\r\n;&|()]*)(?=([ \t]*(?:[;&|\r\n#)}]|(?![\s\S])))?)''')
GIVEN_POWERSHELL = re.compile(r'''(?:^|[ \t\r\n;{(])\$([A-Za-z_][A-Za-z0-9_]*)[ \t]*(\+?)=[ \t]*([^\r\n;]*)''')
TAKEN = re.compile(r'''(?:^|[ \t\r\n;&|({])(?:for|read(?:[ \t]+-[A-Za-z]+)*|foreach[ \t]*\()[ \t]*\$?([A-Za-z_][A-Za-z0-9_]*)''', re.I | re.A)
PLAIN = re.compile(r'''[^"'\x60$()<>|;&*?\[\]{}!#\r\n]{1,300}\Z''')
MADE = re.compile(r'''(?:\$\(|\x60)[ \t]*mktemp(?![A-Za-z0-9_-])[^()\x60$]*[)\x60]\Z''')
MADE_POWERSHELL = re.compile(r'''(?![\s\S]*\.\.)\(?(?:New-Item[^\r\n]*?)?\(?[ \t]*(?:Join-Path[ \t]+(?:-Path[ \t]+)?\(?(?:\$env:TE?MP|\[(?:System\.)?IO\.Path\]::GetTempPath\(\))\)?[ \t]+[^ \t$]|"\$env:TE?MP[\\/]{1,2}[A-Za-z0-9_])''', re.I | re.A)


# The same in code: dir = mkdtempSync(…); …; rmSync(dir, …).
NAMED = re.compile(r'''(?:^|[^A-Za-z0-9_$.])([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*=(?![=>])[ \t]*((?:await[ \t]+)?(?:[A-Za-z_][A-Za-z0-9_]*\.){0,3}mkdtemp(?:Sync)?[ \t]*\()?''')
REMOVED = re.compile(r'''((?:^|[^A-Za-z0-9_$])(?:rmtree|rmSync|rmdirSync|rm)[ \t]*\([ \t]*)([A-Za-z_$][A-Za-z0-9_$]*)(?=[ \t]*[,)])''')


def filled_code(text):
    if 'mkdtemp' not in text:
        return text
    made = {}
    for m in NAMED.finditer(text):
        made[m.group(1)] = bool(m.group(2)) and made.get(m.group(1), True)
    return REMOVED.sub(lambda m: m.group(1) + "'/tmp/made'" if made.get(m.group(2)) else m.group(0), text)


def filled(text):
    holds = {}

    def put(name, value):
        name = name.lower()
        holds[name] = value if holds.get(name, value) == value else ''

    def bare(value):
        return re.sub(r'''^(["'])([\s\S]*)\1\Z''', r'\2', value.strip())
    for m in GIVEN.finditer(text):
        name, more, value, over = m.groups()
        one = bare(value)
        put(name, '' if more or over is None else '/tmp/made' if MADE.match(one) else one if PLAIN.match(one) else '')
    for m in GIVEN_POWERSHELL.finditer(text):
        name, more, value = m.groups()
        one = bare(value)
        # Without quotes it is a command there.
        put(name, '' if more else '$env:TEMP\\made' if MADE_POWERSHELL.match(value) else one if one != value.strip() and PLAIN.match(one) else '')
    for m in TAKEN.finditer(text):
        put(m.group(1), '')
    return re.sub(r'\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_:]))', lambda m: holds.get((m.group(1) or m.group(2)).lower()) or m.group(0), text)


def fold(p):
    return p.lower() if WINDOWS else p


def real(*names):
    return os.path.realpath(os.path.join(*[os.path.expanduser(n) for n in names]))


# The closed ones first: of two entries for one folder the closed one counts.
folders = [(real(c['path']), c['why']) for c in job['closed']] + [(real(p), None) for p in job['open']]


def closed(file, cwd):
    target = fold(real(cwd, file))
    best = None
    for folder, why in folders:
        root = fold(folder).rstrip('/\\')
        if (target == root or target.startswith(root + os.sep)) and (best is None or len(folder) > len(best[0])):
            best = (folder, why)
    return best[1] if best else None


def refusal(tool, given_input, body):
    cwd = body.get('cwd') or job['cwd']
    text = given_input.get('command')
    if isinstance(text, list):
        text = ' '.join(str(part) for part in text)
    patch = tool == 'apply_patch' and isinstance(text, str)
    # A shell can be given a patch as well.
    if patch or isinstance(text, str) and '*** Begin Patch' in text:
        files = [m.rstrip('\r') for m in re.findall(r'^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$', text, re.M)]
    elif re.match(r'(?:Write|Edit|MultiEdit|NotebookEdit)$', tool):
        files = [given_input.get('file_path') or given_input.get('notebook_path')]
    else:
        files = []
    for file in files:
        why = closed(str(file), cwd) if file else None
        if why:
            return why
    if patch:
        note('patch', s=cut(text, 48 * 1024))
    if patch or not isinstance(text, str):
        return ''
    command = trimmed(text)
    # Where the shell stands counts as well, once it has left its own folder.
    seen = ('' if fold(real(cwd)) == fold(real(job['cwd'])) else 'cd "%s" && ' % cwd) + filled_code(filled(command))
    for rule, why, pattern in rules:
        if pattern.search(seen):
            if permitted(command):
                return ''
            s.holds += 1
            note('held', id='h%d' % s.holds, command=cut(command, 200000), rule=rule, why=why, use=body.get('tool_use_id'))
            return WORDS['held'][0] + why + WORDS['held'][1]
    return ''


# ---- Hooks. Each answers with a body and the messages it carries.
def hook(body, gone):
    name = body.get('hook_event_name')
    s.hooked = True
    s.closing = False
    # What it said before comes first in the record.
    for one in followed:
        one.look()
    s.answered = False
    if job['provider'] == 'codex' and body.get('transcript_path') and not s.transcript:
        s.transcript = body['transcript_path']
        s.before = counted()
    if name == 'PreToolUse':
        s.blocks = 0
        why = refusal(str(body.get('tool_name')), body.get('tool_input') or {}, body)
        return ({'hookSpecificOutput': {'hookEventName': name, 'permissionDecision': 'deny', 'permissionDecisionReason': why}} if why else {}), None
    # Helpers of the CLI have no part in the team.
    if body.get('agent_id'):
        return {}, None
    if name in ('PostToolUse', 'PostToolUseFailure'):
        parcel = Parcel(gone)
        return ({'hookSpecificOutput': {'hookEventName': name, 'additionalContext': parcel.text}} if parcel.text else {}), parcel
    if name != 'Stop':
        return {}, None
    running = [t for t in body.get('background_tasks') or [] if field(t, 'status') == 'running']
    # Three in a row without any work in between are enough: the rest waits for
    # the next turn.
    if s.blocks < 3:
        parcel = Parcel(gone)
        reason = parcel.text
        must = job.get('must')
        if not reason and must and not s.reminded and not called.intersection(must['tools']):
            s.reminded = True
            reason = must['text']
        if not reason and running and not s.warned:
            s.warned = True
            lines = ['- ' + cut(str(t.get('command') or t.get('description') or t.get('type')), 300) for t in running]
            reason = WORDS['background'][0] + '\n'.join(lines) + WORDS['background'][1]
        if reason:
            s.blocks += 1
            return {'decision': 'block', 'reason': reason}, parcel
    s.closing = bool(running)
    return {}, None


# ---- Team tools (MCP over HTTP, without sessions).
tools = dict((t['name'], t) for t in job['tools'])
listed = [{
    'name': t['name'],
    'description': t['description'],
    'inputSchema': t['inputSchema'],
    'annotations': {'readOnlyHint': bool(t.get('reads')), 'destructiveHint': False, 'openWorldHint': False},
    # Claude Code would make the model search for the tool first.
    '_meta': {'anthropic/alwaysLoad': True},
} for t in job['tools']]


def call(name, args, gone):
    tool = tools.get(name)
    if not tool:
        return 'There is no tool "%s".' % name, True
    reads = tool.get('reads')
    s.blocks = 0
    for one in followed:
        one.look()
    if reads and away():
        return WORDS['closedReads'], True
    if len(dump(args)) > 200000:
        return WORDS['long'], True
    with LOCK:
        s.calls += 1
        number = 'c%d' % s.calls
        if not note('call', id=number, tool=name, args=args):
            return WORDS['full'], True
    start = s.awake
    while True:
        reply = parse(read('reply', number + '.json'))
        left = gone()
        if reply and not left:
            if not reply.get('failed'):
                called.add(name)
            return reply['text'], bool(reply.get('failed'))
        # The CLI may have stopped waiting; Harbor carries the call out all the same.
        if left or away() or s.awake - start > 50:
            break
        time.sleep(0.05)
    if reads:
        return WORDS['closedReads' if away() else 'slowReads'], True
    called.add(name)
    late[number] = name
    return WORDS['closed' if away() else 'slow'], False


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    disable_nagle_algorithm = True

    def log_message(self, *args):
        pass

    def gone(self):
        # Nothing more is expected while a call waits, so readable means closed.
        try:
            return bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def send(self, status, body=None, parcel=None, allow=None):
        data = b'' if body is None else dump(body).encode('utf-8', 'replace')
        lines = ['HTTP/1.1 %d %s' % (status, 'OK' if status == 200 else 'Harbor'), 'Content-Length: %d' % len(data)]
        if data:
            lines.append('Content-Type: application/json')
        if allow:
            lines.append('Allow: ' + allow)
        sent = False
        try:
            self.wfile.write('\r\n'.join(lines + ['', '']).encode('ascii') + data)
            self.wfile.flush()
            sent = True
        except OSError:
            self.close_connection = True
        if parcel:
            parcel.settle(sent)

    def route(self):
        known = hmac.compare_digest((self.headers.get('Authorization') or '').encode('utf-8', 'replace'), b'Bearer ' + token.encode())
        if known:
            route = self.path
        else:
            route = self.path[len(token) + 1:] if self.path.startswith('/' + token + '/') else ''
        # A page in a browser must not reach this.
        return route if route in ('/mcp', '/hook') and not self.headers.get('Origin') else None

    def refuse(self):
        self.close_connection = True
        if self.route():
            self.send(405, allow='POST')
        else:
            self.send(404)

    do_GET = do_DELETE = do_PUT = do_OPTIONS = do_HEAD = refuse

    def do_POST(self):
        route = self.route()
        if not route:
            return self.refuse()
        body = None
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)).decode('utf-8', 'replace'))
            if route == '/hook':
                with LOCK:
                    reply, parcel = hook(body, self.gone)
                self.send(200, reply, parcel)
            else:
                self.rpc(body)
        except Exception:
            if route == '/hook' and field(body, 'hook_event_name') == 'PreToolUse':
                self.send(200, {'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny', 'permissionDecisionReason': WORDS['broken']}})
            else:
                self.send(500 if body else 400)

    def rpc(self, request):
        number, method = field(request, 'id'), field(request, 'method')
        params = field(request, 'params') or {}
        if number is None or not method:
            return self.send(202)

        def reply(parcel=None, **body):
            self.send(200, dict(jsonrpc='2.0', id=number, **body), parcel)
        if method == 'initialize':
            return reply(result={'protocolVersion': str(params.get('protocolVersion') or '2025-06-18'), 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'team', 'version': '1'}})
        if method == 'ping':
            return reply(result={})
        if method == 'tools/list':
            return reply(result={'tools': listed})
        if method != 'tools/call':
            return reply(error={'code': -32601, 'message': 'Method not found'})
        text, failed = call(str(params.get('name')), params.get('arguments') or {}, self.gone)
        parcel = Parcel(self.gone)
        text = text + '\n\n' + parcel.text if parcel.text else text
        reply(parcel, result={'content': [{'type': 'text', 'text': text}], 'isError': failed})


class Server(socketserver.ThreadingMixIn, socketserver.TCPServer):
    daemon_threads = True
    request_queue_size = 64

    def handle_error(self, request, client_address):
        pass


def beat():
    s.beats += 1
    try:
        with open(at('alive'), 'w') as f:
            f.write(str(s.beats))
    except OSError:
        pass


def look(count):
    now = time.monotonic()
    s.awake += min(now - s.looked, 1)
    s.looked = now
    for one in followed:
        one.look()
    if count % 4 == 0 and os.path.exists(at('stop')):
        halt('stop')
    if count % 8:
        return
    if job.get('lastsMs') and s.awake * 1000 >= job['lastsMs']:
        halt('deadline')
    # It has answered and does not leave.
    if s.answered and s.awake - s.spoke > 60:
        halt('answered')
    text = read('harbor')
    if text and text != s.harbor:
        s.harbor, s.harbor_at = text, s.awake
    for number, name in list(late.items()):
        reply = parse(read('reply', number + '.json'))
        if reply:
            del late[number]
            with LOCK:
                notices.append(WORDS['late'][0] + name + WORDS['late'][1] + reply['text'])
    if count % 24 == 0:
        beat()


def before_cli():
    os.umask(mask)
    if LIBC:
        # The CLI must not go on without its guard when this program is killed.
        LIBC.prctl(1, signal.SIGKILL)


def main():
    note('start', pid=os.getpid(), cwd=job['cwd'])
    beat()
    server = Server(('127.0.0.1', 0), Handler)
    port = str(server.server_address[1])

    def fill(text):
        return text.replace('@@HARBOR_PORT@@', port).replace('@@HARBOR_TOKEN@@', token)
    strange = re.compile(@@STRANGE@@)
    env = dict((k, v) for k, v in os.environ.items() if not strange.match(k))
    env.update((k, fill(v)) for k, v in job['env'].items())
    # A proxy must not be asked for this computer itself.
    direct = ','.join(v for v in (env.get('no_proxy') or env.get('NO_PROXY'), '127.0.0.1', 'localhost') if v)
    env['no_proxy'] = env['NO_PROXY'] = direct
    for name, text in job['files'].items():
        with open(at(name), 'w', encoding='utf-8', newline='') as f:
            f.write(fill(text))
    out, err = open(at('cli.out'), 'ab', 0), open(at('cli.err'), 'ab', 0)
    followed.extend([Follow('cli.out', said), Follow('cli.err', complained)])
    if os.path.exists(at('stop')):
        s.ending = 'stop'
        finish(None)
    # The threads come after the start of the CLI: a copy of a program with
    # threads may hang.
    with open(at('prompt.txt'), 'rb') as prompt:
        s.proc = subprocess.Popen([job['command']] + [fill(a) for a in job['args']], cwd=job['cwd'], env=env, stdin=prompt, stdout=out, stderr=err, start_new_session=True, preexec_fn=None if WINDOWS else before_cli)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    state['cli'] = {'pid': s.proc.pid, 'born': born(s.proc.pid)}
    keep()
    count = 0
    asked = None
    while True:
        code = s.proc.poll()
        if code is not None:
            finish(code if code >= 0 else None)
        count += 1
        try:
            look(count)
        except OSError:
            pass
        # It has to end now, also when the system does not say so.
        asked = asked or (s.awake if s.ending else None)
        if asked and s.awake - asked > 15:
            finish(None)
        time.sleep(0.125)


try:
    main()
except Exception as error:
    if s.proc:
        end_all(s.proc.pid)
    s.ending = 'start'
    finish(None, str(error))
`);

/** Codex runs its hooks as commands: each asks the runner. On Windows Codex
 * runs them in PowerShell, which reads this text from a file, because script
 * files may be forbidden. */
export const POWERSHELL_HOOK = String.raw`$ErrorActionPreference='Stop'
$body=New-Object IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($body)
$bytes=$body.ToArray()
try {
  $request=[Net.WebRequest]::Create('http://127.0.0.1:@@HARBOR_PORT@@/@@HARBOR_TOKEN@@/hook')
  $request.Method='POST'
  $request.Proxy=$null
  $request.Timeout=15000
  $request.ContentType='application/json'
  $request.ContentLength=$bytes.Length
  $to=$request.GetRequestStream()
  $to.Write($bytes,0,$bytes.Length)
  $to.Close()
  $out=[Console]::OpenStandardOutput()
  $request.GetResponse().GetResponseStream().CopyTo($out)
  $out.Flush()
} catch {
  if ([Text.Encoding]::UTF8.GetString($bytes) -match '"hook_event_name"\s*:\s*"PreToolUse"') {
    [Console]::Out.Write('{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"The guard of Harbor does not answer."}}')
  } else { [Console]::Out.Write('{}') }
}
`;
export const PYTHON_HOOK = String.raw`import json, sys, urllib.request
body = sys.stdin.buffer.read()
try:
    request = urllib.request.Request('http://127.0.0.1:@@HARBOR_PORT@@/@@HARBOR_TOKEN@@/hook', data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=15) as reply:
        sys.stdout.buffer.write(reply.read())
except Exception:
    first = b'"PreToolUse"' in body.replace(b' ', b'')[:20000] and json.loads(body.decode('utf-8', 'replace')).get('hook_event_name') == 'PreToolUse'
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny', 'permissionDecisionReason': 'The guard of Harbor does not answer.'}} if first else {}))
`;

/**
 * What Harbor does on a server. It travels with every request, so that it
 * always fits the Harbor that asks, and prints one answer after a mark, because
 * a login shell may have printed something before.
 */
export const PYTHON_HELPER = String.raw`import base64, json, os, re, shutil, signal, subprocess, sys, time, zlib
ROOT = os.path.join(os.path.expanduser('~'), '.harbor', 'team', 'turns')
SILENT = {'stdin': subprocess.DEVNULL, 'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL}


def at(turn, *names):
    if not re.match(r'[A-Za-z0-9-]{8,64}$', turn):
        raise ValueError('bad turn')
    return os.path.join(ROOT, turn, *names)


def text(path):
    try:
        with open(path, encoding='utf-8') as f:
            return f.read()
    except (OSError, ValueError):
        return ''


def put(path, value):
    with open(path + '.tmp', 'w', encoding='utf-8', newline='') as f:
        f.write(value)
    os.replace(path + '.tmp', path)


# Another one after every start of the computer. '': the system has none.
def boot():
    return text('/proc/sys/kernel/random/boot_id').strip()


def born(pid):
    try:
        with open('/proc/%d/stat' % pid, errors='replace') as f:
            fields = f.read().rsplit(')', 1)[1].split()
        if boot():
            return '' if fields[0] == 'Z' else boot() + fields[19]
    except (OSError, IndexError):
        pass
    try:
        return subprocess.check_output(['ps', '-o', 'lstart=', '-p', str(pid)], stderr=subprocess.DEVNULL).decode().strip()
    except (OSError, subprocess.SubprocessError):
        return ''


# The runner of a turn or its CLI, as the runner noted it.
def noted(turn, which):
    try:
        return json.loads(text(at(turn, 'state.json')))[which]
    except (ValueError, KeyError):
        return {'pid': 0, 'born': ''}


# What Harbor has to know about this computer before it can write a turn.
def look(ask):
    folder = os.environ.get('CODEX_HOME') or os.path.join(os.path.expanduser('~'), '.codex')
    config = {}
    for line in text(os.path.join(folder, 'config.toml')).split('\n'):
        if line.lstrip().startswith('['):
            break
        found = re.match(r'\s*(model|model_reasoning_effort|model_provider|profile)\s*=\s*["\'](.*?)["\']\s*(?:#.*)?$', line)
        if found:
            config[found.group(1)] = found.group(2)
    as_root = hasattr(os, 'getuid') and os.getuid() == 0
    return {'root': ROOT, 'python': sys.executable, 'config': config, 'program': shutil.which(os.path.expanduser(ask['program'])) or '', 'asRoot': as_root}


def make(ask):
    folder = at(ask['turn'])
    if not os.path.isdir(os.path.expanduser(ask['cwd'])):
        return {'problem': 'cwd'}
    os.umask(0o077)
    if os.path.isdir(ROOT):
        for old in os.listdir(ROOT):
            # Turns that nobody came back for.
            if time.time() - os.path.getmtime(os.path.join(ROOT, old)) > 30 * 86400:
                shutil.rmtree(os.path.join(ROOT, old), ignore_errors=True)
    for name in ('inbox', 'reply', 'allow'):
        os.makedirs(os.path.join(folder, name), exist_ok=True)
    for name, value in ask['files'].items():
        put(os.path.join(folder, name), value)
    return {}


# May be asked for twice: the second runner sees the lock of the first.
def launch(ask):
    folder = at(ask['turn'])
    if os.path.isdir(folder) and not os.path.exists(os.path.join(folder, 'lock')):
        put(os.path.join(folder, 'harbor'), str(time.time()))
        subprocess.Popen([sys.executable, os.path.join(folder, 'runner.py')], cwd=ROOT, start_new_session=True, **SILENT)
    return {}


def write(ask):
    for one in ask['writes']:
        try:
            put(at(one['turn'], *one['name'].split('/')), one['text'])
        except OSError:
            if os.path.isdir(at(one['turn'])):
                raise
    return {}


def remove(ask):
    shutil.rmtree(at(ask['turn']), ignore_errors=True)
    return {}


# To a program and to all that stayed in its group. False: nobody is there.
def tell(pid, sign):
    heard = False
    for send in (os.killpg, os.kill):
        try:
            send(pid, sign)
            heard = True
        except OSError:
            pass
    return heard


# For a turn that shows no sign of life. With the lock taken it cannot begin any
# more; if its runner is there after all, it goes on.
def end(ask):
    try:
        os.close(os.open(at(ask['turn'], 'lock'), os.O_CREAT | os.O_EXCL, 0o600))
    except OSError:
        pass
    runner, cli = noted(ask['turn'], 'runner'), noted(ask['turn'], 'cli')
    if runner['born'] and born(runner['pid']) == runner['born']:
        return {'runs': True}
    # The CLI may be gone and what it started not. Its number is given to nobody
    # else as long as one of them lives, until the computer starts again.
    now = born(cli['pid'])
    ours = now == cli['born'] if now else boot() and cli['born'].startswith(boot())
    if ours and tell(cli['pid'], signal.SIGTERM):
        time.sleep(2)
        tell(cli['pid'], signal.SIGKILL)
    return {'runs': False}


ROOM = 3 * 1024 * 1024


# Waits until one of the turns has something new, but not for ever.
def poll(ask):
    until = time.monotonic() + ask['wait']
    first = touched = None
    while True:
        now = time.monotonic()
        if touched is None or now - touched > 3:
            touched = now
            for one in ask['jobs']:
                try:
                    with open(at(one['turn'], 'harbor'), 'w') as f:
                        f.write(str(time.time()))
                except OSError:
                    pass
        found, room, urgent = [], ROOM, False
        for one in ask['jobs']:
            data = b''
            try:
                with open(at(one['turn'], 'stream.jsonl'), 'rb') as f:
                    f.seek(one['offset'])
                    data = f.read(room)
            except OSError:
                pass
            data = data[:data.rfind(b'\n') + 1]
            room -= len(data)
            urgent = urgent or re.search(rb'^\{"t":"(?:call|held|exit)"', data, re.M) is not None
            found.append(data)
        # News is gathered for a moment; a tool that waits for its answer is not.
        if first is None and any(found):
            first = now
        if urgent or room < ROOM / 2 or now >= until or (first is not None and now - first > 1.5):
            break
        time.sleep(0.15)
    jobs = [{'turn': one['turn'], 'size': len(data), 'there': os.path.isdir(at(one['turn'])), 'alive': text(at(one['turn'], 'alive'))} for one, data in zip(ask['jobs'], found)]
    return {'jobs': jobs}, b''.join(found)


def main(ask):
    done = globals()[ask['do']](ask)
    head, data = done if isinstance(done, tuple) else (done, b'')
    packed = base64.b64encode(zlib.compress(json.dumps(head).encode() + b'\n' + data)).decode()
    print('\nHARBOR-TEAM:' + packed + ':END')
`;
