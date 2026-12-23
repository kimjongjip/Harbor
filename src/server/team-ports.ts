import type { AgentProvider } from "../shared/agent-provider.js";
import type { TeamAccess, TeamCodeChange, TeamStep, TeamTaken, TeamTokens } from "../shared/team.js";

/**
 * What the conductor (teams.ts) needs from the rest of Harbor. Every part is
 * given to it from outside, so the conductor is tested without a CLI, Git or
 * a server.
 */

/** A tool as the CLI sees it. `inputSchema` is JSON Schema. */
export type TeamToolSpec = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Only shows something. While Harbor is closed such a call is refused; any
   * other call is kept and carried out later. */
  reads?: boolean;
};

/** Commands that wait for the user. `pattern` must mean the same in a
 * JavaScript and a Python regular expression, without flags but "i". */
export type GuardRule = { id: string; pattern: string; why: string };

/** Who signs what the team commits. */
export const teamSignature = {
  GIT_AUTHOR_NAME: "Harbor",
  GIT_AUTHOR_EMAIL: "team@harbor.invalid",
  GIT_COMMITTER_NAME: "Harbor",
  GIT_COMMITTER_EMAIL: "team@harbor.invalid",
};

export type TurnRef = {
  teamId: string;
  turnId: string;
  hostId: string;
  provider: AgentProvider;
};

export type TurnInput = TurnRef & {
  memberId: string;
  cwd: string;
  /** `cwd` is a copy of the member's own. What it commits there has the team's
   * signature: Git may know no name on this computer, and one that the CLI
   * sets would stay in the user's repository. */
  ownCopy?: boolean;
  model?: string;
  effort?: string;
  access: TeamAccess;
  /** Folders beside `cwd` this member may write in. */
  extraFolders: string[];
  /** Folders its file tools may not write in, although the CLI could: the
   * user's own folder and the shared copy. `why` is told to the member. */
  closed: { path: string; why: string }[];
  /**
   * The CLI's own conversation. Claude takes the id we choose for the first
   * turn too; for Codex and Antigravity it is unknown until the `session`
   * event of the first turn, so `session` is missing there.
   */
  session?: { id: string; resume: boolean };
  /** The role card, given as system prompt with every turn. */
  card: string;
  prompt: string;
  tools: TeamToolSpec[];
  guard: GuardRule[];
  /** Commands the user allowed, letter for letter. */
  allowed: string[];
  /**
   * When the CLI wants to end the turn without having called one of `tools`,
   * it is told `text` once and goes on.
   */
  must?: { tools: string[]; text: string };
  /** How long the turn may take, given as a moment: the runner ends the CLI
   * after that much time awake, with Harbor open or not. */
  deadlineAt?: number;
};

export type LimitWindow = {
  kind: "session" | "week" | "model-week" | "other";
  /** Percent left. */
  left: number;
  resetsAt?: number;
};
export type LimitReading = {
  provider: AgentProvider;
  hostId: string;
  /** `reached`: the service itself refused. */
  state: "open" | "reached" | "unknown";
  windows: LimitWindow[];
  at: number;
};

/** What comes out of a running turn, in order. */
export type TurnEvent =
  | { kind: "session"; id: string }
  | { kind: "step"; step: Omit<TeamStep, "n"> }
  | { kind: "doing"; text: string }
  | { kind: "warning"; text: string }
  /** The member called a team tool. Answer with `handle.reply`. */
  | { kind: "call"; id: string; tool: string; args: unknown }
  /** Messages given with `handle.give` that the CLI has now been handed. */
  | { kind: "given"; ids: string[] }
  /** A command was held back; the member was told to go on without it. */
  | { kind: "held"; id: string; command: string; rule: string; why: string }
  | { kind: "limits"; reading: LimitReading }
  /** context: percent of the conversation's room that is taken. size: the
   * same in tokens; every step of the next turn reads them all again. */
  | { kind: "tokens"; tokens: TeamTokens; context?: number; size?: number };

