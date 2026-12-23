import { execFile } from "node:child_process";
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  cliKinds,
  cliNames,
  defaultCliUpdateSettings,
  inUpdateWindow,
  updateNight,
  type CliInstallMethod,
  type CliInstallView,
  type CliKind,
  type CliUpdateEvent,
  type CliUpdateReport,
  type CliUpdateSettings,
  type CliUpdateView,
} from "../shared/cli-updates.js";
import { findAntigravity } from "./antigravity.js";
import type { LocalSessionRecord } from "./local-sessions.js";

const exec = promisify(execFile);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A release is installed once it has been out this long. */
export const RELEASE_AGE = DAY;
/** A conversation counts as left alone after this long without typing… */
export const INPUT_QUIET = 15 * MINUTE;
/** …and this long without screen output. */
export const OUTPUT_QUIET = 10 * MINUTE;
/** Harbor tries to install one version at most this often a night. */
const INSTALL_ATTEMPTS = 2;
/** So long an install waits for the running turns of teams to end. No new
 * ones start meanwhile, so this happens once a night for each CLI. */
export const TEAM_WAIT = 15 * MINUTE;

export interface CliInstall {
  kind: CliKind;
  method: CliInstallMethod;
  /** Every path, in lower case, a running process of this install shows. */
  paths: string[];
  version: string;
  /** When this version arrived on disk. A CLI started earlier runs an
   * older one. */
  installedAt: number;
  npm?: { prefix: string; name: string };
}

export interface ProcessRow {
  pid: number;
  ppid: number;
  path: string;
  started: number;
}

export interface AgentSession {
  id: string;
  title: string;
  kind: string;
  sessionId: string;
  pid?: number;
  state?: "working" | "idle" | "waiting";
  working: boolean;
  /** The CLI's own jobs run in the background: closing it would end them. */
  jobs?: boolean;
  lastInput: number;
  lastOutput: number;
}

/** Harbor's side: its terminals, notices and work in progress. */
export interface CliUpdateHost {
  sessions(): AgentSession[];
  promptInput(id: string): Promise<"empty" | "draft" | "unknown">;
  suspend(id: string, note: string): Promise<LocalSessionRecord | undefined>;
  resume(id: string, plan: LocalSessionRecord, note?: string): Promise<boolean>;
  /** Other Harbor work uses this terminal now (a research lab turn). */
  busy(id: string): boolean;
  notify(report: CliUpdateReport): void;
  /** Members of teams run this CLI on this PC without a terminal: the pids of
   * the programs that carry their turns now. No new turn starts while
   * `replacing` names the CLI. */
  teamTurns?(kind: CliKind): number[];
}

/** The PC's side: installs, releases and processes. */
export interface CliSystem {
  inspect(kind: CliKind): Promise<CliInstall | undefined>;
  /** The newest release out for RELEASE_AGE, whether or not it is newer. */
  release(install: CliInstall, now: number): Promise<string | undefined>;
  install(install: CliInstall, version: string): Promise<void>;
  processes(): Promise<ProcessRow[]>;
  /** Without running the CLI: how it is installed, if found. */
  quickMethod?(kind: CliKind): CliInstallMethod | undefined;
}

/** Why an install cannot be now, and what has to happen before it can. */
interface Refusal {
  why: string;
  first: string;
}

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const settingsSchema = z
  .object({
    enabled: z.boolean(),
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(0).max(23),
    kinds: z.object({
      codex: z.boolean(),
      claude: z.boolean(),
      antigravity: z.boolean(),
    }),
  })
  .strict();
const kind = z.enum(cliKinds);
const eventSchema = z.object({
  at: z.number(),
  kind,
  type: z.enum([
    "updated",
    "update-failed",
    "rolled-back",
    "restarted",
    "restart-failed",
    "deferred",
  ]),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  terminalId: z.string().max(80).optional(),
  title: z.string().max(200).optional(),
  detail: z.string().max(500).optional(),
});
const stateSchema = z.object({
  settings: settingsSchema.optional(),
  /** The version before Harbor's last update, per CLI. */
  previous: z.partialRecord(kind, version).default({}),
  /** A version the user rolled back from: not installed again. */
  held: z.partialRecord(kind, version).default({}),
  /** When Harbor itself installed the current version. */
  installed: z
    .partialRecord(kind, z.object({ version, at: z.number() }))
    .default({}),
  report: z
    .object({ night: z.string().max(10), events: z.array(eventSchema).max(200) })
    .optional(),
});
type State = z.infer<typeof stateSchema>;

