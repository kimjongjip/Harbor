import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  dayBounds,
  dayKey,
  dayTaskName,
  type DayNumber,
  type DayQuestion,
  type DayResult,
  type DaySpan,
  type DaySummary,
  type DayTaskView,
  type DayView,
  isTeamTalk,
} from "../shared/day";
import {
  dayAfter,
  joinSpans,
  journalCut,
  journalOutcomeLabel,
  mondayOf,
  placeKey,
  spanLabel,
  spanTime,
  weekDates,
  weekLabel,
  weekRange,
  weekYear,
  type JournalDay,
  type JournalFigure,
  type JournalIndex,
  type JournalListWeek,
  type JournalPlaceView,
  type JournalProject,
  type JournalTalk,
  type JournalWeekProject,
  type JournalWeekView,
  type JournalWork,
} from "../shared/journal";
import { drawingSvg, paperColors, type Drawing } from "../shared/journal-figure";
import {
  dayCounts,
  drawFigure,
  flowNote,
  journalBlocks,
  journalHtml,
  journalPlain,
  numberNote,
  placeBlocks,
  type JournalBlock,
} from "../shared/journal-text";
import type { HarborAnswer } from "../shared/requests";
import { Act, More } from "./Act";
import {
  agents as agentNames,
  Band,
  Change,
  clock,
  HourLine,
  hoursOf,
  isGoing,
  Now,
  Opens,
  Questions,
  recordFacts,
  spansOf,
  standing,
  State,
  Tasks,
  worked,
  workingNow,
  type Hours,
} from "./DayRecord";
import { Picture } from "./Figure";
import "./journal.css";

const agents = { claude: "Claude", codex: "Codex", antigravity: "agy" };
const screenColors = {
  text: "var(--text)",
  muted: "var(--muted)",
  line: "var(--border)",
  fill: "var(--journal-bar)",
  soft: "var(--panel)",
  bg: "var(--bg)",
};

export interface JournalLoad {
  index(): Promise<JournalIndex>;
  week(monday: string): Promise<JournalWeekView>;
  /** Every day of one project, by its name. */
  place(name: string): Promise<JournalPlaceView>;
  /** Harbor's own record; without a date, today's. */
  day(date?: string): Promise<DayView>;
  image(file: string): string;
}
/** Only on the PC; the phone reads and answers. */
export interface JournalActions {
  /** "2026-12-22" or "week:2026-12-21". */
  write(key: string): Promise<unknown>;
  save(
    wanted: { monday?: string; date?: string; place?: string },
    drawings: Record<string, string>,
  ): Promise<unknown>;
  settings(): void;
  openFolder?(): Promise<unknown>;
  openWindow?(): void;
  /** The same page in the PC's own browser. */
  openBrowser?(): Promise<unknown>;
}

const EVERY = 30_000;
/** After a failure. */
const RETRY = 5_000;
const weekKey = (monday: string) => `week:${monday}`;
const projectKey = (name: string) => `place:${name}`;
/** One page at a time: a day, a week, or all days of a project. It stays up to date, and a failure
 * keeps what is shown. */
export function useJournal(
  load: JournalLoad,
  /** They change with the journal and with the record of the day. `live` is
   * how today stands; without it that is read, too. */
  { journal, day, live }: { journal?: number; day?: number; live?: DaySummary },
  active = true,
) {
  const [index, setIndex] = useState<JournalIndex>();
  const [views, setViews] = useState<Record<string, JournalWeekView>>({});
  const [places, setPlaces] = useState<Record<string, JournalPlaceView>>({});
  const [records, setRecords] = useState<Record<string, DayView>>({});
  /** Today's, also after midnight until the new day has one. */
  const [latest, setLatest] = useState<DayView>();
  /** The other computer's clock can differ from this one's. */
  const [ahead, setAhead] = useState(0);
  /** What could not be read, each until it is. */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const tell = useCallback(
    (of: string, message = "") =>
      setErrors((all) => ((all[of] || "") === message ? all : { ...all, [of]: message })),
    [],
  );
  /** Empty is today, also after midnight; "2026-12-22", "week:2026-12-21" or
   * "place:" and the name of a project. */
  const [key, go] = useState("");
  const [turn, setTurn] = useState(0);
  /** Asks at once, after something was done here. */
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const loading = useRef(load);
  loading.current = load;
  useEffect(() => {
    if (!active) return;
    let gone = false;
    const read = () =>
      loading.current
        .index()
        .then((next) => {
          if (gone) return;
          setIndex(next);
          tell("list");
        })
        .catch((e: Error) => !gone && tell("list", e.message));
    void read();
    const timer = setInterval(read, EVERY);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [journal, active, turn, tell]);

  const today = index?.today || "";
  const ofWeek = key.startsWith("week:");
  const place = key.startsWith("place:") ? key.slice(6) : "";
  const date = ofWeek || place ? "" : key || today;
  const monday = ofWeek ? key.slice(5) : date && mondayOf(date);
  const wanted = ofWeek || place ? undefined : key;
  const behind = !key && !!latest && latest.date < today;
  const read = useRef<string>(undefined);
  useEffect(() => {
    if (!active || wanted === undefined) return;
    let gone = false;
    const ask = () =>
      loading.current
        .day(wanted || undefined)
        .then((next) => {
          if (gone) return;
          read.current = wanted;
          setRecords((all) => ({ ...all, [next.date]: next }));
          if (!wanted) setLatest(next);
          setAhead(next.now - Date.now());
          tell(`day ${wanted}`);
        })
        .catch((e: Error) => !gone && tell(`day ${wanted}`, e.message));
    // Changes come in groups; a page that was just opened does not wait.
    const first = setTimeout(ask, read.current === wanted ? 150 : 0);
    const timer = setInterval(ask, 2 * EVERY);
    return () => {
      gone = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [wanted, day, active, turn, behind, tell]);

  // The list says how today stands beside every other page.
  const aside = active && !live && !!key;
  useEffect(() => {
    if (!aside) return;
    let gone = false;
    const ask = () =>
      loading.current
        .day()
        .then((next) => !gone && setRecords((all) => ({ ...all, [next.date]: next })))
        .catch(() => {
          /* The page itself tells of a lost connection. */
        });
    void ask();
    const timer = setInterval(ask, 2 * EVERY);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [aside, day, turn]);

  const version = index?.revision;
  const readAt = useRef<Record<string, number>>({});
  const [missed, setMissed] = useState(0);
  useEffect(() => {
    if (!active || !monday || version === undefined || readAt.current[monday] === version) return;
    let gone = false;
    let retry: ReturnType<typeof setTimeout>;
    loading.current
      .week(monday)
      .then((view) => {
        if (gone) return;
        readAt.current[monday] = version;
        setViews((all) => ({ ...all, [monday]: view }));
        tell(`week ${monday}`);
      })
      .catch((e: Error) => {
        if (gone) return;
        tell(`week ${monday}`, e.message);
        retry = setTimeout(() => setMissed((n) => n + 1), RETRY);
      });
    return () => {
      gone = true;
      clearTimeout(retry);
    };
  }, [monday, version, active, missed, tell]);

  useEffect(() => {
    if (!active || !place || version === undefined) return;
    let gone = false;
    loading.current
      .place(place)
      .then((view) => {
        if (gone) return;
        setPlaces((all) => ({ ...all, [place]: view }));
        tell(`place ${place}`);
      })
      .catch((e: Error) => !gone && tell(`place ${place}`, e.message));
    return () => {
      gone = true;
    };
  }, [place, version, active, tell]);

  // The newest first.
  const pages = useMemo(
    () =>
      ofWeek
        ? (index?.weeks || []).map((week) => week.monday)
        : [
            ...new Set([
              today,
              ...(index?.weeks || []).flatMap((week) => week.days.map((one) => one.date)),
            ]),
          ],
    [index, today, ofWeek],
  );
  const here = place ? "" : ofWeek ? monday : date;
  const page = (found?: string) =>
    found === undefined ? undefined : ofWeek ? weekKey(found) : found === today ? "" : found;
  return {
    active,
    index,
    error:
      errors.list ||
      (place
        ? errors[`place ${place}`]
        : (!ofWeek && errors[`day ${key}`]) || errors[`week ${monday}`]) ||
      "",
    again,
    ahead,
    key,
    go,
    /** The day on screen; empty for a week and for a project. */
    date,
    monday,
    /** The project on screen, with all its days. */
    place,
    placeView: place ? places[place] : undefined,
    view: monday ? views[monday] : undefined,
    record: date ? records[date] || (key ? undefined : latest) : undefined,
    /** How today stands. */
    working: live?.working ?? workingNow(records[today]?.tasks || []),
    questions: live?.questions ?? (records[today]?.questions.length || 0),
    older: here ? page(pages.find((one) => one < here)) : undefined,
    newer: here ? page([...pages].reverse().find((one) => one > here)) : undefined,
  };
}
export type JournalState = ReturnType<typeof useJournal>;

/** A drawing on white, twice its size: for a document or the clipboard. */
async function png(drawing: Drawing): Promise<HTMLCanvasElement> {
  const address = URL.createObjectURL(
    new Blob([drawingSvg(drawing, "#ffffff")], { type: "image/svg+xml" }),
  );
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = drawing.width * 2;
    canvas.height = drawing.height * 2;
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(address);
  }
}
const canvasBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("그림을 만들지 못했습니다."))),
      "image/png",
    ),
  );
