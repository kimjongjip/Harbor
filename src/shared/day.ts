import type { AgentProvider } from "./agent-provider.js";

/**
 * "오늘": what the AIs did on one day, as short fixed fields. Harbor fills them
 * from what it observes: when a conversation worked or waited, what the user
 * asked, the files that changed and the checks that ran. The AI that did the
 * work adds one short line about the result, and nothing else.
 */
export const DAY_TITLE_LIMIT = 40;
export const DAY_RESULT_LIMIT = 60;
export const DAY_ASK_LIMIT = 300;
export const DAY_FILES_LIMIT = 40;

export const dayOutcomes = ["done", "partial", "failed"] as const;
export type DayOutcome = (typeof dayOutcomes)[number];

/** from, to, and whether the conversation worked or waited for the user. */
export type DaySpan = [from: number, to: number, kind: "work" | "wait"];

export interface DayNumber {
  name: string;
  value: number;
  /** What it was before, in the same unit. */
  from?: number;
  unit?: string;
  /** The file that holds the number. */
  evidence: string;
  /** The file was not there when Harbor looked. */
  missing?: boolean;
}
export interface DayResult {
  title: string;
  text: string;
  outcome: DayOutcome;
  number?: DayNumber;
  at: number;
}
/** A test, build or lint command that ran. */
export interface DayCheck {
  text: string;
  /** Unknown when the command's own exit status was hidden, as by a pipe. */
  ok?: boolean;
}

/** Conversations of a team go by this and its id: a team is several AIs. */
export const TEAM_TALK = "team:";
export const isTeamTalk = (sessionId?: string) => !!sessionId?.startsWith(TEAM_TALK);

export interface DayTask {
  id: string;
  /** For the work of a team, which has no terminal, only a name of its own. */
  terminalId: string;
  /** The team that did it. */
  team?: string;
  sessionId?: string;
  provider: AgentProvider;
  hostId: string;
  host: string;
  /** The tab's name. */
  tab: string;
  cwd: string;
  /** What the user typed first, and what they added to the same work. Empty
   * until it is known. */
  ask: string;
  more: string[];
  /** When a team was given its goal: its work can begin on a later day. */
  askedAt?: number;
  /** Another AI or a notice began it, not the user. */
  auto?: boolean;
  spans: DaySpan[];
  /** The turn is still going. */
  open: boolean;
  /** The last turn ended without an answer: interrupted, failed or closed. */
  stopped?: boolean;
  result?: DayResult;
  files: string[];
  /** Files beyond DAY_FILES_LIMIT. */
  moreFiles?: number;
  checks: DayCheck[];
  tools: number;
}

export type DayState =
  | "working"
  | "waiting"
  | "done"
  | "partial"
  | "failed"
  | "stopped"
  /** It ended, and no AI said how. */
  | "ended";
export const dayStateLabel: Record<DayState, string> = {
  working: "진행 중",
  waiting: "답 기다림",
  done: "끝남",
  partial: "일부만",
  failed: "안 됨",
  stopped: "멈춤",
  ended: "끝남",
};

export interface DayTaskView extends DayTask {
  /** The project's name, or the folder's when no project was chosen. */
  group: string;
  projectId?: string;
  state: DayState;
  /** A short exchange that changed nothing. */
  talk: boolean;
  /** The tab is still there to open. */
  live: boolean;
  /** What its AI says it is working on, from the project's notes. */
  doing?: string;
  /** The tasks a team shared out among its AIs, as they were finished. Not a
   * word of them is the user's. */
  parts?: DayResult[];
}
/** What a piece of work is called: by its result, or by the team that is still
 * at it. */
export const dayTaskName = ({ result, team, tab }: DayTask) => result?.title || (team ? tab : "");

/** Something an AI waits for the user to answer. */
export interface DayQuestion {
  id: string;
  terminalId: string;
  provider?: AgentProvider;
  tab: string;
  group: string;
  title: string;
  /** The command an approval is about. */
  detail?: string;
  since: number;
  /** Answerable right here; without it, only in the terminal. */
  requestId?: string;
  options: { id: string; label: string; description?: string }[];
  multi?: boolean;
  /** A free answer is possible besides the options. */
  free: boolean;
}

export interface DayView {
  /** YYYY-MM-DD, this PC's date. */
  date: string;
  today: string;
  now: number;
  /** Midnight to midnight. */
  from: number;
  to: number;
  revision: number;
  /** Other days that have something, newest first. */
  days: string[];
  questions: DayQuestion[];
  tasks: DayTaskView[];
}
/** The small part every window gets with the app's state. */
export interface DaySummary {
  revision: number;
  questions: number;
  working: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const dayKey = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
/** Local midnight of a date, and the next one: a day can have 23 or 25 hours. */
export function dayBounds(date: string): [from: number, to: number] {
  const [y, m, d] = date.split("-").map(Number);
  return [new Date(y, m - 1, d).getTime(), new Date(y, m - 1, d + 1).getTime()];
}
export const daySpent = (spans: DaySpan[], kind: DaySpan[2] = "work") =>
  spans.reduce((sum, [from, to, of]) => (of === kind ? sum + to - from : sum), 0);

const format = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 4 });
export const dayAmount = (value: number, unit?: string) =>
  `${format.format(value)}${unit ? (/^[%°가-힣]/.test(unit) ? unit : ` ${unit}`) : ""}`;
export const dayNumberLabel = ({ from, value, unit }: DayNumber) =>
  `${from === undefined ? "" : `${format.format(from)} → `}${dayAmount(value, unit)}`;