export function compareVersions(a: string, b: string) {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if ((x[i] || 0) !== (y[i] || 0)) return Math.sign((x[i] || 0) - (y[i] || 0));
  return 0;
}

/** From npm publish times: the newest plain release out for `age`, never
 * past the `latest` tag (a withdrawn release can leave newer ones). */
export function agedRelease(
  times: Record<string, string>,
  latest: string,
  now: number,
  age = RELEASE_AGE,
) {
  let best: string | undefined;
  for (const [candidate, at] of Object.entries(times)) {
    if (!/^\d+\.\d+\.\d+$/.test(candidate)) continue;
    const published = Date.parse(at);
    if (!Number.isFinite(published) || now - published < age) continue;
    if (compareVersions(candidate, latest) > 0) continue;
    if (!best || compareVersions(candidate, best) > 0) best = candidate;
  }
  return best;
}

/** The earliest-started process of `install` under a terminal's process. */
export function cliProcess(
  rows: ProcessRow[],
  root: number | undefined,
  install: Pick<CliInstall, "paths">,
) {
  if (!root) return;
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows)
    children.set(row.ppid, [...(children.get(row.ppid) || []), row]);
  const started = new Map([
    [root, rows.find((row) => row.pid === root)?.started ?? 0],
  ]);
  const queue = [root];
  let found: ProcessRow | undefined;
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of children.get(parent) || []) {
      // A child started before its "parent" has a recycled parent pid.
      if (
        started.has(child.pid) ||
        child.started < 0 ||
        child.started < started.get(parent)!
      )
        continue;
      started.set(child.pid, child.started);
      queue.push(child.pid);
      if (
        install.paths.includes(child.path.toLowerCase()) &&
        (!found || child.started < found.started)
      )
        found = child;
    }
  }
  return found;
}

/** Each running process of `install`, with the terminal it runs under. */
export function processOwners(
  rows: ProcessRow[],
  install: Pick<CliInstall, "paths">,
  roots: Map<number, string>,
) {
  const parents = new Map(rows.map((row) => [row.pid, row]));
  return rows
    .filter((row) => install.paths.includes(row.path.toLowerCase()))
    .map((row) => {
      let current: ProcessRow | undefined = row;
      const seen = new Set<number>();
      while (current && !seen.has(current.pid)) {
        seen.add(current.pid);
        const owner = roots.get(current.ppid);
        if (owner) return { row, owner };
        const parent = parents.get(current.ppid);
        // A parent started after its child is a recycled pid.
        current = parent && parent.started <= current.started ? parent : undefined;
      }
      return { row, owner: undefined };
    });
}

export class CliUpdates {
  private state: State;
  private timer?: ReturnType<typeof setInterval>;
  private startup?: ReturnType<typeof setTimeout>;
  private running = false;
  /** The CLI whose files are replaced now, or as soon as the running turns of
   * teams have ended. */
  replacing?: CliKind;
  /** Started by the desktop app on its own data; otherwise nothing runs. */
  private active = false;
  private installs = new Map<CliKind, CliInstall | null>();
  /** Per night: install attempts, release checks, deferred terminals. */
  private nightly = {
    night: "",
    attempts: new Map<CliKind, number>(),
    releases: new Map<CliKind, string | null>(),
    deferred: new Set<string>(),
    /** CLIs for which teams were asked to pause already. */
    teams: new Set<CliKind>(),
  };

  constructor(
    private readonly file: string,
    private readonly host: CliUpdateHost,
    private readonly system: CliSystem,
    private readonly clock: () => Date = () => new Date(),
  ) {
    let loaded: State | undefined;
    try {
      if (existsSync(file))
        loaded = stateSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      /* A damaged file starts over with the defaults. */
    }
    this.state = loaded || stateSchema.parse({});
  }

