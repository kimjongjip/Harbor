import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";
import type { AgentProvider } from "../shared/agent-provider.js";
import {
  DAY_ASK_LIMIT,
  DAY_FILES_LIMIT,
  dayBounds,
  dayKey,
  dayOutcomes,
  daySpent,
  dayTaskName,
  type DayCheck,
  type DayQuestion,
  type DayResult,
  type DayState,
  type DaySummary,
  type DayTask,
  type DayTaskView,
  type DayView,
} from "../shared/day.js";
import type { HarborRequest } from "../shared/requests.js";
import type { MessageItem, TerminalInfo } from "../shared/types.js";
import { joinSpans, spanTime } from "../shared/journal.js";
import { classifyUserMessage } from "../shared/user-message-origin.js";
import { addChecks, addFiles, turnWork } from "./day-work.js";
import { teamChatId, teamFile } from "./journal-team.js";
import { maskNoteSecrets, wellFormed } from "./note-store.js";
import { readIfAny, replaceFile } from "./replace-file.js";
import type { TeamRecord } from "./team-ports.js";

/** How often it looks at the terminals by itself. */
const WATCH_MS = 5_000;
/** Longer without a look: this PC slept, and so did what runs on it. */
const SLEEP_MS = 3 * 60_000;
/** A CLI takes a moment to go on after an answer. */
const ANSWERED_MS = 10_000;
/** Work seen on screen that no hook announced has to last this long. */
const BEGIN_MS = 3_000;
/** An interrupted turn reports no end: it ends when nothing shows it going
 * any more. AgY shows no state Harbor can read, only that it still draws. */
const QUIET_MS = { claude: 20_000, codex: 20_000, antigravity: 60_000 };
/** The same while Claude's state says that it works: the user can have scrolled
 * up in its window, away from the rows that show it. */
const UNSEEN_MS = 10 * 60_000;
/** The CLI writes the end of a turn to its record a moment later. */
const RECORD_MS = 1_500;
const RETRY_MS = 20_000;
const SAVE_MS = 2_000;
/** What a crash can lose from the end of a running turn. */
const HEARTBEAT_MS = 60_000;
/** A shorter stop, such as an approval Harbor gave by itself, is no wait. */
const SHORT_WAIT_MS = 3_000;
const TALK_MS = 3 * 60_000;
/** A turn can run past midnight; its day is the one it began on. */
const LOOK_BACK_DAYS = 3;
const MORE_LIMIT = 20;

export interface DayDependencies {
  /** With what the screens show (Terminals.activityList). */
  terminals(): TerminalInfo[];
  /** When a terminal last drew anything. */
  lastOutput(terminalId: string): number | undefined;
  requests(): HarborRequest[];
  /** What the AI in a terminal says it is working on. */
  doing?(terminalId: string): string | undefined;
  hostName(id: string): string | undefined;
  project(
    hostId: string,
    cwd: string,
    sessionId?: string,
  ): { id: string; name: string } | undefined;
  /** The newest part of a saved conversation, with its work. */
  read(
    hostId: string,
    provider: AgentProvider,
    sessionId: string,
  ): Promise<MessageItem[]>;
  exists?(
    hostId: string,
    path: string,
    cwd: string,
  ): Promise<"found" | "missing" | undefined>;
  changed?(): void;
  clock?(): number;
}

export interface DayPrompt {
  sessionId: string;
  provider: AgentProvider;
  /** AgY does not say what was typed. */
  text?: string;
  cwd?: string;
  /** The CLI's own name for the turn this belongs to. */
  turn?: string;
}
/** A tool that ran during a turn. */
export interface DayTool {
  turn?: string;
  file?: string;
  checks?: DayCheck[];
}

