import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { posix, win32 } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { Client } from "ssh2";
import type { TeamTokens } from "../shared/team.js";
import { acpLink, antigravityLimit, openAcpSession, permissionGrant } from "./side-antigravity.js";
import type { TurnEnd, TurnEvent, TurnHandle, TurnInput } from "./team-ports.js";
import { words } from "./team-runner.js";
import {
  changedLines,
  changeStep,
  clip,
  commandAction,
  commandStep,
  Doing,
  failure,
  heldStep,
  oneLine,
  shown,
  teamAction,
  type Action,
  type Step,
} from "./team-stream.js";

/**
 * A turn of Antigravity. Its CLI speaks ACP, and only with the program that
 * started it, so such a turn ends when Harbor closes and the conductor begins
 * a new one. AgY gets the team tools from a small server in here and asks
 * before it changes something: that is where the guard stands.
 */

type Json = Record<string, any>;
/** Runs `use` with AgY's output and input. `client` is the connection to the
 * server it runs on. */
export type AgyOpen = (
  signal: AbortSignal,
  use: (source: Readable, sink: Writable, dir: string, client?: Client) => Promise<void>,
) => Promise<void>;

const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);

/** A tool call waits this long for Harbor's answer. */
const PATIENCE_MS = 50_000;
/** Characters of messages in one parcel. */
const ROOM = 9000;
/** Time to end its commands before AgY itself is ended. */
const LAST_MS = 3000;

/** AgY writes `/C:/a` in some places for `C:\a`. */
const pathOf = (value: unknown) => str(value).replace(/^\/(?=[a-z]:[\\/])/i, "");
const filesOf = (call: Json) => [obj(call.rawInput).Path, ...list(call.content).map((c) => c.path), ...list(call.locations).map((l) => l.path)].map(pathOf).filter(Boolean);
/** The command of a tool call that runs one. */
const commandOf = (call: Json) => obj(call.rawInput).CommandLine as string | undefined;
const isTeam = (call: Json) => call.name === "call_mcp_tool" && obj(call.rawInput).ServerName === "team";

/** Reads what AgY reports about its work. */
export class AgyReader {
  /** The last thing it said. */
  answer = "";
  /** Tool calls that were refused, with the reason; "": it has its step. */
  readonly refused = new Map<string, string>();
  private readonly now = new Doing();
  private readonly open = new Map<string, Json>();
  private said = { thought: false, text: "" };
  private readonly total: TeamTokens = { input: 0, cached: 0, output: 0 };
  private running: Json = {};
  private context?: number;

  constructor(private readonly cwd: string) {}

  push(update: Json, at: number): TurnEvent[] {
    switch (update.sessionUpdate) {
      case "agent_thought_chunk":
      case "agent_message_chunk": {
        const thought = update.sessionUpdate === "agent_thought_chunk";
        const before = this.said.thought === thought ? [] : this.flush(at);
        this.said = { thought, text: this.said.text + str(obj(update.content).text) };
        return [...before, ...this.now.say(thought ? "생각하는 중" : "답을 쓰는 중", at)];
      }
      case "tool_call": {
        const before = this.flush(at);
        this.open.set(str(update.toolCallId), update);
        return [...before, ...this.now.say(this.action(update).doing, at)];
      }
      case "tool_call_update": {
        const id = str(update.toolCallId);
        const call = { ...this.open.get(id), ...update };
        if (update.status !== "completed" && update.status !== "failed") {
          this.open.set(id, call);
          return [];
        }
        const isNew = this.open.delete(id);
        const step = isNew && this.refused.get(id) !== "" ? this.step(call, at) : undefined;
        const next = [...this.open.values()].at(-1);
        return [...(step ? [{ kind: "step" as const, step }] : []), ...this.now.say(next ? this.action(next).doing : "생각하는 중", at)];
      }
      case "plan":
        return [
          ...this.flush(at),
          {
            kind: "step",
            step: {
              at,
              kind: "think",
              text: "할 일을 정리함",
              detail: list(update.entries).map((e) => `${e.status === "completed" ? "[x]" : "[ ]"} ${str(e.content)}`).join("\n"),
            },
          },
        ];
      case "usage_update":
        if (update.size) this.context = Math.round((1000 * Number(update.used)) / Number(update.size)) / 10;
        this.running = obj(obj(obj(update._meta).antigravity).turnUsage);
        return [];
      default:
        return [];
    }
  }

