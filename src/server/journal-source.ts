import type { AgentProvider } from "../shared/agent-provider.js";
import { dayNumberLabel, type DayCheck, type DayResult, type DayTaskView } from "../shared/day.js";
import {
  joinSpans,
  journalOutcomeLabel,
  placeKey,
  spanTime,
  type JournalPlace,
  type JournalProject,
} from "../shared/journal.js";
import type { MessageItem } from "../shared/types.js";
import { classifyUserMessage } from "../shared/user-message-origin.js";
import { addChecks, addFiles, turnWork } from "./day-work.js";
import { teamFile, teamOfChat } from "./journal-team.js";
import type { JournalChat, JournalMaterial, JournalPicture, JournalTurn } from "./journal-write.js";

export interface JournalConversation {
  hostId: string;
  provider: AgentProvider;
  sessionId: string;
  title: string;
  cwd: string;
}
export interface JournalSourceDependencies {
  /** What the page of the day recorded between two moments. */
  tasks(from: number, to: number): DayTaskView[];
  /** Conversations that said something since then. `all` is for a time in
   * which Harbor did not keep the day's record yet. */
  conversations(
    from: number,
    to: number,
    all: boolean,
  ): Promise<{ found: JournalConversation[]; missed: number }>;
  /** Whether Harbor kept the day's record before this day already. */
  recorded(date: string): boolean;
  /** One page of a conversation, the newest first, with times, for a day that
   * ends at `to`. `spans`: when an AI was at work, where the items do not show
   * it. */
  read(
    chat: JournalConversation,
    cursor: string | undefined,
    activity: boolean,
    to: number,
  ): Promise<{ items: MessageItem[]; nextCursor: string | null; spans?: [number, number][] }>;
  project(hostId: string, cwd: string, sessionId?: string): { id: string; name: string } | undefined;
  hostName(hostId: string): string;
  /** What the user set as a project's goal, a line each. */
  goal(projectId: string): string[];
  /** What was added to a project's notes in this time, a line each. */
  notes(projectId: string, from: number, to: number): string[];
  /** A picture file, or nothing when it is not there or too large. */
  picture(
    hostId: string,
    path: string,
    cwd: string,
  ): Promise<{ bytes: Buffer; modifiedAt: number } | undefined>;
}

const PAGES = 30;
const CHATS = 60;
/** Without a sign of life for longer, a turn was not at work. */
const PAUSE_MS = 30 * 60_000;
const PICTURES = 12;
const LOOK_AT = 40;
const agents = { claude: "Claude Code", codex: "Codex", antigravity: "agy" };

const folderName = (cwd: string) =>
  cwd.replace(/\\/g, "/").replace(/\/+$/, "").split("/").at(-1) || "폴더 없음";

interface Group {
  ask: string;
  /** Another AI or a notice began it. */
  auto: boolean;
  items: MessageItem[];
  at?: number;
  end?: number;
}
/** Splits a conversation where something was said to the AI. */
function groups(items: MessageItem[]): Group[] {
  const all: Group[] = [];
  for (const item of items) {
    if (["command", "command-output", "interrupt"].includes(item.origin || "")) continue;
    if ((item.kind === "user" && !item.midTurn) || !all.length)
      all.push({
        // Claude 2.1.35x calls a command of the project typed, tags and all.
        ask: item.kind === "user" && !item.origin ? classifyUserMessage(item.text).text : "",
        auto: item.kind !== "user" || !!item.origin,
        items: [],
        at: item.at,
        end: item.at,
      });
    const group = all.at(-1)!;
    group.items.push(item);
    if (item.at !== undefined) {
      group.at ??= item.at;
      group.end = Math.max(group.end ?? item.at, item.at);
    }
  }
  return all;
}
/** The last answer of a turn; a note on the way only when there is no other. */
function answerOf(items: MessageItem[]) {
  const said = items.filter((item) => item.kind === "assistant" && item.text.trim());
  return (
    said.filter((item) => item.phase === "final_answer" || item.turnStatus === "completed").at(-1) ||
    said.at(-1)
  )?.text.trim();
}

export interface ChatDay {
  turns: JournalTurn[];
  spans: [number, number][];
  files: string[];
  checks: DayCheck[];
  /** Everything an AI said or ran, to look for picture files. */
  words: string[];
}
/** What one conversation holds of the time between two moments. A record
 * without times gives its newest `untimed` turns. */