const text = (limit: number) => z.string().max(limit * 4 + 100).catch("");
const checkSchema = z.object({ text: z.string().max(400), ok: z.boolean().optional() });
const taskSchema = z.object({
  id: z.string().min(1).max(64),
  terminalId: z.string().max(128),
  team: z.string().max(128).optional().catch(undefined),
  sessionId: z.string().max(256).optional().catch(undefined),
  provider: z.enum(["codex", "claude", "antigravity"]),
  hostId: z.string().max(128),
  host: text(300),
  tab: text(300),
  cwd: text(4096),
  ask: text(DAY_ASK_LIMIT),
  more: z.array(z.string().max(2000)).catch([]),
  askedAt: z.number().optional().catch(undefined),
  auto: z.boolean().optional().catch(undefined),
  spans: z.array(z.tuple([z.number(), z.number(), z.enum(["work", "wait"])])).catch([]),
  open: z.boolean().catch(false),
  stopped: z.boolean().optional().catch(undefined),
  result: z
    .object({
      title: z.string().max(400),
      text: z.string().max(400),
      outcome: z.enum(dayOutcomes),
      number: z
        .object({
          name: z.string().max(400),
          value: z.number(),
          from: z.number().optional(),
          unit: z.string().max(100).optional(),
          evidence: z.string().max(8000),
          missing: z.boolean().optional(),
        })
        .optional()
        .catch(undefined),
      at: z.number(),
    })
    .optional()
    .catch(undefined),
  files: z.array(z.string().max(4096)).catch([]),
  moreFiles: z.number().optional().catch(undefined),
  checks: z.array(checkSchema).catch([]),
  tools: z.number().catch(0),
});

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const line = (value: string, limit: number) => {
  const plain = wellFormed(maskNoteSecrets(value.slice(0, limit * 20)))
    .replace(/[\x00-\x1f\x7f\s]+/g, " ")
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit - 1).trimEnd()}…` : plain;
};
/** The start of a long text in plain words, up to the end of a sentence. */
const gist = (value: string, limit = 160) => {
  const said = value.replace(/```[^]*?(?:```|$)/g, " ").replace(/^[ \t]*#{1,6}[ \t].*$/gm, "");
  const plain = line(
    (said.trim() ? said : value)
      .replace(/^[ \t]*(?:#{1,6}|[-*+>]|\d+[.)])[ \t]+/gm, "")
      .replace(/\*\*|`/g, ""),
    limit * 4,
  );
  if (plain.length <= limit) return plain;
  const whole = [...plain.slice(0, limit + 1).matchAll(/[.!?](?=\s)/g)].at(-1);
  return whole && whole.index >= 20 ? plain.slice(0, whole.index + 1) : line(plain, limit);
};
/** The line of one task of a team or, as task "team", of all it was for. */
const teamPlace = (teamId: string, taskId: string) => `${teamChatId(teamId)}:${taskId}`;
type TeamWork = DayTask & Pick<DayTaskView, "parts">;
/** The lines of a team as the one piece of work that the user asked for. */
function teamWork(lines: DayTask[]): TeamWork {
  const [first] = lines;
  const isWhole = ({ terminalId }: DayTask) => terminalId === teamPlace(first.team!, "team");
  const goal = lines.find((line) => line.ask);
  const spans = lines.flatMap((line) => line.spans.map(([from, to]): [number, number] => [from, to]));
  return {
    ...first,
    terminalId: teamChatId(first.team!),
    tab: lines.at(-1)!.tab,
    ask: goal?.ask || "",
    askedAt: goal?.askedAt,
    spans: joinSpans(spans).map(([from, to]) => [from, to, "work"]),
    result: lines.filter(isWhole).at(-1)?.result,
    files: [...new Set(lines.flatMap((line) => line.files))],
    moreFiles: lines.reduce((sum, line) => sum + (line.moreFiles || 0), 0) || undefined,
    parts: lines
      .flatMap((line) => (line.result && !isWhole(line) ? [line.result] : []))
      .sort((a, b) => a.at - b.at),
  };
}
const folderName = (cwd: string) =>
  basename(cwd.replace(/\\/g, "/").replace(/\/+$/, "")) || cwd || "폴더 없음";

/** "응", "계속해줘", "2번": a message that only lets the work before it go on,
 * and says nothing about what the work is. */
const goAhead =
  /^(?:응+|웅|어|네+|넵|넹|예|ㅇ+|ㅇㅋ|오케이|좋아요?|그래요?|맞아요?|계속(?:해(?:\s?줘|\s?주세요)?|하자|진행(?:해(?:\s?줘)?)?)?|진행(?:해(?:\s?줘|\s?주세요)?|하자)?|이어서|마저|해\s?줘|해주세요|다음|고|고고|\d+번?(?:으로)?|ok(?:ay)?|yes|yep|y|go|go ahead|continue|proceed|next|retry|do it)(?=[\s.,!~]|$)/i;
export const goesOn = (ask: string) =>
  ask.length <= 30 && !ask.endsWith("?") && goAhead.test(ask);

/** A conversation's newest turn. */
interface Live {
  sessionId?: string;
  turn?: string;
  provider: AgentProvider;
  date: string;
  taskId: string;
  open: boolean;
  /** Since when it works or waits now. */
  kind: "work" | "wait";
  /** The last sign that the turn goes on. */
  seenAt: number;
  endedAt: number;
  /** How the last turn ended; "gone" is a closed terminal, a lost connection
   * or Harbor itself closing. */
  by?: "stop" | "quiet" | "gone";
  /** The CLI's hooks reach Harbor, so a turn without a prompt was not typed. */
  hooked: boolean;
  /** What this turn began with, exactly, to find it in the record. */
  prompt?: string;
  toolsBefore: number;
  /** Its record is still to be read. */
  unread?: boolean;
  /** The CLI's own question on screen, when its hook said what it is. */
  asking?: { text: string; options: string[] };
}

/** Keeps the day's record. It only listens: nothing here can hold up a CLI. */
export class DayLog {
  private readonly days = new Map<string, DayTask[]>();
  private readonly dirty = new Set<string>();
  private readonly briefs = new Map<string, { line: string; worked: number }>();
  /** The last day of the work that began on a day, once all of it ended. */
  private readonly reached = new Map<string, string>();
  private readonly live = new Map<string, Live>();
  /** Terminals that work without a known turn, and since when. */
  private readonly unannounced = new Map<string, number>();
  private readonly clock: () => number;
  private revision = Date.now();
  /** The open questions the page was last told of. */
  private asked = "";
  private savedAt = -Infinity;
  private beatAt = 0;
  private failedAt = -Infinity;
  private keptOn = "";
  private timer?: ReturnType<typeof setInterval>;
  private saving?: ReturnType<typeof setTimeout>;
  private readonly later = new Set<ReturnType<typeof setTimeout>>();
  private reads = Promise.resolve();
  private closed = false;

  constructor(
    /** Without a folder nothing is kept after this run. */
    private readonly directory: string | undefined,
    private readonly deps: DayDependencies,
  ) {
    this.clock = deps.clock || Date.now;
    if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.restore();
  }