  /** A question is over, and with it every tool call: AgY does not report the
   * end of each. */
  finish(at: number, status: "completed" | "failed"): TurnEvent[] {
    const calls = [...this.open.values()].filter((call) => this.refused.get(str(call.toolCallId)) !== "");
    this.open.clear();
    const steps = calls.flatMap((call) => this.step({ ...call, status }, at) || []);
    return [...steps.map((step) => ({ kind: "step" as const, step })), ...this.flush(at)];
  }

  /** What it said or thought until now, as a step. */
  private flush(at: number): TurnEvent[] {
    const { thought } = this.said;
    const text = this.said.text.trim();
    this.said = { thought, text: "" };
    if (!text) return [];
    if (!thought) this.answer = text;
    return [{ kind: "step", step: { at, kind: thought ? "think" : "text", text: clip(text, thought ? 4000 : 8000) } }];
  }

  /** What one question took. */
  count(usage: unknown = this.running) {
    const n = (key: string) => Number(obj(usage)[key] || 0);
    this.total.input += n("inputTokens") + n("cachedReadTokens") + n("cachedWriteTokens");
    this.total.cached += n("cachedReadTokens");
    this.total.output += n("outputTokens");
    this.running = {};
  }

  /** What was used. Comes once, at the end. */
  used(): TurnEvent[] {
    this.count();
    if (!this.total.input && !this.total.output) return [];
    return [{ kind: "tokens", tokens: this.total, ...(this.context === undefined ? {} : { context: this.context }) }];
  }

  private action(call: Json): Action {
    const input = obj(call.rawInput);
    const title = oneLine(str(call.title) || str(call.name), 200);
    const [file = title] = filesOf(call).map((f) => shown(f, this.cwd));
    if (isTeam(call)) return teamAction(str(input.ToolName), input.Arguments);
    if (call.name === "call_mcp_tool") {
      const tool = `${input.ServerName} · ${input.ToolName}`;
      return { doing: `${tool} 쓰는 중`, kind: "tool", text: tool };
    }
    const command = commandOf(call);
    if (command) return commandAction(command, this.cwd);
    switch (call.kind) {
      case "read":
        // AgY looks up how a tool is called in a file of its own.
        return /[\\/]antigravity-cli[\\/]mcp[\\/]/.test(str(input.Path)) ? { doing: "생각하는 중", text: "" } : { doing: `${file} 읽는 중`, kind: "read", text: file };
      case "search":
        return { doing: `${oneLine(title, 80)} 찾는 중`, kind: "search", text: title };
      case "fetch":
        return { doing: "웹에서 찾는 중", kind: "web", text: title };
      case "edit":
      case "move":
        return { doing: `${file} 고치는 중`, kind: "edit", text: file };
      case "delete":
        return { doing: `${file} 지우는 중`, kind: "edit", text: file };
      case "think":
        return { doing: "생각하는 중", kind: "think", text: title };
      default:
        return { doing: `${oneLine(title, 80)} 하는 중`, kind: "tool", text: title };
    }
  }

  /** The step of a finished tool call. */
  private step(call: Json, at: number): Step | undefined {
    const action = this.action(call);
    if (!action.kind) return undefined;
    const ok = call.status === "completed";
    const said = list(call.content)
      .map((c) => str(obj(c.content).text))
      .filter(Boolean)
      .join("\n");
    const why = ok ? "" : this.refused.get(str(call.toolCallId)) || clip(said || str(call.rawOutput), 1000);
    const command = commandOf(call);
    if (command) {
      const code = obj(call.rawOutput).exit_code;
      const output = why || said.replace(/^Command exited with code -?\d+\.\s*(?:Command output:\r?\n)?/, "");
      return commandStep(command, this.cwd, at, output, typeof code === "number" ? code : ok ? undefined : null);
    }
    if (action.kind === "edit") {
      const change = list(call.content).find((c) => c.type === "diff");
      const lines = change && ok ? changedLines(str(change.oldText), str(change.newText)) : [];
      return changeStep(action.text, lines, at, { ok, gone: call.kind === "delete", note: why });
    }
    const detail = [action.detail, why].filter(Boolean).join("\n\n");
    return { at, kind: action.kind, text: action.text, ...(detail ? { detail } : {}), ...(action.kind === "think" ? {} : { ok }) };
  }
}

