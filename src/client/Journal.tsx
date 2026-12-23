import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { dayBounds, type DayNumber, type DayQuestion, type DaySummary, type DayView } from "../shared/day";
import {
  journalCut,
  journalOutcomeLabel,
  mondayOf,
  dayAfter,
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
  type JournalWeekView,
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
} from "../shared/journal-text";
import type { HarborAnswer } from "../shared/requests";
import { Act, More } from "./Act";
import {
  Change,
  clock,
  conversationLanes,
  Opens,
  Questions,
  recordFacts,
  Row,
  standing,
  State,
  Tasks,
  Timetable,
  worked,
  workingNow,
  type Lane,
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
  /** Harbor's own record; without a date, today's. */
  day(date?: string): Promise<DayView>;
  image(file: string): string;
}
/** Only on the PC; the phone reads and answers. */
export interface JournalActions {
  /** "2026-12-22" or "week:2026-12-21". */
  write(key: string): Promise<unknown>;
  save(
    wanted: { monday: string; date?: string; place?: string },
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
/** One page at a time: a day, or a week. It stays up to date, and a failure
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
  /** Empty is today, also after midnight; "2026-12-22" or "week:2026-12-21". */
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
  const date = ofWeek ? "" : key || today;
  const monday = ofWeek ? key.slice(5) : date && mondayOf(date);
  const wanted = ofWeek ? undefined : key;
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

  // The newest first.
  const pages = useMemo(
    () =>
      ofWeek
        ? (index?.weeks || []).map((week) => week.monday)
        : [...new Set([today, ...(index?.weeks || []).flatMap((week) => week.days.map((one) => one.date))])],
    [index, today, ofWeek],
  );
  const here = ofWeek ? monday : date;
  const page = (found?: string) =>
    found === undefined ? undefined : ofWeek ? weekKey(found) : found === today ? "" : found;
  return {
    active,
    index,
    error: errors.list || (!ofWeek && errors[`day ${key}`]) || errors[`week ${monday}`] || "",
    again,
    ahead,
    key,
    go,
    /** The day on screen; empty for a week. */
    date,
    monday,
    view: monday ? views[monday] : undefined,
    record: date ? records[date] || (key ? undefined : latest) : undefined,
    /** How today stands. */
    working: live?.working ?? workingNow(records[today]?.tasks || []),
    questions: live?.questions ?? (records[today]?.questions.length || 0),
    older: page(pages.find((one) => one < here)),
    newer: page([...pages].reverse().find((one) => one > here)),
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
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("그림을 만들지 못했습니다."))), "image/png"),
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
async function copyText(view: JournalWeekView, wanted: { date?: string; place?: string }) {
  const blocks = journalBlocks(view, wanted);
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
async function drawings(view: JournalWeekView, wanted: { date?: string; place?: string }) {
  const made: Record<string, string> = {};
  for (const block of journalBlocks(view, wanted))
    if (block.kind === "drawing") made[block.key] = (await png(block.drawing)).toDataURL("image/png");
  return made;
}

const dateOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
};
const weekday = (date: string, style: "long" | "short") =>
  dateOf(date).toLocaleDateString("ko-KR", { weekday: style });
/** "12월 22일", and the year when it is another one. */
const dayName = (date: string, today: string) => {
  const d = dateOf(date);
  return `${date.slice(0, 4) === today.slice(0, 4) ? "" : `${d.getFullYear()}년 `}${d.getMonth() + 1}월 ${d.getDate()}일`;
};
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

/** One sentence in the column of the text. */
const Note = ({ className, ...text }: { className: string } & ComponentProps<"p">) => (
  <Row className={className}>
    <p {...text} />
  </Row>
);
const Lines = ({ name, items }: { name: string; items: string[] }) =>
  items.length ? (
    <Row className="journal-item journal-field" name={<h3>{name}</h3>}>
      {items.map((item, n) => (
        <p key={n}>{item}</p>
      ))}
    </Row>
  ) : null;
/** What came out, right below the name of the day or the week. */
const Results = ({ headline }: { headline?: string[] }) =>
  headline?.map((line, n) => (
    <p key={n} className="journal-result">
      {line}
    </p>
  ));
const Numbers = ({ items }: { items: DayNumber[] }) =>
  items.map((number, n) => (
    <Row key={n} className="journal-item journal-field" name={<h3>{number.name}</h3>}>
      <p className="journal-number">
        <Change number={number} /> <small>{numberNote(number.evidence, number.missing)}</small>
      </p>
    </Row>
  ));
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
    <Row
      key={n}
      className="journal-item journal-field journal-figure"
      name={<h3>{figure.title}</h3>}
      end={
        <Act
          label="그림 복사"
          done="복사했습니다"
          act={() => copyFigure(figure, image)}
          onError={onError}
        />
      }
    >
      <figure>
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
    </Row>
  ));
}
const How = ({ name, children }: { name: string; children?: string }) =>
  children ? (
    <Row className="journal-how" name={name}>
      {children}
    </Row>
  ) : null;