export type TurnEnd = {
  /**
   * done:    the CLI answered.
   * stopped: we ended it.
   * lost:    it is gone without an answer (reboot, killed); the conversation
   *          may hold part of the work.
   * limit:   the plan's limit is reached.
   * login:   the CLI needs a login.
   * failed:  anything else, with `error`.
   */
  how: "done" | "stopped" | "lost" | "limit" | "login" | "failed";
  text: string;
  error?: string;
  resetsAt?: number;
};

export interface TurnHandle {
  /** Settles once, after the last event. Never rejects. */
  ended: Promise<TurnEnd>;
  /** Hands a message to the CLI at its next chance: after a tool call, with
   * a team tool's answer, or when it is about to stop. */
  give(id: string, text: string): Promise<void>;
  /** Answers a tool call. */
  reply(callId: string, text: string, failed?: boolean): Promise<void>;
  /** Lets one held command through from now on. */
  allow(command: string): Promise<void>;
  /** Ends the CLI and what it started. `ended` then says "stopped". */
  stop(): Promise<void>;
  /** Forgets the turn's files. Only after its outcome is saved. */
  cleanup(): Promise<void>;
}

export interface TurnRunner {
  /**
   * Starts a turn apart from Harbor. `on` gets each event with the position
   * in the turn's own record; the conductor saves the position together with
   * what the event changed, and `attach` goes on from there.
   */
  start(input: TurnInput, on: (event: TurnEvent, position: number) => void): Promise<TurnHandle>;
  /** Follows a turn that an earlier Harbor started. undefined: there is
   * nothing left of it. Throws when the server cannot be reached now. */
  attach(ref: TurnRef, position: number, on: (event: TurnEvent, position: number) => void): Promise<TurnHandle | undefined>;
}

export type TeamRef = { teamId: string; hostId: string; cwd: string };

export type CodeState = {
  repository: string;
  /** The folder the user chose, below the repository: "" or "packages/a". */
  inside: string;
  branch?: string;
  head: string;
  /** Files with changes that are not committed. */
  changed: number;
};

export type Delivery = {
  state: "merged" | "nothing" | "conflict";
  commit?: string;
  files: TeamCodeChange[];
  conflicts?: string[];
  /** What did not go along: files too big for it, repositories in the copy. */
  left?: { path: string; why: "big" | "repository" }[];
};

/** Git, on this computer or on a server. */
export interface TeamGit {
  /** undefined: not a Git project, or Git is missing. */
  look(hostId: string, cwd: string): Promise<CodeState | undefined>;
  /** Makes the shared copy and its branch from the folder as it is now,
   * changes included, without touching the folder. */
  prepare(team: TeamRef): Promise<{ repository: string; base: string; branch: string; shared: string; missing: string[]; uncommitted?: string[] }>;
  /** A member's own copy. Calling it again gives the same one. Both folders
   * returned here and by `prepare` point below the repository when the
   * user's folder does. */
  copy(team: TeamRef, member: { id: string; name: string }): Promise<{ cwd: string; branch: string }>;
  /** Brings what was put together into a member's copy. On a conflict the
   * copy is as before; with `open` its files hold both versions, marked, for
   * a member that cannot run Git itself. With `aside`, what the copy holds
   * already does not belong to what comes now: it moves to a branch of its own
   * that ends with this name, and the copy becomes like the shared one. */
  refresh(
    team: TeamRef,
    member: { id: string },
    open?: boolean,
    aside?: string,
  ): Promise<{ state: "current" | "updated" | "conflict"; conflicts?: string[]; aside?: { branch: string; files: string[] } }>;
  /** Commits what the member's copy holds and puts it into the shared copy,
   * one at a time. A conflict leaves both copies as they were. */
  deliver(team: TeamRef, member: { id: string; name: string }, message: string): Promise<Delivery>;
  /** What a member has changed in its copy and not handed in yet. */
  inHand(team: TeamRef, member: { id: string }): Promise<TeamCodeChange[]>;
  /** What the team changed so far, against the start. */
  changes(team: TeamRef): Promise<TeamCodeChange[]>;
  /** One file's difference against the start, cut at a sensible size. */
  difference(team: TeamRef, path: string): Promise<string>;
  /** Writes the team's changes into the user's folder as uncommitted
   * changes, all or nothing: what is newer than the last time, and with
   * nothing newer all of it once more. Called again after it was cut off, it
   * writes the rest. */
  apply(team: TeamRef): Promise<TeamTaken>;
  /** Removes copies and branches. The user's folder stays as it is. Returns
   * the branches that are left because the project cannot be reached. */
  remove(team: TeamRef): Promise<string[]>;
}

