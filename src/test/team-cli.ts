import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { TurnInput } from "../server/team-ports.js";

/**
 * A CLI for tests of the turns: it takes the options of Claude Code or of
 * Codex, calls the hooks and the team tools it was given, and prints the lines
 * the real one prints. What it does is written in its prompt. Its last answer
 * is a report of what it was told on the way; long texts appear there as
 * `brief` gives them.
 */
export type Act =
  | [act: "text", text: string]
  /** A shell command; it only pretends to run it. */
  | [act: "sh", command: string, id?: string]
  | [act: "write", path: string]
  | [act: "call", tool: string, args: unknown]
  /** A call that the CLI gives up after some time. */
  | [act: "leave", tool: string, args: unknown, ms: number]
  /** Waits for a file in its folder. */
  | [act: "until", file: string]
  | [act: "sleep", ms: number]
  /** Leaves a program behind that keeps the output open. */
  | [act: "child", ms: number]
  /** A background command of Claude that is still running at the end. */
  | [act: "busy", command: string]
  /** From here on its shell stands in another folder. */
  | [act: "stand", folder: string]
  /** From here on without hooks. */
  | [act: "mute"]
  | [act: "raw", line: unknown]
  | [act: "exit", code: number, stderr: string];
export type Report = { told: string[]; card: string; prompt: string; args: string[]; env: Record<string, string> };

export const brief = (text: string) => (text.length > 2000 ? `${text.length}:${createHash("sha256").update(text).digest("hex")}` : text);
export const script = (...acts: Act[]) => `SCRIPT:${JSON.stringify(acts)}`;