  get settings(): CliUpdateSettings {
    return this.state.settings || defaultCliUpdateSettings;
  }

  /** Turns updates on without the schedule. The backend calls this before it
   * reopens the last run's terminals, so they start with the same
   * environment as terminals opened later. */
  activate() {
    this.active = true;
  }

  start(intervalMs = 10 * MINUTE) {
    this.stop();
    this.activate();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
    // Learn the installs for the view and the environment, off the startup path.
    this.startup = setTimeout(() => {
      void this.refresh().then(() => this.tick());
    }, 5_000);
    this.startup.unref?.();
  }

  stop() {
    this.active = false;
    clearInterval(this.timer);
    clearTimeout(this.startup);
  }

  /** Environment for CLIs Harbor starts: Claude Code's own updater stays
   * off while Harbor installs its updates. */
  environment(): NodeJS.ProcessEnv {
    return this.manages("claude") ? { DISABLE_AUTOUPDATER: "1" } : {};
  }

  private manages(kind: CliKind) {
    if (!this.active || !this.settings.enabled || !this.settings.kinds[kind]) return false;
    const install = this.installs.get(kind);
    // Terminals restored at startup open before the first inspection.
    const method =
      install === undefined ? this.system.quickMethod?.(kind) : install?.method;
    return !!method && method !== "self";
  }

  view(): CliUpdateView {
    return {
      settings: this.settings,
      installs: cliKinds.map((kind): CliInstallView => {
        const install = this.installs.get(kind);
        const previous = this.state.previous[kind];
        return install
          ? {
              kind,
              found: true,
              version: install.version,
              method: install.method,
              managed: install.method !== "self",
              ...(previous && install.method !== "self"
                ? { previousVersion: previous }
                : {}),
            }
          : { kind, found: false, managed: false };
      }),
      ...(this.state.report ? { report: this.state.report } : {}),
      running: this.running,
      active: this.active,
    };
  }

  async refresh() {
    for (const kind of cliKinds) {
      try {
        this.installs.set(kind, (await this.system.inspect(kind)) || null);
      } catch {
        this.installs.set(kind, null);
      }
    }
    return this.view();
  }

  update(settings: CliUpdateSettings) {
    this.state.settings = settingsSchema.parse(settings);
    this.save();
    return this.view();
  }

  /** One pass when the window is open; never two at once. */
  async tick() {
    const now = this.clock();
    if (this.running || !this.settings.enabled || !inUpdateWindow(this.settings, now))
      return;
    await this.exclusive(() => this.pass(now));
  }

  /** Installs the version before Harbor's last update, now, or says why not. */
  async rollback(kind: CliKind) {
    if (this.running)
      throw new Error("지금 업데이트하고 있습니다. 끝난 뒤 다시 눌러 주세요.");
    const version = await this.exclusive(async () => {
      const install = await this.system.inspect(kind);
      this.installs.set(kind, install || null);
      const previous = this.state.previous[kind];
      if (!install || install.method === "self" || !previous)
        throw new Error("되돌릴 이전 버전이 없습니다.");
      const night = updateNight(this.settings, this.clock());
      const result = await this.installVersion(install, previous, night, true);
      if (!result.ok)
        throw new Error(result.detail || "이전 버전을 설치하지 못했습니다.");
      this.state.held[kind] = install.version;
      delete this.state.previous[kind];
      this.save();
      await this.reopen(kind, night);
      return previous;
    });
    return { version, view: this.view() };
  }

  /** One update at a time: both callers look at `running` first. */
  private async exclusive<T>(work: () => Promise<T>) {
    this.running = true;
    try {
      return await work();
    } finally {
      this.running = false;
    }
  }

