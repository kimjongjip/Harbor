import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { dayKey, type DayNumber } from "../shared/day.js";
import {
  dayAfter,
  JOURNAL_COUNT,
  journalCut,
  journalOutcomes,
  mondayOf,
  placeKey,
  spanTime,
  weekDates,
  weekLabel,
  type JournalDay,
  type JournalFigure,
  type JournalImage,
  type JournalIndex,
  type JournalListDay,
  type JournalListPlace,
  type JournalPlace,
  type JournalPlaceView,
  type JournalProblem,
  type JournalSummary,
  type JournalWeek,
  type JournalWeekView,
} from "../shared/journal.js";
import {
  dayFile,
  dayFileName,
  JOURNAL_LIST,
  JOURNAL_LOOK,
  listFile,
  WEEK_FILE,
  weekFile,
  weekFolderName,
} from "../shared/journal-file.js";
import { journalBlocks, placeBlocks } from "../shared/journal-text.js";
import type { NoteSettings } from "../shared/notes.js";
import { journalDocx, type DocxPicture } from "./journal-docx.js";
import { collectDay, pictureShape, type JournalSourceDependencies } from "./journal-source.js";
import {
  askTwice,
  dayPrompt,
  materialTexts,
  readDay,
  readWeek,
  weekMaterial,
  weekPrompt,
  type DayDraft,
  type JournalAsk,
} from "./journal-write.js";
import { readIfAny, replaceFile } from "./replace-file.js";

const MINUTE = 60_000;
/** After a failure, and how often one night tries. */
const RETRY_MS = 10 * MINUTE;
const TRIES = 3;
/** How far back a day that was missed is still written by itself. */
const CATCH_UP_DAYS = 14;
const FIRST_DAYS = 7;
/** Today's page is brought up to date this long after the last time: while
 * nobody looks, while it is on a screen, and when someone opens it. */
const LIVE_MS = 60 * MINUTE,
  WATCHED_MS = 30 * MINUTE,
  OPENED_MS = 10 * MINUTE;
/** A page on a screen asks at least this often. */
const LOOKING_MS = 2 * MINUTE;
/** Questions to the AI at the same time. */
const TOGETHER = 3;
/** The folder for reading without Harbor. */
export const READABLE = "Harbor 일지";