export interface TeamShell {
  /** Which shell commands run in, for the leader: "cmd.exe" or "bash". */
  name(hostId: string): Promise<string>;
  /** Runs the agreed check. Settles when it ended or was stopped. */
  run(
    input: { hostId: string; cwd: string; command: string; timeoutMs: number },
    signal: AbortSignal,
  ): Promise<{ code: number | null; tail: string; ms: number }>;
  /** The team's folder for shared files, made when missing. */
  folder(team: TeamRef): Promise<string>;
  /** Files in the team's folder, newest first. */
  files(team: TeamRef): Promise<{ path: string; size: number; at: number }[]>;
  /** Removes the team's folder with everything Harbor made for it. */
  remove(team: TeamRef): Promise<void>;
}

export interface TeamUsage {
  /** What is known without asking anybody: quick, may be old. */
  known(hostId: string, provider: AgentProvider): LimitReading | undefined;
  /** Asks when the known value is older than two minutes. Never throws. */
  read(hostId: string, provider: AgentProvider): Promise<LimitReading>;
  /** A value that came with a turn. */
  observe(reading: LimitReading): void;
}

/** The project's shared notes. Everything may be missing or fail quietly. */
export interface TeamNotes {
  /** What the project already knows, for a member's first turn. */
  digest(hostId: string, cwd: string): string;
  /** Saves a lasting fact or a finished trial; returns what to tell the AI. */
  save(
    team: { id: string; title: string; hostId: string; cwd: string },
    member: { id: string; name: string; provider: AgentProvider; cwd: string },
    note: { kind: "fact" | "trial"; text: string; outcome?: "kept" | "dropped" | "open"; result?: string; reason?: string; files?: string[] },
  ): string;
  /** The team's result, once. */
  conclude(team: { id: string; title: string; hostId: string; cwd: string }, text: string, file?: string): boolean;
}

export type TeamsDependencies = {
  turns: TurnRunner;
  git: TeamGit;
  shell: TeamShell;
  usage: TeamUsage;
  notes?: TeamNotes;
  /** Checks that the folder exists and returns its full path. */
  resolve(hostId: string, cwd: string): Promise<string>;
  /** "local" or "ssh", and the name the user gave the server. */
  host(hostId: string): { kind: "local" | "ssh"; name: string } | undefined;
  /** CLIs this server can run. */
  providers(hostId: string): Promise<AgentProvider[]>;
  /** True while this AI's CLI is replaced on this computer: no turn of it may
   * start there. */
  updating?(hostId: string, provider: AgentProvider): boolean;
  /** A summary changed; the window and the phone want to know. Called at
   * most about once a second, never from the constructor. */
  changed(): void;
  /** Something the user should hear about: a question, the end. */
  notify?(team: { id: string; title: string }, kind: "question" | "done" | "stopped", id: string): void;
  /** For the day's record and the journal. */
  record?(entry: TeamRecord): void;
  now?(): number;
};

/** A finished task or a finished team, for the page of the day. */
export type TeamRecord = {
  teamId: string;
  title: string;
  hostId: string;
  cwd: string;
  /** A task's id, or "team" for the result of the whole. */
  taskId: string;
  ask: string;
  result: string;
  outcome: "done" | "partial" | "failed";
  provider: AgentProvider;
  startedAt: number;
  endedAt: number;
  files: string[];
};