  private async pass(now: Date) {
    const night = updateNight(this.settings, now);
    if (this.nightly.night !== night)
      this.nightly = {
        night,
        attempts: new Map(),
        releases: new Map(),
        deferred: new Set(),
        teams: new Set(),
      };
    for (const kind of cliKinds) {
      if (!this.settings.kinds[kind]) continue;
      try {
        await this.passFor(kind, now, night);
      } catch {
        // One CLI's failure (a process list, a registry) leaves the others.
      }
    }
  }

  private async passFor(kind: CliKind, now: Date, night: string) {
    let install: CliInstall | undefined;
    try {
      install = await this.system.inspect(kind);
    } catch {
      install = undefined;
    }
    this.installs.set(kind, install || null);
    if (!install) return;
    if (install.method !== "self") {
      const target = await this.release(install, now.getTime());
      const held = this.state.held[kind];
      const attempts = this.nightly.attempts.get(kind) || 0;
      if (
        target &&
        compareVersions(target, install.version) > 0 &&
        (!held || compareVersions(target, held) > 0) &&
        attempts < INSTALL_ATTEMPTS
      ) {
        const result = await this.installVersion(install, target, night);
        if (!result.deferred) this.nightly.attempts.set(kind, attempts + 1);
      }
    }
    await this.reopen(kind, night);
  }

  private async release(install: CliInstall, now: number) {
    const known = this.nightly.releases.get(install.kind);
    if (known !== undefined) return known || undefined;
    try {
      const found = await this.system.release(install, now);
      this.nightly.releases.set(install.kind, found || null);
      return found;
    } catch {
      return undefined; // Offline: the next pass asks again.
    }
  }