export const turnInput = (cwd: string, more: Partial<TurnInput> = {}): TurnInput => ({
  teamId: "team",
  turnId: randomUUID(),
  hostId: "local",
  provider: "claude",
  memberId: "member",
  cwd,
  access: "full",
  extraFolders: [],
  closed: [],
  ...(more.provider === "codex" ? {} : { session: { id: randomUUID(), resume: false } }),
  card: "너는 팀의 개발자다.",
  prompt: script(["text", "안녕하세요"]),
  tools: [
    { name: "say", description: "Tell the team something.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "done", description: "Hand in your task.", inputSchema: { type: "object" } },
    { name: "board", description: "Show the team.", inputSchema: { type: "object" }, reads: true },
  ],
  guard: [{ id: "push", pattern: "git +push", why: "puts work where others see it" }],
  allowed: [],
  ...more,
});

/** Commands, and what the rules of the guard are shown of them. */
export const variables: [command: string, seen: string][] = [
  ['d=$(mktemp -d); cp a "$d/x"; rm -rf "$d"', 'd=$(mktemp -d); cp a "/tmp/made/x"; rm -rf "/tmp/made"'],
  ['T="$(mktemp -d -t todo.XXXX)" && ls\nrm -rf "${T}"', 'T="$(mktemp -d -t todo.XXXX)" && ls\nrm -rf "/tmp/made"'],
  ["d=`mktemp -d` # new\nrm -r $d", "d=`mktemp -d` # new\nrm -r /tmp/made"],
  ['d=/tmp/tmp.qDPmo; sed -n 1p $d/a; rm -r "$d"', 'd=/tmp/tmp.qDPmo; sed -n 1p /tmp/tmp.qDPmo/a; rm -r "/tmp/tmp.qDPmo"'],
  ["d=/home/me; rm -rf $d/old $dir", "d=/home/me; rm -rf /home/me/old $dir"],
  ["what=push\ngit $what", "what=push\ngit push"],
  ['$d = Join-Path $env:TEMP "check-1"; Remove-Item -Recurse $d', '$env:TEMP\\made = Join-Path $env:TEMP "check-1"; Remove-Item -Recurse $env:TEMP\\made'],
  ['$Dir = "$env:TEMP\\a"\r\nRemove-Item "$dir\\b"', '$env:TEMP\\made = "$env:TEMP\\a"\r\nRemove-Item "$env:TEMP\\made\\b"'],
  ["$old = 'C:\\data'; rd $old", "C:\\data = 'C:\\data'; rd C:\\data"],
  // In code: a folder it made for itself.
  ['node -e "const d = fs.mkdtempSync(join(tmpdir(), \'a-\')); rmSync(d, { recursive: true })"', 'node -e "const d = fs.mkdtempSync(join(tmpdir(), \'a-\')); rmSync(\'/tmp/made\', { recursive: true })"'],
  ["root = await mkdtemp(join(tmpdir(), 'a-'));\nafter(() => rm(root, { recursive: true }));", "root = await mkdtemp(join(tmpdir(), 'a-'));\nafter(() => rm('/tmp/made', { recursive: true }));"],
  ["d = tempfile.mkdtemp()\nshutil.rmtree(d)\nshutil.rmtree(old)", "d = tempfile.mkdtemp()\nshutil.rmtree('/tmp/made')\nshutil.rmtree(old)"],
  // Not to be known here, or not the same all the way.
  ...[
    "const d = mkdtempSync('a'); d = '/home/me'; rmSync(d, { recursive: true });",
    "let d = '/home/me'; const e = mkdtempSync('a'); rmSync(d, { recursive: true }); d = mkdtempSync('b');",
    "const d = mkdtempSync('a'); rmSync(join(d, '..'), { recursive: true }); rmSync(other.d, { recursive: true });",
    "const d = join(mkdtempSync('a'), '..', '..'); rmSync(d, { recursive: true });",
    'rm -rf "$d"',
    'd=$(mktemp -d); d=/etc; rm -rf "$d"',
    'd=$(mktemp -d); D=/etc; rm -rf "$d"',
    'd=$(mktemp -d); d+=/../..; rm -rf "$d"',
    'd=$(mktemp -d); for d in /home/*; do rm -rf "$d"; done',
    'd=$(mktemp -d); read -r d < list; rm -rf "$d"',
    'd=$(cat list); rm -rf "$d"',
    "d=$HOME; rm -rf $d",
    'd=/tmp/a rm -rf "$d"',
    '$d = Join-Path $env:TEMP $name; Remove-Item -Recurse $d',
    '$d = Join-Path $env:TEMP "..\\x"; Remove-Item -Recurse $d',
    '$d = Get-Content list; Remove-Item -Recurse $d',
  ].map((command): [string, string] => [command, command]),
];

export async function writeCli(folder: string): Promise<string> {
  const path = join(folder, "cli.mjs");
  await writeFile(path, program);
  return path;
}

const program = String.raw`import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const claude = args.includes("--print");
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const set = (key) => args.find((a) => a.startsWith(key + "="))?.slice(key.length + 1);
const quoted = (key, text) => { const m = new RegExp(key + '=("(?:[^"\\\\]|\\\\.)*")').exec(text || ""); return m ? JSON.parse(m[1]) : undefined; };
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const input = readFileSync(0, "utf8");
const [prompt, plan] = input.split("SCRIPT:");
const cwd = process.cwd(), told = [];
const session = claude ? option("--session-id") || option("--resume") : /^[0-9a-f-]{36}$/.test(args.at(-2)) ? args.at(-2) : "11111111-2222-4333-8444-555555555555";
const settings = claude ? JSON.parse(readFileSync(option("--settings"), "utf8")) : {};
const server = claude ? Object.values(JSON.parse(readFileSync(option("--mcp-config"), "utf8")).mcpServers)[0] : { url: quoted("url", set("mcp_servers.team")) };
const bearer = claude ? {} : { authorization: "Bearer " + process.env[quoted("bearer_token_env_var", set("mcp_servers.team"))] };
const card = option("--append-system-prompt") ?? (option("--append-system-prompt-file") ? readFileSync(option("--append-system-prompt-file"), "utf8") : set("developer_instructions") ? JSON.parse(set("developer_instructions")) : "");
const transcript = join(cwd, "rollout-" + session + ".jsonl");
let mute = false, crashed = false, busy, n = 0, stands = cwd;

const post = async (url, headers, body, ms) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ms ? AbortSignal.timeout(ms) : undefined });
  const text = await res.text();
  if (!res.ok) throw new Error(res.status + " " + text);
  return text ? JSON.parse(text) : undefined;
};
async function hook(name, more = {}) {
  if (mute) return {};
  const body = { session_id: session, cwd: stands, hook_event_name: name, ...(claude ? {} : { transcript_path: transcript }), ...more };
  if (claude) return post(settings.hooks[name][0].hooks[0].url, {}, body);
  const [matcher, command] = [quoted("matcher", set("hooks." + name)), quoted("command", set("hooks." + name))];
  if (matcher && !new RegExp(matcher).test(more.tool_name)) return {};
  const [file, ...rest] = command.startsWith("& ") ? ["powershell.exe", "-NoProfile", "-Command", command] : command.match(/'([^']*)'/g).map((s) => s.slice(1, -1));
  return JSON.parse(await new Promise((ok, no) => {
    const hook = execFile(file, rest, { windowsHide: true, encoding: "utf8" }, (error, printed, complaint) => (error ? no(new Error(complaint)) : ok(printed)));
    hook.stdin.end(JSON.stringify(body));
  }));
}
const say = (text) => out(claude ? { type: "assistant", message: { id: "m" + ++n, content: [{ type: "text", text }], usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } } : { type: "item.completed", item: { id: "i" + ++n, type: "agent_message", text } });
const starts = (id, name, input, item) => out(claude ? { type: "assistant", message: { id: "m" + id, content: [{ type: "tool_use", id, name, input }], usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } } : { type: "item.started", item: { id, ...item, status: "in_progress" } });
const ends = (id, text, ok, item) => out(claude ? { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: !ok }] } } : { type: "item.completed", item: { id, ...item, status: ok ? "completed" : "failed" } });

async function tool(id, name, input, item) {
  starts(id, name, input, item);
  const refused = (await hook("PreToolUse", { tool_name: name, tool_input: input, tool_use_id: id })).hookSpecificOutput;
  if (refused?.permissionDecision === "deny") {
    told.push(refused.permissionDecisionReason);
    // Codex reports nothing about a command that a hook stopped.
    return claude ? ends(id, refused.permissionDecisionReason, false, item) : undefined;
  }
  const more = (await hook("PostToolUse", { tool_name: name, tool_input: input, tool_use_id: id })).hookSpecificOutput;
  if (more) told.push(more.additionalContext);
  ends(id, "ok", true, item);
}
async function call(name, args, ms) {
  const id = "t" + ++n, item = { type: "mcp_tool_call", server: "team", tool: name, arguments: args };
  starts(id, "mcp__team__" + name, args, item);
  try {
    const { result, error } = await post(server.url, bearer, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, ms);
    if (error) throw new Error(error.message);
    told.push(result.content[0].text);
    ends(id, result.content[0].text, !result.isError, item);
  } catch (error) {
    ends(id, error.message, false, item);
  }
}
const acts = {
  text: say,
  sh: (command, id = "t" + ++n) => tool(id, "Bash", { command }, { type: "command_execution", command, aggregated_output: "ok", exit_code: 0 }),
  write: (path) => claude
    ? tool("t" + ++n, "Write", { file_path: path, content: "one\n" })
    : tool("t" + ++n, "apply_patch", { command: "*** Begin Patch\n*** Add File: " + path + "\n+one\n*** End Patch" }, { type: "file_change", changes: [{ path, kind: "add" }] }),
  call,
  leave: call,
  until: async (file) => { while (!existsSync(join(cwd, file))) await sleep(20); },
  sleep,
  child(ms) {
    const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, " + ms + ")"], { detached: true, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
    writeFileSync(join(cwd, "child.pid"), String(left.pid));
    left.unref();
  },
  busy(command) { busy = { id: "b1", type: "shell", status: "running", command }; },
  stand(folder) { stands = folder; },
  mute() { mute = true; },
  raw: (line) => (typeof line === "string" ? process.stdout.write(line + "\n") : out(line)),
  exit(code, complaint) { process.stderr.write(complaint); process.exitCode = code; crashed = true; },
};

const listed = (await post(server.url, bearer, { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25" } })).result;
const { tools } = (await post(server.url, bearer, { jsonrpc: "2.0", id: 1, method: "tools/list" })).result;
out(claude ? { type: "system", subtype: "init", cwd, session_id: session, tools: tools.map((t) => "mcp__" + listed.serverInfo.name + "__" + t.name) } : { type: "thread.started", thread_id: session });
const todo = JSON.parse(plan);
if (todo[0]?.[0] === "mute") acts.mute();
if (!claude) {
  out({ type: "turn.started" });
  appendFileSync(transcript, JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50 }, last_token_usage: { total_tokens: 1000 }, model_context_window: 200000 } } }) + "\n");
}
await hook("UserPromptSubmit", { prompt });
if (await work()) await answer();

async function work() {
  for (const [act, ...rest] of todo) {
    await acts[act](...rest);
    if (crashed) return false;
  }
  for (let again = 0; ; again++) {
    const { decision, reason } = await hook("Stop", { stop_hook_active: again > 0, ...(busy ? { background_tasks: [busy] } : {}) });
    if (decision !== "block") return true;
    told.push(reason);
    say("또 있음 " + (again + 1));
  }
}
async function answer() {
  const strange = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:HARBOR_|CLAUDE|ELECTRON|DISABLE_|NO_PROXY)/.test(key)));
  // The record keeps long texts only in part.
  const brief = (text) => (text.length > 2000 ? text.length + ":" + createHash("sha256").update(text).digest("hex") : text);
  const said = JSON.stringify({ told, card: brief(card), prompt: brief(prompt), args: args.map(brief), env: strange });
  if (claude) out({ type: "result", subtype: "success", is_error: false, result: said, usage: { output_tokens: 7 }, modelUsage: { haiku: { contextWindow: 200000 } } });
  else {
    say(said);
    appendFileSync(transcript, JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1500, cached_input_tokens: 1200, output_tokens: 80 }, last_token_usage: { total_tokens: 20000 }, model_context_window: 200000 }, rate_limits: { limit_id: "codex", primary: { used_percent: 25, window_minutes: 10080, resets_at: 1900000000 } } } }) + "\n");
    out({ type: "turn.completed", usage: { input_tokens: 1500, cached_input_tokens: 1200, output_tokens: 80 } });
  }
  if (busy) await sleep(600000);
}
`;
