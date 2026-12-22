import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  NOTE_EVIDENCE_LIMIT,
  NOTE_FIELD_LIMIT,
  NOTE_GOAL_LIMIT,
  NOTE_METRICS_LIMIT,
  NOTE_METRIC_NAME_LIMIT,
  NOTE_NAME_LIMIT,
  NOTE_PATH_LIMIT,
  NOTE_POST_LIMIT,
  NOTE_TEXT_LIMIT,
  NOTE_TOPIC_LIMIT,
  NOTE_TO_LIMIT,
  NOTE_UNIT_LIMIT,
  NOTE_WORK_LIMIT,
  noteFolderKey,
  noteKindLabel,
  noteKinds,
  trialOutcomes,
  type NoteAction,
  type NoteAuthor,
  type NoteChange,
  type NoteEntry,
  type NoteFolder,
  type NoteKind,
  type NoteProblem,
  type NoteWork,
  type Notebook,
  type NotebookSummary,
} from "../shared/notes.js";
import { readIfAny, replaceFile } from "./replace-file.js";

export const noteError = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });

const ACTIVE_LIMIT = 2000;
const ARCHIVE_LIMIT = 3000;
const CHANGE_LIMIT = 300;
const PROJECT_LIMIT = 200;
/** A line taken out stays out this long when an AI writes it again. */
const READD_MS = 14 * 24 * 60 * 60 * 1000;
/** Two results of the same measurement this far apart disagree. */
const METRIC_TOLERANCE = 0.05;
const BACKUP_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

const idPattern = /^[a-z0-9]{10}$/;
/** A text cut inside an emoji keeps half of it. That cannot be written to a
 * file as UTF-8, and an AI service may refuse it. */
export const wellFormed = (text: string) => text.replace(/\p{Cs}/gu, "");
/** A copy with every text in it well formed. */
const whole = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (_, v) =>
    typeof v === "string" ? wellFormed(v) : v,
  );
const flat = (text: string) => wellFormed(text).replace(/\s+/g, " ").trim();
const block = (text: string) => wellFormed(text).replace(/\r\n?/g, "\n").trim();
const line = (limit: number) =>
  z.string().transform(flat).pipe(z.string().min(1).max(limit));
const optionalLine = (limit: number) =>
  z
    .string()
    .transform(flat)
    .pipe(z.string().max(limit))
    .transform((value) => value || undefined)
    .optional();
const post = z
  .string()
  .transform(block)
  .pipe(z.string().min(1).max(NOTE_POST_LIMIT));

export const noteMetricSchema = z
  .object({
    name: line(NOTE_METRIC_NAME_LIMIT),
    value: z.number().finite(),
    unit: optionalLine(NOTE_UNIT_LIMIT),
    baseline: z.number().finite().optional(),
  })
  .strict();
export const notePathSchema = z
  .string()
  .overwrite(wellFormed)
  .trim()
  .min(1)
  .max(NOTE_PATH_LIMIT)
  .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "파일 경로를 확인하세요.");

const factInput = z
  .object({
    kind: z.literal("fact"),
    text: line(NOTE_TEXT_LIMIT),
    topic: optionalLine(NOTE_TOPIC_LIMIT),
    evidence: z.array(notePathSchema).max(NOTE_EVIDENCE_LIMIT).optional(),
    disagreesWith: z.array(z.string().max(12)).max(5).optional(),
  })
  .strict();
const trialInput = z
  .object({
    kind: z.literal("trial"),
    text: line(NOTE_TEXT_LIMIT),
    outcome: z.enum(trialOutcomes),
    result: optionalLine(NOTE_FIELD_LIMIT),
    reason: optionalLine(NOTE_FIELD_LIMIT),
    metrics: z.array(noteMetricSchema).max(NOTE_METRICS_LIMIT).optional(),
    evidence: z.array(notePathSchema).max(NOTE_EVIDENCE_LIMIT).optional(),
    disagreesWith: z.array(z.string().max(12)).max(5).optional(),
  })
  .strict();
const postInput = z
  .object({
    kind: z.literal("post"),
    text: post,
    to: optionalLine(NOTE_TO_LIMIT),
    replyTo: z.string().max(12).optional(),
    evidence: z.array(notePathSchema).max(NOTE_EVIDENCE_LIMIT).optional(),
  })
  .strict();
export const noteInputSchema = z.discriminatedUnion("kind", [
  factInput,
  trialInput,
  postInput,
]);
export type NoteInput = z.input<typeof noteInputSchema>;

export const notePatchSchema = z
  .object({
    text: z.string().max(NOTE_POST_LIMIT).optional(),
    topic: optionalLine(NOTE_TOPIC_LIMIT),
    outcome: z.enum(trialOutcomes).optional(),
    result: optionalLine(NOTE_FIELD_LIMIT),
    reason: optionalLine(NOTE_FIELD_LIMIT),
    metrics: z.array(noteMetricSchema).max(NOTE_METRICS_LIMIT).optional(),
    evidence: z.array(notePathSchema).max(NOTE_EVIDENCE_LIMIT).optional(),
  })
  .strict();
export type NotePatch = z.input<typeof notePatchSchema>;

