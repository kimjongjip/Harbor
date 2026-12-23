import type { AgentProvider } from "./agent-provider.js";
import { dayBounds, dayKey, type DayNumber } from "./day.js";

/**
 * "일지": one page a day and one a week, written by an AI from the
 * conversations and from what Harbor recorded, and kept for good. A page tells
 * for every project where it stands, what was talked about and what came out,
 * always in the same places. During the day it is brought up to date, at night
 * the whole day is written. A number stands only where the record has it, with
 * the file it came from.
 */
export const JOURNAL_TEXT = {
  headline: 90,
  about: 140,
  summary: 240,
  now: 140,
  title: 50,
  result: 200,
  did: 220,
  why: 220,
  left: 140,
  decide: 140,
  topic: 60,
  said: 200,
  settled: 160,
  name: 30,
  unit: 12,
  caption: 50,
  bar: 20,
  node: 24,
  edge: 12,
} as const;
export const JOURNAL_COUNT = {
  headline: 4,
  works: 12,
  now: 4,
  left: 8,
  decide: 6,
  /** Topics in one project's day, and the lines of one topic. */
  talks: 14,
  said: 6,
  settled: 5,
  numbers: 10,
  figures: 2,
  bars: 8,
  nodes: 8,
  edges: 10,
  images: 3,
  did: 10,
  talked: 10,
  failed: 6,
  /** What one project shows from its days in the page of the week. */
  picked: 4,
} as const;

export const journalOutcomes = ["done", "partial", "failed", "ongoing"] as const;
export type JournalOutcome = (typeof journalOutcomes)[number];
export const journalOutcomeLabel: Record<JournalOutcome, string> = {
  done: "끝남",
  partial: "일부만",
  failed: "안 됨",
  ongoing: "진행 중",
};

export interface JournalWork {
  title: string;
  outcome: JournalOutcome;
  /** What came out of it. */
  result: string;
  /** How it was done. */
  did?: string;
  /** Why it did not work, or only partly. */
  why?: string;
}
/** A comparison; Harbor draws the bars from the numbers. */
export interface JournalBars {
  kind: "bars";
  title: string;
  unit?: string;
  evidence: string;
  missing?: boolean;
  items: { label: string; value: number }[];
}
/** How something is built or runs, as boxes and arrows. */
export interface JournalFlow {
  kind: "flow";
  title: string;
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string; label?: string }[];
}
/** A picture the work itself made. The journal keeps its own copy. */
export interface JournalImage {
  kind: "image";
  title: string;
  /** Its name in the journal's folder. */
  file: string;
  /** Where it was. */
  path: string;
  width: number;
  height: number;
}
export type JournalFigure = JournalBars | JournalFlow | JournalImage;

/** One topic of a conversation. */
export interface JournalTalk {
  title: string;
  /** What was asked, explained and found out, in its order. */
  said: string[];
  decided: string[];
  /** What nobody has settled yet. */
  open: string[];
  provider: AgentProvider;
  /** The conversation: its tab's name, and the server's when it ran on one. */
  tab: string;
  host?: string;
  hostId: string;
  sessionId: string;
  from?: number;
  to?: number;
}

/** Which project: its notebook, or only the folder's name. */
export interface JournalPlace {
  name: string;
  projectId?: string;
}
export interface JournalProject extends JournalPlace {
  /** The most important thing of the day. Like all fields that can be missing,
   * pages written before 2.5.0 do not have it. */
  headline?: string;
  /** What the project is, and what for. */
  about?: string;
  /** Where it stands. */
  summary: string;
  /** What is under way. */
  now?: string[];
  talks?: JournalTalk[];
  /** The user ended the project itself. */
  finished?: boolean;
  /** What only the user can decide. */
  decide?: string[];
  works: JournalWork[];
  numbers: DayNumber[];
  figures: JournalFigure[];
  left: string[];
  /** When an AI worked on it; Harbor's own record. */
  spans: [from: number, to: number][];
}
export interface JournalCounts {
  conversations: number;
  files: number;
  checks: number;
  failed: number;
}
export interface JournalDay {
  date: string;
  /** The hours it covers. */
  from: number;
  to: number;
  writtenAt: number;
  provider: AgentProvider;
  headline: string[];
  projects: JournalProject[];
  /** What the user has to decide or answer next. */
  decide: string[];
  counts: JournalCounts;
  /** What could not be read. */
  missed?: string;
  /** Brought up to date during the day; the night writes it as a whole. */
  draft?: boolean;
}
export interface JournalWeekProject extends JournalPlace {
  /** Where it stands at the end of the week. */
  summary?: string;
  /** What was talked about, and how it was settled. */
  talked?: string[];
  did: string[];
  numbers: DayNumber[];
  figures: JournalFigure[];
  failed: { what: string; why: string }[];
  left: string[];
}
export interface JournalWeek {
  /** The week's Monday. */
  monday: string;
  /** The days it was written from. */
  days: string[];
  writtenAt: number;
  provider: AgentProvider;
  headline: string[];
  projects: JournalWeekProject[];
}

