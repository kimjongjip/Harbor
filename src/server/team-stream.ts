import type { AgentProvider } from "../shared/agent-provider.js";
import type { TeamStep, TeamTokens } from "../shared/team.js";
import { guardNames } from "./team-guard.js";
import type { LimitReading, LimitWindow, TurnEnd, TurnEvent } from "./team-ports.js";
import type { TeamToolName } from "./team-tools.js";

/**
 * Reads what a turn wrote down. Everything here depends on the lines alone,
 * so a restarted Harbor that reads them again gets the same events.
 */

/** `error` of a turn that was to go on with a conversation the CLI does not
 * have any more. Only a new conversation helps then. */
export const CONVERSATION_GONE = "이어 가려던 대화가 CLI에 남아 있지 않습니다.";

type Json = Record<string, any>;
export type Step = Omit<TeamStep, "n">;
/** One action of the AI: what it is called while it runs, and the step it
 * leaves behind. Without a kind it leaves none. */
export type Action = { doing: string; kind?: TeamStep["kind"]; text: string; detail?: string };

const obj = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const str = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);

export const oneLine = (text: string, size: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > size ? flat.slice(0, size - 1).trimEnd() + "…" : flat;
};
export const clip = (text: string, size: number) => (text.length > size ? text.slice(0, size - 1).trimEnd() + "…" : text);
/** The end of a longer text: there a program says how it went. */
export const ending = (text: string, size: number) => (text.length > size ? "…" + text.slice(1 - size) : text);
/** What a program printed, without colors and overwritten progress lines. */
export const plain = (text: string) =>
  text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\r+\n/g, "\n")
    .replace(/[^\n]*\r(?=[^\r\n])/g, "")
    .trimEnd();

/** A path the way the user knows it: from the working folder on, or its end. */
export function shown(path: string, cwd: string): string {
  const windows = /^[a-z]:[\\/]/i.test(cwd);
  const tidy = (p: string) => (windows ? p.replace(/\\/g, "/").replace(/^\/([a-z])\//i, "$1:/") : p);
  const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  const full = tidy(path).replace(/^\.\//, ""),
    root = tidy(cwd).replace(/\/+$/, "");
  if (root && same(full, root)) return ".";
  if (root && same(full.slice(0, root.length + 1), root + "/")) return full.slice(root.length + 1) || ".";
  const parts = full.split("/");
  return /^(?:[a-z]:)?\/|^~/i.test(full) && parts.length > 4 ? "…/" + parts.slice(-3).join("/") : full;
}

/** Splits a command into words. `literal`: a backslash is a plain letter, as
 * in PowerShell and in Windows paths. */
function shellWords(text: string, literal = false): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      continue;
    }
    word ??= "";
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word += text.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (!literal && text[i] === "\\" && '"\\$`'.includes(text[i + 1] || " ")) i++;
        word += text[i] ?? "";
      }
      if (i >= text.length) return undefined;
    } else if (c === "\\" && !literal) word += text[++i] ?? "";
    else word += c;
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** Codex reports a command together with the shell that runs it. */
export function bareCommand(text: string): string {
  const words = shellWords(text);
  if (!words || !/(?:^|[\\/])(?:powershell|pwsh|bash|zsh|sh|dash|cmd)(?:\.exe)?$/i.test(words[0] || "")) return text;
  const flag = words.findIndex((w, i) => i > 0 && /^(?:-[a-z]*c|-command|\/c)$/i.test(w));
  return flag > 0 && flag < words.length - 1 ? words.slice(flag + 1).join(" ") : text;
}

const READERS = /^(?:cat|bat|type|gc|get-content|head|tail|nl|less|more|sed)$/i;
const SEARCHERS = /^(?:rg|grep|egrep|fgrep|findstr|select-string|sls|find|fd|ls|dir|gci|get-childitem|tree)$/i;
const TRIMMERS = /^(?:head|tail|sed|nl|cut|sort|uniq|wc|less|more|cat|select-object|select|out-string|out-host|format-\w+)$/i;
/** Options of the readers that are followed by a value. */
const VALUES: [reader: RegExp, option: RegExp][] = [
  [/^(?:head|tail)$/i, /^-[nc]$/],
  [/^(?:gc|get-content)$/i, /^-(?:totalcount|tail|first|last|head|encoding|readcount)$/i],
];

/** A command that only looks at something is shown as reading or searching:
 * Codex reads and searches with nothing but commands. */