  /** Waits for the running turns of teams, which end by themselves. */
  private async teamsRest(kind: CliKind) {
    const turns = () => this.host.teamTurns?.(kind).length;
    if (!turns()) return;
    this.nightly.teams.add(kind);
    const until = Date.now() + TEAM_WAIT;
    while (this.active && turns() && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 2_000));
  }

  /** When the installed version arrived: on disk, or when Harbor installed
   * it (a version reinstalled from an older folder keeps its old date). */
  private arrived(install: CliInstall) {
    const own = this.state.installed[install.kind];
    return own?.version === install.version
      ? Math.max(own.at, install.installedAt)
      : install.installedAt;
  }

  /** A conversation is reopened only when nobody uses it: no turn, no job in
   * the background, no approval, nothing typed and unsent, and quiet for a
   * while. */
  private async ready(session: AgentSession) {
    const now = Date.now();
    if (this.host.busy(session.id)) return "다른 작업에 쓰이는 중";
    if (
      session.working ||
      session.state === "working" ||
      session.state === "waiting"
    )
      return "작업 중";
    if (session.jobs) return "백그라운드 작업 중";
    if (now - session.lastInput < INPUT_QUIET) return "최근 입력";
    if (now - session.lastOutput < OUTPUT_QUIET) return "최근 출력";
    const input = await this.host.promptInput(session.id);
    if (input === "draft") return "보내지 않은 입력";
    if (input === "unknown") return "입력창이 보이지 않음";
    return "";
  }

  /** The open conversations that run this install, and why its files cannot
   * be replaced now. */
  private async inUse(
    install: CliInstall,
    waitsForTeams = false,
  ): Promise<{ users: AgentSession[]; refusal?: Refusal }> {
    const sessions = this.host
      .sessions()
      .filter((s) => s.pid && s.kind === install.kind);
    const turns = this.host.teamTurns?.(install.kind) || [];
    const roots = new Map([
      ...sessions.map((s): [number, string] => [s.pid!, s.id]),
      ...turns.map((pid): [number, string] => [pid, "team"]),
    ]);
    const owners = processOwners(await this.system.processes(), install, roots);
    const users = sessions.filter((s) => owners.some((o) => o.owner === s.id));
    const refuse = (why: string, first: string) => ({ users, refusal: { why, first } });
    if (!waitsForTeams && owners.some((o) => o.owner === "team"))
      return refuse("팀이 일하고 있어", "팀 화면에서 멈춤을 누르고 하던 차례가 끝나야");
    if (owners.some((o) => !o.owner))
      return refuse(
        `Harbor 밖에서 실행 중인 ${cliNames[install.kind]}가 있어`,
        "그 프로그램을 끝내야",
      );
    for (const session of users) {
      const reason = await this.ready(session);
      if (reason)
        return refuse(
          `"${session.title}" 대화(${reason})가 끝나지 않아`,
          "그 대화가 쉬거나 탭을 닫아야",
        );
    }
    return { users };
  }

  /** npm replaces the files in place: no process of this install may run. The
   * teams stand still for that only when nothing else is in the way. */
  private async installVersion(
    install: CliInstall,
    target: string,
    night: string,
    rollback = false,
  ): Promise<{ ok: boolean; deferred?: boolean; detail?: string }> {
    const { kind } = install;
    if (install.method !== "npm")
      return this.replace(install, target, night, rollback, []);
    const refuse = ({ why, first }: Refusal) => {
      if (rollback) return { ok: false, detail: `${why}, ${first} 되돌릴 수 있습니다.` };
      const events: CliUpdateEvent[] = [];
      this.deferOnce(night, events, `install:${kind}`, {
        kind,
        type: "deferred",
        to: target,
        detail: `${why} ${target} 설치를 미뤘습니다.`,
      });
      this.append(night, events);
      return { ok: false, deferred: true };
    };
    // Once a night. Who rolls back is asked to pause the team instead.
    const waitsForTeams = !rollback && !this.nightly.teams.has(kind);
    const before = await this.inUse(install, waitsForTeams);
    if (before.refusal) return refuse(before.refusal);
    this.replacing = kind;
    try {
      if (waitsForTeams) await this.teamsRest(kind);
      const { users, refusal } = await this.inUse(install);
      if (refusal) return refuse(refusal);
      return await this.replace(install, target, night, rollback, users);
    } finally {
      this.replacing = undefined;
    }
  }

  /** Closes these conversations, installs `target` and opens them again. */
  private async replace(
    install: CliInstall,
    target: string,
    night: string,
    rollback: boolean,
    users: AgentSession[],
  ) {
    const name = cliNames[install.kind];
    const events: CliUpdateEvent[] = [];
    const record = (event: Omit<CliUpdateEvent, "at" | "kind">) =>
      events.push({ at: Date.now(), kind: install.kind, ...event });
    const stopped: {
      session: AgentSession;
      plan: LocalSessionRecord;
    }[] = [];
    const finish = async (ok: boolean, detail?: string) => {
      for (const { session, plan } of stopped) {
        const reopened = await this.resume(
          session.id,
          plan,
          ok
            ? `${name} ${target}(으)로 이 대화를 다시 엽니다.`
            : `${name}를 업데이트하지 못해 ${install.version} 그대로 대화를 다시 엽니다.`,
        );
        record({
          type: reopened ? "restarted" : "restart-failed",
          to: ok ? target : install.version,
          terminalId: session.id,
          title: session.title,
        });
      }
      this.append(night, events);
      return { ok, detail };
    };
    for (const session of users) {
      const plan = await this.suspend(
        session.id,
        `${name} ${target} 설치를 위해 이 대화를 잠시 닫습니다.`,
      );
      if (plan) stopped.push({ session, plan });
      else {
        const detail = `"${session.title}" 대화를 닫지 못해 ${target}을(를) 설치하지 않았습니다.`;
        record({ type: "update-failed", from: install.version, to: target, detail });
        return finish(false, detail);
      }
    }
    if (install.method === "npm") {
      let left = 0;
      for (let attempt = 0; attempt < 5; attempt++) {
        left = processOwners(await this.system.processes(), install, new Map())
          .length;
        if (!left) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (left) {
        const detail = `${name} 프로세스가 끝나지 않아 ${target}을(를) 설치하지 못했습니다.`;
        record({ type: "update-failed", from: install.version, to: target, detail });
        return finish(false, detail);
      }
    }
    let detail: string | undefined;
    try {
      await this.system.install(install, target);
      const after = await this.system.inspect(install.kind);
      this.installs.set(install.kind, after || null);
      if (after?.version !== target)
        detail = `설치 후 버전이 ${after?.version || "확인되지 않음"}입니다.`;
    } catch (error) {
      detail = (error as Error).message.split("\n")[0].slice(0, 300);
    }
    if (detail) {
      record({ type: "update-failed", from: install.version, to: target, detail });
      return finish(false, detail);
    }
    // A preview such as 2.2.0-beta.1 cannot be saved, nor be gone back to.
    if (!rollback && version.safeParse(install.version).success)
      this.state.previous[install.kind] = install.version;
    this.state.installed[install.kind] = { version: target, at: Date.now() };
    this.save();
    record({
      type: rollback ? "rolled-back" : "updated",
      from: install.version,
      to: target,
    });
    return finish(true);
  }

  /** Reopens each idle conversation that runs an older version than the
   * one installed now. */
  private async reopen(kind: CliKind, night: string) {
    const install = this.installs.get(kind);
    if (!install) return;
    const name = cliNames[kind];
    const arrived = this.arrived(install);
    const sessions = this.host.sessions().filter((s) => s.kind === kind);
    if (!sessions.length) return;
    const rows = await this.system.processes();
    const events: CliUpdateEvent[] = [];
    for (const session of sessions) {
      const running = cliProcess(rows, session.pid, install);
      // Not this install's CLI, or started after the version arrived.
      if (!running || running.started >= arrived) continue;
      const reason = await this.ready(session);
      if (reason) {
        this.deferOnce(night, events, `reopen:${session.id}:${install.version}`, {
          kind,
          type: "deferred",
          to: install.version,
          terminalId: session.id,
          title: session.title,
          detail: `${reason}이라 다음 확인 때 다시 엽니다.`,
        });
        continue;
      }
      const plan = await this.suspend(
        session.id,
        `${name} ${install.version}(으)로 다시 열기 위해 이 대화를 잠시 닫습니다.`,
      );
      if (!plan) continue;
      const reopened = await this.resume(session.id, plan);
      events.push({
        at: Date.now(),
        kind,
        type: reopened ? "restarted" : "restart-failed",
        to: install.version,
        terminalId: session.id,
        title: session.title,
      });
    }
    this.append(night, events);
  }

  /** Harbor's side never stops a pass half way: a failure is "not done". */
  private async suspend(id: string, note: string) {
    try {
      return await this.host.suspend(id, note);
    } catch {
      return undefined;
    }
  }
  private async resume(id: string, plan: LocalSessionRecord, note?: string) {
    try {
      return await this.host.resume(id, plan, note);
    } catch {
      return false;
    }
  }

  private deferOnce(
    night: string,
    events: CliUpdateEvent[],
    key: string,
    event: Omit<CliUpdateEvent, "at">,
  ) {
    if (this.nightly.night === night && this.nightly.deferred.has(key)) return;
    if (this.nightly.night === night) this.nightly.deferred.add(key);
    events.push({ at: Date.now(), ...event });
  }

  private append(night: string, events: CliUpdateEvent[]) {
    if (!events.length) return;
    const report =
      this.state.report?.night === night
        ? this.state.report
        : { night, events: [] as CliUpdateEvent[] };
    report.events = [...report.events, ...events].slice(-200);
    this.state.report = report;
    this.save();
    if (events.some((event) => event.type !== "deferred"))
      this.host.notify(report);
  }

  private save() {
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.state, null, 2));
    renameSync(temporary, this.file);
  }
}