/** Lets a server reach a port of this computer, through the connection to it. */
function reach(client: Client, port: number) {
  return new Promise<number>((resolve, reject) => {
    client.on("tcp connection", (_details, accept) => {
      const channel = accept(),
        socket = connect(port, "127.0.0.1");
      channel.on("error", () => socket.destroy()).on("close", () => socket.destroy());
      socket.on("error", () => channel.destroy()).on("close", () => channel.destroy());
      channel.pipe(socket).pipe(channel);
    });
    client.forwardIn("127.0.0.1", 0, (error, remote) =>
      error ? reject(new Error("서버가 SSH TCP forwarding을 막아 Antigravity가 팀 도구를 쓸 수 없습니다.")) : resolve(remote),
    );
  });
}

/** When a used-up quota comes back: "… Resets in 126h27m27s." */
const resetOf = (text: string, now: number) => {
  const [, d, h, m, s] = /resets in (?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?/i.exec(text) || [];
  const seconds = Number(d || 0) * 86400 + Number(h || 0) * 3600 + Number(m || 0) * 60 + Number(s || 0);
  return seconds ? now + seconds * 1000 : undefined;
};

/** Rejects when AgY cannot be started. */
export async function antigravityTurn(input: TurnInput, on: (event: TurnEvent, position: number) => void, open: AgyOpen, remote: boolean): Promise<TurnHandle> {
  const reader = new AgyReader(input.cwd);
  const control = new AbortController();
  let position = 0,
    over = false,
    session = "",
    ending: "stop" | "deadline" | undefined,
    link: ReturnType<typeof acpLink> | undefined;
  const tell = (events: TurnEvent[]) => {
    if (over) return;
    for (const event of events) {
      try {
        on(event, ++position);
      } catch {
        // A fault in who listens must not stop the turn.
      }
    }
  };

  // ---- Messages for the member.
  let waiting: { id: string; text: string }[] = [],
    notices: string[] = [];
  /** What it has to be told, as far as it fits. */
  const parcel = () => {
    const told = notices.splice(0),
      taken: typeof waiting = [];
    for (let size = told.join("").length; waiting.length && (!size || size + waiting[0].text.length <= ROOM); size += taken.at(-1)!.text.length)
      taken.push(waiting.shift()!);
    if (!told.length && !taken.length) return undefined;
    let settled = false;
    return {
      text: [...told, ...taken.map((m) => m.text)].join("\n\n"),
      settle(arrived: boolean) {
        if (settled) return;
        settled = true;
        if (!arrived) {
          notices = [...told, ...notices];
          waiting = [...taken, ...waiting];
        } else if (taken.length) tell([{ kind: "given", ids: taken.map((m) => m.id) }]);
      },
    };
  };

  // ---- Team tools (MCP over HTTP, without sessions).
  const token = randomBytes(24).toString("hex");
  const called = new Set<string>(),
    late = new Map<string, string>(),
    asked = new Map<string, (answer?: { text: string; failed: boolean }) => void>();
  let calls = 0,
    // Prompts in a row without any work in between.
    blocks = 0;
  async function call(name: string, args: unknown, res: ServerResponse): Promise<{ text: string; failed?: boolean }> {
    const tool = input.tools.find((t) => t.name === name);
    if (!tool) return { text: `There is no tool "${name}".`, failed: true };
    if (JSON.stringify(args).length > 200_000) return { text: words.long, failed: true };
    blocks = 0;
    const id = `c${++calls}`;
    const answer = await new Promise<{ text: string; failed: boolean } | undefined>((settle) => {
      const timer = setTimeout(settle, PATIENCE_MS);
      const done = (value?: { text: string; failed: boolean }) => {
        clearTimeout(timer);
        settle(value);
      };
      asked.set(id, done);
      res.once("close", () => done());
      tell([{ kind: "call", id, tool: name, args }]);
    });
    asked.delete(id);
    if (!answer?.failed) called.add(name);
    if (answer) return answer;
    if (tool.reads) return { text: words.slowReads, failed: true };
    late.set(id, name);
    return { text: words.slow };
  }
  const server = createServer((req, res) => {
    // A page in a browser must not reach this.
    if (req.url !== "/mcp" || req.headers.authorization !== `Bearer ${token}` || req.headers.origin) return void res.writeHead(404).end();
    if (req.method !== "POST") return void res.writeHead(405, { allow: "POST" }).end();
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", async () => {
      let request: Json;
      try {
        request = obj(JSON.parse(Buffer.concat(parts).toString("utf8")));
      } catch {
        return void res.writeHead(400).end();
      }
      const { id, method, params } = request;
      if (id === undefined || !method) return void res.writeHead(202).end();
      const reply = (body: Json) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
      };
      if (method === "initialize")
        return reply({ result: { protocolVersion: str(obj(params).protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "team", version: "1" } } });
      if (method === "ping") return reply({ result: {} });
      if (method === "tools/list") return reply({ result: { tools: input.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      if (method !== "tools/call") return reply({ error: { code: -32601, message: "Method not found" } });
      const { text, failed } = await call(str(obj(params).name), obj(obj(params).arguments), res);
      if (res.destroyed) return;
      const more = parcel();
      res.once("finish", () => more?.settle(true)).once("close", () => more?.settle(false));
      reply({ result: { content: [{ type: "text", text: more ? `${text}\n\n${more.text}` : text }], isError: !!failed } });
    });
  });
  server.keepAliveTimeout = 24 * 3600 * 1000;
  await new Promise<void>((ok, no) => server.once("error", no).listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;

  // ---- The guard.
  const windows = !remote && process.platform === "win32";
  const paths = windows ? win32 : posix;
  const fold = (path: string) => (windows ? path.toLowerCase() : path);
  const allowed = new Set(input.allowed.map((c) => c.trimEnd()));
  const rules = input.guard.map((rule) => ({ ...rule, test: new RegExp(rule.pattern, "i") }));
  // The closed ones first: of two entries for one folder the closed one counts.
  const folders = [...input.closed, ...[input.cwd, ...input.extraFolders].map((path) => ({ path, why: "" }))].map(({ path, why }) => ({
    root: fold(paths.resolve(path)).replace(/[\\/]+$/, ""),
    why,
  }));
  /** The deepest of these folders that a file lies in. */
  const folderOf = (file: string) => {
    const target = fold(paths.resolve(input.cwd, file));
    return folders.filter(({ root }) => target === root || target.startsWith(root + paths.sep)).sort((a, b) => b.root.length - a.root.length)[0];
  };
  let holds = 0;
  /** Why a tool call may not go through. "": it may. */
  function refusal(tool: Json): string {
    if (isTeam(tool)) return "";
    const command = commandOf(tool)?.trimEnd();
    if (command) {
      if (input.access !== "full") return "You may not run commands in this team.";
      const rule = rules.find((r) => r.test.test(command));
      if (!rule || allowed.has(command)) return "";
      tell([
        { kind: "held", id: `h${++holds}`, command, rule: rule.id, why: rule.why },
        { kind: "step", step: heldStep(command, rule.id, Date.now()) },
      ]);
      return words.held[0] + rule.why + words.held[1];
    }
    if (/^(?:edit|delete|move)$/.test(tool.kind)) {
      if (input.access === "read") return "You may only read in this team.";
      for (const place of filesOf(tool).map(folderOf)) {
        if (place?.why) return place.why;
        if (!place && input.access === "edit") return "You may only write in your working folder.";
      }
      return "";
    }
    return input.access === "full" || /^(?:read|search|fetch|think)$/.test(tool.kind) ? "" : "You may not use this tool in this team.";
  }
  function permit(params: Json): string | undefined {
    const tool = obj(params.toolCall);
    const why = refusal(tool);
    if (!why) {
      blocks = 0;
      return permissionGrant(params.options);
    }
    reader.refused.set(str(tool.toolCallId), why.startsWith(words.held[0]) ? "" : why);
    // AgY stops here and is told only that somebody refused. The reason comes
    // with the next question, which follows at once.
    notices.push(`[팀 알림] About ${commandOf(tool) ? `the command \`${clip(commandOf(tool)!, 2000)}\`` : str(tool.title) || "your last tool call"}: ${why}`);
    return list(params.options).find((o) => /^reject/.test(str(o.kind)))?.optionId;
  }

  // ---- The turn.
  const halt = (why: "stop" | "deadline") => {
    if (ending || over) return;
    ending = why;
    // AgY ends the commands it runs itself.
    if (session) link?.notify("session/cancel", { sessionId: session });
    setTimeout(() => control.abort(), session ? LAST_MS : 0).unref();
  };
  // Only time in which the computer was awake counts.
  const lasts = (input.deadlineAt ?? Infinity) - Date.now();
  let awake = 0,
    looked = performance.now();
  const clock = setInterval(() => {
    const now = performance.now();
    awake += Math.min(now - looked, 2000);
    looked = now;
    if (awake >= lasts) halt("deadline");
  }, 1000);
  let reminded = false;
  const next = () => {
    if (blocks++ >= 3) return undefined;
    const more = parcel();
    if (more || !input.must || reminded || input.must.tools.some((t) => called.has(t))) return more;
    reminded = true;
    return { text: input.must.text, settle() {} };
  };
  let begun!: () => void;
  const started = new Promise<void>((ok) => (begun = ok));
  const work = open(control.signal, async (source, sink, dir, client) => {
    begun();
    link = acpLink(source, sink, control.signal, {
      update: (params) => tell(reader.push(obj(obj(params).update), Date.now())),
      permit,
    });
    try {
      const url = `http://127.0.0.1:${client ? await reach(client, port) : port}/mcp`;
      const headers = [{ name: "Authorization", value: `Bearer ${token}` }];
      const opened = await openAcpSession(link.call, dir, input.model, input.effort, [{ type: "http", name: "team", url, headers }]);
      session = opened.sessionId;
      // Not to go on with it, but so that it is known as the team's own.
      tell([{ kind: "session", id: session }]);
      for (let text: string | undefined = `${input.card}\n\n---\n\n${input.prompt}`, sent: ReturnType<typeof next>; text; text = sent?.text) {
        const answer = link.call("session/prompt", { sessionId: session, prompt: [{ type: "text", text }] });
        sent?.settle(true);
        const { stopReason, usage } = obj(await answer);
        tell(reader.finish(Date.now(), ending ? "failed" : "completed"));
        reader.count(usage);
        if (ending) return control.abort();
        const limit = antigravityLimit(reader.answer);
        if (limit) throw new Error(limit);
        if (stopReason !== "end_turn") throw new Error(`응답이 중단됐습니다 (${stopReason})`);
        sent = next();
      }
    } finally {
      link.close();
    }
  });
  const ended = work
    .then(
      () => undefined,
      (error: Error & { code?: string }) => error,
    )
    .then((error): TurnEnd => {
      const now = Date.now();
      tell(reader.finish(now, "failed"));
      const text = reader.answer;
      let end: TurnEnd = { how: "done", text };
      if (ending) end = { how: "stopped", text, ...(ending === "deadline" ? { error: "정해 둔 시간이 지나 멈췄습니다." } : {}) };
      else if (session && error?.code === "ACP_CLOSED") end = { how: "lost", text };
      else if (error) {
        const resetsAt = resetOf(error.message, now);
        end = failure("antigravity", error.message, text, resetsAt);
        if (end.how === "limit") {
          const windows = resetsAt ? [{ kind: "other" as const, left: 0, resetsAt }] : [];
          tell([{ kind: "limits", reading: { provider: "antigravity", hostId: input.hostId, state: "reached", windows, at: now } }]);
        }
      }
      tell(reader.used());
      over = true;
      clearInterval(clock);
      server.close();
      server.closeAllConnections();
      return end;
    });
  // Without a connection there is no turn; whoever asked hears why.
  await Promise.race([started, work]);
  return {
    ended,
    async give(id, text) {
      waiting.push({ id, text });
    },
    async reply(callId, text, failed = false) {
      const name = late.get(callId);
      if (late.delete(callId)) notices.push(words.late[0] + name + words.late[1] + text);
      else asked.get(callId)?.({ text, failed });
    },
    async allow(command) {
      allowed.add(command.trimEnd());
    },
    async stop() {
      halt("stop");
    },
    async cleanup() {},
  };
}