export interface JournalProblem {
  /** "2026-12-22" for a day, "week:2026-12-21" for a week. */
  key: string;
  at: number;
  text: string;
}
/** A day in the list beside the page. */
export interface JournalListDay {
  date: string;
  /** An AI wrote its page; until then there is only Harbor's own record. */
  written: boolean;
  /** What came out of it, in a few words. */
  line: string;
  /** Time in which at least one AI worked. */
  worked: number;
}
export interface JournalListWeek {
  monday: string;
  days: JournalListDay[];
  /** The first line of its page, once that is written. */
  line?: string;
}
/** A project as its newest page has it. */
export interface JournalListPlace extends JournalPlace {
  date: string;
  summary: string;
  left: string[];
  finished?: boolean;
}
/** Everything the journal has of one project, the newest day first. */
export interface JournalPlaceView {
  name: string;
  days: { date: string; project: JournalProject }[];
}
export interface JournalIndex {
  revision: number;
  today: string;
  /** Every week and day there is something of, the newest first. */
  weeks: JournalListWeek[];
  /** The one worked on last comes first. */
  projects: JournalListPlace[];
  /** What is being written now, named like a problem's key. */
  writing?: string;
  problems: JournalProblem[];
  settings: import("./notes.js").NoteSettings;
}
export interface JournalWeekView {
  monday: string;
  week?: JournalWeek;
  /** Newest first. */
  days: JournalDay[];
}
/** The small part every window gets with the app's state. */
export interface JournalSummary {
  revision: number;
  writing?: string;
}

const noon = (date: string, days: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d + days, 12);
};
export const dayAfter = (date: string, days: number) =>
  dayKey(noon(date, days).getTime());
export const mondayOf = (date: string) =>
  dayAfter(date, -((noon(date, 0).getDay() + 6) % 7));
export const weekDates = (monday: string) =>
  Array.from({ length: 7 }, (_, day) => dayAfter(monday, day));

const ordinals = ["첫째", "둘째", "셋째", "넷째", "다섯째"];
/** "12월 넷째 주". A week belongs to the month that has its Thursday. */
export function weekLabel(monday: string) {
  const thursday = noon(monday, 3);
  return `${thursday.getMonth() + 1}월 ${ordinals[Math.floor((thursday.getDate() - 1) / 7)]} 주`;
}
export const weekYear = (monday: string) => noon(monday, 3).getFullYear();
export function weekRange(monday: string) {
  const [from, to] = [noon(monday, 0), noon(monday, 6)];
  const part = (d: Date) => `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${part(from)} ~ ${from.getMonth() === to.getMonth() ? `${to.getDate()}일` : part(to)}`;
}
export const journalDateLabel = (date: string) =>
  noon(date, 0).toLocaleDateString("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });

/** When a day's page is due: `nightAt` minutes after midnight, and in the
 * following night when that is a morning hour. */
export function journalCut(date: string, nightAt: number) {
  const [start] = dayBounds(nightAt < 12 * 60 ? dayAfter(date, 1) : date);
  const at = new Date(start);
  at.setHours(Math.floor(nightAt / 60), nightAt % 60, 0, 0);
  return at.getTime();
}

export const samePlace = (a: JournalPlace, b: JournalPlace) =>
  a.projectId || b.projectId ? a.projectId === b.projectId : a.name === b.name;
export const placeKey = (place: JournalPlace) => place.projectId || `:${place.name}`;

/** Time in which at least one of them was at work. */
export function joinSpans(spans: [number, number][]): [number, number][] {
  const joined: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}
export const spanTime = (spans: [number, number][]) =>
  joinSpans(spans).reduce((sum, [from, to]) => sum + to - from, 0);

export function spanLabel(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return ms > 0 ? "1분 미만" : "0분";
  if (minutes < 60) return `${minutes}분`;
  return `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
}