/** The notice body for a night's report. */
export function reportSummary(report: CliUpdateReport) {
  const parts: string[] = [];
  const latest = new Map<CliKind, CliUpdateEvent>();
  for (const event of report.events)
    if (["updated", "rolled-back", "update-failed"].includes(event.type))
      latest.set(event.kind, event);
  for (const event of latest.values())
    parts.push(
      event.type === "update-failed"
        ? `${cliNames[event.kind]} ${event.to} 설치 실패`
        : `${cliNames[event.kind]} ${event.from} → ${event.to}`,
    );
  const final = new Map<string, CliUpdateEvent>();
  for (const event of report.events)
    if (event.terminalId) final.set(event.terminalId, event);
  const outcomes = [...final.values()];
  const count = (type: CliUpdateEvent["type"]) =>
    outcomes.filter((event) => event.type === type).length;
  if (count("restarted"))
    parts.push(`대화 ${count("restarted")}개를 새 버전으로 다시 열었습니다`);
  if (count("restart-failed"))
    parts.push(`${count("restart-failed")}개 탭은 다시 열지 못했습니다`);
  if (count("deferred"))
    parts.push(`사용 중인 대화 ${count("deferred")}개는 다음 밤에 다시 시도합니다`);
  return parts.join(" · ") || "변경 사항이 없습니다.";
}