interface Shared {
  journal: JournalState;
  index: JournalIndex;
  /** The names of the projects on the page, and the chosen one or empty. */
  places: string[];
  place: string;
  image(file: string): string;
  onError(message: string): void;
}
/** The projects as an AI wrote them down at the end of the day. */
const Written = ({ day, place, image, onError }: Shared & { day: JournalDay }) =>
  day.projects
    .filter((project) => !place || project.name === place)
    .map((project) => (
      <section className="journal-part" key={placeKey(project)} aria-label={project.name}>
        <Row className="journal-name" name={<h2>{project.name}</h2>}>
          {project.summary}
        </Row>
        {project.works.map((work, n) => (
          <Fragment key={n}>
            <Row
              className="journal-item"
              side={
                <State
                  state={work.outcome === "ongoing" ? "working" : work.outcome}
                  label={journalOutcomeLabel[work.outcome]}
                />
              }
              name={<h3>{work.title}</h3>}
            >
              {work.result}
            </Row>
            <How name="한 방법">{work.did}</How>
            <How name="이유">{work.why}</How>
          </Fragment>
        ))}
        <Numbers items={project.numbers} />
        <Figures items={project.figures} image={image} onError={onError} />
        <Lines name="남은 일" items={project.left} />
      </section>
    ));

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
        <button key={name} type="button" aria-pressed={name === place} onClick={() => onPlace(name)}>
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

/** Which day's or week's page is written, when, and by whom. */
function WrittenBy({
  index,
  journal,
  actions,
  target,
  text,
  written,
  empty,
}: Pick<Shared, "index" | "journal"> & {
  actions?: JournalActions;
  target: string;
  text: string;
  written: boolean;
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
    <section className="journal-part journal-last">
      <p role={writing || problem ? "status" : undefined}>
        {writing
          ? `${agents[index.settings.tidyProvider]}가 쓰고 있습니다. 몇 분 걸립니다.`
          : [...(problem ? [`쓰지 못했습니다. ${problem}`] : []), text].join(" ")}
      </p>
      {actions && !empty && (
        <Act
          label={written ? "다시 쓰기" : "지금 쓰기"}
          title={written ? "처음부터 다시 씁니다. 지금 것은 파일로 남습니다." : undefined}
          disabled={!!index.writing}
          act={write(journal, actions, target)}
          onError={setRefused}
        />
      )}
    </section>
  );
}
const writtenAt = ({ writtenAt, provider }: Pick<JournalDay, "writtenAt" | "provider">) => {
  const d = new Date(writtenAt);
  return `${agents[provider]}가 ${d.getMonth() + 1}월 ${d.getDate()}일 ${clock(writtenAt)}에 썼습니다.`;
};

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
  const { journal, index, places, place } = shared;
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
  // A day ends at midnight, also for work that went on.
  const now = today
    ? Date.now() + journal.ahead
    : Math.min(Date.now() + journal.ahead, dayBounds(date)[1]);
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
  const lanes: Lane[] = today
    ? conversationLanes(tasks, now, open)
    : (day?.projects.some((project) => project.spans.length)
        ? day.projects
        : places.map((name) => ({
            name,
            spans: tasks
              .filter((task) => task.group === name)
              .flatMap((task) => task.spans)
              .flatMap(([from, to, kind]): [number, number][] => (kind === "work" ? [[from, to]] : [])),
          }))
      )
        .filter((lane) => lane.spans.length && (!place || lane.name === place))
        .map((lane) => ({
          key: lane.name,
          name: lane.name,
          spans: lane.spans.map(([from, to]) => [from, to, "work"]),
          end: spanLabel(spanTime(lane.spans)),
        }));
  const { settings } = index;
  const night = `${nightLabel(settings.nightAt)}에`;
  // This page ends at that hour.
  const cut = journalCut(date, settings.nightAt);
  const late =
    !day && !!record?.tasks.length && record.tasks.every(({ spans }) => (spans[0]?.[0] ?? 0) >= cut);
  return (
    <>
      <header className="journal-title">
        <div>
          <h1>
            {dayName(date, index.today)} {weekday(date, "long")}
          </h1>
          <span>
            {today && <b>오늘</b>}{" "}
            <button type="button" title="이 주를 한 장으로 봅니다" onClick={() => go(weekKey(monday))}>
              {weekLabel(monday)}
            </button>
          </span>
          <Filter places={places} place={place} onPlace={onPlace} />
        </div>
        <Results headline={place ? undefined : day?.headline} />
        <p className="journal-sum">
          {today && record && (!!tasks.length || (!day && !listed?.written)) && (
            <b>{standing(tasks, questions.length)}</b>
          )}{" "}
          <span>
            {day && !place && (!today || !tasks.length)
              ? dayCounts(day).join(", ")
              : recordFacts(tasks, now)}
          </span>
        </p>
      </header>
      {children}
      {!shown.current ? (
        !journal.error && (
          <Note className="journal-empty" role="status">
            불러오는 중입니다.
          </Note>
        )
      ) : (
        <>
          <Questions questions={questions} answer={answer} open={open} />
          {!!day?.decide.length && !place && (
            <section className="journal-part">
              <Row side={<h2>내가 정할 것</h2>}>
                {day.decide.map((line, n) => (
                  <p key={n}>{line}</p>
                ))}
              </Row>
            </section>
          )}
          <Timetable date={date} lanes={lanes} {...(today ? { now } : {})} />
          {day && <Written {...shared} day={day} />}
          {/* The same element with and without a text: lines that are open stay so. */}
          {!!tasks.length && (
            <details
              className={day ? "journal-part journal-records" : "journal-alone"}
              open={today || !day}
            >
              <summary className="journal-row">
                <div className="journal-label">
                  <h2>기록 {tasks.length}개</h2>
                </div>
                <div className="journal-main">
                  <small>시킨 말과 시각, 검사, 바뀐 파일</small>
                </div>
                <Opens />
              </summary>
              <Tasks tasks={tasks} now={now} open={open} />
            </details>
          )}
          {!tasks.length && !day && (
            <Note className="journal-empty">
              {today
                ? "터미널에서 AI에게 일을 시키면 한 일이 여기에 쌓입니다."
                : "이날은 AI가 일한 기록이 없습니다."}
            </Note>
          )}
          {today && tasks.some((task) => !task.projectId && !task.result && !task.talk) && (
            <Note className="journal-hint">
              무엇이 나왔는지도 한 줄로 보려면 PC의 터미널 위쪽 "어느 프로젝트?"에서 프로젝트를
              고르세요.
            </Note>
          )}
          {/* Of a text that only could not be read, the notice above tells. */}
          {(day || !listed?.written) && (
            <WrittenBy
              {...shared}
              actions={actions}
              target={date}
              written={!!day}
              empty={late || (today && !tasks.length && !day)}
              text={[
                ...(day ? [writtenAt(day)] : []),
                ...(day?.missed ? [day.missed] : []),
                late
                  ? `${nightLabel(settings.nightAt)} 뒤에 한 일은 다음 날 일지에 들어갑니다.`
                  : !today
                    ? day
                      ? ""
                      : "이날의 일지는 아직 쓰지 않았습니다."
                    : !settings.journal
                      ? "밤마다 쓰는 일지가 꺼져 있습니다."
                      : !day
                        ? `오늘 일지는 ${night} ${agents[settings.tidyProvider]}가 씁니다.`
                        : day.to < cut
                          ? `${night} 하루 전체로 다시 씁니다.`
                          : "",
              ].join(" ")}
            />
          )}
        </>
      )}
    </>
  );
}