export function chatDay(
  items: MessageItem[],
  from: number,
  to: number,
  cwd: string,
  untimed = 0,
): ChatDay {
  const day: ChatDay = { turns: [], spans: [], files: [], checks: [], words: [] };
  const all = groups(items);
  const timed = all.some((group) => group.at !== undefined);
  const wanted = timed
    ? all.filter((group) => group.at !== undefined && group.at < to && group.end! >= from)
    : untimed > 0
      ? all.slice(-untimed)
      : [];
  for (const group of wanted) {
    // A turn can run over the border: each day has its part of it.
    const inside = timed
      ? group.items.filter((item) => item.at === undefined || (item.at >= from && item.at < to))
      : group.items;
    const answer = answerOf(inside) || "";
    const more = inside.flatMap((item) =>
      item.midTurn && !item.origin && item !== group.items[0] && item.text.trim() ? [item.text] : [],
    );
    if (group.ask || more.length || answer)
      day.turns.push({
        ...(group.at === undefined ? {} : { at: Math.max(from, group.at) }),
        ...(group.end === undefined ? {} : { end: Math.min(to, group.end) }),
        ask: group.ask,
        ...(more.length ? { more } : {}),
        answer,
      });
    const times = inside.flatMap((item) => (item.at === undefined ? [] : [item.at]));
    for (const [n, at] of times.entries()) {
      const last = day.spans.at(-1);
      if (n && last && at - last[1] < PAUSE_MS) last[1] = Math.max(last[1], at);
      else day.spans.push([at, at]);
    }
    const work = turnWork(inside[0]?.kind === "user" ? inside : [{ id: "", kind: "user", text: "" }, ...inside]);
    day.files = addFiles(day.files, work.files, cwd);
    day.checks = addChecks(day.checks, work.checks);
    for (const item of inside)
      if (item.kind !== "user") day.words.push([item.text, item.detail].filter(Boolean).join("\n"));
  }
  day.spans = joinSpans(day.spans.filter(([a, b]) => b > a));
  return day;
}