// ---------------------------------------------------------------------------
// This PC (Windows): installs, releases, processes.

function birth(path: string) {
  const stat = statSync(path);
  // Copies keep their write time; a new file or folder gets a new birth time.
  return Math.max(stat.birthtimeMs || 0, stat.mtimeMs || 0);
}

function lower(path: string) {
  return path.replace(/\//g, "\\").toLowerCase();
}

/** The command PowerShell's Get-Command -CommandType Application finds. */
export function findCommand(name: string, env = process.env) {
  if (isAbsolute(name)) return existsSync(name) ? name : undefined;
  const key =
    Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  const extensions = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  for (const directory of (env[key] || "").split(delimiter)) {
    const dir = directory.replace(/^"|"$/g, "");
    if (!dir || !isAbsolute(dir)) continue;
    for (const extension of extensions) {
      const file = join(dir, name + extension.toLowerCase());
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        /* next */
      }
    }
  }
}

async function versionOf(file: string) {
  const { stdout } = await exec(file, ["--version"], {
    windowsHide: true,
    timeout: 20_000,
  });
  return /(\d+\.\d+\.\d+)/.exec(stdout)?.[1];
}

function npmPackage(prefix: string, name: string) {
  const root = join(prefix, "node_modules", ...name.split("/"));
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    return typeof pkg.version === "string"
      ? { root, version: pkg.version as string, at: birth(join(root, "package.json")) }
      : undefined;
  } catch {
    return undefined;
  }
}