function Week({
  actions,
  onPlace,
  children,
  ...shared
}: Shared & { actions?: JournalActions; onPlace(place: string): void; children: ReactNode }) {
  const { journal, index, places, place, image, onError } = shared;
  const { monday, view, go } = journal;
  const week = view?.week;
  const listed = index.weeks.find((one) => one.monday === monday)?.days || [];
  const current = monday === mondayOf(index.today);
  const lately = monday >= dayAfter(mondayOf(index.today), -7);
  const chosen = (day?: JournalDay) => day?.projects.find((project) => project.name === place);
  const time = (
    place ? (view?.days || []).map((day) => spanTime(chosen(day)?.spans || [])) : listed.map((day) => day.worked)
  ).reduce((sum, one) => sum + one, 0);
  return (
    <>
      <header className="journal-title">
        <div>
          <h1>{weekName(monday, index.today)}</h1>
          {current && (
            <span>
              <b>이번 주</b>
            </span>
          )}
          <Filter places={places} place={place} onPlace={onPlace} />
        </div>
        <Results headline={place ? undefined : week?.headline} />
        <p className="journal-sum">
          <span>
            {weekRange(monday)}
            {!!time && `, AI가 일한 시간 ${spanLabel(time)}`}
          </span>
        </p>
      </header>
      {children}
      {!view ? (
        !journal.error && (
          <Note className="journal-empty" role="status">
            불러오는 중입니다.
          </Note>
        )
      ) : (
        <>
          {week?.projects
            .filter((project) => !place || project.name === place)
            .map((project) => (
              <section className="journal-part" key={placeKey(project)} aria-label={project.name}>
                <Row className="journal-name" name={<h2>{project.name}</h2>} />
                <Lines name="한 일" items={project.did} />
                <Numbers items={project.numbers} />
                <Figures items={project.figures} image={image} onError={onError} />
                {project.failed.map(({ what, why }, n) => (
                  <Row
                    key={n}
                    className="journal-item"
                    side={<State state="failed" />}
                    name={<h3>{what}</h3>}
                  >
                    {why}
                  </Row>
                ))}
                <Lines name="남은 일" items={project.left} />
              </section>
            ))}
          <section className="journal-part journal-days" aria-label="이 주의 날들">
            {weekDates(monday)
              .filter((date) => date <= index.today)
              .map((date) => {
                const found = listed.find((day) => day.date === date);
                const day = view.days.find((one) => one.date === date);
                const name = `${dateOf(date).getDate()}일 ${weekday(date, "short")}`;
                const project = place ? chosen(day) : undefined;
                const lines = project
                  ? project.works.map((work) => work.title)
                  : day?.headline || [found?.line || ""];
                if (place ? !project : !found && !lately) return null;
                return found ? (
                  <Row
                    key={date}
                    side={date === index.today && "오늘"}
                    name={
                      <button type="button" onClick={() => go(date === index.today ? "" : date)}>
                        {name}
                      </button>
                    }
                    end={spanLabel(project ? spanTime(project.spans) : found.worked)}
                  >
                    {lines.map((line, n) => (
                      <p key={n}>{line}</p>
                    ))}
                  </Row>
                ) : (
                  <Row
                    key={date}
                    name={name}
                    end={
                      actions && (
                        <Act
                          label="일지 쓰기"
                          title="이 컴퓨터와 서버에 저장된 대화를 읽고 씁니다."
                          disabled={!!index.writing}
                          act={write(journal, actions, date)}
                          onError={onError}
                        />
                      )
                    }
                  >
                    <p className="journal-none">기록 없음</p>
                  </Row>
                );
              })}
          </section>
          <WrittenBy
            {...shared}
            actions={actions}
            target={weekKey(monday)}
            written={!!week}
            empty={!view.days.length}
            text={
              week
                ? writtenAt(week)
                : current && index.settings.journal
                  ? `이 주의 정리는 일요일 밤에 ${agents[index.settings.tidyProvider]}가 씁니다.`
                  : "이 주의 정리는 아직 쓰지 않았습니다."
            }
          />
        </>
      )}
    </>
  );
}