// Lengths are checked when something is written. A file that was saved must
// always load again, so its schema has none.
const authorSchema = z.object({
  by: z.enum(["user", "agent", "harbor"]),
  provider: z.enum(["codex", "claude", "antigravity"]).optional(),
  title: z.string().optional(),
  hostId: z.string().optional(),
  host: z.string().optional(),
  terminalId: z.string().optional(),
  sessionId: z.string().optional(),
});
const entrySchema = z.object({
  id: z.string().regex(/^[FTB]\d+$/),
  kind: z.enum(noteKinds),
  text: z.string(),
  topic: z.string().optional(),
  outcome: z.enum(trialOutcomes).optional(),
  result: z.string().optional(),
  reason: z.string().optional(),
  metrics: z.array(noteMetricSchema).optional(),
  evidence: z
    .array(
      z.object({
        path: z.string(),
        state: z.enum(["found", "missing", "unchecked"]),
      }),
    )
    .optional(),
  replyTo: z.string().optional(),
  to: z.string().optional(),
  author: authorSchema,
  at: z.number(),
  written: z.number().optional(),
  editedAt: z.number().optional(),
  pinned: z.boolean().optional(),
  keep: z.boolean().optional(),
  conflicts: z.array(z.string()).optional(),
  settled: z.array(z.string()).optional(),
  archived: z
    .object({
      at: z.number(),
      by: z.enum(["user", "agent", "harbor"]),
      reason: z.string().optional(),
    })
    .optional(),
});
const textChange = z.object({ before: z.string(), after: z.string() });
const notebookSchema = z.object({
  id: z.string().regex(idPattern),
  kind: z.enum(["project", "host", "common"]),
  name: z.string(),
  hostId: z.string().optional(),
  goal: z.string(),
  constraints: z.string(),
  folders: z.array(
    z.object({
      hostId: z.string(),
      path: z.string(),
      exact: z.boolean().optional(),
    }),
  ),
  repositories: z.array(z.string()),
  entries: z.array(entrySchema),
  work: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      author: authorSchema,
      startedAt: z.number(),
      key: z.string().optional(),
    }),
  ),
  counters: z.record(z.string(), z.number().int()),
  revision: z.number().int(),
  changes: z.array(
    z.object({
      revision: z.number().int(),
      at: z.number(),
      action: z.enum([
        "add",
        "edit",
        "archive",
        "restore",
        "settings",
        "tidy",
        "undo",
      ]),
      author: authorSchema,
      summary: z.string(),
      before: z.array(entrySchema),
      after: z.array(entrySchema),
      goal: textChange.optional(),
      constraints: textChange.optional(),
      undone: z.boolean().optional(),
    }),
  ),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/** Names are the same when their letters and digits are. */
export const noteTextKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%.]+/gu, "")
    .replace(/\.(?!\d)/g, "");
/** Lines are the same when only a full stop differs: a sign, a symbol or a
 * capital letter can make one say something else. */
const lineKey = (text: string) => text.replace(/\s*[.。]$/, "");

/** What looks like a password or key. The script on the servers is made from
 * this list too, so use only what JavaScript and Python read the same way. */
export const noteSecrets: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[^\x00]*?-----END [A-Z ]*PRIVATE KEY-----|[^\x00]*)/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bhf_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
  /(?:password|passwd|비밀번호|암호)\s*[:=]\s*\S{4,}/i,
];
/** Notes are copied to servers and read by every session of a project. */
export function noteSecret(value: unknown): boolean {
  if (typeof value === "string")
    return noteSecrets.some((pattern) => pattern.test(value));
  return !!value && typeof value === "object" && Object.values(value).some(noteSecret);
}
export const maskNoteSecrets = (text: string) =>
  noteSecrets.reduce(
    (rest, pattern) =>
      rest.replace(new RegExp(pattern.source, pattern.flags + "g"), "(가린 내용)"),
    text,
  );
function refuseSecrets(value: unknown) {
  if (noteSecret(value))
    throw noteError(
      "비밀번호나 토큰으로 보이는 내용이 있어 노트에 적지 않았습니다. 노트는 서버에도 복사되니 그 부분을 빼고 적으세요.",
    );
}

/** What each kind has besides its text and files, and what to do with more. */
const kindFields: Record<NoteKind, { has: string[]; instead: string }> = {
  fact: {
    has: ["topic"],
    instead: "그 내용을 text에 함께 적거나, 해 본 일이면 시도(kind trial)로 새로 적으세요.",
  },
  trial: {
    has: ["outcome", "result", "reason", "metrics"],
    instead: "그 칸을 빼고 다시 고치세요.",
  },
  post: { has: [], instead: "그 내용을 text에 함께 적으세요." },
};

