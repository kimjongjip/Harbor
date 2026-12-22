import type { AgentProvider } from "./agent-provider.js";

/**
 * Shared notes: what the AIs working on one project know and tell each other.
 * This PC keeps the only original. Each server gets a copy to read, and its
 * AIs hand new lines back to Harbor, which is the only one that merges.
 *
 * - "project": one per project, whatever servers and folders it is worked in.
 * - "host": what is true of one server (its GPUs, folders, environment).
 * - "common": the user's rules and facts for every project.
 */
export type NotebookKind = "project" | "host" | "common";

/** fact: something known to be true, or a decision.
 * trial: an idea that was tried, what came out and why it was kept or dropped.
 * post: a message on the project's board, for every session or one of them. */
export const noteKinds = ["fact", "trial", "post"] as const;
export type NoteKind = (typeof noteKinds)[number];
export const noteKindLabel: Record<NoteKind, string> = {
  fact: "사실",
  trial: "시도",
  post: "게시판",
};
export const trialOutcomes = ["kept", "dropped", "open"] as const;
export type TrialOutcome = (typeof trialOutcomes)[number];
export const trialOutcomeLabel: Record<TrialOutcome, string> = {
  kept: "채택",
  dropped: "버림",
  open: "미정",
};

export interface NoteAuthor {
  by: "user" | "agent" | "harbor";
  provider?: AgentProvider;
  /** The tab's title when the line was written. */
  title?: string;
  hostId?: string;
  host?: string;
  terminalId?: string;
  sessionId?: string;
}

export interface NoteMetric {
  name: string;
  value: number;
  unit?: string;
  /** What it is compared against, in the same unit. */
  baseline?: number;
}

/** The file a line rests on. Harbor looks whether it is there; it never
 * judges what the file says. */
export interface NoteEvidence {
  path: string;
  state: "found" | "missing" | "unchecked";
}

export interface NoteEntry {
  /** Short and stable in its notebook: F12, T7, B3. */
  id: string;
  kind: NoteKind;
  /** A fact's line, a trial's idea, or a post's message. */
  text: string;
  topic?: string;
  outcome?: TrialOutcome;
  result?: string;
  reason?: string;
  metrics?: NoteMetric[];
  evidence?: NoteEvidence[];
  /** A post this one answers. */
  replyTo?: string;
  /** The session a post is for, by tab title; everyone when unset. */
  to?: string;
  author: NoteAuthor;
  at: number;
  /** When its server says it was written, if that cannot be `at`: that clock
   * is wrong. */
  written?: number;
  editedAt?: number;
  /** The user keeps this line: tidying never moves it and it always loads. */
  pinned?: boolean;
  /** The user took a tidy-up of this line back, so the next one leaves it. */
  keep?: boolean;
  /** Lines that say something different about the same thing. Both stay
   * until the user (or a later line) settles it. */
  conflicts?: string[];
  /** Lines the user settled such a difference with. */
  settled?: string[];
  archived?: { at: number; by: NoteAuthor["by"]; reason?: string };
}

/** What a session is doing right now. It ends with the session. */
export interface NoteWork {
  id: string;
  text: string;
  author: NoteAuthor;
  startedAt: number;
  /** Whose work it is when it came from a server and its tab is not known. */
  key?: string;
}

export interface NoteFolder {
  hostId: string;
  /** Absolute, as the CLI reported it. */
  path: string;
  /** Only this folder, not the ones inside it (a home folder). */
  exact?: boolean;
}

export type NoteAction =
  | "add"
  | "edit"
  | "archive"
  | "restore"
  | "settings"
  | "tidy"
  | "undo";

export interface NoteChange {
  /** The notebook's revision after this change. */
  revision: number;
  at: number;
  action: NoteAction;
  author: NoteAuthor;
  summary: string;
  /** Entries before the change; an entry this change created has none. */
  before: NoteEntry[];
  after: NoteEntry[];
  goal?: { before: string; after: string };
  constraints?: { before: string; after: string };
  undone?: boolean;
}

export interface Notebook {
  id: string;
  kind: NotebookKind;
  name: string;
  /** For a server's notes. */
  hostId?: string;
  /** Only the user writes these two. */
  goal: string;
  constraints: string;
  folders: NoteFolder[];
  /** Repositories of the linked folders, to suggest this project for the
   * same repository on another server. Never contains credentials. */
  repositories: string[];
  entries: NoteEntry[];
  work: NoteWork[];
  /** The last number given out, per kind. */
  counters: Record<string, number>;
  revision: number;
  changes: NoteChange[];
  createdAt: number;
  updatedAt: number;
}

export interface NotebookSummary {
  id: string;
  kind: NotebookKind;
  name: string;
  hostId?: string;
  revision: number;
  updatedAt: number;
  facts: number;
  trials: number;
  posts: number;
  conflicts: number;
  work: number;
  hosts: string[];
}

/** An AI runs in a folder that belongs to no project yet. */
export interface NoteQuestion {
  terminalId: string;
  hostId: string;
  path: string;
}
/** What choosing a project for a terminal's folder would link. */
export interface NotePlace {
  hostId: string;
  path: string;
  /** The folder is the account's home: linking it covers only itself. */
  home?: boolean;
  /** A project linked to the same repository elsewhere. */
  suggestion?: { id: string; name: string };
}

/** A notebook file that could not be read when Harbor started. */
export interface NoteProblem {
  id: string;
  name?: string;
  /** One sentence for the user. */
  text: string;
  /** It works again, with the notes of its last backup. */
  restored?: boolean;
}