  start() {
    this.timer ??= setInterval(() => this.watch(), WATCH_MS);
    this.timer.unref?.();
  }
  close() {
    if (this.closed) return;
    const now = this.clock();
    for (const live of this.live.values()) this.extend(live, now);
    // Their tasks stay open in the file: the next run knows they were cut.
    for (const [date, tasks] of this.days)
      if (tasks.some((task) => task.open)) this.dirty.add(date);
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.saving);
    for (const timer of this.later) clearTimeout(timer);
    this.save();
  }

  // -- Files ----------------------------------------------------------------

  private file(date: string) {
    return join(this.directory!, `${date}.json`);
  }
  private tasks(date: string): DayTask[] {
    const known = this.days.get(date);
    if (known) return known;
    let tasks: DayTask[] = [];
    if (this.directory) {
      const raw = readIfAny(this.file(date), 2);
      if (raw !== undefined)
        try {
          const saved: unknown = JSON.parse(raw)?.tasks;
          if (!Array.isArray(saved)) throw new Error("no tasks");
          tasks = saved.flatMap((item) => {
            const task = taskSchema.safeParse(item);
            return task.success ? [task.data] : [];
          });
        } catch {
          // Kept beside it: the day goes on in a new file.
          copyFileSync(this.file(date), `${this.file(date)}.broken`);
        }
    }
    this.days.set(date, tasks);
    return tasks;
  }
  private touch(date: string) {
    this.dirty.add(date);
    this.reached.delete(date);
    for (let n = 0; n <= LOOK_BACK_DAYS; n++) this.briefs.delete(this.before(date, -n));
    this.revision++;
    if (!this.closed && !this.saving) {
      this.saving = setTimeout(() => {
        this.saving = undefined;
        this.save();
      }, SAVE_MS);
      this.saving.unref?.();
    }
    this.deps.changed?.();
  }
  /** Writes the days that changed. A failure is tried again later. */
  save() {
    if (!this.directory) return this.dirty.clear();
    for (const date of this.dirty)
      try {
        replaceFile(
          this.file(date),
          `${JSON.stringify({ version: 1, date, tasks: this.days.get(date) || [] })}\n`,
          this.closed ? 7 : 1,
        );
        this.dirty.delete(date);
        this.savedAt = this.clock();
      } catch (error) {
        if (this.clock() - this.failedAt >= 60_000) {
          this.failedAt = this.clock();
          console.warn("The day's record could not be saved:", error);
        }
      }
  }
  /** The last day into which work that began on `date` went on. */
  private reach(date: string): string {
    const known = this.reached.get(date);
    if (known) return known;
    let tasks: DayTask[];
    try {
      tasks = this.tasks(date);
    } catch {
      return date;
    }
    const open = tasks.some((task) => task.open);
    const end = open ? this.clock() : Math.max(1, ...tasks.map((task) => task.spans.at(-1)?.[1] ?? 1));
    const day = dayKey(end - 1);
    const last = day > date ? day : date;
    if (!open) this.reached.set(date, last);
    return last;
  }
  /** Every day on which something was going on, the newest first. */
  dates(): string[] {
    const kept = this.directory
      ? readdirSync(this.directory).flatMap((name) =>
          name.endsWith(".json") && DATE.test(name.slice(0, -5))
            ? [name.slice(0, -5)]
            : [],
        )
      : [];
    const used = [...this.days].flatMap(([date, tasks]) => (tasks.length ? [date] : []));
    const found = new Set([...kept, ...used]);
    // Work that ran over midnight can be all there is of the next day.
    for (const date of [...found])
      for (let n = 1; n <= LOOK_BACK_DAYS; n++) {
        const day = this.before(date, -n);
        if (!found.has(day) && day <= this.reach(date)) found.add(day);
      }
    return [...found].sort().reverse();
  }
  private before(date: string, days: number) {
    const [y, m, d] = date.split("-").map(Number);
    return dayKey(new Date(y, m - 1, d - days, 12).getTime());
  }
  /** Every day stays in its file; only today's neighbours stay in memory. */
  private keep() {
    const today = dayKey(this.clock());
    if (this.keptOn === today) return;
    this.keptOn = today;
    const near = this.before(today, LOOK_BACK_DAYS);
    if (this.directory)
      for (const date of this.days.keys())
        if (date < near && !this.dirty.has(date)) this.days.delete(date);
  }
  /** After a start: a turn that was going was cut when Harbor closed. A server
   * may have finished it meanwhile, which its record tells later. */
  private restore() {
    const today = dayKey(this.clock());
    for (let back = LOOK_BACK_DAYS; back >= 0; back--) {
      const date = this.before(today, back);
      for (const task of this.tasks(date)) {
        if (task.team) continue;
        const cut = task.open;
        if (cut) {
          task.open = false;
          task.stopped = true;
          this.dirty.add(date);
        }
        const end = task.spans.at(-1)?.[1] ?? 0;
        this.live.set(task.terminalId, {
          sessionId: task.sessionId,
          provider: task.provider,
          date,
          taskId: task.id,
          open: false,
          kind: "work",
          seenAt: end,
          endedAt: end,
          by: cut ? "gone" : "stop",
          hooked: true,
          toolsBefore: task.tools,
          unread: cut || undefined,
        });
      }
    }
  }

  // -- What the CLIs report ---------------------------------------------------

  private terminal(id: string) {
    return this.deps.terminals().find((t) => t.id === id);
  }
  private task(live?: Live) {
    return live && this.tasks(live.date).find((task) => task.id === live.taskId);
  }
  private today(live: Live) {
    return live.date === dayKey(this.clock());
  }

  /** The user, a notice or another AI sent a conversation something. True when
   * its turn was still going on. */
  prompt(terminalId: string, event: DayPrompt): boolean {
    const said = event.text === undefined ? undefined : classifyUserMessage(event.text);
    const live = this.live.get(terminalId);
    const task = this.task(live);
    const same = !!live && !!task && live.sessionId === event.sessionId;
    if (said?.hidden) return same && live.open;
    const typed = said && !said.origin ? line(said.text, DAY_ASK_LIMIT) : "";
    const auto = !!said?.origin;
    // One the user stopped ends without a word: the next has another name.
    const stopped = !!event.turn && !!live?.turn && event.turn !== live.turn;
    if (same && live.open && !stopped) {
      live.hooked = true;
      live.turn ??= event.turn;
      live.seenAt = this.clock();
      if (typed && !task.ask) {
        task.ask = typed;
        live.prompt = said!.text;
      } else if (typed) this.add(task, typed);
      this.touch(live.date);
      return true;
    }
    if (live?.open) this.end(terminalId, live.sessionId, { stopped: true });
    if (same && this.today(live) && (auto || goesOn(typed))) {
      this.reopen(live, task);
      live.prompt = said?.text;
      live.turn = event.turn;
      if (typed) this.add(task, typed);
      this.touch(live.date);
      return false;
    }
    this.begin(terminalId, {
      ...event,
      ask: typed || (auto ? line(said!.text, DAY_ASK_LIMIT) : ""),
      auto,
      prompt: said?.text,
      hooked: true,
    });
    return false;
  }
  /** AgY reports each call to its model: the first one after a turn ended
   * begins the next. */
  call(terminalId: string, event: DayPrompt) {
    const live = this.live.get(terminalId);
    if (live?.open && live.sessionId === event.sessionId) live.seenAt = this.clock();
    else this.prompt(terminalId, event);
  }
  /** A tool ran. Without a turn that is open, the last one still goes on. */
  tool(terminalId: string, sessionId: string, tool: DayTool = {}) {
    const live = this.live.get(terminalId);
    const task = this.task(live);
    if (!live || !task || live.sessionId !== sessionId) return;
    const now = this.clock();
    if (!live.open) {
      // A tool that was reported just after the end.
      if (now - live.endedAt >= BEGIN_MS && this.today(live)) this.reopen(live, task);
    }
    if (live.open) live.seenAt = now;
    if (tool.turn && live.open) live.turn = tool.turn;
    task.tools++;
    const files = task.files.length + (task.moreFiles || 0),
      checks = JSON.stringify(task.checks);
    if (tool.file) this.files(task, [tool.file]);
    if (tool.checks?.length) task.checks = this.checks(task, tool.checks);
    if (
      files !== task.files.length + (task.moreFiles || 0) ||
      checks !== JSON.stringify(task.checks)
    )
      this.touch(live.date);
    // The count alone waits for the heartbeat of a turn that goes on.
    else if (!live.open) this.dirty.add(live.date);
  }
  /** The CLI shows a question of its own that only its terminal can answer. */
  asking(terminalId: string, sessionId: string, asking: NonNullable<Live["asking"]>) {
    const live = this.live.get(terminalId);
    if (!live || live.sessionId !== sessionId) return;
    live.asking = {
      text: line(asking.text, 400),
      options: asking.options.slice(0, 8).map((option) => line(option, 120)),
    };
    this.touch(live.date);
  }
  /** Another conversation is open in the terminal now. */
  session(terminalId: string, sessionId: string) {
    const live = this.live.get(terminalId);
    if (live?.open && live.sessionId !== sessionId)
      this.end(terminalId, live.sessionId, { stopped: true });
  }
  /** A turn ended. */
  end(
    terminalId: string,
    sessionId: string | undefined,
    { stopped = false, turn }: { stopped?: boolean; turn?: string } = {},
  ) {
    const live = this.live.get(terminalId);
    if (!live || live.sessionId !== sessionId) return;
    if (!live.open) {
      // Taken for over, as nothing showed it going. Its own word counts more.
      const task = live.by === "quiet" && turn && turn === live.turn ? this.task(live) : undefined;
      if (!task) return;
      this.reopen(live, task);
    }
    this.finish(terminalId, live, this.clock(), "stop", stopped);
    // Said and done: what goes on from here has another name.
    live.turn = undefined;
  }

  /** The one line an AI wrote about its work. */
  result(
    terminalId: string | undefined,
    result: Omit<DayResult, "at"> & { at?: number },
    from: { hostId: string; cwd: string; provider?: AgentProvider; tab?: string; sessionId?: string },
  ): DayTask | undefined {
    const at = Math.min(result.at ?? this.clock(), this.clock());
    const date = dayKey(at);
    if (date < this.before(dayKey(this.clock()), LOOK_BACK_DAYS)) return;
    // The task that was going then, or the last one before.
    const near = terminalId
      ? [date, this.before(date, 1)].flatMap((day) =>
          this.tasks(day)
            .filter(
              (task) =>
                task.terminalId === terminalId &&
                (task.spans[0]?.[0] ?? Infinity) <= at &&
                (day === date || task.open || (task.spans.at(-1)?.[1] ?? 0) >= dayBounds(date)[0]),
            )
            .slice(-1)
            .map((task) => ({ task, day })),
        )[0]
      : undefined;
    let { task, day } = near || { task: undefined, day: date };
    if (!task) {
      const terminal = terminalId ? this.terminal(terminalId) : undefined;
      task = {
        id: randomUUID().slice(0, 13),
        terminalId: terminalId || "",
        ...(from.sessionId ? { sessionId: from.sessionId } : {}),
        provider: from.provider || terminal?.agentKind || "claude",
        hostId: from.hostId,
        host: this.deps.hostName(from.hostId) || "",
        tab: line(from.tab || terminal?.title || "", 200),
        cwd: from.cwd,
        ask: "",
        more: [],
        spans: [[at, at, "work"]],
        open: false,
        files: [],
        checks: [],
        tools: 0,
      };
      this.tasks(day).push(task);
    }
    const saved: DayResult = {
      title: line(result.title, 200),
      text: line(result.text, 200),
      outcome: result.outcome,
      ...(result.number
        ? { number: { ...result.number, name: line(result.number.name, 200) } }
        : {}),
      at,
    };
    task.result = saved;
    this.touch(day);
    const number = saved.number;
    if (number && this.deps.exists)
      void this.deps
        .exists(task.hostId, number.evidence, from.cwd || task.cwd)
        .then((state) => {
          if (this.closed || state !== "missing") return;
          number.missing = true;
          this.touch(day);
        })
        .catch(() => undefined);
    return task;
  }

  /** A team finished a task or, as task "team", all it was for. There is no
   * terminal to watch, so the line is written when the work is over; work that
   * is finished again corrects its line. `worked` is when its members were at
   * it: between their turns a task only waits. `goal` is what the user asked
   * the team for: a task's own words are those of an AI. */
  record(
    entry: TeamRecord,
    worked: [from: number, to: number][] = [],
    goal = entry.taskId === "team" ? { text: entry.ask, at: entry.startedAt } : undefined,
  ) {
    if (this.closed) return;
    const end = Math.min(entry.endedAt, this.clock());
    // What went into the whole stands with its tasks already.
    const start = entry.taskId === "team" ? end : Math.min(entry.startedAt, end);
    const turns = joinSpans(
      worked.flatMap(([from, to]): [number, number][] => {
        const a = Math.max(from, start),
          b = Math.min(to, end);
        return a < b ? [[a, b]] : [];
      }),
    );
    const spans = turns.length ? turns : [[start, end] as [number, number]];
    const last = dayKey(end),
      first = dayKey(spans[0][0]);
    const date = first < this.before(last, LOOK_BACK_DAYS) ? last : first;
    const place = teamPlace(entry.teamId, entry.taskId);
    const tasks = this.tasks(date);
    const known = tasks.findIndex((task) => task.terminalId === place);
    const task: DayTask = {
      id: tasks[known]?.id || randomUUID().slice(0, 13),
      terminalId: place,
      team: entry.teamId,
      sessionId: teamChatId(entry.teamId),
      provider: entry.provider,
      hostId: entry.hostId,
      host: this.deps.hostName(entry.hostId) || "",
      tab: line(`팀 · ${entry.title}`, 200),
      cwd: entry.cwd,
      ask: goal ? line(goal.text, DAY_ASK_LIMIT) : "",
      askedAt: goal?.at,
      more: [],
      spans: spans.map(([from, to]) => [from, to, "work"]),
      open: false,
      result: {
        title: line((entry.taskId !== "team" && entry.ask.trim().split("\n")[0]) || entry.title, 60),
        text: gist(entry.result),
        outcome: entry.outcome,
        at: end,
      },
      files: [],
      checks: [],
      tools: 0,
    };
    this.files(task, entry.files);
    if (known < 0) tasks.push(task);
    else tasks[known] = task;
    this.touch(date);
  }

  // -- Turns ------------------------------------------------------------------

  private add(task: DayTask, said: string) {
    if (task.more.at(-1) !== said) task.more = [...task.more, said].slice(-MORE_LIMIT);
  }
  private files(task: DayTask, more: string[]) {
    const all = addFiles(task.files, more, task.cwd);
    // Beyond the list only the count goes on, so a name can count twice there.
    task.moreFiles =
      (task.moreFiles || 0) + Math.max(0, all.length - DAY_FILES_LIMIT) || undefined;
    task.files = all.slice(0, DAY_FILES_LIMIT);
  }
  private checks(task: DayTask, more: DayCheck[]) {
    return addChecks(
      task.checks,
      more.map((check) => ({ ...check, text: maskNoteSecrets(check.text) })),
    );
  }
  private begin(
    terminalId: string,
    event: DayPrompt & { ask: string; auto: boolean; prompt?: string; hooked: boolean },
    since = this.clock(),
  ) {
    const terminal = this.terminal(terminalId);
    if (!terminal || this.closed) return;
    this.keep();
    const date = dayKey(this.clock());
    const task: DayTask = {
      id: randomUUID().slice(0, 13),
      terminalId,
      sessionId: event.sessionId,
      provider: event.provider,
      hostId: terminal.hostId,
      host: this.deps.hostName(terminal.hostId) || "",
      tab: line(terminal.title, 200),
      cwd: event.cwd || terminal.cwd,
      ask: event.ask,
      more: [],
      ...(event.auto ? { auto: true } : {}),
      spans: [[since, this.clock(), "work"]],
      open: true,
      files: [],
      checks: [],
      tools: 0,
    };
    this.tasks(date).push(task);
    this.live.set(terminalId, {
      sessionId: event.sessionId,
      turn: event.turn,
      provider: event.provider,
      date,
      taskId: task.id,
      open: true,
      kind: "work",
      seenAt: this.clock(),
      endedAt: 0,
      hooked: event.hooked,
      prompt: event.prompt,
      toolsBefore: 0,
    });
    this.unannounced.delete(terminalId);
    this.touch(date);
    if (!task.ask) this.look(terminalId, 2 * RECORD_MS);
  }
  /** The same work goes on. Time that passed while it was only taken for
   * ended was work too. */
  private reopen(live: Live, task: DayTask) {
    const now = this.clock();
    const last = task.spans.at(-1);
    if (
      live.by === "quiet" &&
      live.provider !== "antigravity" &&
      last?.[2] === "work"
    )
      last[1] = now;
    else task.spans.push([now, now, "work"]);
    task.open = true;
    delete task.stopped;
    live.open = true;
    live.kind = "work";
    live.seenAt = now;
    live.toolsBefore = task.tools;
    live.prompt = undefined;
    live.unread = undefined;
    delete live.by;
    this.touch(live.date);
  }
  private extend(live: Live, at: number) {
    const task = live.open ? this.task(live) : undefined;
    const last = task?.spans.at(-1);
    if (!task || !last) return;
    if (task.hostId === "local" && at - last[1] > SLEEP_MS)
      task.spans.push([at, at, live.kind]);
    else last[1] = Math.max(last[0], at);
  }
  /** Working or waiting: a short wait counts as work. */
  private turnTo(live: Live, task: DayTask, kind: Live["kind"]) {
    if (live.kind === kind) return;
    const now = this.clock();
    this.extend(live, now);
    live.kind = kind;
    task.spans.push([now, now, kind]);
    this.tidy(task);
    if (kind === "work") delete live.asking;
    this.touch(live.date);
  }
  private tidy(task: DayTask) {
    const spans: DayTask["spans"] = [];
    for (const [index, [from, to, kind]] of task.spans.entries()) {
      const going = task.open && index === task.spans.length - 1;
      const as = kind === "wait" && !going && to - from < SHORT_WAIT_MS ? "work" : kind;
      const last = spans.at(-1);
      if (last && last[2] === as && from - last[1] < SHORT_WAIT_MS) last[1] = to;
      else spans.push([from, to, as]);
    }
    task.spans = spans;
  }
  private finish(
    terminalId: string,
    live: Live,
    at: number,
    by: NonNullable<Live["by"]>,
    stopped: boolean,
  ) {
    const task = this.task(live);
    this.extend(live, at);
    live.open = false;
    live.kind = "work";
    live.by = by;
    live.endedAt = at;
    delete live.asking;
    if (task) {
      task.open = false;
      if (stopped) task.stopped = true;
      else delete task.stopped;
      this.tidy(task);
      // Claude's hooks named the files and checks already.
      if (live.provider !== "claude" || !task.ask || by !== "stop")
        this.look(terminalId, RECORD_MS);
    }
    this.touch(live.date);
  }

  /** Compares the open turns with what the terminals show: on every change of
   * theirs, and every few seconds. */
  watch() {
    if (this.closed) return;
    this.keep();
    const now = this.clock();
    const terminals = new Map(this.deps.terminals().map((t) => [t.id, t]));
    const asked = new Set(
      this.deps
        .requests()
        .filter((request) => request.status === "pending")
        .map((request) => request.terminal.terminalId),
    );
    for (const [id, live] of this.live) {
      const terminal = terminals.get(id);
      if (!live.open) {
        if (!terminal && !this.today(live)) this.live.delete(id);
        continue;
      }
      const task = this.task(live);
      if (!task) {
        this.live.delete(id);
        continue;
      }
      if (!terminal || terminal.exited || !(terminal.agentKind || terminal.screenAgent)) {
        this.finish(id, live, live.seenAt, "gone", true);
        continue;
      }
      if (task.tab !== line(terminal.title, 200)) {
        task.tab = line(terminal.title, 200);
        this.touch(live.date);
      }
      const { working, waiting } = this.shows(terminal, live.provider, asked.has(id));
      this.turnTo(live, task, waiting ? "wait" : "work");
      if (working || waiting) live.seenAt = now;
      else if (live.provider === "antigravity")
        live.seenAt = Math.max(live.seenAt, this.deps.lastOutput(id) ?? 0);
      const quiet =
        live.provider === "claude" && terminal.agentState === "working"
          ? UNSEEN_MS
          : QUIET_MS[live.provider];
      if (now - live.seenAt > quiet)
        this.finish(id, live, live.seenAt, "quiet", true);
      else this.extend(live, now);
    }
    for (const terminal of terminals.values()) this.noticed(terminal, now);
    const questions = this.questions(terminals).map((question) => question.id).join();
    if (questions !== this.asked) {
      this.asked = questions;
      this.revision++;
      this.deps.changed?.();
    }
    if (now - this.beatAt >= HEARTBEAT_MS) {
      this.beatAt = now;
      for (const live of this.live.values()) if (live.open) this.dirty.add(live.date);
    }
    if (this.dirty.size && now - this.savedAt >= SAVE_MS && !this.saving) this.save();
  }
  private shows(terminal: TerminalInfo, provider: AgentProvider, asked: boolean) {
    // Claude has no hook for Esc, so what its hooks say is no proof.
    const working =
      !!terminal.screenWorking ||
      (provider !== "claude" && terminal.agentState === "working");
    return {
      working,
      waiting: asked || (terminal.agentState === "waiting" && !terminal.screenWorking),
    };
  }
  /** Work that no hook announced: a CLI without hooks, or one that woke up by
   * itself. */
  private noticed(terminal: TerminalInfo, now: number) {
    const id = terminal.id;
    const provider = terminal.agentKind || terminal.screenAgent;
    const live = this.live.get(id);
    if (!provider || terminal.exited || live?.open) {
      this.unannounced.delete(id);
      return;
    }
    const sessionId = terminal.agentSessionId || terminal.resumeThreadId;
    if (!this.shows(terminal, provider, false).working) {
      this.unannounced.delete(id);
      // A server's turn that ended while Harbor was away.
      if (
        live?.unread &&
        terminal.connectionState === "connected" &&
        live.sessionId === sessionId
      ) {
        live.unread = undefined;
        this.look(id, RECORD_MS);
      }
      return;
    }
    const since = this.unannounced.get(id);
    if (since === undefined) {
      this.unannounced.set(id, now);
      return;
    }
    if (now - since < BEGIN_MS) return;
    this.unannounced.delete(id);
    const task = this.task(live);
    if (live && task && live.hooked && live.sessionId === sessionId && this.today(live))
      this.reopen(live, task);
    else
      this.begin(
        id,
        { sessionId: sessionId || "", provider, ask: "", auto: false, hooked: false },
        since,
      );
  }

  // -- The CLI's own record -----------------------------------------------------

  private look(terminalId: string, delay: number, again = true) {
    if (this.closed) return;
    const live = this.live.get(terminalId);
    if (!live?.sessionId) return;
    const { taskId, date, provider, sessionId, prompt, toolsBefore } = live;
    const timer = setTimeout(() => {
      this.later.delete(timer);
      // One at a time: a server allows only a few commands at once.
      this.reads = this.reads.then(async () => {
        const task = this.tasks(date).find((t) => t.id === taskId);
        if (!task || this.closed) return;
        try {
          const items = await this.deps.read(task.hostId, provider, sessionId);
          if (!this.closed)
            this.learn(terminalId, date, taskId, turnWork(items, prompt), toolsBefore);
        } catch {
          if (again) this.look(terminalId, RETRY_MS, false);
        }
      });
    }, delay);
    timer.unref?.();
    this.later.add(timer);
  }
  /** What a record said about a turn. */
  private learn(
    terminalId: string,
    date: string,
    taskId: string,
    work: ReturnType<typeof turnWork>,
    toolsBefore: number,
  ) {
    const tasks = this.tasks(date);
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    this.files(task, work.files);
    task.checks = this.checks(task, work.checks);
    task.tools = Math.max(task.tools, toolsBefore + work.tools);
    if (!task.open) {
      if (work.status === "completed") delete task.stopped;
      else if (work.status === "failed" || work.status === "interrupted")
        task.stopped = true;
    }
    if (!task.ask) {
      const ask = work.ask ? line(classifyUserMessage(work.ask).text, DAY_ASK_LIMIT) : "";
      const before = tasks
        .slice(0, tasks.indexOf(task))
        .filter((t) => t.terminalId === terminalId && t.sessionId === task.sessionId)
        .at(-1);
      if (before && (work.generated || goesOn(ask))) this.join(terminalId, before, task, ask);
      else if (ask) task.ask = ask;
    }
    this.touch(date);
  }
  /** What looked like a new task was only a go-ahead for the one before. */
  private join(terminalId: string, before: DayTask, task: DayTask, said: string) {
    if (said) this.add(before, said);
    before.spans.push(...task.spans);
    before.open = task.open;
    if (task.stopped) before.stopped = true;
    else delete before.stopped;
    before.result = task.result || before.result;
    this.files(before, task.files);
    before.checks = addChecks(before.checks, task.checks);
    before.tools += task.tools;
    this.tidy(before);
    const live = this.live.get(terminalId);
    if (live?.taskId === task.id) live.taskId = before.id;
    const tasks = this.tasks(live?.date || dayKey(task.spans[0][0]));
    const index = tasks.indexOf(task);
    if (index >= 0) tasks.splice(index, 1);
  }

  // -- Views ----------------------------------------------------------------------

  private questions(terminals: Map<string, TerminalInfo>): DayQuestion[] {
    const group = (hostId: string | undefined, cwd: string, sessionId?: string) =>
      (hostId && this.deps.project(hostId, cwd, sessionId)?.name) || folderName(cwd);
    const requests = this.deps.requests().filter((request) => request.status === "pending");
    const found = requests.map((request): DayQuestion => {
      const id = request.terminal.terminalId || "";
      const terminal = terminals.get(id);
      return {
        id: request.id,
        terminalId: id,
        ...(terminal?.agentKind ? { provider: terminal.agentKind } : {}),
        tab: terminal?.title || request.terminal.title,
        group: group(
          request.terminal.hostId,
          terminal?.cwd || request.terminal.cwd || "",
          terminal?.agentSessionId,
        ),
        title: request.permission ? request.title : request.question || request.title,
        ...(request.permission
          ? {
              detail:
                request.permission.command || request.permission.detail || request.question,
            }
          : {}),
        since: request.createdAt,
        requestId: request.id,
        options: request.options,
        ...(request.multi ? { multi: true } : {}),
        free: request.kind === "question",
      };
    });
    const now = this.clock();
    const answered = this.deps
      .requests()
      .filter((request) => Math.abs(now - (request.answeredAt ?? 0)) < ANSWERED_MS);
    for (const [id, live] of this.live) {
      const terminal = terminals.get(id);
      if (
        !live.open ||
        live.kind !== "wait" ||
        !terminal ||
        [...requests, ...answered].some((request) => request.terminal.terminalId === id)
      )
        continue;
      found.push({
        id: `terminal:${id}`,
        terminalId: id,
        provider: live.provider,
        tab: terminal.title,
        group: group(terminal.hostId, terminal.cwd, live.sessionId),
        title: live.asking?.text || "터미널에서 답을 기다립니다.",
        since: this.task(live)?.spans.at(-1)?.[0] ?? live.seenAt,
        options: (live.asking?.options || []).map((label, index) => ({
          id: String(index),
          label,
        })),
        free: false,
      });
    }
    return found.sort((a, b) => a.since - b.since);
  }
  summary(): DaySummary {
    const terminals = new Map(this.deps.terminals().map((t) => [t.id, t]));
    const open = [...this.live.values()].filter((live) => live.open);
    return {
      revision: this.revision,
      questions: this.questions(terminals).length,
      working: open.filter((live) => live.kind === "work").length,
    };
  }
  view(date?: string): DayView {
    const now = this.clock(),
      today = dayKey(now);
    const day = date && DATE.test(date) && date <= today ? date : today;
    const [from, to] = dayBounds(day);
    return {
      date: day,
      today,
      now,
      from,
      to,
      revision: this.revision,
      days: this.dates().filter((d) => d !== day),
      questions: this.questions(new Map(this.deps.terminals().map((t) => [t.id, t]))),
      tasks: this.between(day, from, to).map(({ files, ...task }) => ({
        ...task,
        files: task.team ? files.map((file) => teamFile(task.team!, file)) : files,
      })),
    };
  }
  /** A day in a few words, for the list of days: its results, the longest
   * work first. */
  brief(date: string): { line: string; worked: number } | undefined {
    const known = this.briefs.get(date);
    if (known) return known;
    let tasks: DayTaskView[];
    try {
      tasks = this.between(date, ...dayBounds(date));
    } catch {
      // Another program holds the file: only this day is missing, for now.
      return;
    }
    if (!tasks.length) return;
    const long = [...tasks].sort((a, b) => daySpent(b.spans) - daySpent(a.spans));
    const titles = long.map(dayTaskName).filter(Boolean);
    const brief = {
      line: titles.slice(0, 3).join(", ") || `시킨 일 ${tasks.length}개`,
      worked: spanTime(
        tasks.flatMap((task) =>
          task.spans.flatMap(([from, to, kind]): [number, number][] => (kind === "work" ? [[from, to]] : [])),
        ),
      ),
    };
    // Running work still grows.
    if (!tasks.some((task) => task.open)) this.briefs.set(date, brief);
    return brief;
  }
  /** What was going on between two moments that begin on `day`, each task
   * with only that part of its time, and a team as one. */
  between(day: string, from: number, to: number): DayTaskView[] {
    const now = this.clock();
    const terminals = new Map(this.deps.terminals().map((t) => [t.id, t]));
    const open = new Map(
      [...this.live.values()].flatMap((live) => (live.open ? [[live.taskId, live]] : [])),
    );
    const found: { task: TeamWork; spans: DayTask["spans"] }[] = [];
    const teams = new Map<string, DayTask[]>();
    const last = dayKey(to - 1);
    const days = Array.from({ length: LOOK_BACK_DAYS + 1 }, (_, n) =>
      this.before(day, LOOK_BACK_DAYS - n),
    );
    // Hours that run over midnight have two dates.
    if (last > day) days.push(last);
    for (const date of days)
      for (const task of this.tasks(date)) {
        const live = open.get(task.id);
        const spans = task.spans.flatMap(([start, end, kind], index): DayTask["spans"] => {
          const going = live && index === task.spans.length - 1;
          const a = Math.max(start, from),
            b = Math.min(going ? now : end, to);
          return a < b || (date >= day && a <= b) ? [[a, b, kind]] : [];
        });
        if (!spans.length) continue;
        if (task.team) teams.set(task.team, [...(teams.get(task.team) || []), { ...task, spans }]);
        else found.push({ task, spans });
      }
    for (const task of [...teams.values()].map(teamWork)) found.push({ task, spans: task.spans });
    return found
      .map(({ task, spans }): DayTaskView => {
        const live = open.get(task.id);
        const project = this.deps.project(task.hostId, task.cwd, task.sessionId);
        const terminal = terminals.get(task.terminalId);
        const doing = live && this.deps.doing?.(task.terminalId);
        return {
          ...task,
          spans,
          tab: terminal?.title || task.tab,
          group: project?.name || folderName(task.cwd),
          ...(project ? { projectId: project.id } : {}),
          state: this.state(task, live),
          talk:
            !live &&
            !task.team &&
            !task.result &&
            !task.files.length &&
            !task.checks.length &&
            daySpent(task.spans) < TALK_MS,
          live:
            !!terminal &&
            !terminal.exited &&
            (!terminal.agentSessionId || terminal.agentSessionId === task.sessionId),
          ...(doing ? { doing } : {}),
        };
      })
      .sort((a, b) => a.spans[0][0] - b.spans[0][0]);
  }
  private state(task: TeamWork, live?: Live): DayState {
    if (live) return live.kind === "wait" ? "waiting" : "working";
    // A line from before the last turn does not say how that one ended.
    const last = task.parts?.at(-1)?.at ?? task.spans.at(-1)?.[0] ?? 0;
    if (!(task.result && task.result.at >= last)) {
      if (task.stopped) return "stopped";
      // A team is over when it says how it ended.
      if (task.team) return "working";
    }
    return task.result?.outcome || "ended";
  }
}