const clone = <T>(value: T): T => structuredClone(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const activeNotes = (notebook: Notebook) =>
  notebook.entries.filter((entry) => !entry.archived);

/** How two results of one measurement disagree, or undefined. */
function metricConflict(a: NoteEntry, b: NoteEntry) {
  for (const left of a.metrics || [])
    for (const right of b.metrics || []) {
      if (
        noteTextKey(left.name) !== noteTextKey(right.name) ||
        noteTextKey(left.unit || "") !== noteTextKey(right.unit || "")
      )
        continue;
      const scale = Math.max(Math.abs(left.value), Math.abs(right.value));
      if (scale && Math.abs(left.value - right.value) / scale > METRIC_TOLERANCE)
        return `${left.name}: ${left.value} / ${right.value}`;
    }
  return undefined;
}

/** Whether an entry already says what a line does. One with another number,
 * result or reason says something new. */
export const noteSays = (
  entry: NoteEntry,
  line: Pick<NoteEntry, "kind" | "text" | "outcome" | "result" | "reason" | "metrics">,
) =>
  entry.kind === line.kind &&
  entry.outcome === line.outcome &&
  (["text", "result", "reason"] as const).every(
    (key) => !line[key] || lineKey(entry[key] || "") === lineKey(line[key]),
  ) &&
  (line.metrics || []).every((m) => entry.metrics?.some((e) => same(e, m)));
/** Whether it also has the files and disagreements that came along, also one
 * that the user has settled since. */
const holds = (
  entry: NoteEntry,
  line: { evidence?: string[]; disagreesWith?: string[] },
) =>
  (line.evidence || []).every((path) => entry.evidence?.some((e) => e.path === path)) &&
  (line.disagreesWith || []).every((id) =>
    [...(entry.conflicts || []), ...(entry.settled || [])].includes(id.toUpperCase()),
  );

export interface NoteDraft {
  entries: NoteEntry[];
  /** Adds an entry with the next number of its kind. */
  create(entry: Omit<NoteEntry, "id">): NoteEntry;
  find(id: string): NoteEntry;
  goal?: string;
  constraints?: string;
}

/** A notebook file that did not load as it was. */
interface Trouble {
  problem: NoteProblem;
  /** The file could not be read at all and may be fine: when it was tried. */
  triedAt?: number;
  /** Whose notes it holds, if the file still says so. */
  kind?: unknown;
  hostId?: unknown;
}

const savedAt = (at: number) =>
  new Date(at).toLocaleString("ko-KR", {
    dateStyle: "long",
    timeStyle: "short",
    hourCycle: "h23",
  });

/** A file's content as JSON, or undefined when it is cut off or damaged. */
function json(text: string): { raw: unknown } | undefined {
  try {
    return { raw: JSON.parse(text) };
  } catch {
    return;
  }
}

/** The original of every notebook, one file each. Nothing is ever removed
 * from a file by an AI: lines move to the archive and every change can be
 * undone. */
export class NoteStore {
  private readonly notebooks = new Map<string, Notebook>();
  private readonly listeners = new Set<(notebook: Notebook) => void>();

  private readonly troubles = new Map<string, Trouble>();
  private readonly backedUp = new Map<string, number>();

  constructor(
    private readonly directory?: string,
    private readonly clock: () => number = Date.now,
  ) {
    if (!directory) return;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(directory)) {
      const id = /^([a-z0-9]{10})\.json$/.exec(name)?.[1];
      if (id) this.load(id);
    }
  }

  private file(id: string) {
    return join(this.directory!, `${id}.json`);
  }
  private backup(id: string) {
    return join(this.directory!, "backup", `${id}.json`);
  }

  /** Reads one notebook. A file that cannot be used stays where it is and is
   * listed as a problem. */
  private load(id: string, attempts?: number) {
    const file = this.file(id);
    const fits = (raw: unknown) => {
      const { data } = notebookSchema.safeParse(raw);
      return data?.id === id ? (data as Notebook) : undefined;
    };
    try {
      const text = readIfAny(file, attempts);
      if (text === undefined) return void this.troubles.delete(id);
      const content = json(text);
      if (content) {
        const notebook = fits(content.raw);
        if (notebook) {
          this.notebooks.set(id, notebook);
          this.troubles.delete(id);
        } else {
          const { name, kind, hostId } = Object(content.raw);
          this.trouble(
            id,
            "이 노트는 더 새로운 Harbor가 저장한 것이라 열지 못했습니다. Harbor를 업데이트하세요.",
            typeof name === "string" ? { name } : {},
            { kind, hostId },
          );
        }
        return;
      }
      const previous = fits(json(readIfAny(this.backup(id), attempts) ?? "")?.raw);
      if (!previous)
        return this.trouble(
          id,
          "노트 파일이 손상되어 읽지 못했고, 되돌릴 백업도 없습니다. 파일은 그대로 두었습니다.",
        );
      // Copied, not moved: a stop halfway leaves the file to recover again.
      copyFileSync(file, `${file}.unreadable-${Math.trunc(statSync(file).mtimeMs)}`);
      replaceFile(file, JSON.stringify(previous), attempts);
      this.notebooks.set(id, previous);
      this.trouble(
        id,
        `노트 파일이 손상되어 ${savedAt(previous.updatedAt)}에 저장된 내용으로 되돌렸습니다. 그 뒤에 적은 내용은 빠졌습니다.`,
        { name: previous.name, restored: true },
      );
    } catch {
      this.trouble(
        id,
        "다른 프로그램이 쓰고 있거나 권한이 없어 노트 파일을 읽지 못했습니다. 잠시 뒤 다시 읽습니다.",
        {},
        { triedAt: this.clock() },
      );
    }
  }
  private trouble(
    id: string,
    text: string,
    more: Partial<NoteProblem> = {},
    file: Omit<Trouble, "problem"> = {},
  ) {
    if (this.troubles.get(id)?.problem.text !== text)
      console.warn(`Notebook ${id}: ${text}`);
    this.troubles.set(id, { problem: { id, text, ...more }, ...file });
  }

  /** Whether this notebook exists but cannot be used now. */
  unreadable(id: string) {
    const trouble = this.troubles.get(id);
    return !!trouble && !trouble.problem.restored;
  }
  unreadableIds() {
    return [...this.troubles.keys()].filter((id) => this.unreadable(id));
  }
  problems(): NoteProblem[] {
    return [...this.troubles.values()].map((t) => t.problem);
  }
  /** Forgets a message; the file of a notebook that never loaded is put with
   * the removed ones. */
  dismissProblem(id: string) {
    if (this.unreadable(id)) {
      // It may have been held for a moment only.
      this.load(id);
      if (!this.unreadable(id)) return this.tell(this.notebooks.get(id));
      this.setAside(id);
    }
    this.troubles.delete(id);
  }
  /** Looks again at files that could not be read, never waiting for one.
   * True when that changed something. */
  retry() {
    let changed = false;
    for (const [id, { triedAt }] of [...this.troubles]) {
      if (triedAt === undefined || this.clock() - triedAt < RETRY_MS) continue;
      this.load(id, 1);
      if (this.troubles.get(id)?.triedAt !== undefined) continue;
      changed = true;
      this.tell(this.notebooks.get(id));
    }
    return changed;
  }

  onChange(listener: (notebook: Notebook) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private tell(notebook?: Notebook) {
    if (notebook) for (const listener of this.listeners) listener(notebook);
  }

  list(): Notebook[] {
    return [...this.notebooks.values()];
  }
  find(id: string) {
    return this.notebooks.get(id);
  }
  get(id: string): Notebook {
    const notebook = this.notebooks.get(id);
    if (!notebook) throw noteError("노트를 찾지 못했습니다.", 404);
    return notebook;
  }

  private write(notebook: Notebook) {
    if (this.directory) {
      this.keepBackup(notebook.id);
      replaceFile(this.file(notebook.id), JSON.stringify(notebook));
    }
    this.notebooks.set(notebook.id, notebook);
    this.tell(notebook);
  }
  /** The version before this one, at most once an hour. */
  private keepBackup(id: string) {
    const previous = this.notebooks.get(id),
      now = this.clock();
    if (!previous || now - (this.backedUp.get(id) ?? -Infinity) < BACKUP_MS) return;
    try {
      mkdirSync(join(this.directory!, "backup"), { recursive: true, mode: 0o700 });
      replaceFile(this.backup(id), JSON.stringify(previous), 1);
      this.backedUp.set(id, now);
    } catch (error) {
      console.warn(`The backup of notebook ${id} could not be written: ${String(error)}`);
    }
  }

  private create(fields: Pick<Notebook, "kind" | "name"> & Partial<Notebook>) {
    const now = this.clock();
    let id = "";
    do id = randomBytes(8).toString("hex").slice(0, 10);
    while (this.notebooks.has(id) || this.troubles.has(id));
    const notebook: Notebook = {
      id,
      goal: "",
      constraints: "",
      folders: [],
      repositories: [],
      entries: [],
      work: [],
      counters: {},
      revision: 0,
      changes: [],
      createdAt: now,
      updatedAt: now,
      ...fields,
    };
    this.write(notebook);
    return notebook;
  }

  createProject(name: string) {
    const clean = line(NOTE_NAME_LIMIT).parse(name);
    const projects = this.list().filter((n) => n.kind === "project");
    if (projects.length >= PROJECT_LIMIT)
      throw noteError("프로젝트가 너무 많습니다. 쓰지 않는 프로젝트를 정리하세요.", 409);
    if (projects.some((n) => noteTextKey(n.name) === noteTextKey(clean)))
      throw noteError("같은 이름의 프로젝트가 있습니다.", 409);
    return this.create({ kind: "project", name: clean });
  }
  common() {
    return this.commonIfAny() || this.createOnly({ kind: "common", name: "공통" });
  }
  /** There is one notebook of this kind, and a file that cannot be used now
   * may be it: with a second one the AIs would read only one of the two. */
  private createOnly(fields: Pick<Notebook, "kind" | "name" | "hostId">) {
    const maybe = [...this.troubles.values()].filter(
      (t) =>
        !t.problem.restored &&
        (t.kind ?? fields.kind) === fields.kind &&
        (t.hostId ?? fields.hostId) === fields.hostId,
    );
    if (maybe.length)
      throw noteError(
        maybe.some((t) => t.triedAt !== undefined)
          ? "노트 파일을 아직 읽지 못했습니다. 잠시 뒤 다시 하세요."
          : "열지 못한 노트 파일이 이 노트일 수 있어 새로 만들지 않았습니다. Harbor의 노트 화면에 나온 안내대로 업데이트하거나, 그 파일을 목록에서 뺀 뒤 다시 하세요.",
        409,
      );
    return this.create(fields);
  }
  /** Read-only lookups never create a file. */
  commonIfAny() {
    return this.list().find((n) => n.kind === "common");
  }
  hostIfAny(hostId: string) {
    return this.list().find((n) => n.kind === "host" && n.hostId === hostId);
  }
  host(hostId: string, title: string) {
    const name = wellFormed(title),
      existing = this.hostIfAny(hostId);
    if (!existing) return this.createOnly({ kind: "host", name, hostId });
    if (name && existing.name !== name)
      this.write({ ...existing, name, updatedAt: this.clock() });
    return this.get(existing.id);
  }

  rename(id: string, name: string) {
    const notebook = this.get(id);
    if (notebook.kind !== "project")
      throw noteError("프로젝트 이름만 바꿀 수 있습니다.");
    const clean = line(NOTE_NAME_LIMIT).parse(name);
    if (
      this.list().some(
        (n) =>
          n.id !== id &&
          n.kind === "project" &&
          noteTextKey(n.name) === noteTextKey(clean),
      )
    )
      throw noteError("같은 이름의 프로젝트가 있습니다.", 409);
    this.write({ ...notebook, name: clean, updatedAt: this.clock() });
    return this.get(id);
  }

  /** Takes a project off the list. Its file is kept beside the others. */
  remove(id: string) {
    const notebook = this.get(id);
    if (notebook.kind !== "project")
      throw noteError("프로젝트 노트만 지울 수 있습니다.");
    this.setAside(id);
    this.troubles.delete(id);
    this.notebooks.delete(id);
    this.tell(notebook);
  }
  private setAside(id: string) {
    if (!this.directory) return;
    const removed = join(this.directory, "removed");
    mkdirSync(removed, { recursive: true, mode: 0o700 });
    try {
      renameSync(this.file(id), join(removed, `${id}-${this.clock()}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw noteError("노트 파일을 옮기지 못했습니다. 잠시 뒤 다시 하세요.", 409);
    }
    try {
      rmSync(this.backup(id), { force: true });
    } catch {
      /* a backup without its notebook is never read */
    }
  }

  /** Links a folder to one project; another project loses the same folder. */
  link(id: string, folder: NoteFolder, repository?: string) {
    const notebook = this.get(id);
    if (notebook.kind !== "project")
      throw noteError("폴더는 프로젝트에만 연결할 수 있습니다.");
    const key = noteFolderKey(folder.path);
    const other = (f: NoteFolder) =>
      f.hostId !== folder.hostId || noteFolderKey(f.path) !== key;
    // First, so a stop halfway never leaves the folder without a project.
    this.write({
      ...notebook,
      folders: [
        ...notebook.folders.filter(other),
        {
          hostId: folder.hostId,
          path: folder.path,
          ...(folder.exact ? { exact: true } : {}),
        },
      ],
      repositories:
        repository && !notebook.repositories.includes(repository)
          ? [...notebook.repositories, repository].slice(-20)
          : notebook.repositories,
      updatedAt: this.clock(),
    });
    try {
      for (const n of this.list())
        if (n.id !== id && n.folders.some((f) => !other(f)))
          this.write({
            ...n,
            folders: n.folders.filter(other),
            updatedAt: this.clock(),
          });
    } catch (error) {
      // The user is told that it failed, so it stays with the other one.
      this.write(notebook);
      throw error;
    }
    return this.get(id);
  }
  unlink(id: string, folder: NoteFolder) {
    const notebook = this.get(id);
    const key = noteFolderKey(folder.path);
    this.write({
      ...notebook,
      folders: notebook.folders.filter(
        (f) => f.hostId !== folder.hostId || noteFolderKey(f.path) !== key,
      ),
      updatedAt: this.clock(),
    });
    return this.get(id);
  }

  /** The only way entries change: a copy is edited, compared with what was
   * there, and written with a history record that can be undone. */
  change(
    id: string,
    action: NoteAction,
    author: NoteAuthor,
    summary: string,
    edit: (draft: NoteDraft) => void,
  ): NoteChange | undefined {
    const notebook = clone(this.get(id));
    const before = new Map(this.get(id).entries.map((e) => [e.id, e]));
    const letters = { fact: "F", trial: "T", post: "B" } as const;
    const draft: NoteDraft = {
      entries: notebook.entries,
      create: (entry) => {
        const letter = letters[entry.kind];
        const number = (notebook.counters[letter] || 0) + 1;
        notebook.counters[letter] = number;
        const created = { ...entry, id: `${letter}${number}` };
        draft.entries.push(created);
        return created;
      },
      find: (entryId) => {
        const entry = draft.entries.find((e) => e.id === entryId.toUpperCase());
        if (!entry)
          throw noteError(`${entryId} 항목을 노트에서 찾지 못했습니다.`, 404);
        return entry;
      },
    };
    edit(draft);
    const touched = {
      before: [] as NoteEntry[],
      after: [] as NoteEntry[],
    };
    notebook.entries = draft.entries.map((entry) => {
      const old = before.get(entry.id);
      if (old && same(old, entry)) return entry;
      if (old) touched.before.push(old);
      touched.after.push(entry);
      return whole(entry);
    });
    const now = new Set(notebook.entries.map((e) => e.id));
    for (const [entryId, old] of before)
      if (!now.has(entryId)) touched.before.push(old);
    const goal =
      draft.goal !== undefined && draft.goal !== notebook.goal
        ? { before: notebook.goal, after: draft.goal }
        : undefined;
    const constraints =
      draft.constraints !== undefined &&
      draft.constraints !== notebook.constraints
        ? { before: notebook.constraints, after: draft.constraints }
        : undefined;
    if (!touched.before.length && !touched.after.length && !goal && !constraints)
      return;
    if (goal) notebook.goal = goal.after;
    if (constraints) notebook.constraints = constraints.after;
    if (activeNotes(notebook).length > ACTIVE_LIMIT)
      throw noteError(
        "노트에 항목이 너무 많습니다. 쓰지 않는 항목을 보관함으로 옮기세요.",
        409,
      );
    // Those archived longest ago go first. Pinned ones stay, and so do this
    // change's own, or it could not be undone.
    const archived = notebook.entries.filter((e) => e.archived);
    if (archived.length > ARCHIVE_LIMIT) {
      const own = new Set(touched.after.map((e) => e.id));
      const gone = new Set(
        archived
          .filter((e) => !e.pinned && !own.has(e.id))
          .sort((a, b) => a.archived!.at - b.archived!.at)
          .slice(0, archived.length - ARCHIVE_LIMIT),
      );
      notebook.entries = notebook.entries.filter((e) => !gone.has(e));
    }
    notebook.revision++;
    notebook.updatedAt = this.clock();
    const change: NoteChange = whole({
      revision: notebook.revision,
      at: notebook.updatedAt,
      action,
      author,
      summary: summary.slice(0, 300),
      ...touched,
      ...(goal ? { goal } : {}),
      ...(constraints ? { constraints } : {}),
    });
    notebook.changes = [...notebook.changes, change].slice(-CHANGE_LIMIT);
    this.write(notebook);
    return change;
  }

  describe(id: string, goal: string, constraints: string) {
    const clean = z
      .string()
      .max(NOTE_GOAL_LIMIT, `${NOTE_GOAL_LIMIT}자까지 쓸 수 있습니다.`)
      .transform(block);
    const next = { goal: clean.parse(goal), constraints: clean.parse(constraints) };
    refuseSecrets(next);
    this.change(id, "settings", { by: "user" }, "목표와 고정 조건을 고쳤습니다.", (draft) => {
      draft.goal = next.goal;
      draft.constraints = next.constraints;
    });
    return this.get(id);
  }

  /** Adds a line. An AI writing the same line again gets the first one back;
   * a line that was taken out does not come back through an AI, and its error
   * says `repeated` when the archive has all of it. */
  add(
    id: string,
    input: NoteInput,
    author: NoteAuthor,
    /** When it was written, for a line that waited on a server. */
    written?: number,
  ): { entry: NoteEntry; duplicate?: boolean; conflicts: string[] } {
    const parsed = noteInputSchema.parse(input);
    refuseSecrets(parsed);
    const notebook = this.get(id);
    const evidence = "evidence" in parsed ? parsed.evidence : undefined;
    if (
      parsed.kind === "trial" &&
      parsed.metrics?.length &&
      !evidence?.length &&
      author.by !== "user"
    )
      throw noteError(
        "숫자 결과(metrics)에는 그 숫자가 들어 있는 결과 파일 경로(evidence)가 필요합니다. 파일이 없으면 metrics 없이 result에 말로 적으세요.",
      );
    if (parsed.kind === "trial" && parsed.outcome === "dropped" && !parsed.reason)
      throw noteError("버린 시도에는 이유(reason)를 적어야 다른 AI가 다시 하지 않습니다.");
    if (author.by !== "user" && parsed.kind !== "post") {
      const there = notebook.entries.filter((e) => noteSays(e, parsed));
      const active = there.filter((e) => !e.archived);
      const known = active.find((e) => holds(e, parsed));
      if (known)
        return { entry: known, duplicate: true, conflicts: known.conflicts || [] };
      const removed = active.length
        ? undefined
        : there.find(
            (e) =>
              e.archived!.by === "user" ||
              this.clock() - e.archived!.at < READD_MS,
          );
      if (removed)
        throw Object.assign(
          noteError(
            `같은 내용(${removed.id})이 ${removed.archived!.by === "user" ? "사용자에 의해" : "정리하면서"} 보관함으로 옮겨졌습니다${removed.archived!.reason ? `: ${removed.archived!.reason}` : ""}. 다시 적지 마세요. 새로 알게 된 것이 있으면 그 내용으로 적으세요.`,
            409,
          ),
          { repeated: there.some((e) => holds(e, parsed)) },
        );
    }
    const now = this.clock();
    const at =
      written && written < now && now - written < 365 * 24 * 60 * 60 * 1000
        ? written
        : now;
    // Merged just before a crash and sent by its server again.
    const merged =
      written !== undefined &&
      parsed.kind === "post" &&
      notebook.entries.find(
        (e) =>
          e.kind === "post" &&
          (e.written ?? e.at) === written &&
          e.text === parsed.text,
      );
    if (merged)
      return { entry: merged, duplicate: true, conflicts: merged.conflicts || [] };
    let entry!: NoteEntry;
    const summary = `${parsed.text}`;
    this.change(id, "add", author, summary, (draft) => {
      const conflicts = new Set<string>();
      if ("disagreesWith" in parsed)
        for (const other of parsed.disagreesWith || []) {
          const found = draft.find(other);
          if (found.kind !== parsed.kind)
            throw noteError("같은 종류의 항목끼리만 결과가 다르다고 표시할 수 있습니다.");
          conflicts.add(found.id);
        }
      if (parsed.kind === "post" && parsed.replyTo) {
        const parent = draft.find(parsed.replyTo);
        if (parent.kind !== "post")
          throw noteError("게시판 글에만 답할 수 있습니다.");
      }
      const { kind, text } = parsed;
      entry = draft.create({
        kind,
        text,
        ...(parsed.kind === "fact" && parsed.topic ? { topic: parsed.topic } : {}),
        ...(parsed.kind === "trial"
          ? {
              outcome: parsed.outcome,
              ...(parsed.result ? { result: parsed.result } : {}),
              ...(parsed.reason ? { reason: parsed.reason } : {}),
              ...(parsed.metrics?.length ? { metrics: parsed.metrics } : {}),
            }
          : {}),
        ...(parsed.kind === "post"
          ? {
              ...(parsed.to ? { to: parsed.to } : {}),
              ...(parsed.replyTo ? { replyTo: parsed.replyTo.toUpperCase() } : {}),
            }
          : {}),
        ...(evidence?.length
          ? { evidence: evidence.map((path) => ({ path, state: "unchecked" as const })) }
          : {}),
        author,
        at,
        ...(written === undefined || written === at ? {} : { written }),
      });
      if (kind === "trial")
        for (const other of draft.entries)
          if (
            other !== entry &&
            !other.archived &&
            other.kind === "trial" &&
            lineKey(other.text) === lineKey(text) &&
            metricConflict(entry, other)
          )
            conflicts.add(other.id);
      if (conflicts.size) {
        entry.conflicts = [...conflicts];
        for (const other of draft.entries)
          if (conflicts.has(other.id))
            other.conflicts = [...new Set([...(other.conflicts || []), entry.id])];
      }
    });
    entry = this.get(id).entries.find((e) => e.id === entry.id)!;
    return { entry, conflicts: entry.conflicts || [] };
  }

  /** An AI may correct what AIs wrote; the user's own and pinned lines stay
   * as they are. */
  private editable(entry: NoteEntry, author: NoteAuthor) {
    if (author.by === "user") return;
    if (entry.author.by === "user" || entry.pinned)
      throw noteError(
        `${entry.id}는 사용자가 직접 적었거나 고정한 항목이라 바꿀 수 없습니다. 다른 사실을 알게 됐으면 disagreesWith로 새 항목을 적으세요.`,
        403,
      );
  }

  edit(id: string, entryId: string, patch: NotePatch, author: NoteAuthor) {
    const parsed = notePatchSchema.parse(patch);
    refuseSecrets(parsed);
    const change = this.change(
      id,
      "edit",
      author,
      `${entryId.toUpperCase()} 수정`,
      (draft) => {
        const entry = draft.find(entryId);
        if (entry.archived)
          throw noteError("보관함에 있는 항목입니다. 먼저 되돌리세요.", 409);
        this.editable(entry, author);
        const { has, instead } = kindFields[entry.kind];
        const foreign = Object.entries(parsed).flatMap(([field, value]) =>
          ["text", "evidence", ...has].includes(field) || !value?.length ? [] : [field],
        );
        if (foreign.length)
          throw noteError(
            `${noteKindLabel[entry.kind]}에는 ${foreign.join(", ")} 칸이 없어 ${entry.id}을(를) 고치지 않았습니다. ${instead}`,
          );
        if (parsed.text !== undefined)
          entry.text =
            entry.kind === "post"
              ? post.parse(parsed.text)
              : line(NOTE_TEXT_LIMIT).parse(parsed.text);
        if ("topic" in parsed && entry.kind === "fact") {
          if (parsed.topic) entry.topic = parsed.topic;
          else delete entry.topic;
        }
        if (entry.kind === "trial") {
          if (parsed.outcome) entry.outcome = parsed.outcome;
          for (const field of ["result", "reason"] as const)
            if (field in parsed) {
              if (parsed[field]) entry[field] = parsed[field];
              else delete entry[field];
            }
          if (parsed.metrics) {
            if (parsed.metrics.length) entry.metrics = parsed.metrics;
            else delete entry.metrics;
          }
        }
        if (parsed.evidence) {
          const known = new Map((entry.evidence || []).map((e) => [e.path, e]));
          if (parsed.evidence.length)
            entry.evidence = parsed.evidence.map(
              (path) => known.get(path) || { path, state: "unchecked" as const },
            );
          else delete entry.evidence;
        }
        if (entry.kind === "trial") {
          if (entry.metrics?.length && !entry.evidence?.length && author.by !== "user")
            throw noteError("숫자 결과에는 결과 파일 경로(evidence)가 필요합니다.");
          if (entry.outcome === "dropped" && !entry.reason)
            throw noteError("버린 시도에는 이유(reason)가 필요합니다.");
        }
        entry.editedAt = this.clock();
      },
    );
    return { entry: this.get(id).entries.find((e) => e.id === entryId.toUpperCase())!, change };
  }

  archive(id: string, entryIds: string[], author: NoteAuthor, reason?: string) {
    const clean = optionalLine(300).parse(reason);
    return this.change(
      id,
      "archive",
      author,
      `${entryIds.map((e) => e.toUpperCase()).join(", ")} 보관${clean ? `: ${clean}` : ""}`,
      (draft) => {
        for (const entryId of entryIds) {
          const entry = draft.find(entryId);
          if (entry.archived) continue;
          this.editable(entry, author);
          this.putAway(draft, entry, author.by, clean);
        }
      },
    );
  }

  /** Archives one entry in a draft and settles its disagreements. */
  putAway(
    draft: NoteDraft,
    entry: NoteEntry,
    by: NoteAuthor["by"],
    reason?: string,
  ) {
    entry.archived = { at: this.clock(), by, ...(reason ? { reason } : {}) };
    for (const other of draft.entries)
      if (other.conflicts?.includes(entry.id)) {
        other.conflicts = other.conflicts.filter((c) => c !== entry.id);
        if (!other.conflicts.length) delete other.conflicts;
      }
    delete entry.conflicts;
  }

  restore(id: string, entryId: string, author: NoteAuthor) {
    return this.change(
      id,
      "restore",
      author,
      `${entryId.toUpperCase()} 되돌리기`,
      (draft) => {
        delete draft.find(entryId).archived;
      },
    );
  }

  pin(id: string, entryId: string, pinned: boolean) {
    return this.change(
      id,
      "edit",
      { by: "user" },
      `${entryId.toUpperCase()} ${pinned ? "고정" : "고정 해제"}`,
      (draft) => {
        const entry = draft.find(entryId);
        if (pinned) entry.pinned = true;
        else delete entry.pinned;
      },
    );
  }

  /** Settles a disagreement. "keep" archives the lines this one disagrees
   * with; without it every line stays and the mark goes. */
  settle(id: string, entryId: string, keep: boolean) {
    const upper = entryId.toUpperCase();
    return this.change(
      id,
      "edit",
      { by: "user" },
      keep ? `${upper}이(가) 맞다고 정리` : `${upper}의 '결과가 다름' 표시 해제`,
      (draft) => {
        const entry = draft.find(upper);
        const others = entry.conflicts || [];
        const settle = (line: NoteEntry, ids: string[]) =>
          (line.settled = [...new Set([...(line.settled || []), ...ids])]);
        settle(entry, others);
        for (const other of others) {
          const found = draft.entries.find((e) => e.id === other);
          if (!found) continue;
          settle(found, [upper]);
          if (keep) this.putAway(draft, found, "user", `${upper}이(가) 맞음`);
          else {
            found.conflicts = (found.conflicts || []).filter((c) => c !== upper);
            if (!found.conflicts.length) delete found.conflicts;
          }
        }
        delete entry.conflicts;
      },
    );
  }

  /** What Harbor found when it looked for the files. Not a change to the
   * notes: no history record, no new revision. */
  evidence(id: string, entryId: string, states: Record<string, "found" | "missing">) {
    const notebook = this.find(id);
    const entry = notebook?.entries.find((e) => e.id === entryId);
    if (!notebook || !entry?.evidence) return;
    const evidence = entry.evidence.map((e) => ({
      ...e,
      state: states[e.path] || e.state,
    }));
    if (same(evidence, entry.evidence)) return;
    this.write({
      ...notebook,
      entries: notebook.entries.map((e) => (e.id === entryId ? { ...e, evidence } : e)),
    });
  }

  /** Puts entries and texts back as they were before a change, unless they
   * changed again since. */
  undo(id: string, revision: number) {
    const notebook = this.get(id);
    const change = notebook.changes.find((c) => c.revision === revision);
    if (!change) throw noteError("되돌릴 기록이 없습니다.", 404);
    if (change.undone) throw noteError("이미 되돌린 변경입니다.", 409);
    const current = new Map(notebook.entries.map((e) => [e.id, e]));
    // Evidence checks and the mark of an undone tidy-up are no later changes.
    const plain = (entry?: NoteEntry) =>
      entry && {
        ...entry,
        keep: undefined,
        evidence: entry.evidence?.map((e) => e.path),
      };
    const moved =
      change.after.some((e) => !same(plain(current.get(e.id)), plain(e))) ||
      (change.goal && notebook.goal !== change.goal.after) ||
      (change.constraints && notebook.constraints !== change.constraints.after);
    if (moved)
      throw noteError(
        "그 뒤에 다시 바뀐 항목이 있습니다. 더 최근 변경부터 되돌리세요.",
        409,
      );
    this.change(id, "undo", { by: "user" }, `되돌림: ${change.summary}`, (draft) => {
      const before = new Map(
        change.before.map((e) => {
          const keep =
            current.get(e.id)?.keep ||
            (change.action === "tidy" && !e.archived);
          return [e.id, { ...clone(e), ...(keep ? { keep } : {}) }];
        }),
      );
      const touched = new Set([
        ...change.after.map((e) => e.id),
        ...before.keys(),
      ]);
      draft.entries = draft.entries.flatMap((entry) =>
        !touched.has(entry.id)
          ? [entry]
          : before.has(entry.id)
            ? [before.get(entry.id)!]
            : [],
      );
      const present = new Set(draft.entries.map((e) => e.id));
      for (const [entryId, entry] of before)
        if (!present.has(entryId)) draft.entries.push(entry);
      if (change.goal) draft.goal = change.goal.before;
      if (change.constraints) draft.constraints = change.constraints.before;
    });
    const next = this.get(id);
    this.write({
      ...next,
      changes: next.changes.map((c) =>
        c.revision === revision ? { ...c, undone: true } : c,
      ),
    });
    return this.get(id);
  }

  /** Marks what a session is doing. One line per session. `key` stands for a
   * session on a server whose terminal is not known. */
  startWork(
    id: string,
    text: string,
    author: NoteAuthor,
    options: { at?: number; key?: string } = {},
  ): NoteWork {
    const clean = line(NOTE_WORK_LIMIT).parse(text);
    refuseSecrets(clean);
    const { at, key } = options;
    const notebook = this.get(id);
    const number = (notebook.counters.W || 0) + 1;
    const work: NoteWork = whole({
      id: `W${number}`,
      text: clean,
      author,
      startedAt: at ?? this.clock(),
      ...(key ? { key } : {}),
    });
    this.write({
      ...notebook,
      counters: { ...notebook.counters, W: number },
      work: [
        ...notebook.work.filter(
          (w) =>
            !(author.terminalId && w.author.terminalId === author.terminalId) &&
            !(key && w.key === key),
        ),
        work,
      ].slice(-50),
      updatedAt: this.clock(),
    });
    return work;
  }
  endWork(id: string, ended: (work: NoteWork) => boolean) {
    const notebook = this.find(id);
    if (!notebook?.work.some(ended)) return false;
    this.write({
      ...notebook,
      work: notebook.work.filter((w) => !ended(w)),
      updatedAt: this.clock(),
    });
    return true;
  }

  summary(notebook: Notebook): NotebookSummary {
    const active = activeNotes(notebook);
    return {
      id: notebook.id,
      kind: notebook.kind,
      name: notebook.name,
      ...(notebook.hostId ? { hostId: notebook.hostId } : {}),
      revision: notebook.revision,
      updatedAt: notebook.updatedAt,
      facts: active.filter((e) => e.kind === "fact").length,
      trials: active.filter((e) => e.kind === "trial").length,
      posts: active.filter((e) => e.kind === "post").length,
      conflicts: active.filter((e) => e.conflicts?.length).length,
      work: notebook.work.length,
      hosts: [...new Set(notebook.folders.map((f) => f.hostId))],
    };
  }
}