/** The day or the week, the same on the PC, in a window of its own and on the
 * phone. */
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
  const { index, key, date, monday, view, record, older, newer, go } = journal;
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
          <Note className="journal-empty first" role={journal.error ? "alert" : "status"}>
            {journal.error || "불러오는 중입니다."}
          </Note>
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
  const written = [
    ...((!date && view?.week?.projects) || []),
    ...(view?.days || []).flatMap((day) => (!date || day.date === date ? day.projects : [])),
  ].map((project) => project.name);
  const places = [...new Set([...written, ...(record?.tasks || []).map((task) => task.group)])];
  const place = places.includes(chosen) ? chosen : "";
  const wanted = { ...(date ? { date } : {}), ...(place ? { place } : {}) };
  const shared = { journal, index, places, place, image, onError: setFailed, actions, onPlace: setChosen };
  const notices = (
    <>
      {(failed || trouble || journal.error) && (
        <Note className="journal-notice bad" role="alert">
          {failed || trouble || `최신 내용을 불러오지 못했습니다. ${journal.error}`}
        </Note>
      )}
      {index.writing && index.writing !== (date || key) && (
        <Note className="journal-notice" role="status">
          {agents[index.settings.tidyProvider]}가 {pageName(index.writing, index.today)} 일지를 쓰고
          있습니다. 몇 분 걸립니다.
        </Note>
      )}
      {index.problems
        .filter((problem) => problem.key !== index.writing)
        .slice(0, 3)
        .map((problem) => (
          <Note className="journal-notice bad" role="alert" key={problem.key}>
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
                act={() => copyText(view!, wanted)}
                onError={setFailed}
              />
              <Act
                label="Word로 저장"
                act={async () => actions.save({ monday, ...wanted }, await drawings(view!, wanted))}
                onError={setFailed}
              />
            </div>
          )}
          {actions && (
            <More>
              {actions.openWindow && <Act label="새 창" act={actions.openWindow} onError={setFailed} />}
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
        {date ? (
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
  const months: { key: string; year: number; name: string; weeks: JournalListWeek[] }[] = [];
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
      <button type="button" className="journal-listed today" aria-current={current("")} onClick={pick("")}>
        <span>오늘</span>
        <span>
          {working ? `일하는 중인 대화 ${working}개` : now?.line || "아직 시킨 일이 없습니다"}
          {!!questions && <em>답할 것 {questions}개</em>}
        </span>
      </button>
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