const picturePath = /(?:(?<![A-Za-z])[A-Za-z]:[\\/]|~?\/|\.{1,2}[\\/])?[^\s"'`<>()[\]{}|:*?=,;]+\.(?:png|jpe?g|gif)(?![\w.])/gi;
export function picturePaths(words: string[]) {
  const found = new Set<string>();
  for (const text of words)
    for (const [path] of text.matchAll(picturePath))
      // An address on the web keeps its slashes; a picture the user sent is not a result.
      if (!/^\/\//.test(path) && !/[\\/]harbor[\\/]attachments[\\/]/i.test(path)) found.add(path);
  return [...found];
}

export function pictureShape(
  bytes: Buffer,
): Pick<JournalPicture, "type" | "width" | "height"> | undefined {
  const size = (type: JournalPicture["type"], width: number, height: number) =>
    width > 0 && height > 0 ? { type, width, height } : undefined;
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return size("png", bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (bytes.length > 10 && /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6)))
    return size("gif", bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return;
    const marker = bytes[at + 1];
    // The frame's header, whatever kind of JPEG it is.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return size("jpg", bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5));
    at += 2 + bytes.readUInt16BE(at + 2);
  }
}

const resultLine = (from: string, { title, text, outcome, number }: DayResult) =>
  `${from} (${journalOutcomeLabel[outcome]}): ${title}. ${text}${
    number ? ` 숫자: ${number.name} ${dayNumberLabel(number)}, 결과 파일 ${number.evidence}` : ""
  }`;
type Recorded = Pick<DayTaskView, "checks" | "files"> & Partial<DayTaskView>;
function recordLines(tasks: Recorded[]) {
  return tasks.flatMap((task) => {
    const { result, parts = [] } = task;
    const passed = task.checks.filter((check) => check.ok).map((check) => check.text),
      failed = task.checks.filter((check) => check.ok === false).map((check) => check.text);
    const files = [...task.files.slice(0, 12)];
    const more = task.files.length - files.length + (task.moreFiles || 0);
    return [
      ...(result ? [resultLine("AI가 적은 결과", result)] : []),
      ...parts.map((part) => resultLine("팀이 나눠 한 일", part)),
      ...(passed.length ? [`통과한 검사: ${passed.join(", ")}`] : []),
      ...(failed.length ? [`실패한 검사: ${failed.join(", ")}`] : []),
      ...(files.length ? [`바뀐 파일: ${files.join(", ")}${more ? ` 그 밖에 ${more}개` : ""}`] : []),
      ...(task.stopped ? ["마지막 일은 답 없이 멈췄음"] : []),
      ...(task.open ? ["아직 진행 중"] : []),
    ];
  });
}

/** Gathers what happened between two moments, from the page of the day and
 * the CLIs' own records. */
export async function collectDay(
  deps: JournalSourceDependencies,
  date: string,
  from: number,
  to: number,
  known: {
    /** What the page before this one left open. */
    before(place: JournalPlace): string[];
    /** What this day's page already says. */
    written?(place: JournalPlace): JournalProject | undefined;
    /** When it was written: only what came after that is read. */
    since?: number;
  },
  signal: AbortSignal,
): Promise<JournalMaterial> {
  const { since } = known;
  // A line written after this time belongs to the next page.
  const inside = ({ at }: DayResult) => at >= from && at < to;
  const tasks = deps.tasks(from, to).map(({ result, parts, ...task }) => ({
    ...task,
    ...(result && inside(result) ? { result } : {}),
    ...(parts ? { parts: parts.filter(inside) } : {}),
  }));
  const chats = new Map<string, { chat: JournalConversation; tasks: DayTaskView[] }>();
  const at = (hostId: string, sessionId: string) => `${hostId}\n${sessionId}`;
  for (const task of tasks) {
    const key = at(task.hostId, task.sessionId || `:${task.id}`);
    const known = chats.get(key);
    if (known) known.tasks.push(task);
    else
      chats.set(key, {
        chat: {
          hostId: task.hostId,
          provider: task.provider,
          sessionId: task.sessionId || "",
          title: task.tab,
          cwd: task.cwd,
        },
        tasks: [task],
      });
  }
  const recorded = deps.recorded(date);
  const { found, missed: unlisted } = await deps.conversations(from, to, !recorded);
  for (const chat of found)
    if (!chats.has(at(chat.hostId, chat.sessionId)))
      chats.set(at(chat.hostId, chat.sessionId), { chat, tasks: [] });

  const projects: JournalMaterial["projects"] = [];
  const homes = new Map<string, { hostId: string; cwd: string }[]>();
  const read: JournalChat[] = [];
  const files = new Set<string>();
  const wantedPictures: { path: string; chat: JournalConversation; project: string }[] = [];
  let checks = 0,
    failed = 0,
    missed = unlisted,
    left = 0;
  const off = new Set<string>();
  for (const { chat, tasks: own } of chats.values()) {
    signal.throwIfAborted();
    if (read.length >= CHATS) {
      left++;
      continue;
    }
    // Harbor's own record says it all, unless it began in the middle of this
    // day: then the conversation itself fills in the rest. Of a team the
    // record has only what was finished.
    const team = teamOfChat(chat.sessionId);
    const whole = !!own.length && recorded && !team;
    const quiet =
      whole &&
      since !== undefined &&
      !own.some(
        (task) =>
          (task.result && task.result.at >= since) || task.spans.some(([, end]) => end > since),
      );
    let day: ChatDay | undefined;
    const worked: [number, number][] = [];
    if (!quiet && chat.sessionId && !off.has(chat.hostId))
      try {
        const pages: MessageItem[][] = [];
        let cursor: string | undefined;
        for (let page = 0; page < PAGES; page++) {
          const next = await deps.read(chat, cursor, !whole, to);
          signal.throwIfAborted();
          pages.unshift(next.items);
          for (const [a, b] of next.spans || [])
            if (a < to && b > from) worked.push([Math.max(a, from), Math.min(b, to)]);
          const first = next.items.find((item) => item.at !== undefined)?.at;
          if (!next.nextCursor || first === undefined || first < from) break;
          cursor = next.nextCursor;
        }
        const turns = own.flatMap((task) => task.spans.filter(([, , kind]) => kind === "work")).length;
        day = chatDay(pages.flat(), from, to, chat.cwd, turns);
      } catch (error) {
        if (signal.aborted) throw error;
        // This PC is never off: only that one conversation is unreadable.
        if (chat.hostId !== "local") off.add(chat.hostId);
      }
    if (!day && !quiet) missed++;
    if (!own.length && !day?.turns.length) continue;
    const place = deps.project(chat.hostId, chat.cwd, chat.sessionId || undefined);
    const name = place?.name || folderName(chat.cwd);
    let project = projects.find(
      (one) => placeKey(one) === placeKey({ name, ...(place ? { projectId: place.id } : {}) }),
    );
    if (!project) {
      project = {
        key: `P${projects.length + 1}`,
        name,
        ...(place ? { projectId: place.id } : {}),
        spans: [],
        goal: place ? deps.goal(place.id) : [],
        notes: place ? deps.notes(place.id, from, to) : [],
        before: known.before({ name, ...(place ? { projectId: place.id } : {}) }),
        news: false,
      };
      const written = known.written?.(project);
      if (written) project.written = written;
      projects.push(project);
    }
    const { hostId, cwd } = chat;
    const seen = homes.get(project.key) || [];
    if (seen.length < 6 && !seen.some((home) => home.hostId === hostId && home.cwd === cwd))
      homes.set(project.key, [...seen, { hostId, cwd }]);
    const ownFiles = [
      ...new Set([...own.flatMap((task) => task.files), ...(whole ? [] : day?.files || [])]),
    ];
    for (const file of ownFiles) files.add(`${chat.hostId}\n${chat.cwd}\n${file}`);
    const ownChecks =
      !whole && day?.checks.length ? day.checks : own.flatMap((task) => task.checks);
    checks += ownChecks.length;
    failed += ownChecks.filter((check) => check.ok === false).length;
    project.spans.push(
      ...own.flatMap((task) =>
        task.spans.flatMap(([a, b, kind]): [number, number][] => (kind === "work" && b > a ? [[a, b]] : [])),
      ),
      ...(whole ? [] : day?.spans || []),
      ...worked,
    );
    const turns: JournalTurn[] = quiet
      ? []
      : day?.turns.length
        ? // Earlier ones are in the page already.
          day.turns.filter((turn) => since === undefined || turn.end === undefined || turn.end >= since)
        : own.flatMap(({ ask, more, spans, askedAt = spans[0][0] }) =>
            // The goal of a team that was set before was not said in this time.
            [askedAt >= from ? ask : "", ...more].filter(Boolean).map((ask, n) => ({
              ...(n ? {} : { at: askedAt }),
              ask,
              answer: "",
            })),
          );
    const times = [
      ...own.flatMap((task) => task.spans.flatMap(([a, b]) => [a, b])),
      ...(day?.turns || []).flatMap((turn) => [turn.at, turn.end].filter((at) => at !== undefined)),
    ];
    const host = chat.hostId === "local" ? "" : deps.hostName(chat.hostId);
    // Where the record is not whole, the conversation shows whether it went on.
    const news = !quiet && (whole || since === undefined || !!turns.length);
    if (news) project.news = true;
    read.push({
      key: "",
      project: project.key,
      // A team is several AIs; its title says that it is one.
      label: [team ? "" : agents[chat.provider], deps.hostName(chat.hostId), chat.title]
        .filter(Boolean)
        .join(" · "),
      place: {
        provider: chat.provider,
        tab: chat.title,
        ...(host ? { host } : {}),
        hostId: chat.hostId,
        sessionId: chat.sessionId,
        ...(times.length ? { from: Math.min(...times), to: Math.max(...times) } : {}),
      },
      ...(news ? {} : { quiet: true }),
      turns,
      record: recordLines(
        whole
          ? own
          : [
              // What a team tells has its results already.
              ...(team && day?.turns.length
                ? []
                : own.map(({ moreFiles: _more, ...task }) => ({ ...task, files: [], checks: [] }))),
              {
                checks: ownChecks,
                files: team ? ownFiles.map((file) => teamFile(team, file)) : ownFiles,
              },
            ],
      ),
    });
    for (const path of picturePaths([...(day?.words || []), ...ownFiles]).slice(0, LOOK_AT))
      wantedPictures.push({ path, chat, project: project.key });
  }
  // The project with the most work comes first, a conversation in its time.
  projects.sort((a, b) => spanTime(b.spans) - spanTime(a.spans));
  const keys = new Map(projects.map((project, n) => [project.key, `P${n + 1}`]));
  for (const project of projects) {
    project.key = keys.get(project.key)!;
    project.spans = joinSpans(project.spans);
  }
  read.sort((a, b) => (a.place.from ?? 0) - (b.place.from ?? 0));
  for (const [n, chat] of read.entries()) {
    chat.key = `S${n + 1}`;
    chat.project = keys.get(chat.project)!;
  }

  const pictures: JournalPicture[] = [];
  const looked = new Set<string>();
  for (const { path, chat, project } of wantedPictures) {
    signal.throwIfAborted();
    if (pictures.length >= PICTURES || looked.size >= LOOK_AT) break;
    const name = `${chat.hostId}\n${path.replace(/\\/g, "/").toLowerCase()}`;
    if (looked.has(name) || off.has(chat.hostId)) continue;
    looked.add(name);
    const file = await deps.picture(chat.hostId, path, chat.cwd).catch(() => undefined);
    // Only what was made in this time.
    if (!file || file.modifiedAt < Math.max(from, since ?? from) || file.modifiedAt >= to) continue;
    const shape = pictureShape(file.bytes);
    if (!shape || pictures.some((one) => one.bytes.equals(file.bytes))) continue;
    pictures.push({
      key: `IMG${pictures.length + 1}`,
      project: keys.get(project)!,
      path,
      bytes: file.bytes,
      ...shape,
    });
  }
  const gone = [
    ...(missed ? [`대화 ${missed}개는 서버가 꺼져 있거나 기록이 없어 내용을 읽지 못했습니다.`] : []),
    ...(left ? [`대화 ${left}개는 너무 많아 넣지 못했습니다.`] : []),
  ].join(" ");
  return {
    date,
    from,
    to,
    projects,
    places: new Map([...homes].map(([key, places]) => [keys.get(key)!, places])),
    chats: read,
    pictures,
    counts: { conversations: read.length, files: files.size, checks, failed },
    ...(gone ? { missed: gone } : {}),
  };
}