async function copyFigure(figure: JournalFigure, image: (file: string) => string) {
  const picture = async () => {
    if (figure.kind !== "image") return canvasBlob(await png(drawFigure(figure, paperColors)));
    const source = new Image();
    source.src = image(figure.file);
    await source.decode();
    const canvas = document.createElement("canvas");
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    canvas.getContext("2d")!.drawImage(source, 0, 0);
    return canvasBlob(canvas);
  };
  await navigator.clipboard.write([new ClipboardItem({ "image/png": picture() })]);
}
async function copyText(blocks: JournalBlock[]) {
  const text = journalPlain(blocks);
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([journalHtml(blocks)], { type: "text/html" }),
      }),
    ]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
async function drawings(blocks: JournalBlock[]) {
  const made: Record<string, string> = {};
  for (const block of blocks)
    if (block.kind === "drawing")
      made[block.key] = (await png(block.drawing)).toDataURL("image/png");
  return made;
}

const dateOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
};
const weekday = (date: string, style: "long" | "short") =>
  dateOf(date).toLocaleDateString("ko-KR", { weekday: style });
const shortDay = (date: string) => `${dateOf(date).getMonth() + 1}월 ${dateOf(date).getDate()}일`;
/** "12월 22일", and the year when it is another one. */
const dayName = (date: string, today: string) =>
  `${date.slice(0, 4) === today.slice(0, 4) ? "" : `${date.slice(0, 4)}년 `}${shortDay(date)}`;
const weekName = (monday: string, today: string) =>
  `${weekYear(monday) === weekYear(mondayOf(today)) ? "" : `${weekYear(monday)}년 `}${weekLabel(monday)}`;
const pageName = (key: string, today: string) =>
  key.startsWith("week:")
    ? weekName(key.slice(5), today)
    : key
      ? `${dayName(key, today)} ${weekday(key, "long")}`
      : "오늘";