export async function inspectInstall(
  kind: CliKind,
  codexPath?: string,
): Promise<CliInstall | undefined> {
  if (process.platform !== "win32") return;
  if (kind === "antigravity") {
    const exe = findAntigravity();
    if (!exe) return;
    const found = await versionOf(exe);
    if (!found) return;
    return {
      kind,
      method: "self",
      paths: [...new Set([lower(exe), lower(realpathSync(exe))])],
      version: found,
      installedAt: birth(realpathSync(exe)),
    };
  }
  const command = findCommand(kind === "codex" ? codexPath || "codex" : "claude");
  if (!command) return;
  const name = kind === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
  const shim = /\.(cmd|bat)$/i.test(command);
  const npm = shim ? npmPackage(dirname(command), name) : undefined;
  if (npm) {
    const binaries =
      kind === "claude"
        ? [join(npm.root, "bin", "claude.exe")]
        : [
            join(npm.root, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"),
            join(dirname(dirname(npm.root)), "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe"),
            join(npm.root, "vendor", "x86_64-pc-windows-msvc", "codex", "codex.exe"),
          ];
    const present = binaries.filter((file) => existsSync(file));
    if (!present.length) return;
    return {
      kind,
      method: "npm",
      paths: present.map(lower),
      version: npm.version,
      installedAt: npm.at,
      npm: { prefix: dirname(command), name },
    };
  }
  if (!/\.exe$/i.test(command)) return;
  const real = realpathSync(command);
  const found = await versionOf(command);
  if (!found) return;
  const standalone =
    kind === "codex" && /[\\/]packages[\\/]standalone[\\/]releases[\\/]/i.test(real);
  return {
    kind,
    method: standalone ? "standalone" : "self",
    paths: [...new Set([lower(command), lower(real)])],
    version: found,
    installedAt: birth(real),
  };
}

export async function latestRelease(install: CliInstall, now: number) {
  const signal = AbortSignal.timeout(60_000);
  if (install.kind === "codex") {
    // The official installer's own channel; its date is the release's.
    const response = await fetch("https://releases.openai.com/codex/channels/latest", {
      signal,
    });
    if (!response.ok) throw new Error(`release check ${response.status}`);
    const tag = String(((await response.json()) as { tag_name?: string }).tag_name || "");
    const found = /^rust-v(\d+\.\d+\.\d+)$/.exec(tag)?.[1];
    const published = Date.parse(response.headers.get("last-modified") || "");
    return found && Number.isFinite(published) && now - published >= RELEASE_AGE
      ? found
      : undefined;
  }
  const response = await fetch(
    `https://registry.npmjs.org/${install.npm!.name.replace("/", "%2f")}`,
    { signal },
  );
  if (!response.ok) throw new Error(`release check ${response.status}`);
  const meta = (await response.json()) as {
    "dist-tags"?: { latest?: string };
    time?: Record<string, string>;
  };
  const latest = meta["dist-tags"]?.latest;
  return latest && meta.time ? agedRelease(meta.time, latest, now) : undefined;
}

export async function runInstall(install: CliInstall, target: string) {
  if (!/^\d+\.\d+\.\d+$/.test(target)) throw new Error("잘못된 버전입니다.");
  const options = {
    windowsHide: true,
    timeout: 15 * MINUTE,
    maxBuffer: 8 * 1024 * 1024,
  };
  if (install.method === "npm" && install.npm)
    await exec(
      "cmd.exe",
      ["/d", "/c", "npm", "install", "-g", "--prefix", install.npm.prefix, `${install.npm.name}@${target}`],
      options,
    );
  else if (install.method === "standalone")
    // What `codex update` runs, pinned to one release.
    await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$ErrorActionPreference='Stop'; irm https://chatgpt.com/codex/install.ps1 | iex",
      ],
      {
        ...options,
        env: { ...process.env, CODEX_NON_INTERACTIVE: "1", CODEX_RELEASE: target },
      },
    );
  else throw new Error("Harbor가 설치하지 않는 방식입니다.");
}

export async function processSnapshot(): Promise<ProcessRow[]> {
  if (process.platform !== "win32") return [];
  const script =
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$epoch=[datetime]::new(1970,1,1,0,0,0,[DateTimeKind]::Utc);@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { [pscustomobject]@{ p=[int]$_.ProcessId; q=[int]$_.ParentProcessId; e=$_.ExecutablePath; t=$(if($_.CreationDate){[long]($_.CreationDate.ToUniversalTime()-$epoch).TotalMilliseconds}else{-1}) } }) | ConvertTo-Json -Compress";
  const { stdout } = await exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout.trim() || "[]");
  return (Array.isArray(parsed) ? parsed : [parsed]).map(
    (row: { p: number; q: number; e: string; t: number }) => ({
      pid: row.p,
      ppid: row.q,
      path: String(row.e),
      started: Number(row.t),
    }),
  );
}

/** How a CLI is installed, from its files alone. */
export function quickMethod(
  kind: CliKind,
  codexPath?: string,
): CliInstallMethod | undefined {
  if (process.platform !== "win32") return;
  if (kind === "antigravity") return findAntigravity() ? "self" : undefined;
  const command = findCommand(kind === "codex" ? codexPath || "codex" : "claude");
  if (!command) return;
  if (/\.(cmd|bat)$/i.test(command))
    return npmPackage(
      dirname(command),
      kind === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code",
    )
      ? "npm"
      : undefined;
  try {
    return kind === "codex" &&
      /[\\/]packages[\\/]standalone[\\/]releases[\\/]/i.test(realpathSync(command))
      ? "standalone"
      : "self";
  } catch {
    return;
  }
}

export function windowsCliSystem(codexPath: () => string | undefined): CliSystem {
  return {
    inspect: (kind) => inspectInstall(kind, codexPath()),
    release: latestRelease,
    install: runInstall,
    processes: processSnapshot,
    quickMethod: (kind) => quickMethod(kind, codexPath()),
  };
}