export interface JournalDependencies extends JournalSourceDependencies {
  settings(): NoteSettings;
  /** The days Harbor kept a record of, the newest first. */
  recordedDays(): string[];
  /** One of them in a few words; nothing when no AI worked. */
  brief(date: string): { line: string; worked: number } | undefined;
  projectName(id: string): string | undefined;
  /** One answer without tools from an AI on this PC. */
  ask: JournalAsk;
  exists(
    hostId: string,
    path: string,
    cwd: string,
  ): Promise<"found" | "missing" | undefined>;
  changed?(): void;
  clock?(): number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
const place = { name: z.string(), projectId: optional(z.string()) };
const numberSchema = z.object({
  name: z.string(),
  value: z.number(),
  from: optional(z.number()),
  unit: optional(z.string()),
  evidence: z.string(),
  missing: optional(z.boolean()),
});
const figureSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bars"),
    title: z.string(),
    unit: optional(z.string()),
    evidence: z.string(),
    missing: optional(z.boolean()),
    items: z.array(z.object({ label: z.string(), value: z.number() })).min(1),
  }),
  z.object({
    kind: z.literal("flow"),
    title: z.string(),
    nodes: z.array(z.object({ id: z.string(), label: z.string() })).min(1),
    edges: z.array(z.object({ from: z.string(), to: z.string(), label: optional(z.string()) })),
  }),
  z.object({
    kind: z.literal("image"),
    title: z.string(),
    file: z.string().regex(/^[\w-]+\.(?:png|jpg|gif)$/),
    path: z.string(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
]);
const provider = z.enum(["codex", "claude", "antigravity"]);
const daySchema = z.object({
  date: z.string().regex(DATE),
  from: z.number(),
  to: z.number(),
  writtenAt: z.number(),
  provider,
  headline: z.array(z.string()),
  projects: z.array(
    z.object({
      ...place,
      headline: optional(z.string()),
      about: optional(z.string()),
      summary: z.string(),
      now: optional(z.array(z.string())),
      talks: optional(
        z.array(
          z.object({
            title: z.string(),
            said: z.array(z.string()),
            decided: z.array(z.string()),
            open: z.array(z.string()),
            provider,
            tab: z.string(),
            host: optional(z.string()),
            hostId: z.string(),
            sessionId: z.string(),
            from: optional(z.number()),
            to: optional(z.number()),
          }),
        ),
      ),
      finished: optional(z.boolean()),
      decide: optional(z.array(z.string())),
      works: z.array(
        z.object({
          title: z.string(),
          outcome: z.enum(journalOutcomes),
          result: z.string(),
          did: optional(z.string()),
          why: optional(z.string()),
        }),
      ),
      numbers: z.array(numberSchema),
      figures: z.array(figureSchema),
      left: z.array(z.string()),
      spans: z.array(z.tuple([z.number(), z.number()])),
    }),
  ),
  decide: z.array(z.string()),
  counts: z.object({
    conversations: z.number(),
    files: z.number(),
    checks: z.number(),
    failed: z.number(),
  }),
  missed: optional(z.string()),
  draft: optional(z.boolean()),
});
const weekSchema = z.object({
  monday: z.string().regex(DATE),
  days: z.array(z.string()),
  writtenAt: z.number(),
  provider,
  headline: z.array(z.string()),
  projects: z.array(
    z.object({
      ...place,
      summary: optional(z.string()),
      talked: optional(z.array(z.string())),
      did: z.array(z.string()),
      numbers: z.array(numberSchema),
      figures: z.array(figureSchema),
      failed: z.array(z.object({ what: z.string(), why: z.string() })),
      left: z.array(z.string()),
    }),
  ),
});
const stateSchema = z.object({
  /** The first day that is written by itself. */
  since: z.string().regex(DATE).optional().catch(undefined),
  /** Days on which nothing happened. */
  empty: z.array(z.string()).catch([]),
  problems: z
    .array(z.object({ key: z.string(), at: z.number(), text: z.string() }))
    .catch([]),
  /** Which JOURNAL_LOOK the readable files have. */
  look: z.number().optional().catch(undefined),
});

const refused = (text: string, status = 400) => Object.assign(new Error(text), { status });
const isWeek = (key: string) => key.startsWith("week:");

/** "일지": writes a page for every day with work, and one for every week, and
 * never deletes one. Today's is brought up to date while the day goes on. */
export class Journal {
  private readonly days = new Map<string, JournalDay>();
  private readonly weeks = new Map<string, JournalWeek>();
  private scheduled = false;
  private state: z.infer<typeof stateSchema> = { empty: [], problems: [] };
  private readonly clock: () => number;
  private readonly abort = new AbortController();
  private readonly tries = new Map<string, { night: number; count: number; at: number }>();
  /** Weeks with a readable page that is not up to date. */
  private readonly stale = new Set<string>();
  private staleAt = 0;
  private revision = Date.now();
  private writing?: string;
  /** Parts of a page that are done, for when another part failed. */
  private readonly drafted = new Map<string, DayDraft>();
  /** When today's page was last tried, looked at and opened. */
  private triedAt = 0;
  private seenAt = 0;
  private openedAt = 0;

  constructor(
    /** Without a folder, nothing is written. */
    private readonly directory: string | undefined,
    private readonly deps: JournalDependencies,
  ) {
    this.clock = deps.clock || Date.now;
    if (!directory) return;
    for (const name of ["days", "weeks", "images", "old", READABLE])
      mkdirSync(join(directory, name), { recursive: true, mode: 0o700 });
    this.load("days", daySchema, (day) => this.days.set(day.date, day));
    this.load("weeks", weekSchema, (week) => this.weeks.set(week.monday, week));
    try {
      this.state = stateSchema.parse(JSON.parse(readIfAny(this.path("state.json")) || "{}"));
    } catch {
      /* A new one begins. */
    }
  }
  stop() {
    this.abort.abort();
  }

  // -- Files --------------------------------------------------------------------

  private path(...names: string[]) {
    return join(this.directory!, ...names);
  }
  private load<T extends z.ZodType>(folder: string, schema: T, keep: (page: z.output<T>) => void) {
    for (const name of readdirSync(this.path(folder)))
      if (name.endsWith(".json") && DATE.test(name.slice(0, -5)))
        try {
          keep(schema.parse(JSON.parse(readFileSync(this.path(folder, name), "utf8"))));
        } catch (error) {
          // It stays where it is; a new page moves it aside.
          console.warn(`The journal page ${name} could not be read:`, error);
        }
  }
  private saveState() {
    if (this.directory) replaceFile(this.path("state.json"), JSON.stringify(this.state));
  }
  /** Writes a page. The one it replaces is kept beside it; of a day that is
   * still going on only the last one before the night's. */
  private keep(folder: "days" | "weeks", key: string, page: JournalDay | JournalWeek) {
    const file = this.path(folder, `${key}.json`);
    const grows = "draft" in page && page.draft && this.days.get(key)?.draft;
    if (!grows && existsSync(file))
      renameSync(file, this.path("old", `${folder}-${key}-${this.clock()}.json`));
    replaceFile(file, `${JSON.stringify(page, null, 1)}\n`);
  }
  readable() {
    return this.directory && this.path(READABLE);
  }
  /** The weeks that have a page, the newest first. */
  private mondays() {
    return [...new Set([...this.weeks.keys(), ...[...this.days.keys()].map(mondayOf)])].sort().reverse();
  }
  /** The same weeks as pages any browser opens. One that cannot be replaced,
   * because it is open in Word for example, is left for a later time. */
  private publish(mondays: string[], attempts?: number) {
    const picture = (image: JournalImage) => {
      const found = this.picture(image);
      return found && `data:image/${found.type === "jpg" ? "jpeg" : found.type};base64,${found.bytes.toString("base64")}`;
    };
    const put = (monday: string, name: string, text: () => string) => {
      const file = this.path(READABLE, name);
      try {
        mkdirSync(dirname(file), { recursive: true });
        replaceFile(file, text(), attempts);
      } catch (error) {
        console.warn("A readable page of the journal could not be written:", error);
        this.stale.add(monday);
        try {
          rmSync(`${file}.tmp`, { force: true });
        } catch {
          /* The next try writes over it. */
        }
      }
    };
    for (const monday of mondays) {
      this.stale.delete(monday);
      const folder = weekFolderName(monday);
      const view = this.week(monday);
      for (const { date } of view.days)
        put(monday, join(folder, `${dayFileName(date)}.html`), () => dayFile(view, date, picture));
      if (view.week) put(monday, join(folder, `${WEEK_FILE}.html`), () => weekFile(view, picture));
    }
    put(mondays[0], JOURNAL_LIST, () => listFile(this.mondays().map((monday) => this.week(monday))));
  }
  /** Writes again what could not be written, and gives the pages of an older
   * Harbor the look of the new ones, once: it is done when all have it. */
  private refresh() {
    const older = this.state.look !== JOURNAL_LOOK;
    if (older && !this.staleAt) for (const monday of this.mondays()) this.stale.add(monday);
    if (this.stale.size && this.clock() - this.staleAt >= RETRY_MS) {
      this.staleAt = this.clock();
      this.publish([...this.stale], 1);
    }
    if (!older || this.stale.size) return;
    // The title font of 2.3.0; no page names it any more.
    const font = this.path(READABLE, "글꼴");
    try {
      for (const name of ["MaruBuri-Bold.woff2", "OFL.txt"]) rmSync(join(font, name), { force: true });
      rmdirSync(font);
    } catch {
      /* It was not there, is in use, or holds something else. */
    }
    this.state.look = JOURNAL_LOOK;
    this.saveState();
  }
  picture(image: Pick<JournalImage, "file">): DocxPicture | undefined {
    if (!this.directory || !/^[\w-]+\.(?:png|jpg|gif)$/.test(image.file)) return;
    try {
      const bytes = readFileSync(this.path("images", image.file));
      const shape = pictureShape(bytes);
      return shape && { ...shape, bytes };
    } catch {
      return;
    }
  }

  // -- What is due --------------------------------------------------------------

  private get cut() {
    const { nightAt } = this.deps.settings();
    return (date: string) => journalCut(date, nightAt);
  }
  /** A page begins where the one before ended, so that nothing falls between
   * them when the hour was changed. */
  private begin(date: string) {
    const before = this.days.get(dayAfter(date, -1));
    const cut = this.cut(dayAfter(date, -1));
    return before && !before.draft ? Math.min(before.to, this.cut(date)) : cut;
  }
  /** Pages whose time has come and that are not there, the oldest first. */
  due(now = this.clock()): string[] {
    const today = dayKey(now);
    const since = this.state.since || today;
    const oldest = dayAfter(today, -CATCH_UP_DAYS);
    const found: string[] = [];
    for (let date = since > oldest ? since : oldest; date <= today; date = dayAfter(date, 1)) {
      const end = this.cut(date);
      if (now < end) break;
      const page = this.days.get(date);
      if (page ? page.to < end : !this.state.empty.includes(date)) found.push(date);
      // The week ends with its Sunday, also when that was a day off.
      const monday = mondayOf(date);
      if (date !== dayAfter(monday, 6)) continue;
      const week = this.weeks.get(monday);
      const written = weekDates(monday).filter((day) => this.days.has(day));
      const waits = found.some((key) => mondayOf(key) === monday);
      if ((written.length || waits) && !(week && week.writtenAt >= end)) found.push(`week:${monday}`);
    }
    return found;
  }

  /** Writes what is due. Never rejects: nobody waits for it. */
  async tick() {
    this.scheduled = true;
    await this.owed();
    await this.live();
  }
  private async owed() {
    if (!this.directory || this.writing || this.abort.signal.aborted) return;
    try {
      this.refresh();
      const now = this.clock(),
        today = dayKey(now);
      if (!this.state.since || !this.deps.settings().journal) {
        // It begins with the days Harbor has already recorded. While it is
        // off, no day is owed.
        const first = this.deps.recordedDays().at(-1);
        const oldest = dayAfter(today, -FIRST_DAYS);
        const since =
          this.deps.settings().journal && first && first < today
            ? first > oldest ? first : oldest
            : today;
        if (this.state.since !== since) {
          this.state.since = since;
          this.saveState();
        }
        if (!this.deps.settings().journal) return;
      }
      const night = this.lastCut(now);
      for (const key of this.due(now)) {
        if (this.abort.signal.aborted || !this.deps.settings().journal) return;
        const tried = this.tries.get(key);
        const count = tried?.night === night ? tried.count : 0;
        if (tried && tried.night === night && this.clock() - tried.at < RETRY_MS) {
          // The week waits for a day that is still tried again.
          if (count < TRIES) return;
          continue;
        }
        if (count >= TRIES) continue;
        this.tries.set(key, { night, count: count + 1, at: this.clock() });
        if (isWeek(key) && !weekDates(key.slice(5)).some((day) => this.days.has(day))) continue;
        try {
          await this.write(key, true);
        } catch {
          // The page tells what went wrong.
          return;
        }
      }
    } catch (error) {
      console.warn("The journal could not be written:", error);
    }
  }
  /** Someone has the journal on a screen. A Harbor without a schedule, as in a
   * test, asks no AI for that. */
  seen() {
    const now = this.clock();
    if (now - this.seenAt > LOOKING_MS) this.openedAt = now;
    this.seenAt = now;
    if (this.scheduled) void this.live();
  }
  /** Brings today's page up to date when there is something new to tell.
   * Never rejects either. */
  private async live() {
    try {
      if (!this.directory || this.writing || this.abort.signal.aborted) return;
      if (!this.deps.settings().journal) return;
      const now = this.clock(),
        today = dayKey(now);
      // After midnight a page can still be yesterday's.
      const date = [dayAfter(today, -1), today].find(
        (day) => this.begin(day) <= now && now < this.cut(day),
      );
      // The night has the whole day soon enough.
      if (!date || this.cut(date) - now < WATCHED_MS) return;
      const page = this.days.get(date);
      const since = page?.to ?? this.begin(date);
      const tasks = this.deps.tasks(since, now);
      if (!tasks.length) return;
      // An answer came, not only a question.
      const ended = tasks.some((task) =>
        task.spans.some(([, to], n) => to > since && !(task.open && n === task.spans.length - 1)),
      );
      const last = Math.max(
        page?.writtenAt ?? Math.min(...tasks.map((task) => task.spans[0][0])),
        this.triedAt,
      );
      const wait = !ended
        ? LIVE_MS
        : this.openedAt > last
          ? OPENED_MS
          : now - this.seenAt < LOOKING_MS
            ? WATCHED_MS
            : LIVE_MS;
      if (now - last < wait) return;
      this.triedAt = now;
      await this.write(date, true, undefined, true);
    } catch (error) {
      // The page tells what went wrong.
      if (!this.abort.signal.aborted) console.warn("Today's journal could not be written:", error);
    }
  }
  private lastCut(now: number) {
    const today = dayKey(now);
    return [today, dayAfter(today, -1), dayAfter(today, -2)]
      .map(this.cut)
      .find((at) => at <= now)!;
  }

  // -- Writing ------------------------------------------------------------------

  /** Writes one page now: "2026-12-22" or "week:2026-12-21". One at a time.
   * `begun` is told when there is something to write and the AI gets it.
   * `live` adds only what is new. */
  async write(key: string, night = false, begun?: () => void, live = false): Promise<void> {
    if (!this.directory)
      throw refused("일지 폴더를 열지 못해 쓸 수 없습니다. Harbor를 다시 시작해 보세요.", 409);
    if (this.writing) throw refused("다른 일지를 쓰는 중입니다. 끝난 뒤 다시 누르세요.", 409);
    const date = isWeek(key) ? key.slice(5) : key;
    if (!DATE.test(date) || (isWeek(key) && mondayOf(date) !== date) || date > dayKey(this.clock()))
      throw refused("날짜를 확인하세요.");
    this.writing = key;
    this.touch();
    try {
      if (isWeek(key)) await this.writeWeek(date, begun);
      else await this.writeDay(date, night, begun, live);
      this.state.problems = this.state.problems.filter((problem) => problem.key !== key);
      this.saveState();
    } catch (error) {
      if (!this.abort.signal.aborted && (error as { status?: number }).status === undefined) {
        const problem: JournalProblem = {
          key,
          at: this.clock(),
          text: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        };
        this.state.problems = [
          problem,
          ...this.state.problems.filter((one) => one.key !== key),
        ].slice(0, 20);
        this.saveState();
      }
      throw error;
    } finally {
      this.writing = undefined;
      this.touch();
    }
  }
  private touch() {
    this.revision++;
    this.deps.changed?.();
  }
  private ask() {
    const { tidyProvider } = this.deps.settings();
    return {
      provider: tidyProvider,
      ask: (prompt: string) => this.deps.ask(tidyProvider, prompt, this.abort.signal),
    };
  }

  private async writeDay(date: string, night: boolean, begun?: () => void, live = false) {
    const from = this.begin(date),
      to = Math.min(this.cut(date), this.clock());
    if (to <= from) throw refused("이날은 아직 기록된 일이 없습니다.", 409);
    const old = this.days.get(date);
    const of = (page: JournalDay | undefined, project: JournalPlace) =>
      page?.projects.find((one) => placeKey(one) === placeKey(project));
    const material = await collectDay(
      this.deps,
      date,
      from,
      to,
      {
        // What the last page left open, to say what became of it.
        before: (project) => {
          const last = [...this.days.keys()].filter((day) => day < date).sort().at(-1);
          return of(last === undefined ? undefined : this.days.get(last), project)?.left || [];
        },
        // Only a page that was still growing: one written as a whole is
        // written anew.
        written: (project) => (old?.draft ? of(old, project) : undefined),
        ...(live && old?.draft ? { since: old.to } : {}),
      },
      this.abort.signal,
    );
    if (!material.chats.length) {
      if (!night)
        throw refused(["이날은 기록된 일이 없습니다.", material.missed].filter(Boolean).join(" "), 409);
      // A server that is off now can still have it tomorrow.
      if (material.missed) throw new Error(material.missed);
      // Only a day that is over is known to be empty.
      if (to < this.cut(date)) return;
      this.state.empty = [...this.state.empty.filter((day) => day !== date), date].slice(-60);
      return;
    }
    begun?.();
    const texts = materialTexts(material);
    const { provider, ask } = this.ask();
    const write = async (text: string) => {
      const known = this.drafted.get(text);
      if (known) return known;
      const draft = await askTwice(dayPrompt(date, text), ask, (answer) => readDay(answer, material, text));
      this.drafted.set(text, draft);
      return draft;
    };
    const drafts: DayDraft[] = [];
    for (let n = 0; n < texts.length; n += TOGETHER) {
      const done = await Promise.allSettled(texts.slice(n, n + TOGETHER).map(write));
      for (const one of done) {
        // The parts that did come out are used when it is tried again.
        if (one.status === "rejected") throw one.reason;
        drafts.push(one.value);
      }
    }
    const checked = await this.checked(material, drafts.flatMap((draft) => draft.projects));
    const has = (all: JournalPlace[], project: JournalPlace) =>
      all.find((one) => placeKey(one) === placeKey(project));
    // The project with the most work comes first. One without news keeps its
    // part, with the time as it is now.
    const projects = material.projects.flatMap((project): JournalDay["projects"] => {
      const part = of({ projects: checked } as JournalDay, project) || (old?.draft && of(old, project));
      return part ? [{ ...part, spans: project.spans }] : [];
    });
    if (old?.draft) projects.push(...old.projects.filter((project) => !has(material.projects, project)));
    const page: JournalDay = {
      date,
      from,
      to,
      writtenAt: this.clock(),
      provider,
      headline: projects.flatMap((one) => one.headline || []).slice(0, JOURNAL_COUNT.headline),
      projects,
      decide: projects.flatMap((one) => one.decide || []),
      counts: material.counts,
      ...(material.missed ? { missed: material.missed } : {}),
      ...(to < this.cut(date) ? { draft: true } : {}),
    };
    this.drafted.clear();
    this.keep("days", date, page);
    this.days.set(date, page);
    this.state.empty = this.state.empty.filter((day) => day !== date);
    this.publish([mondayOf(date)]);
  }
  /** Copies the chosen pictures, and looks whether the files the numbers come
   * from are there. */
  private async checked(
    material: Awaited<ReturnType<typeof collectDay>>,
    projects: ReturnType<typeof readDay>["draft"]["projects"],
  ): Promise<JournalDay["projects"]> {
    const homes = (project: JournalPlace) => {
      const key = material.projects.find((one) => placeKey(one) === placeKey(project))?.key;
      return key ? material.places.get(key) || [] : [];
    };
    const missing = async (project: JournalPlace, path: string) => {
      const states = await Promise.all(
        homes(project).map(({ hostId, cwd }) =>
          this.deps.exists(hostId, path, cwd).catch(() => undefined),
        ),
      );
      return states.length > 0 && states.every((state) => state === "missing");
    };
    const done: JournalDay["projects"] = [];
    for (const { pictures, ...project } of projects) {
      const numbers: DayNumber[] = [];
      for (const number of project.numbers)
        numbers.push(
          (await missing(project, number.evidence)) ? { ...number, missing: true } : number,
        );
      const figures: JournalFigure[] = [];
      for (const figure of project.figures)
        figures.push(
          figure.kind === "bars" && (await missing(project, figure.evidence))
            ? { ...figure, missing: true }
            : figure,
        );
      for (const { picture, title } of pictures) {
        // The same picture has the same name, however often it is chosen.
        const file = `${createHash("sha256").update(picture.bytes).digest("hex").slice(0, 32)}.${picture.type}`;
        if (!existsSync(this.path("images", file)))
          writeFileSync(this.path("images", file), picture.bytes);
        const { path, width, height } = picture;
        figures.push({ kind: "image", title, file, path, width, height });
      }
      done.push({ ...project, numbers, figures });
    }
    return done;
  }

  private async writeWeek(monday: string, begun?: () => void) {
    const { days } = this.week(monday);
    if (!days.length) throw refused("이 주에는 아직 일지가 없습니다.", 409);
    begun?.();
    const material = weekMaterial(days);
    const { provider, ask } = this.ask();
    const draft = await askTwice(weekPrompt(monday, material), ask, (answer) =>
      readWeek(answer, material),
    );
    const page: JournalWeek = {
      monday,
      days: days.map((day) => day.date).sort(),
      writtenAt: this.clock(),
      provider,
      ...draft,
    };
    this.keep("weeks", monday, page);
    this.weeks.set(monday, page);
    this.publish([monday]);
  }

  // -- Views ----------------------------------------------------------------------

  /** A renamed project keeps its pages under the new name. */
  private named<T extends JournalPlace>(project: T): T {
    const name = project.projectId && this.deps.projectName(project.projectId);
    return name && name !== project.name ? { ...project, name } : project;
  }
  summary(): JournalSummary {
    return { revision: this.revision, ...(this.writing ? { writing: this.writing } : {}) };
  }
  index(): JournalIndex {
    const mondays = new Map<string, JournalListDay[]>();
    const dates = new Set([...this.days.keys(), ...this.deps.recordedDays()]);
    for (const date of [...dates].sort().reverse()) {
      const page = this.days.get(date);
      const brief = page
        ? { line: page.headline[0] || "", worked: spanTime(page.projects.flatMap((one) => one.spans)) }
        : this.deps.brief(date);
      if (brief)
        mondays.set(mondayOf(date), [
          ...(mondays.get(mondayOf(date)) || []),
          { date, written: !!page, ...brief },
        ]);
    }
    for (const monday of this.weeks.keys()) if (!mondays.has(monday)) mondays.set(monday, []);
    // By its name: a folder can have become a project only later.
    const projects = new Map<string, JournalListPlace>();
    for (const date of [...this.days.keys()].sort().reverse())
      for (const project of this.days.get(date)!.projects) {
        const { name, projectId, summary, left, finished } = this.named(project);
        if (!projects.has(name))
          projects.set(name, {
            name,
            ...(projectId ? { projectId } : {}),
            date,
            summary,
            left,
            ...(finished ? { finished } : {}),
          });
      }
    return {
      revision: this.revision,
      today: dayKey(this.clock()),
      weeks: [...mondays]
        .sort(([a], [b]) => (a < b ? 1 : -1))
        .map(([monday, days]) => {
          const line = this.weeks.get(monday)?.headline[0];
          return { monday, days, ...(line ? { line } : {}) };
        }),
      projects: [...projects.values()],
      ...(this.writing ? { writing: this.writing } : {}),
      problems: this.state.problems,
      settings: this.deps.settings(),
    };
  }
  week(monday: string): JournalWeekView {
    const week = this.weeks.get(monday);
    return {
      monday,
      ...(week ? { week: { ...week, projects: week.projects.map((one) => this.named(one)) } } : {}),
      days: weekDates(monday)
        .reverse()
        .flatMap((date) => this.days.get(date) ?? [])
        .map((day) => ({ ...day, projects: day.projects.map((one) => this.named(one)) })),
    };
  }
  /** Every day on which something was done for one project. */
  place(name: string): JournalPlaceView {
    return {
      name,
      days: [...this.days.values()]
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .flatMap(({ date, projects }) => {
          const project = projects.map((one) => this.named(one)).find((one) => one.name === name);
          return project ? [{ date, project }] : [];
        }),
    };
  }
  /** A week, a day, one project of them, or without a week all days of one
   * project, as a Word document. */
  document(
    monday: string | undefined,
    wanted: { date?: string; place?: string },
    drawings: Record<string, Buffer>,
  ): { name: string; bytes: Buffer } {
    const blocks = monday
      ? journalBlocks(this.week(monday), wanted)
      : placeBlocks(this.place(wanted.place || ""));
    if (!blocks.some((block) => block.kind === (monday ? "project" : "day")))
      throw refused("저장할 일지가 없습니다.", 404);
    const name = [
      !monday ? "일지" : wanted.date ? `${wanted.date} 일지` : `${monday} ${weekLabel(monday)} 일지`,
      ...(wanted.place ? [wanted.place] : []),
    ].join(" ");
    const bytes = journalDocx(
      name,
      blocks,
      (key) => {
        const drawing = drawings[key];
        const shape = drawing && pictureShape(drawing);
        // Drawn at twice its size, to stay sharp on paper.
        return shape && { ...shape, width: shape.width / 2, height: shape.height / 2, bytes: drawing };
      },
      (image) => this.picture(image),
    );
    return { name: `${name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").trim()}.docx`, bytes };
  }
}