function glance(command: string, cwd: string): Action | undefined {
  const line = command.trim().replace(/^cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/, "");
  // Outside quotes only a pipe may appear: anything else does more than look.
  const bare = line.replace(/'[^']*'|"[^"]*"/g, (quoted) => "_".repeat(quoted.length));
  if (/[;&<>`\n]|\$\(/.test(bare)) return undefined;
  const stages: string[] = [];
  for (let from = 0; from <= line.length; ) {
    const end = bare.indexOf("|", from);
    stages.push(line.slice(from, end < 0 ? undefined : end));
    from = end < 0 ? line.length + 1 : end + 1;
  }
  const [first, ...rest] = stages.map((s) => shellWords(s, true) || []);
  if (!first?.length) return undefined;
  const search = (): Action => {
    return { kind: "search", text: oneLine(line, 200), doing: `${oneLine(line, 80)} 실행 중` };
  };
  const names = rest.map((words) => words[0] || "");
  if (SEARCHERS.test(first[0]) || (first[0] === "git" && first[1] === "grep")) {
    if (first.some((w) => /^-(?:exec|execdir|ok|okdir|delete)$/.test(w))) return undefined;
    return names.every((n) => TRIMMERS.test(n) || SEARCHERS.test(n)) ? search() : undefined;
  }
  if (!READERS.test(first[0]) || !names.every((n) => TRIMMERS.test(n) || SEARCHERS.test(n))) return undefined;
  if (names.some((n) => SEARCHERS.test(n))) return search();
  const editor = /^sed$/i.test(first[0]);
  const valued = VALUES.find(([reader]) => reader.test(first[0]))?.[1];
  const files: string[] = [];
  for (let i = 1; i < first.length; i++) {
    if (valued?.test(first[i])) i++;
    else if (!first[i].startsWith("-")) files.push(first[i]);
    else if (editor && first[i] !== "-n") return undefined;
  }
  // What sed does comes before the files.
  if (editor && !/^[\d,$]+p$/.test(files.shift() || "")) return undefined;
  if (!files.length) return undefined;
  const text =
    files
      .slice(0, 3)
      .map((f) => shown(f, cwd))
      .join(", ") + (files.length > 3 ? ` 외 ${files.length - 3}개` : "");
  return { kind: "read", text, doing: `${text} 읽는 중` };
}

/** What a command is called while it runs, and what kind of step it leaves. */
export const commandAction = (command: string, cwd: string): Action =>
  glance(command, cwd) || {
    kind: "command",
    text: oneLine(command, 300),
    doing: `${oneLine(command, 80)} 실행 중`,
  };
/** The step of a finished command. */
export function commandStep(command: string, cwd: string, at: number, output: string, code: number | null | undefined): Step {
  const action = commandAction(command, cwd);
  // Finding nothing is an outcome, not a failure.
  const ok = code === undefined ? undefined : code === 0 || (action.kind === "search" && code === 1);
  const printed = ending(plain(output), action.kind === "command" ? 2000 : 800);
  const whole = action.text === command.trim() ? "" : `$ ${clip(command.trim(), 4000)}`;
  const exit = ok === false && code !== null && code !== undefined ? `(종료 코드 ${code})` : "";
  const detail =
    action.kind === "read" && ok !== false ? whole : [whole, printed, exit].filter(Boolean).join("\n\n");
  return { at, kind: action.kind!, text: action.text, ...(detail ? { detail } : {}), ...(ok === undefined ? {} : { ok }) };
}

/** The step of a command that waits for the user. */
export function heldStep(command: string, rule: string, at: number): Step {
  const text = oneLine(command, 300);
  const detail = [text === command.trim() ? "" : `$ ${clip(command.trim(), 4000)}`, `허락이 필요한 명령이라 실행하지 않고 나에게 물음${guardNames[rule] ? `: ${guardNames[rule]}` : ""}`];
  return { at, kind: "command", text, detail: detail.filter(Boolean).join("\n\n"), ok: false };
}

/** The runner writes this where it shortened a long text. */
const LEFT_OUT = /…\[\d+ characters, (\d+) lines left out\]…/g;
const textLines = (text: string) => (text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : []);
const missingLines = (text: string) => [...text.matchAll(LEFT_OUT)].reduce((sum, m) => sum + Number(m[1]), 0);

/** The step of a changed file; `lines` start with "+", "-" or a space. */
export function changeStep(
  path: string,
  lines: string[],
  at: number,
  { gone = false, ok, note }: { gone?: boolean; ok?: boolean; note?: string } = {},
): Step {
  const count = (sign: string) =>
    lines.filter((l) => l[0] === sign).reduce((sum, l) => sum + 1 + missingLines(l), 0);
  const added = count("+"),
    removed = count("-");
  const numbers = [added ? `+${added}` : "", removed ? `−${removed}` : ""].filter(Boolean).join(" ");
  const detail = note || clip(lines.slice(0, 80).map((l) => clip(l, 400)).join("\n"), 4000) + (lines.length > 80 ? "\n…" : "");
  return {
    at,
    kind: "edit",
    text: gone ? `${path} 지움` : numbers ? `${path} ${numbers}` : path,
    ...(detail ? { detail } : {}),
    ...(ok === undefined ? {} : { ok }),
  };
}
/** What differs between two texts, without the lines they share at both ends. */
export function changedLines(before: string, after: string): string[] {
  const old = textLines(before),
    now = textLines(after);
  let head = 0,
    tail = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head++;
  while (tail < old.length - head && tail < now.length - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return [
    ...old.slice(head, old.length - tail).map((l) => "-" + l),
    ...now.slice(head, now.length - tail).map((l) => "+" + l),
  ];
}

/** The files of an `apply_patch` text with their lines. */
export function patchFiles(patch: string): { path: string; to?: string; lines: string[] }[] {
  const files: { path: string; to?: string; lines: string[] }[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const file = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    const last = files.at(-1);
    if (file) files.push({ path: file[1].trim(), lines: [] });
    else if (!last || line.startsWith("*** ")) {
      const to = /^\*\*\* Move to: (.+)$/.exec(line);
      if (last && to) last.to = to[1].trim();
    } else if (/^[-+ @]/.test(line)) last.lines.push(line);
  }
  return files;
}

const teamTools: Record<TeamToolName, [doing: string, done: string]> = {
  say: ["팀에 말하는 중", "팀에 말함"],
  ask: ["팀원에게 묻는 중", "팀원에게 물음"],
  reply: ["답하는 중", "답함"],
  offer: ["의견을 내는 중", "의견을 냄"],
  stance: ["의견에 답하는 중", "의견에 답함"],
  decide: ["의견을 정하는 중", "의견을 정함"],
  add_tasks: ["할 일을 더하는 중", "할 일을 더함"],
  change_task: ["할 일을 고치는 중", "할 일을 고침"],
  drop_task: ["할 일을 빼는 중", "할 일을 뺌"],
  done: ["맡은 일을 마치는 중", "맡은 일을 마쳤다고 알림"],
  blocked: ["막혔다고 알리는 중", "막혔다고 알림"],
  gather: ["함께 생각할 사람을 모으는 중", "함께 생각하자고 부름"],
  view: ["생각을 적는 중", "생각을 적음"],
  conclude: ["모은 생각을 정리하는 중", "모은 생각을 정리함"],
  plan: ["계획을 적는 중", "계획을 적음"],
  hire: ["팀원을 부르는 중", "팀원을 부름"],
  dismiss: ["팀원을 내보내는 중", "팀원을 내보냄"],
  set_check: ["검사 명령을 정하는 중", "검사 명령을 정함"],
  run_check: ["검사를 부탁하는 중", "검사를 부탁함"],
  ask_user: ["나에게 묻는 중", "나에게 물음"],
  take_back: ["질문을 거두는 중", "필요 없어진 질문을 거둠"],
  note: ["노트에 적는 중", "노트에 적음"],
  wake_me: ["다시 부를 때를 정하는 중", "나중에 다시 불러 달라고 함"],
  finish: ["끝낼 준비를 하는 중", "다 됐다고 알림"],
  verdict: ["판정을 적는 중", "판정을 냄"],
  board: ["팀 상황을 보는 중", "팀 상황을 봄"],
  read: ["지난 기록을 보는 중", "지난 기록을 봄"],
};
/** A call of a team tool in the user's words. */
export function teamAction(tool: string, args: unknown): Action {
  const [doing, text] = teamTools[tool as TeamToolName] || [`${tool} 쓰는 중`, tool];
  const detail = Object.values(obj(args))
    .map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
    .join("\n");
  return { doing, kind: "tool", text, ...(detail ? { detail: clip(detail, 1500) } : {}) };
}

/** What a tool of Claude Code does. */
function claudeAction(name: string, input: Json, cwd: string): Action {
  const file = shown(str(input.file_path) || str(input.notebook_path) || str(input.path), cwd);
  const team = /^mcp__team__(\w+)$/.exec(name);
  if (team) return teamAction(team[1], input);
  if (/^(?:Bash|PowerShell|Monitor)$/.test(name)) return commandAction(str(input.command) || str(input.description), cwd);
  if (name === "Read") {
    const from = Number(input.offset) || 1;
    const part = input.limit ? ` · ${from}~${from + Number(input.limit) - 1}줄` : input.offset ? ` · ${from}줄부터` : "";
    return { doing: `${file} 읽는 중`, kind: "read", text: file + part };
  }
  if (/^(?:Grep|Glob|LS)$/.test(name)) {
    const what = oneLine(str(input.pattern) || file, 160);
    return { doing: `${what} 찾는 중`, kind: "search", text: input.pattern && file ? `${what} · ${file}` : what };
  }
  if (/^(?:Edit|MultiEdit|NotebookEdit)$/.test(name)) return { doing: `${file} 고치는 중`, kind: "edit", text: file };
  if (name === "Write") return { doing: `${file} 쓰는 중`, kind: "edit", text: file };
  if (name === "WebSearch") {
    const query = oneLine(str(input.query), 200);
    return { doing: `웹에서 ${query} 찾는 중`, kind: "web", text: query };
  }
  if (name === "WebFetch") {
    const url = oneLine(str(input.url), 300);
    return { doing: `${oneLine(url.replace(/^https?:\/\//, ""), 80)} 읽는 중`, kind: "web", text: url };
  }
  if (name === "TodoWrite")
    return {
      doing: "할 일을 정리하는 중",
      kind: "think",
      text: "할 일을 정리함",
      detail: list(input.todos).map((t) => `${t.status === "completed" ? "[x]" : "[ ]"} ${str(t.content)}`).join("\n"),
    };
  if (name === "TaskCreate") return { doing: "할 일을 정리하는 중", kind: "think", text: `할 일: ${oneLine(str(input.subject), 200)}` };
  if (name === "Skill") return { doing: `${str(input.skill)} 스킬을 쓰는 중`, kind: "tool", text: `${str(input.skill)} 스킬을 씀` };
  if (/^(?:TaskOutput|BashOutput)$/.test(name)) return { doing: "뒤에서 도는 명령을 보는 중", kind: "tool", text: "뒤에서 도는 명령을 봄" };
  if (/^(?:TaskStop|KillShell|KillBash)$/.test(name)) return { doing: "뒤에서 도는 명령을 멈추는 중", kind: "tool", text: "뒤에서 도는 명령을 멈춤" };
  // Its own bookkeeping: nothing the user would want to see.
  if (/^(?:ToolSearch|TaskUpdate|TaskList|TaskGet)$/.test(name)) return { doing: "생각하는 중", text: "" };
  const other = /^mcp__(.+?)__(.+)$/.exec(name);
  const title = other ? `${other[1]} · ${other[2]}` : name;
  return { doing: `${title} 쓰는 중`, kind: "tool", text: title };
}

const names: Record<AgentProvider, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const LIMIT =
  /you['’]ve (?:hit|reached) your|you['’]re out of (?:usage|extra)|(?:org|organization|workspace) is out of|you hit your spend cap|usage[ _-]?limit[ _-]?(?:reached|exceeded)|requires usage credits|quota (?:reached|exceeded)/i;
const LOGIN =
  /not logged in|please run \/login|login expired|log ?in again|sign ?in again|codex login|invalid api key|oauth token|401 unauthorized|authentication[ _](?:error|required)|(?:access|refresh) token/i;
const GONE = /no conversation found with session id|no rollout found|thread not found|conversation not found/i;
const ROOT = /cannot be used with root\/sudo privileges/i;

/** How a turn that brought no answer ended, from what the CLI said about it. */
export function failure(provider: AgentProvider, message: string, text: string, resetsAt?: number): TurnEnd {
  const said = oneLine(plain(message), 400);
  if (GONE.test(said)) return { how: "failed", text, error: CONVERSATION_GONE };
  if (LIMIT.test(said)) return { how: "limit", text, error: `${names[provider]} 사용 한도에 닿았습니다.`, ...(resetsAt ? { resetsAt } : {}) };
  if (LOGIN.test(said)) return { how: "login", text, error: `${names[provider]} 로그인이 필요합니다.` };
  if (ROOT.test(said))
    return {
      how: "failed",
      text,
      error: `root로 로그인한 서버에서는 ${names[provider]}가 이 권한으로 일하지 않습니다. 일반 사용자로 로그인하거나, 팀 설정의 ‘할 수 있는 일’을 ‘파일 읽고 고치기’로 바꿔 주세요.`,
    };
  return { how: "failed", text, error: `${names[provider]} 오류: ${said}` };
}

const percent = (value: number) => Math.min(100, Math.max(0, Math.round(value * 10) / 10));
/** The windows of a Claude `rate_limit_event`: shares from 0 to 1, seconds. */
function claudeWindows(info: Json): LimitWindow[] {
  const kind = (key: string): LimitWindow["kind"] =>
    key === "five_hour" ? "session" : key === "seven_day" ? "week" : key.startsWith("seven_day") ? "model-week" : "other";
  const all = Object.entries(obj(info.unifiedWindows));
  if (!all.length && info.rateLimitType) all.push([str(info.rateLimitType), info]);
  return all.flatMap(([key, value]) => {
    const w = obj(value);
    const full = w.status === "rejected" || (info.status === "rejected" && info.rateLimitType === key);
    if (typeof w.utilization !== "number" && !full) return [];
    return [
      {
        kind: kind(key),
        left: full ? 0 : percent(100 - w.utilization * 100),
        ...(w.resetsAt ? { resetsAt: Number(w.resetsAt) * 1000 } : {}),
      },
    ];
  });
}
/** The windows Codex notes in its own record: percent used, seconds. */
function codexWindows(limits: Json): LimitWindow[] {
  const own = str(limits.limit_id) !== "" && limits.limit_id !== "codex";
  return [limits.primary, limits.secondary].flatMap((value) => {
    const w = obj(value);
    if (typeof w.used_percent !== "number") return [];
    const hours = Number(w.window_minutes) / 60;
    return [
      {
        kind: own ? ("model-week" as const) : hours <= 24 ? ("session" as const) : hours <= 192 ? ("week" as const) : ("other" as const),
        left: percent(100 - w.used_percent),
        ...(w.resets_at ? { resetsAt: Number(w.resets_at) * 1000 } : {}),
      },
    ];
  });
}

/** What an AI does at the moment. The same again now and then shows that it is
 * still alive. */
export class Doing {
  private last = { text: "", at: 0 };
  say(text: string, at: number): TurnEvent[] {
    if (text === this.last.text && at - this.last.at < 15000) return [];
    this.last = { text, at };
    return [{ kind: "doing", text }];
  }
}

/** Reads the output of Claude Code (`stream-json`) and Codex (`exec --json`). */
export class CliReader {
  /** The working folder: paths are shown from there on. */
  cwd = "";
  private session = "";
  private now = new Doing();
  private limits?: LimitReading;
  /** Started actions by their id. */
  private open = new Map<string, { action: Action; name: string; input: Json }>();
  /** Files of patches Codex is about to report, by their shown path. */
  private patches = new Map<string, string[][]>();
  /** Commands that were held back and have their step already. */
  private held = new Set<string>();
  private begun = false;
  private answered = false;
  private text = "";
  private problem = "";
  private tokens: TeamTokens = { input: 0, cached: 0, output: 0 };
  private counted = new Map<string, Json>();
  private context?: number;
  private size?: number;
  /** Codex counts over the whole conversation; the runner looks up where the
   * count stood when the turn began. */
  private exact = false;

  constructor(
    private readonly provider: AgentProvider,
    private readonly hostId = "",
  ) {}

  push(line: string, at = Date.now()): TurnEvent[] {
    let event: Json;
    try {
      event = obj(JSON.parse(line));
    } catch {
      return [];
    }
    return this.provider === "claude" ? this.claude(event, at) : this.codex(event, at);
  }

  /** The patch Codex is about to apply: its own report names only the files. */
  patch(text: string) {
    for (const file of patchFiles(text)) {
      const key = shown(file.to || file.path, this.cwd);
      this.patches.set(key, [...(this.patches.get(key) || []), file.lines]);
    }
  }

  /** A command that waits for the user. Claude reports it again as failed. */
  hold(command: string, rule: string, at: number, use?: string): TurnEvent[] {
    if (use) this.held.add(use);
    return [{ kind: "step", step: heldStep(command, rule, at) }];
  }

  /** Where Codex's count stood before and after the turn, and its limits. */
  usage(record: Json, at: number): TurnEvent[] {
    const before = obj(record.before),
      after = obj(record.after),
      last = obj(record.last);
    if (typeof after.input_tokens === "number") {
      const part = (key: string) => Math.max(0, Number(after[key] || 0) - Number(before[key] || 0));
      this.tokens = { input: part("input_tokens"), cached: part("cached_input_tokens"), output: part("output_tokens") };
      this.exact = true;
      if (last.total_tokens) this.size = Number(last.total_tokens);
      if (record.window && this.size) this.context = percent((100 * this.size) / Number(record.window));
    }
    return this.reading(codexWindows(obj(record.limits)), false, at);
  }

  /** The service refused: whoever plans the next turns has to know. */
  refused(at: number): TurnEvent[] {
    return this.limits?.state === "reached" ? [] : this.reading(this.limits?.windows || [], true, at);
  }

  /** What was used. Comes once, at the end. */
  used(): TurnEvent[] {
    if (this.provider === "claude") {
      const sum = (key: string) => [...this.counted.values()].reduce((n, u) => n + Number(u[key] || 0), 0);
      const cached = sum("cache_read_input_tokens");
      this.tokens.input = sum("input_tokens") + sum("cache_creation_input_tokens") + cached;
      this.tokens.cached = cached;
    }
    const { input, output } = this.tokens;
    if (!input && !output) return [];
    const { context, size } = this;
    return [{ kind: "tokens", tokens: this.tokens, ...(context === undefined ? {} : { context }), ...(size ? { size } : {}) }];
  }

  /** How the turn ended. `why`: the runner ended it, or could not begin. */
  end(code: number | null, why: string | undefined, stderr: string): TurnEnd {
    const text = this.text;
    const name = names[this.provider];
    if (why === "stop") return { how: "stopped", text };
    if (this.answered && !this.problem) return { how: "done", text };
    if (why === "deadline") return { how: "stopped", text, error: "정해 둔 시간이 지나 멈췄습니다." };
    if (why === "hooks")
      return {
        how: "failed",
        text,
        error: `이 컴퓨터의 ${name}에서 Harbor의 안전장치가 켜지지 않아 시작하지 않았습니다. CLI를 업데이트하고, CLI 설정에서 훅(hooks)을 꺼 두지 않았는지 확인해 주세요.`,
      };
    if (why === "start") return { how: "failed", text, error: `${name}를 시작하지 못했습니다: ${oneLine(plain(stderr), 400)}` };
    const reset = this.limits?.windows.filter((w) => w.left <= 0 && w.resetsAt).map((w) => w.resetsAt!) || [];
    const reason = this.problem || plain(stderr).split("\n").filter((l) => l.trim() && !/hook/i.test(l)).slice(-6).join(" ");
    if (reason && (this.problem || code)) return failure(this.provider, reason, text, reset.length ? Math.max(...reset) : undefined);
    if (this.limits?.state === "reached") return failure(this.provider, "usage limit reached", text, reset.length ? Math.max(...reset) : undefined);
    return { how: "lost", text, ...(code ? { error: `${name}가 아무 말 없이 꺼졌습니다. (코드 ${code})` } : {}) };
  }

  private reading(windows: LimitWindow[], refused: boolean, at: number): TurnEvent[] {
    if (!windows.length && !refused) return [];
    const reading: LimitReading = { provider: this.provider, hostId: this.hostId, state: refused ? "reached" : "open", windows, at };
    const same = ({ at: _, ...r }: LimitReading) => JSON.stringify(r);
    if (this.limits && same(this.limits) === same(reading) && at - this.limits.at < 60000) return [];
    this.limits = reading;
    return [{ kind: "limits", reading }];
  }

  private opened(id: string): TurnEvent[] {
    if (!id || id === this.session) return [];
    this.session = id;
    return [{ kind: "session", id }];
  }

  private begin(id: string, name: string, input: Json, action: Action, at: number) {
    this.open.set(id, { action, name, input });
    return this.now.say(action.doing, at);
  }
  /** After one action is over: another may still run beside it. */
  private rest(at: number) {
    return this.now.say([...this.open.values()].at(-1)?.action.doing || "생각하는 중", at);
  }

  private claude(event: Json, at: number): TurnEvent[] {
    const content = list(obj(event.message).content);
    switch (event.type) {
      case "system":
        if (event.subtype === "init") {
          this.cwd = str(event.cwd) || this.cwd;
          return [...this.opened(str(event.session_id)), ...this.now.say("생각하는 중", at)];
        }
        if (event.subtype === "thinking_tokens") return this.now.say("생각하는 중", at);
        if (event.subtype === "compact_boundary") return [{ kind: "step", step: { at, kind: "think", text: "대화가 길어져 앞부분을 간추림" } }];
        if (event.subtype === "api_retry") {
          const why = [event.error_status, event.error].filter(Boolean).join(" ");
          return [{ kind: "warning", text: `AI 서비스에 다시 연결하는 중 (${event.attempt}/${event.max_retries})${why ? ` · ${why}` : ""}` }];
        }
        return [];
      case "assistant": {
        const message = obj(event.message);
        const usage = obj(message.usage);
        // A message comes in several lines that all carry the same count.
        if (message.id && !event.parent_tool_use_id) this.counted.set(str(message.id), usage);
        return content.flatMap((block) => {
          if (block.type === "tool_use") {
            const input = obj(block.input);
            return this.begin(str(block.id), str(block.name), input, claudeAction(str(block.name), input, this.cwd), at);
          }
          if (block.type === "thinking" || block.type === "redacted_thinking") {
            const thought = str(block.thinking).trim();
            return [
              ...(thought ? [{ kind: "step" as const, step: { at, kind: "think" as const, text: clip(thought, 4000) } }] : []),
              ...this.now.say("생각하는 중", at),
            ];
          }
          const text = block.type === "text" ? str(block.text).trim() : "";
          if (!text) return [];
          if (!event.parent_tool_use_id) this.text = text;
          return [{ kind: "step" as const, step: { at, kind: "text" as const, text: clip(text, 8000) } }];
        });
      }
      case "user": {
        const results = content.filter((b) => b.type === "tool_result");
        return results.flatMap((block) => {
          const id = str(block.tool_use_id);
          const open = this.open.get(id);
          this.open.delete(id);
          if (!open?.action.kind || this.held.delete(id)) return this.rest(at);
          const said =
            str(block.content) ||
            list(block.content)
              .map((c) => str(c.text))
              .filter(Boolean)
              .join("\n");
          const step = this.finished(open, said, block.is_error === true, results.length === 1 ? event.tool_use_result : undefined, at);
          return [{ kind: "step" as const, step }, ...this.rest(at)];
        });
      }
      case "rate_limit_event": {
        const info = obj(event.rate_limit_info);
        return this.reading(claudeWindows(info), info.status === "rejected" && !info.isUsingOverage, at);
      }
      case "result": {
        const text = str(event.result).trim();
        this.tokens.output += Number(obj(event.usage).output_tokens || 0);
        const model = Object.values(obj(event.modelUsage)).map(obj).find((m) => m.contextWindow);
        const last = [...this.counted.values()].at(-1);
        if (last) {
          this.size = Number(last.input_tokens || 0) + Number(last.cache_creation_input_tokens || 0) + Number(last.cache_read_input_tokens || 0);
          if (model) this.context = percent((100 * this.size) / Number(model.contextWindow));
        }
        const failed = event.is_error === true || (event.subtype && event.subtype !== "success");
        // Claude answers once more when a background command of it ends. That
        // later answer counts, but its failure does not undo a good one.
        if (failed && this.answered && !this.problem) return [];
        this.answered = true;
        const errors = Array.isArray(event.errors) ? event.errors.map(String).join(" ") : "";
        this.problem = failed ? text || errors || str(event.subtype) : "";
        if (failed && event.api_error_status === 401) this.problem = `401 Unauthorized ${this.problem}`;
        if (!failed && text) this.text = text;
        return [];
      }
      default:
        return [];
    }
  }

  /** The step of a finished tool of Claude. */
  private finished({ action, name, input }: { action: Action; name: string; input: Json }, said: string, failed: boolean, raw: unknown, at: number): Step {
    const ok = !failed;
    if (/^(?:Bash|PowerShell|Monitor)$/.test(name)) {
      const code = failed ? Number(/^Exit code (-?\d+)/.exec(said)?.[1] ?? NaN) : 0;
      return commandStep(str(input.command), this.cwd, at, said.replace(/^Exit code -?\d+\n?/, ""), Number.isNaN(code) ? null : code);
    }
    if (action.kind === "edit") {
      if (failed) return { at, kind: "edit", text: action.text, detail: clip(said, 1000), ok };
      const result = obj(raw);
      const hunks = list(result.structuredPatch).flatMap((h) => (Array.isArray(h.lines) ? h.lines.map(str) : []));
      const written = str(result.content) || str(input.content) || str(input.new_source);
      const lines = hunks.length
        ? hunks
        : name === "Edit"
          ? changedLines(str(input.old_string), str(input.new_string))
          : result.type === "update"
            ? []
            : changedLines("", written);
      return changeStep(action.text, lines, at, { ok });
    }
    const detail = failed ? [action.detail, clip(said, 1000)].filter(Boolean).join("\n\n") : action.detail;
    return { at, kind: action.kind!, text: action.text, ...(detail ? { detail } : {}), ...(action.kind === "think" ? {} : { ok }) };
  }

  private codex(event: Json, at: number): TurnEvent[] {
    const item = obj(event.item);
    switch (event.type) {
      case "thread.started":
        return this.opened(str(event.thread_id));
      case "turn.started":
        this.begun = true;
        return this.now.say("생각하는 중", at);
      case "item.started": {
        const doing = this.begun && this.itemDoing(item);
        return doing ? this.begin(str(item.id), "", {}, { doing, text: "" }, at) : [];
      }
      case "item.completed":
        // Notes about the configuration come before the turn.
        if (!this.begun) return [];
        this.open.delete(str(item.id));
        return [...this.item(item, at), ...this.rest(at)];
      case "turn.completed": {
        const usage = obj(event.usage);
        if (!this.exact)
          this.tokens = {
            input: Number(usage.input_tokens || 0),
            cached: Number(usage.cached_input_tokens || 0),
            output: Number(usage.output_tokens || 0),
          };
        this.answered = true;
        this.problem = "";
        return [];
      }
      case "turn.failed":
        this.problem = str(obj(event.error).message) || "답을 받지 못했습니다";
        return [];
      case "error": {
        const message = str(event.message);
        const again = /reconnecting\D*(\d+)\/(\d+)/i.exec(message);
        return [{ kind: "warning", text: again ? `AI 서비스에 다시 연결하는 중 (${again[1]}/${again[2]})` : oneLine(message, 300) }];
      }
      default:
        return [];
    }
  }

  private itemDoing(item: Json): string {
    if (item.type === "command_execution") return commandAction(bareCommand(str(item.command)), this.cwd).doing;
    if (item.type === "file_change") {
      const files = list(item.changes).map((c) => shown(str(c.path), this.cwd));
      return files.length === 1 ? `${files[0]} 고치는 중` : `파일 ${files.length}개 고치는 중`;
    }
    if (item.type === "mcp_tool_call")
      return item.server === "team" ? teamAction(str(item.tool), item.arguments).doing : `${item.server} · ${item.tool} 쓰는 중`;
    return item.type === "web_search" ? "웹에서 찾는 중" : "";
  }

  private item(item: Json, at: number): TurnEvent[] {
    const step = (value: Omit<Step, "at">): TurnEvent => ({ kind: "step", step: { at, ...value } });
    const ok = item.status !== "failed" && item.status !== "declined";
    switch (item.type) {
      case "agent_message": {
        const text = str(item.text).trim();
        if (!text) return [];
        this.text = text;
        return [step({ kind: "text", text: clip(text, 8000) })];
      }
      case "reasoning": {
        const text = str(item.text).replace(/\*\*/g, "").trim();
        return text ? [step({ kind: "think", text: clip(text, 4000) })] : [];
      }
      case "command_execution": {
        const code = typeof item.exit_code === "number" ? item.exit_code : ok ? undefined : null;
        return [{ kind: "step", step: commandStep(bareCommand(str(item.command)), this.cwd, at, str(item.aggregated_output), code) }];
      }
      case "file_change":
        return list(item.changes).map((change) => {
          const path = shown(str(change.path), this.cwd);
          const lines = this.patches.get(path)?.shift() || [];
          const counted = lines.filter((l) => !l.startsWith("@@"));
          return { kind: "step", step: changeStep(path, counted, at, { ok, gone: change.kind === "delete" }) };
        });
      case "mcp_tool_call": {
        const action = item.server === "team" ? teamAction(str(item.tool), item.arguments) : undefined;
        const said = str(obj(item.error).message) || list(obj(item.result).content).map((c) => str(c.text)).join("\n");
        const fine = ok && !item.error && obj(item.result).is_error !== true && obj(item.result).isError !== true;
        const detail = [action?.detail, fine ? "" : clip(said, 1000)].filter(Boolean).join("\n\n");
        return [step({ kind: "tool", text: action?.text || `${item.server} · ${item.tool}`, ...(detail ? { detail } : {}), ok: fine })];
      }
      case "web_search": {
        const query = oneLine(str(item.query) || str(obj(item.action).query) || str(obj(item.action).url), 300);
        return query ? [step({ kind: "web", text: query, ok })] : [];
      }
      case "todo_list":
        return [
          step({
            kind: "think",
            text: "할 일을 정리함",
            detail: list(item.items).map((t) => `${t.completed ? "[x]" : "[ ]"} ${str(t.text)}`).join("\n"),
          }),
        ];
      case "error":
        return [{ kind: "warning", text: oneLine(str(item.message), 300) }];
      default:
        return [];
    }
  }
}

/** Reads the record a runner keeps of a turn (`stream.jsonl`). */
export class TurnReader {
  /** Set once the turn is over. */
  over?: TurnEnd;
  private readonly cli: CliReader;
  private errors: string[] = [];

  constructor(provider: AgentProvider, hostId: string) {
    this.cli = new CliReader(provider, hostId);
  }

  push(line: string): TurnEvent[] {
    let record: Json;
    try {
      record = obj(JSON.parse(line));
    } catch {
      // Half a line: the runner or the computer died while it was written.
      return [];
    }
    const at = Number(record.at) || 0;
    if (this.over) return [];
    switch (record.t) {
      case "start":
        this.cli.cwd = str(record.cwd);
        return [];
      case "out":
        return this.cli.push(str(record.s), at);
      case "err":
        this.errors = [...this.errors, str(record.s)].slice(-60);
        return [];
      case "patch":
        this.cli.patch(str(record.s));
        return [];
      case "usage":
        return this.cli.usage(record, at);
      case "call":
        return [{ kind: "call", id: str(record.id), tool: str(record.tool), args: record.args }];
      case "given":
        return [{ kind: "given", ids: Array.isArray(record.ids) ? record.ids.map(String) : [] }];
      case "held": {
        const command = str(record.command),
          rule = str(record.rule);
        return [
          { kind: "held", id: str(record.id), command, rule, why: str(record.why) },
          ...this.cli.hold(command, rule, at, str(record.use)),
        ];
      }
      case "exit":
        this.over = this.cli.end(
          typeof record.code === "number" ? record.code : null,
          str(record.why) || undefined,
          str(record.text) || this.errors.join("\n"),
        );
        return [...(this.over.how === "limit" ? this.cli.refused(at) : []), ...this.cli.used()];
      default:
        return [];
    }
  }

  /** The runner is gone and wrote no end. */
  gone(asked: boolean): { end: TurnEnd; events: TurnEvent[] } {
    const end = this.cli.end(null, asked ? "stop" : undefined, "");
    this.over = end;
    return { end, events: this.cli.used() };
  }
}