export interface NotesCopyStatus {
  hostId: string;
  /** When the copy last matched this PC. */
  syncedAt?: number;
  error?: string;
}

export const noteTidyProviders = ["claude", "codex", "antigravity"] as const;
export interface NoteSettings {
  /** Ask an AI that did real work to save what it learned before it ends. */
  remind: boolean;
  /** Write the journal's page of the day, and of the week on Sundays. */
  journal: boolean;
  tidy: boolean;
  /** When the nightly work starts, in minutes after midnight. */
  nightAt: number;
  tidyProvider: (typeof noteTidyProviders)[number];
}
export const defaultNoteSettings: NoteSettings = {
  remind: true,
  journal: true,
  tidy: true,
  nightAt: 23 * 60 + 50,
  tidyProvider: "claude",
};

export interface NoteTidyReport {
  at: number;
  notebookId: string;
  ok: boolean;
  added: number;
  merged: number;
  retired: number;
  skipped: number;
  detail?: string;
  /** The change that holds it, for undo. */
  revision?: number;
}

/** In the desktop state: small, sent on every change. */
export interface NotesState {
  revision: number;
  notebooks: NotebookSummary[];
  /** The project each terminal's AI reads and writes. */
  terminals: Record<string, string>;
  /** Conversations with a choice of their own; null means no notes. */
  chosen: Record<string, string | null>;
  questions: NoteQuestion[];
  problems: NoteProblem[];
}

export interface NotesView {
  settings: NoteSettings;
  notebooks: NotebookSummary[];
  copies: NotesCopyStatus[];
  ignored: NoteFolder[];
  /** Lines written on a server that Harbor could not keep. */
  rejected: { id: string; at: number; hostId: string; text: string; reason: string }[];
  tidy: { running: boolean; reports: NoteTidyReport[] };
}

export const NOTE_TEXT_LIMIT = 1000;
export const NOTE_POST_LIMIT = 4000;
export const NOTE_FIELD_LIMIT = 1000;
export const NOTE_GOAL_LIMIT = 8000;
export const NOTE_NAME_LIMIT = 60;
export const NOTE_TOPIC_LIMIT = 40;
export const NOTE_TO_LIMIT = 100;
export const NOTE_WORK_LIMIT = 300;
export const NOTE_METRICS_LIMIT = 12;
export const NOTE_METRIC_NAME_LIMIT = 60;
export const NOTE_UNIT_LIMIT = 20;
export const NOTE_EVIDENCE_LIMIT = 5;
export const NOTE_PATH_LIMIT = 1024;
/** Lines from servers that could not be kept, waiting for the user. */
export const NOTE_REJECT_LIMIT = 200;

/** A path in the form folders are compared in. Windows paths ignore case. */
export function noteFolderKey(path: string) {
  const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
  const text = (windows ? path.replace(/\\/g, "/").toLowerCase() : path).replace(
    /\/+$/,
    "",
  );
  return text || "/";
}

/** Whether a linked folder covers the folder an AI runs in. */
export function noteFolderCovers(folder: NoteFolder, hostId: string, path: string) {
  if (folder.hostId !== hostId) return false;
  const base = noteFolderKey(folder.path),
    target = noteFolderKey(path);
  if (base === target) return true;
  if (folder.exact) return false;
  return target.startsWith(base === "/" ? "/" : base + "/");
}

/** The linked folder closest to `path`, so a project inside another wins. */
export function noteFolderMatch<T extends { folders: NoteFolder[] }>(
  notebooks: readonly T[],
  hostId: string,
  path: string,
): { notebook: T; folder: NoteFolder } | undefined {
  let best: { notebook: T; folder: NoteFolder } | undefined;
  for (const notebook of notebooks)
    for (const folder of notebook.folders)
      if (
        noteFolderCovers(folder, hostId, path) &&
        (!best ||
          noteFolderKey(folder.path).length >
            noteFolderKey(best.folder.path).length)
      )
        best = { notebook, folder };
  return best;
}

/** One repository's name whatever way it was cloned, without user names,
 * passwords or tokens: "github.com/owner/name". */
export function noteRepository(remote: string): string | undefined {
  const text = remote.trim();
  if (!text || /[\r\n\0]/.test(text) || text.length > 2000) return;
  let host = "",
    path = "";
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text);
  const scp = /^(?:[^@\s/]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(text);
  if (url) [, host, path] = url;
  // "C:\repo" and "/srv/repo.git" name one computer only.
  else if (scp && scp[1].length > 1) [, host, path] = scp;
  else return;
  path = path
    .replace(/[?#].*$/, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "");
  return path ? `${host.toLowerCase()}/${path}` : undefined;
}

export const noteAuthorLabel = (author: NoteAuthor) => {
  if (author.by === "user") return "직접 작성";
  if (author.by === "harbor") return author.title || "Harbor";
  const provider = author.provider
    ? { codex: "Codex", claude: "Claude", antigravity: "Antigravity" }[
        author.provider
      ]
    : "AI";
  return [author.host, provider, author.title].filter(Boolean).join(" · ");
};

export function noteMetricLabel(metric: NoteMetric) {
  const unit = metric.unit ? (/^[%x×배]/.test(metric.unit) ? metric.unit : " " + metric.unit) : "";
  return `${metric.name} ${metric.value}${unit}${
    metric.baseline === undefined ? "" : ` (기준 ${metric.baseline}${unit})`
  }`;
}