/** "21~27일" */
const shortRange = (monday: string) => {
  const [from, to] = [dateOf(monday), dateOf(dayAfter(monday, 6))];
  return from.getMonth() === to.getMonth()
    ? `${from.getDate()}~${to.getDate()}일`
    : `${from.getMonth() + 1}월 ${from.getDate()}일~${to.getMonth() + 1}월 ${to.getDate()}일`;
};
const nightLabel = (minutes: number) => {
  const hour = Math.floor(minutes / 60);
  const part =
    hour < 6 ? "새벽" : hour < 12 ? "오전" : hour < 18 ? "오후" : hour < 21 ? "저녁" : "밤";
  return `${part} ${hour % 12 || 12}시${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
};

const Note = ({ bad, children }: { bad?: boolean; children: ReactNode }) => (
  <p className={bad ? "journal-notice bad" : "journal-notice"} role={bad ? "alert" : "status"}>
    {children}
  </p>
);
/** A few lines under a small name; nothing when there are none. */
const Lines = ({ name, items }: { name?: string; items?: string[] }) =>
  items?.length ? (
    <>
      {name && <h4>{name}</h4>}
      <ul>
        {items.map((item, n) => (
          <li key={n}>{item}</li>
        ))}
      </ul>
    </>
  ) : null;

// -- What came out ---------------------------------------------------------------

const Numbers = ({ items }: { items: DayNumber[] }) =>
  items.length ? (
    <>
      <h4>나온 숫자</h4>
      <dl className="journal-numbers">
        {items.map((number, n) => (
          <Fragment key={n}>
            <dt>{number.name}</dt>
            <dd>
              <Change number={number} />
              <small>{numberNote(number.evidence, number.missing)}</small>
            </dd>
          </Fragment>
        ))}
      </dl>
    </>
  ) : null;
function Figures({
  items,
  image,
  onError,
}: {
  items: JournalFigure[];
  image(file: string): string;
  onError(message: string): void;
}) {
  const [large, setLarge] = useState("");
  return items.map((figure, n) => (
    <figure key={n} className="journal-figure">
      <div>
        <h4>{figure.title}</h4>
        <Act
          label="그림 복사"
          done="복사했습니다"
          act={() => copyFigure(figure, image)}
          onError={onError}
        />
      </div>
      {figure.kind === "image" ? (
        <button
          type="button"
          className={large === figure.file ? "journal-image large" : "journal-image"}
          aria-label={large === figure.file ? "작게 보기" : "크게 보기"}
          onClick={() => setLarge(large === figure.file ? "" : figure.file)}
        >
          <img
            src={image(figure.file)}
            alt={figure.title}
            width={figure.width}
            height={figure.height}
            loading="lazy"
          />
        </button>
      ) : (
        <Picture draw={(width) => drawFigure(figure, screenColors, width)} />
      )}
      <figcaption>
        {figure.kind === "flow"
          ? flowNote
          : figure.kind === "image"
            ? `원본: ${figure.path}`
            : numberNote(figure.evidence, figure.missing)}
      </figcaption>
    </figure>
  ));
}
/** A piece of work, and what the AIs of a team did for it. */
type Made = JournalWork & { parts?: DayResult[] };
const Work = ({ work }: { work: Made }) => (
  <div className="journal-work">
    <State
      state={work.outcome === "ongoing" ? "working" : work.outcome}
      label={journalOutcomeLabel[work.outcome]}
    />
    <div>
      <h4>{work.title}</h4>
      {work.result && <p>{work.result}</p>}
      {work.did && (
        <p className="journal-how">
          <b>방법</b> {work.did}
        </p>
      )}
      {work.why && (
        <p className="journal-how">
          <b>이유</b> {work.why}
        </p>
      )}
      {!!work.parts?.length && (
        <div className="journal-how">
          <b>나눠 한 일</b>
          <Lines items={work.parts.map(({ title, text }) => `${title}: ${text}`)} />
        </div>
      )}
    </div>
  </div>
);

// -- What was talked about -------------------------------------------------------

/** "사용자: …" as the reader sees it. */
function spoken(line: string): [who: string, text: string] {
  const found = /^(사용자|AI)\s*[:：]\s*/.exec(line);
  return found ? [found[1] === "AI" ? "AI" : "나", line.slice(found[0].length)] : ["", line];
}
function Topic({ talk }: { talk: JournalTalk }) {
  const said = talk.said.map(spoken);
  return (
    <div className="journal-topic">
      <h4>{talk.title}</h4>
      <dl>
        {said.map(([who, text], n) => (
          <Fragment key={n}>
            {/* Whose words these are is said where it changes. */}
            <dt>{who === said[n - 1]?.[0] ? "" : who}</dt>
            <dd className={who === "나" ? "mine" : undefined}>{text}</dd>
          </Fragment>
        ))}
      </dl>
      {(
        [
          ["정한 것", talk.decided, "settled"],
          ["안 풀린 것", talk.open, "unsettled"],
        ] as const
      ).map(
        ([name, items, kind]) =>
          !!items.length && (
            <div key={kind} className={`journal-${kind}`}>
              <b>{name}</b>
              <div>
                {items.map((item, n) => (
                  <p key={n}>{item}</p>
                ))}
              </div>
            </div>
          ),
      )}
    </div>
  );
}
interface Chat {
  key: string;
  /** Its name, which AI, and on which server. */
  name: string;
  where: string;
  time: string;
  terminalId?: string;
  state?: DayTaskView["state"];
  talks: JournalTalk[];
  /** What the user said since the text was written, and what came of it when
   * a team tells that. */
  asks: { at: number; text: string; result?: DayResult }[];
}
/** The conversations of a project: what was written about each, and after it
 * what the user has said since then. */
function chatsOf(talks: JournalTalk[], tasks: DayTaskView[], since: number): Chat[] {
  const found = new Map<string, Chat>();
  for (const talk of talks) {
    const key = `${talk.hostId}\n${talk.sessionId}`;
    // A page that grew has talks of its later hours too.
    const times = talks
      .filter((one) => one.hostId === talk.hostId && one.sessionId === talk.sessionId)
      .flatMap((one) => (one.from === undefined || one.to === undefined ? [] : [one.from, one.to]));
    const chat = found.get(key) || {
      key,
      name: talk.tab,
      where: [isTeamTalk(talk.sessionId) ? "" : agentNames[talk.provider], talk.host]
        .filter(Boolean)
        .join(", "),
      time: times.length ? `${clock(Math.min(...times))}~${clock(Math.max(...times))}` : "",
      talks: [],
      asks: [],
    };
    chat.talks.push(talk);
    found.set(key, chat);
  }
  for (const task of tasks) {
    const key = `${task.hostId}\n${task.sessionId || task.id}`;
    const began = task.askedAt ?? task.spans[0][0],
      last = task.spans.at(-1)![0];
    const asks = (
      began >= since ? [task.ask, ...task.more] : last > since ? task.more.slice(-1) : []
    ).filter(Boolean);
    const known = found.get(key);
    if (!known && !asks.length) continue;
    const chat = known || {
      key,
      name: task.tab || agentNames[task.provider],
      where: [task.team ? "" : agentNames[task.provider], task.hostId === "local" ? "" : task.host]
        .filter(Boolean)
        .join(", "),
      time: "",
      talks: [],
      asks: [],
    };
    if (task.live) chat.terminalId = task.terminalId;
    if (isGoing(task)) chat.state = task.state;
    chat.asks.push(
      ...asks.map((text) => ({
        at: began >= since ? began : last,
        text,
        ...(task.team ? { result: task.result } : {}),
      })),
    );
    found.set(key, chat);
  }
  return [...found.values()];
}
/** How many of the user's own lines one conversation shows. */
const ASKS = 5;
const Chats = ({
  chats,
  start,
  since,
  open,
}: {
  chats: Chat[];
  /** The day's midnight. */
  start: number;
  /** The text was written then; empty when there is none. */
  since: number;
  open(terminalId: string): void;
}) =>
  chats.map((chat) => {
    const { terminalId, asks } = chat;
    return (
      <div className="journal-chat" key={chat.key}>
        <p className="journal-where">
          {terminalId ? (
            <button type="button" title="이 대화 열기" onClick={() => open(terminalId)}>
              {chat.name}
            </button>
          ) : (
            <span>{chat.name}</span>
          )}
          <small>{chat.where}</small>
          {chat.state && <State state={chat.state} />}
          <time>{chat.time}</time>
        </p>
        {chat.talks.map((talk, n) => (
          <Topic key={n} talk={talk} />
        ))}
        {!!asks.length && (
          <div className="journal-since">
            {!!chat.talks.length && <h4>{clock(since)} 뒤에 시킨 말</h4>}
            <dl>
              {asks.slice(-ASKS).map(({ at, text, result }, n) => (
                <Fragment key={n}>
                  <dt>{at < start ? shortDay(dayKey(at)) : clock(at)}</dt>
                  <dd className="journal-said">“{text}”</dd>
                  {result && (
                    <>
                      <dt>{clock(result.at)}</dt>
                      <dd className="journal-said">{result.text}</dd>
                    </>
                  )}
                </Fragment>
              ))}
            </dl>
            {asks.length > ASKS && (
              <small>그 전에 시킨 말 {asks.length - ASKS}개는 아래 기록에 있습니다.</small>
            )}
          </div>
        )}
      </div>
    );
  });

// -- One project -----------------------------------------------------------------

interface Shared {
  journal: JournalState;
  index: JournalIndex;
  /** The names of the projects on the page, and the chosen one or empty. */
  places: string[];
  place: string;
  image(file: string): string;
  onError(message: string): void;
}
interface Column {
  name: string;
  /** Nothing to show in it. */
  empty?: boolean;
  body: ReactNode;
}
/** A project, or a day of one, in the same three columns everywhere: where it
 * stands, what was talked about, what came out. */
function Part({
  name,
  title,
  onTitle,
  band,
  end,
  about,
  columns,
}: {
  name: string;
  title: string;
  onTitle?(): void;
  band?: ReactNode;
  end?: ReactNode;
  about?: string;
  columns: Column[];
}) {
  const shown = columns.filter((column) => !column.empty);
  return (
    <section className="journal-card journal-project" aria-label={name}>
      <header>
        <h2>
          {onTitle ? (
            <button type="button" title={title} onClick={onTitle}>
              {name}
            </button>
          ) : (
            name
          )}
        </h2>
        {band}
        <small>{end}</small>
        {about && <p>{about}</p>}
      </header>
      <div className={`journal-columns of${shown.length}`}>
        {shown.map((column) => (
          <div key={column.name}>
            <h3>{column.name}</h3>
            {column.body}
          </div>
        ))}
      </div>
    </section>
  );
}
const Where = ({ project, decide }: { project: JournalProject; decide?: boolean }) => (
  <>
    {project.summary && <p className="journal-lead">{project.summary}</p>}
    <Lines name="하는 중" items={project.now} />
    <Lines name="다음에 할 것" items={project.left} />
    {decide && <Lines name="내가 정할 것" items={project.decide} />}
  </>
);
const hasWhere = (project: JournalProject) =>
  !!(project.summary || project.now?.length || project.left.length);
const Came = ({
  works,
  numbers,
  figures,
  image,
  onError,
}: Pick<JournalProject, "numbers" | "figures"> & { works: Made[] } & Pick<
    Shared,
    "image" | "onError"
  >) => (
  <>
    {works.map((work, n) => (
      <Work key={n} work={work} />
    ))}
    <Numbers items={numbers} />
    <Figures items={figures} image={image} onError={onError} />
  </>
);
const hasCome = ({
  works,
  numbers,
  figures,
}: Pick<JournalProject, "works" | "numbers" | "figures">) =>
  works.length + numbers.length + figures.length > 0;

/** Results the AIs told themselves since the text was written, in its form. A
 * team that is still at it has told only what its AIs did so far. */
const toldWorks = (
  tasks: DayTaskView[],
  since: number,
): { works: Made[]; numbers: DayNumber[] } => {
  const news = tasks
    .map((task) => ({
      name: dayTaskName(task),
      result: task.result && task.result.at >= since ? task.result : undefined,
      parts: (task.parts || []).filter((part) => part.at >= since),
    }))
    .filter(({ result, parts }) => result || parts.length);
  return {
    works: news.map(({ name, result, parts }) => ({
      title: name,
      outcome: result?.outcome || "ongoing",
      result: result?.text || "",
      parts,
    })),
    numbers: news.flatMap(({ result }) => result?.number || []),
  };
};
const projectSpans = (project: JournalProject): DaySpan[] =>
  joinSpans(project.spans).map(([from, to]) => [from, to, "work"]);

// -- Choosing and writing --------------------------------------------------------

/** Choosing one project, when there are several. */
const Filter = ({
  places,
  place,
  onPlace,
}: {
  places: string[];
  place: string;
  onPlace(place: string): void;
}) =>
  places.length > 1 ? (
    <div className="journal-filter" role="group" aria-label="프로젝트 고르기">
      {["", ...places].map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={name === place}
          onClick={() => onPlace(name)}
        >
          {name || "전체"}
        </button>
      ))}
    </div>
  ) : null;

/** Has a page written, and says so before the server has looked for the work. */
const write = (journal: JournalState, actions: JournalActions, key: string) => async () => {
  const soon = setTimeout(journal.again, 300);
  try {
    await actions.write(key);
  } finally {
    clearTimeout(soon);
    journal.again();
  }
};

/** Up to when a page is written, by whom, and the button that writes it. */
function WrittenBy({
  index,
  journal,
  actions,
  target,
  text,
  label,
  title,
  empty,
}: Pick<Shared, "index" | "journal"> & {
  actions?: JournalActions;
  target: string;
  text: string;
  label: string;
  title?: string;
  /** Nothing to write from. */
  empty?: boolean;
}) {
  const [refused, setRefused] = useState("");
  const writing = index.writing === target;
  useEffect(() => {
    if (writing) setRefused("");
  }, [writing]);
  const problem = refused || index.problems.find((one) => one.key === target)?.text;
  return (
    <p className="journal-by" role={writing || problem ? "status" : undefined}>
      {writing ? (
        `${agents[index.settings.tidyProvider]}가 정리하고 있습니다. 몇 분 걸립니다.`
      ) : (
        <>
          {problem && <span className="bad">정리하지 못했습니다. {problem} </span>}
          {text}
        </>
      )}
      {actions && !empty && (
        <Act
          label={label}
          title={title}
          disabled={!!index.writing}
          act={write(journal, actions, target)}
          onError={setRefused}
        />
      )}
    </p>
  );
}
const writtenAt = ({ writtenAt, provider }: Pick<JournalDay, "writtenAt" | "provider">) => {
  const d = new Date(writtenAt);
  return `${agents[provider]}가 ${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(writtenAt)}에 썼습니다.`;
};
/** A few short things beside each other, above the projects. */
const Tops = ({
  cards,
}: {
  cards: (false | { name: string; body: ReactNode; wide?: boolean })[];
}) => {
  const shown = cards.filter((card) => !!card);
  return shown.length ? (
    <div className="journal-tops">
      {shown.map(({ name, body, wide }) => (
        <section
          key={name}
          className={wide ? "journal-card wide" : "journal-card"}
          aria-label={name}
        >
          <h2>{name}</h2>
          {body}
        </section>
      ))}
    </div>
  ) : null;
};

/** Projects that were worked on lately and are not over. */
const LATELY = 21;
const goingOn = (index: JournalIndex) =>
  index.projects.filter(
    (project) => !project.finished && project.date >= dayAfter(index.today, -LATELY),
  );

// -- A day -----------------------------------------------------------------------

function Day({
  answer,
  open,
  actions,
  onPlace,
  children,
  ...shared
}: Shared & {
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
  actions?: JournalActions;
  onPlace(place: string): void;
  /** Notices, between the title and the rest. */
  children: ReactNode;
}) {
  const { journal, index, places, place, image, onError } = shared;
  const { date, monday, record, view, go } = journal;
  const today = date === index.today;
  const listed = index.weeks.flatMap((week) => week.days).find((day) => day.date === date);
  const day = view?.days.find((one) => one.date === date);
  const [, tick] = useState(0);
  const live = today && journal.active;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(timer);
  }, [live]);
  const [start, end] = dayBounds(date);
  // A day ends at midnight, also for work that went on.
  const now = Math.min(Date.now() + journal.ahead, today ? Infinity : end);
  const tasks = useMemo(
    () => (record?.tasks || []).filter((task) => !place || task.group === place),
    [record, place],
  );
  // A past day waits for its text, so that nothing moves. A page that is shown
  // stays: an answer can be half typed when the text arrives or midnight passes.
  const shown = useRef(false);
  shown.current ||= !!(journal.error ? record || day : record && (day || !listed?.written));
  // What waits for the user is not hidden by the choice of a project.
  const questions = (today && record?.questions) || [];
  const { settings } = index;
  // Something was done after the text that can still be added to it.
  const news = tasks.some((task) => task.open || task.spans.at(-1)![1] > (day?.to ?? 0));
  // This page ends at that hour.
  const cut = journalCut(date, settings.nightAt);
  const late = !day && !!tasks.length && tasks.every(({ spans }) => (spans[0]?.[0] ?? 0) >= cut);
  const since = day?.to ?? 0;

  // What an AI wrote, then what has no text yet, the most work first.
  const written = (day?.projects || []).filter((project) => !place || project.name === place);
  const groups = new Map<string, DayTaskView[]>();
  // A past day with its text is told by that alone; its record is below.
  if (today || !day)
    for (const task of tasks) groups.set(task.group, [...(groups.get(task.group) || []), task]);
  const parts = [
    ...written.map((project) => ({
      name: project.name,
      project,
      tasks: groups.get(project.name) || [],
    })),
    ...[...groups]
      .filter(([name]) => !written.some((project) => project.name === name))
      .map(([name, tasks]) => ({ name, project: undefined, tasks }))
      .sort((a, b) => worked(b.tasks, now) - worked(a.tasks, now)),
  ].map((part) => ({
    ...part,
    spans: part.tasks.length
      ? part.tasks.flatMap((task) => spansOf(task, now))
      : part.project
        ? projectSpans(part.project)
        : [],
  }));
  const hours = hoursOf(
    parts.flatMap((part) => part.spans.flatMap(([a, b]) => [a - start, b - start])),
    today ? now - start : undefined,
  );
  const nowMark = today ? { now: now - start } : {};
  const decide = written.flatMap((project) =>
    (project.decide || []).map((line) => ({ name: project.name, line })),
  );
  const decided = decide.length
    ? decide
    : place
      ? []
      : (day?.decide || []).map((line) => ({ name: "", line }));
  const others =
    today && !place
      ? goingOn(index).filter((one) => !parts.some((part) => part.name === one.name))
      : [];
  const headline = place
    ? written.flatMap((project) => project.headline || [])
    : day?.headline || [];
  return (
    <>
      <header className="journal-title">
        <h1>
          {dayName(date, index.today)} {weekday(date, "long")}
        </h1>
        <button type="button" title="이 주를 한 장으로 봅니다" onClick={() => go(weekKey(monday))}>
          {today ? `오늘, ${weekLabel(monday)}` : weekLabel(monday)}
        </button>
        <Filter places={places} place={place} onPlace={onPlace} />
        <p>
          {today && record && (!!tasks.length || (!day && !listed?.written)) && (
            <b>{standing(tasks, questions.length)}</b>
          )}{" "}
          {day && !place && (!today || !tasks.length)
            ? dayCounts(day).join(", ")
            : recordFacts(tasks, now)}
        </p>
        {/* Of a text that only could not be read, the notice below tells. */}
        {shown.current && (day || !listed?.written) && (
          <WrittenBy
            index={index}
            journal={journal}
            actions={actions}
            target={date}
            empty={late || (today && !(day && !day.draft) && !news)}
            label={
              day && !day.draft
                ? "다시 쓰기"
                : today
                  ? "지금 정리"
                  : day
                    ? "마저 쓰기"
                    : "지금 쓰기"
            }
            title={
              day && !day.draft ? "처음부터 다시 씁니다. 지금 것은 파일로 남습니다." : undefined
            }
            text={[
              ...(late
                ? [`${nightLabel(settings.nightAt)} 뒤에 한 일은 다음 날 일지에 들어갑니다.`]
                : day?.draft
                  ? [
                      `${clock(day.to)}까지 ${agents[day.provider]}가 정리했습니다.`,
                      today && settings.journal && news
                        ? "그 뒤의 일은 한 시간 안에 더합니다."
                        : "",
                    ]
                  : day
                    ? [writtenAt(day)]
                    : !today
                      ? ["이날의 일지는 아직 쓰지 않았습니다."]
                      : !settings.journal
                        ? ["자동으로 쓰는 일지가 꺼져 있습니다."]
                        : tasks.length
                          ? [
                              `아직 정리하지 않았습니다. 한 시간 안에 ${agents[settings.tidyProvider]}가 씁니다.`,
                            ]
                          : []),
              ...(day?.missed ? [day.missed] : []),
            ]
              .filter(Boolean)
              .join(" ")}
          />
        )}
      </header>
      {children}
      {!shown.current ? (
        !journal.error && <Note>불러오는 중입니다.</Note>
      ) : (
        <>
          <Questions questions={questions} answer={answer} open={open} />
          <Tops
            cards={[
              today &&
                tasks.some(isGoing) && {
                  name: "지금 하는 중",
                  body: <Now tasks={tasks} now={now} open={open} />,
                },
              !!headline.length && {
                name: today ? "오늘의 핵심" : "이날의 핵심",
                body: <Lines items={headline} />,
              },
              !!decided.length && {
                name: "내가 정할 것",
                body: (
                  <ul>
                    {decided.map(({ name, line }, n) => (
                      <li key={n}>
                        {line} {name && !place && <small>{name}</small>}
                      </li>
                    ))}
                  </ul>
                ),
              },
            ]}
          />
          {!!parts.length && hours && <HourLine hours={hours} {...nowMark} />}
          {parts.map(({ name, project, tasks, spans }) => {
            const known = !project ? index.projects.find((one) => one.name === name) : undefined;
            const chats = chatsOf(project?.talks || [], tasks, project ? since : 0);
            const told = toldWorks(tasks, project ? since : 0);
            const files = new Set(tasks.flatMap((task) => task.files)).size;
            const works = [...(project?.works || []), ...told.works],
              numbers = [...(project?.numbers || []), ...told.numbers],
              figures = project?.figures || [];
            const come = hasCome({ works, numbers, figures });
            return (
              <Part
                key={name}
                name={name}
                title="이 프로젝트의 모든 날을 봅니다"
                {...(index.projects.some((one) => one.name === name)
                  ? { onTitle: () => go(projectKey(name)) }
                  : {})}
                {...(hours
                  ? {
                      band: <Band spans={spans} start={start} hours={hours} {...nowMark} />,
                    }
                  : {})}
                end={spanLabel(
                  spanTime(
                    spans.flatMap(([a, b, kind]): [number, number][] =>
                      kind === "work" ? [[a, b]] : [],
                    ),
                  ),
                )}
                {...(project?.about ? { about: project.about } : {})}
                columns={[
                  {
                    name: "어디까지 왔나",
                    empty: project ? !hasWhere(project) : !known,
                    body: project ? (
                      <Where project={project} />
                    ) : (
                      known && (
                        <>
                          <p className="journal-lead">{known.summary}</p>
                          <Lines name="다음에 할 것" items={known.left} />
                          <small>{dayName(known.date, index.today)}까지의 내용입니다.</small>
                        </>
                      )
                    ),
                  },
                  {
                    name: "나눈 얘기",
                    empty: !chats.length,
                    body: <Chats chats={chats} start={start} since={since} open={open} />,
                  },
                  {
                    name: "한 일과 결과",
                    empty: !come && !files,
                    body: (
                      <>
                        <Came
                          works={works}
                          numbers={numbers}
                          figures={figures}
                          image={image}
                          onError={onError}
                        />
                        {!!files && <p className="journal-files">바뀐 파일 {files}개</p>}
                      </>
                    ),
                  },
                ]}
              />
            );
          })}
          {!!others.length && (
            <section className="journal-card journal-others" aria-label="그 밖에 진행 중인 일">
              <h2>그 밖에 진행 중인 일</h2>
              {others.map((one) => (
                <button key={one.name} type="button" onClick={() => go(projectKey(one.name))}>
                  <b>{one.name}</b>
                  <span>{one.summary}</span>
                  <span>{one.left[0] && `다음: ${one.left[0]}`}</span>
                  <small>{dayName(one.date, index.today)}</small>
                </button>
              ))}
            </section>
          )}
          {!!tasks.length && (
            <details className="journal-card journal-records">
              <summary className="journal-row whole">
                <div className="journal-main">
                  <h2>기록 {tasks.length}개</h2> <small>시킨 말과 시각, 검사, 바뀐 파일</small>
                </div>
                <Opens />
              </summary>
              <Tasks tasks={tasks} now={now} open={open} />
            </details>
          )}
          {!tasks.length && !day && (
            <Note>
              {today
                ? "터미널에서 AI에게 일을 시키면 무슨 일을 하고 어떤 얘기를 나눴는지 여기에 쌓입니다."
                : "이날은 AI가 일한 기록이 없습니다."}
            </Note>
          )}
        </>
      )}
    </>
  );
}

// -- A week ----------------------------------------------------------------------

/** A week that has no text of its own yet, put together from its days. */
function gathered(days: JournalDay[]): JournalWeekProject[] {
  const found = new Map<string, JournalWeekProject & { talked: string[] }>();
  // The newest first: it says where a project stands.
  for (const day of days)
    for (const project of day.projects) {
      const one = found.get(project.name) || {
        name: project.name,
        ...(project.projectId ? { projectId: project.projectId } : {}),
        summary: project.summary,
        talked: [],
        did: [],
        numbers: [],
        figures: [],
        failed: [],
        left: project.left,
      };
      one.talked.unshift(
        ...(project.talks || []).map(({ title, said, decided }) => {
          const line = decided[0] || (said.length ? spoken(said.at(-1)!)[1] : "");
          return [title, line].filter(Boolean).join(": ");
        }),
      );
      one.did.unshift(
        ...project.works
          .filter((work) => work.outcome !== "failed")
          .map((work) => [work.title, work.result].filter(Boolean).join(": ")),
      );
      one.failed.unshift(
        ...project.works
          .filter((work) => work.outcome === "failed")
          .map((work) => ({ what: work.title, why: work.why || work.result })),
      );
      // Of a number that came out again, the newest is told.
      one.numbers.unshift(
        ...project.numbers.filter(
          (number) => !one.numbers.some((known) => known.name === number.name),
        ),
      );
      one.figures.unshift(...project.figures);
      found.set(project.name, one);
    }
  return [...found.values()].map((one) => ({
    ...one,
    talked: [...new Set(one.talked)],
    did: [...new Set(one.did)],
  }));
}

function Week({
  actions,
  onPlace,
  children,
  ...shared
}: Shared & {
  actions?: JournalActions;
  onPlace(place: string): void;
  children: ReactNode;
}) {
  const { journal, index, places, place, image, onError } = shared;
  const { monday, view, go } = journal;
  const week = view?.week;
  const listed = index.weeks.find((one) => one.monday === monday)?.days || [];
  const current = monday === mondayOf(index.today);
  const lately = monday >= dayAfter(mondayOf(index.today), -7);
  const chosen = (day?: JournalDay) => day?.projects.find((project) => project.name === place);
  const time = (
    place
      ? (view?.days || []).map((day) => spanTime(chosen(day)?.spans || []))
      : listed.map((day) => day.worked)
  ).reduce((sum, one) => sum + one, 0);
  const projects = useMemo(() => week?.projects || gathered(view?.days || []), [week, view]);
  return (
    <>
      <header className="journal-title">
        <h1>{weekName(monday, index.today)}</h1>
        {current && <span>이번 주</span>}
        <Filter places={places} place={place} onPlace={onPlace} />
        <p>
          {weekRange(monday)}
          {!!time && `, AI가 일한 시간 ${spanLabel(time)}`}
        </p>
        {view && (
          <WrittenBy
            index={index}
            journal={journal}
            actions={actions}
            target={weekKey(monday)}
            empty={!view.days.length}
            label={week ? "다시 쓰기" : "지금 쓰기"}
            title={week ? "처음부터 다시 씁니다. 지금 것은 파일로 남습니다." : undefined}
            text={
              week
                ? writtenAt(week)
                : current && index.settings.journal
                  ? `날마다 쓴 것을 모은 것입니다. 일요일 밤에 ${agents[index.settings.tidyProvider]}가 한 장으로 정리합니다.`
                  : "이 주의 정리는 아직 쓰지 않았습니다."
            }
          />
        )}
      </header>
      {children}
      {!view ? (
        !journal.error && <Note>불러오는 중입니다.</Note>
      ) : (
        <>
          <Tops
            cards={[
              !!week?.headline.length &&
                !place && {
                  name: "이 주의 핵심",
                  body: <Lines items={week.headline} />,
                },
              {
                name: "날마다",
                wide: true,
                body: (
                  <div className="journal-days">
                    {weekDates(monday)
                      .filter((date) => date <= index.today)
                      .map((date) => {
                        const found = listed.find((day) => day.date === date);
                        const day = view.days.find((one) => one.date === date);
                        const name = `${dateOf(date).getDate()}일 ${weekday(date, "short")}`;
                        const project = place ? chosen(day) : undefined;
                        const lines = project
                          ? project.works.map((work) => work.title)
                          : day?.headline.length
                            ? day.headline
                            : [found?.line || ""];
                        if (place ? !project : !found && !lately) return null;
                        return (
                          <div key={date}>
                            {found ? (
                              <button
                                type="button"
                                onClick={() => go(date === index.today ? "" : date)}
                              >
                                {name}
                              </button>
                            ) : (
                              <span>{name}</span>
                            )}
                            <div>
                              {found ? (
                                lines.map((line, n) => <p key={n}>{line}</p>)
                              ) : (
                                <p className="journal-none">기록 없음</p>
                              )}
                            </div>
                            <small>
                              {found
                                ? spanLabel(project ? spanTime(project.spans) : found.worked)
                                : actions && (
                                    <Act
                                      label="일지 쓰기"
                                      title="이 컴퓨터와 서버에 저장된 대화를 읽고 씁니다."
                                      disabled={!!index.writing}
                                      act={write(journal, actions, date)}
                                      onError={onError}
                                    />
                                  )}
                            </small>
                          </div>
                        );
                      })}
                  </div>
                ),
              },
            ]}
          />
          {projects
            .filter((project) => !place || project.name === place)
            .map((project) => {
              const { numbers, figures } = project;
              const works = project.failed.map(({ what, why }): JournalWork => ({
                title: what,
                outcome: "failed",
                result: why,
              }));
              return (
                <Part
                  key={placeKey(project)}
                  name={project.name}
                  title="이 프로젝트의 모든 날을 봅니다"
                  onTitle={() => go(projectKey(project.name))}
                  end={spanLabel(
                    spanTime(
                      view.days.flatMap((day) =>
                        day.projects
                          .filter((one) => one.name === project.name)
                          .flatMap((one) => one.spans),
                      ),
                    ),
                  )}
                  columns={[
                    {
                      name: "어디까지 왔나",
                      empty: !project.summary && !project.left.length,
                      body: (
                        <>
                          {project.summary && <p className="journal-lead">{project.summary}</p>}
                          <Lines name="다음에 할 것" items={project.left} />
                        </>
                      ),
                    },
                    {
                      name: "나눈 얘기",
                      empty: !project.talked?.length,
                      body: <Lines items={project.talked} />,
                    },
                    {
                      name: "한 일과 결과",
                      empty: !project.did.length && !hasCome({ works, numbers, figures }),
                      body: (
                        <>
                          <Lines items={project.did} />
                          <Came
                            works={works}
                            numbers={numbers}
                            figures={figures}
                            image={image}
                            onError={onError}
                          />
                        </>
                      ),
                    },
                  ]}
                />
              );
            })}
        </>
      )}
    </>
  );
}

// -- A project, day by day ---------------------------------------------------------

function Place({
  open,
  children,
  ...shared
}: Pick<Shared, "journal" | "index" | "image" | "onError"> & {
  open(terminalId: string): void;
  children: ReactNode;
}) {
  const { journal, index, image, onError } = shared;
  const { place, placeView, go } = journal;
  const days = placeView?.days || [];
  const latest = days[0]?.project;
  const about = days.find(({ project }) => project.about)?.project.about;
  const hours = useMemo<Hours | undefined>(
    () =>
      hoursOf(
        (placeView?.days || []).flatMap(({ date, project }) =>
          project.spans.flatMap(([a, b]) => [a - dayBounds(date)[0], b - dayBounds(date)[0]]),
        ),
      ),
    [placeView],
  );
  return (
    <>
      <header className="journal-title">
        <h1>{place}</h1>
        {latest?.finished && <span>끝난 일</span>}
        <p>{about}</p>
        {!!days.length && (
          <p className="journal-by">
            {dayName(days.at(-1)!.date, index.today)}부터 {days.length}일, AI가 일한 시간{" "}
            {spanLabel(days.reduce((sum, { project }) => sum + spanTime(project.spans), 0))}
          </p>
        )}
      </header>
      {children}
      {!placeView
        ? !journal.error && <Note>불러오는 중입니다.</Note>
        : !latest && <Note>이 프로젝트의 일지는 아직 없습니다.</Note>}
      {latest && (
        <Tops
          cards={[
            !!(latest.summary || latest.now?.length) && {
              name: "지금 어디까지 왔나",
              body: (
                <>
                  <p className="journal-lead">{latest.summary}</p>
                  <Lines name="하는 중" items={latest.now} />
                </>
              ),
            },
            !!latest.left.length && {
              name: "다음에 할 것",
              body: <Lines items={latest.left} />,
            },
            !!latest.decide?.length && {
              name: "내가 정할 것",
              body: <Lines items={latest.decide} />,
            },
          ]}
        />
      )}
      {!!days.length && hours && <HourLine hours={hours} />}
      {days.map(({ date, project }, n) => {
        const chats = chatsOf(project.talks || [], [], Infinity);
        const name = `${dayName(date, index.today)} ${weekday(date, "short")}`;
        return (
          <Part
            key={date}
            name={name}
            title="이날의 일지를 봅니다"
            onTitle={() => go(date === index.today ? "" : date)}
            {...(hours
              ? {
                  band: (
                    <Band spans={projectSpans(project)} start={dayBounds(date)[0]} hours={hours} />
                  ),
                }
              : {})}
            end={spanLabel(spanTime(project.spans))}
            {...(project.headline ? { about: project.headline } : {})}
            columns={[
              // The newest one is above.
              {
                name: "어디까지 왔나",
                empty: !n || !hasWhere(project),
                body: <Where project={project} decide />,
              },
              {
                name: "나눈 얘기",
                empty: !chats.length,
                body: <Chats chats={chats} start={0} since={0} open={open} />,
              },
              {
                name: "한 일과 결과",
                empty: !hasCome(project),
                body: <Came {...project} image={image} onError={onError} />,
              },
            ]}
          />
        );
      })}
    </>
  );
}

/** The day, the week or the project, the same on the PC, in a window of its own
 * and on the phone. */
export function JournalPage({
  journal,
  image,
  answer,
  open,
  actions,
  listed,
  trouble,
}: {
  journal: JournalState;
  image(file: string): string;
  /** Without it, questions are answered in their terminal. */
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
  actions?: JournalActions;
  /** The list of days is already beside the page. */
  listed?: boolean;
  /** What went wrong outside the page. */
  trouble?: string;
}) {
  const { index, key, date, monday, view, placeView, record, older, newer, go } = journal;
  const [chosen, setChosen] = useState("");
  const [failed, setFailed] = useState("");
  const [listing, setListing] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setListing(false);
    setFailed("");
    page.current?.parentElement?.scrollTo?.({ top: 0 });
  }, [key]);
  if (!index)
    return (
      <div className="journal-page" ref={page}>
        <div className="journal-sheet">
          <Note bad={!!journal.error}>{journal.error || "불러오는 중입니다."}</Note>
        </div>
      </div>
    );
  if (listing && !listed)
    return (
      <div className="journal-page" ref={page}>
        <div className="journal-sheet">
          <div className="journal-head">
            <button type="button" onClick={() => setListing(false)}>
              <ChevronLeft size={15} aria-hidden="true" />
              돌아가기
            </button>
          </div>
          <JournalList journal={journal} onPick={() => setListing(false)} />
        </div>
      </div>
    );
  const written = journal.place
    ? (placeView?.days || []).map(() => journal.place)
    : [
        ...((!date && view?.week?.projects) || []),
        ...(view?.days || []).flatMap((day) => (!date || day.date === date ? day.projects : [])),
      ].map((project) => project.name);
  const places = [...new Set([...written, ...(record?.tasks || []).map((task) => task.group)])];
  const place = journal.place || (places.includes(chosen) ? chosen : "");
  const wanted = { ...(date ? { date } : {}), ...(place ? { place } : {}) };
  const blocks = () => (journal.place ? placeBlocks(placeView!) : journalBlocks(view!, wanted));
  const shared = {
    journal,
    index,
    places,
    place,
    image,
    onError: setFailed,
    actions,
    onPlace: setChosen,
  };
  const notices = (
    <>
      {(failed || trouble || journal.error) && (
        <Note bad>{failed || trouble || `최신 내용을 불러오지 못했습니다. ${journal.error}`}</Note>
      )}
      {/* Today is brought up to date again and again; its own page tells that. */}
      {index.writing && index.writing !== (date || key) && index.writing !== index.today && (
        <Note>
          {agents[index.settings.tidyProvider]}가 {pageName(index.writing, index.today)} 일지를 쓰고
          있습니다. 몇 분 걸립니다.
        </Note>
      )}
      {index.problems
        .filter(({ key: of }) => of !== index.writing && of !== index.today && of !== (date || key))
        .slice(0, 3)
        .map((problem) => (
          <Note bad key={problem.key}>
            {pageName(problem.key, index.today)} 일지를 쓰지 못했습니다. {problem.text}
            {actions && (
              <Act
                label="다시 쓰기"
                disabled={!!index.writing}
                act={write(journal, actions, problem.key)}
                onError={setFailed}
              />
            )}
          </Note>
        ))}
    </>
  );
  return (
    <div className="journal-page" ref={page}>
      <div className="journal-sheet">
        <div className="journal-head">
          {journal.place && (
            <button type="button" onClick={() => go("")}>
              <ChevronLeft size={15} aria-hidden="true" />
              오늘
            </button>
          )}
          {older !== undefined && (
            <button type="button" title={date ? "앞선 날" : "앞선 주"} onClick={() => go(older)}>
              <ChevronLeft size={15} aria-hidden="true" />
              {pageName(older, index.today)}
            </button>
          )}
          {newer !== undefined && (
            <button type="button" title={date ? "다음 날" : "다음 주"} onClick={() => go(newer)}>
              {pageName(newer, index.today)}
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          )}
          <span />
          {!listed && (
            <button type="button" className="journal-other" onClick={() => setListing(true)}>
              다른 날
            </button>
          )}
          {actions && (place ? written.includes(place) : !!written.length) && (
            <div>
              <Act
                label="글 복사"
                done="복사했습니다"
                act={() => copyText(blocks())}
                onError={setFailed}
              />
              <Act
                label="Word로 저장"
                act={async () =>
                  actions.save(
                    { ...(monday ? { monday } : {}), ...wanted },
                    await drawings(blocks()),
                  )
                }
                onError={setFailed}
              />
            </div>
          )}
          {actions && (
            <More>
              {actions.openWindow && (
                <Act label="새 창" act={actions.openWindow} onError={setFailed} />
              )}
              {actions.openBrowser && (
                <Act
                  label="브라우저로 열기"
                  title="Chrome 같은 브라우저에서 같은 화면을 엽니다."
                  act={actions.openBrowser}
                  onError={setFailed}
                />
              )}
              {actions.openFolder && (
                <Act
                  label="파일 폴더"
                  title="주마다 나뉜 폴더에 웹 페이지로도 저장됩니다. Harbor 없이 열립니다."
                  act={actions.openFolder}
                  onError={setFailed}
                />
              )}
              <Act label="설정" act={actions.settings} onError={setFailed} />
            </More>
          )}
        </div>
        {journal.place ? (
          <Place key={key} {...shared} open={open}>
            {notices}
          </Place>
        ) : date ? (
          <Day key={key} {...shared} answer={answer} open={open}>
            {notices}
          </Day>
        ) : (
          <Week key={key} {...shared}>
            {notices}
          </Week>
        )}
      </div>
    </div>
  );
}

/** Weeks whose days are listed too; an older one shows them when it is open. */
const OPEN_WEEKS = 2;
/** Projects listed above the weeks. */
const LISTED_PLACES = 8;
/** Weeks with a line of their own. Those before are gathered by month. */
const LISTED_WEEKS = 8;
/** Today, then the weeks with their days: beside the page, or instead of it
 * where there is no room. */
export function JournalList({ journal, onPick }: { journal: JournalState; onPick?(): void }) {
  const { index, key, monday, go, working, questions } = journal;
  if (!index) return null;
  const pick = (to: string) => () => {
    go(to);
    onPick?.();
  };
  const current = (to: string) => (to === key ? ("page" as const) : undefined);
  const now = index.weeks.flatMap((week) => week.days).find((day) => day.date === index.today);
  const places = goingOn(index).slice(0, LISTED_PLACES);
  const draw = (week: JournalListWeek) => {
    const to = weekKey(week.monday);
    const title = (
      <>
        <b>{weekLabel(week.monday)}</b>
        <small>{shortRange(week.monday)}</small>
      </>
    );
    if (week.monday !== monday && index.weeks.indexOf(week) >= OPEN_WEEKS)
      return (
        <button key={to} type="button" className="journal-listed-week" onClick={pick(to)}>
          {title}
          {week.line && <span>{week.line}</span>}
        </button>
      );
    return (
      <div key={to} className="open">
        <div className="journal-listed-week">{title}</div>
        <button
          type="button"
          className="journal-listed"
          title="이 주를 한 장으로 봅니다"
          aria-current={current(to)}
          onClick={pick(to)}
        >
          <span>주간</span>
          <span>{week.line || "모아 보기"}</span>
        </button>
        {week.days
          .filter((day) => day.date !== index.today)
          .map((day) => (
            <button
              key={day.date}
              type="button"
              className="journal-listed"
              title={day.line}
              aria-current={current(day.date)}
              onClick={pick(day.date)}
            >
              <span>
                {dateOf(day.date).getDate()} {weekday(day.date, "short")}
              </span>
              <span>{day.line}</span>
            </button>
          ))}
      </div>
    );
  };
  const months: {
    key: string;
    year: number;
    name: string;
    weeks: JournalListWeek[];
  }[] = [];
  for (const week of index.weeks.slice(LISTED_WEEKS)) {
    const year = weekYear(week.monday),
      name = weekLabel(week.monday).split(" ")[0],
      key = `${year} ${name}`;
    if (months.at(-1)?.key !== key) months.push({ key, year, name, weeks: [] });
    months.at(-1)!.weeks.push(week);
  }
  let year = weekYear(mondayOf(index.today));
  /** The year, where it changes. */
  const turn = (of: number) => {
    const label = of !== year && <p>{of}년</p>;
    year = of;
    return label;
  };
  return (
    <div className="journal-list" role="navigation" aria-label="지난 일지">
      <button
        type="button"
        className="journal-listed today"
        aria-current={current("")}
        onClick={pick("")}
      >
        <span>오늘</span>
        <span>
          {working ? `일하는 중인 대화 ${working}개` : now?.line || "아직 시킨 일이 없습니다"}
          {!!questions && <em>답할 것 {questions}개</em>}
        </span>
      </button>
      {!!places.length && (
        <div className="open">
          <div className="journal-listed-week">
            <b>진행 중인 일</b>
          </div>
          {places.map((place) => (
            <button
              key={place.name}
              type="button"
              className="journal-listed-place"
              title={place.summary}
              aria-current={current(projectKey(place.name))}
              onClick={pick(projectKey(place.name))}
            >
              <span>{place.name}</span>
              <small>
                {place.date === index.today
                  ? "오늘"
                  : `${dateOf(place.date).getMonth() + 1}/${dateOf(place.date).getDate()}`}
              </small>
            </button>
          ))}
        </div>
      )}
      {index.weeks.slice(0, LISTED_WEEKS).map((week) => (
        <Fragment key={week.monday}>
          {turn(weekYear(week.monday))}
          {draw(week)}
        </Fragment>
      ))}
      {months.map((month) => (
        <Fragment key={month.key}>
          {turn(month.year)}
          <details open={month.weeks.some((week) => week.monday === monday)}>
            <summary className="journal-listed-week">
              <b>{month.name}</b>
              <small>{month.weeks.length}주</small>
            </summary>
            {month.weeks.map(draw)}
          </details>
        </Fragment>
      ))}
    </div>
  );
}
