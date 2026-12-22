import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileDown,
  FolderOpen,
  Globe,
  PenLine,
  Settings2,
} from "lucide-react";
import type { DayNumber } from "../shared/day";
import {
  dayAfter,
  journalCut,
  journalDateLabel,
  journalOutcomeLabel,
  placeKey,
  weekDates,
  weekLabel,
  weekRange,
  weekYear,
  type JournalDay,
  type JournalFigure,
  type JournalIndex,
  type JournalPlace,
  type JournalWeekView,
} from "../shared/journal";
import { drawingSvg, paperColors, type Drawing } from "../shared/journal-figure";
import { journalCalmScene, journalDayScene, journalWeekScene } from "../shared/journal-scene";
import {
  dayCounts,
  drawFigure,
  flowNote,
  journalBlocks,
  journalHtml,
  journalPlain,
} from "../shared/journal-text";
import { Act } from "./Act";
import { StateMark } from "./DayView";
import { Harbor, NumberFigure, Picture } from "./Scene";
import "./day.css";
import "./journal.css";

const agents = { claude: "Claude", codex: "Codex", antigravity: "agy" };
const screenColors = {
  text: "var(--day-text)",
  muted: "var(--day-muted)",
  line: "var(--day-line)",
  fill: "var(--day-sea)",
  soft: "var(--day-soft)",
  bg: "var(--day-bg)",
};

export interface JournalLoad {
  index(): Promise<JournalIndex>;
  week(monday: string): Promise<JournalWeekView>;
  image(file: string): string;
}
/** Only on the PC; the phone reads. */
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
  openBrowser?(page?: "today" | "journal"): Promise<unknown>;
}

const EVERY = 30_000;
/** The journal's weeks, the newest first, more of them as the page is read. */
export function useJournal(load: JournalLoad, revision: number | undefined, active = true) {
  const [index, setIndex] = useState<JournalIndex>();
  const [views, setViews] = useState<Record<string, JournalWeekView>>({});
  const [error, setError] = useState("");
  /** The week the page begins with; empty is the newest. */
  const [top, setTop] = useState("");
  const [count, setCount] = useState(1);
  const [turn, setTurn] = useState(0);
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
          setError("");
        })
        .catch((e: Error) => !gone && setError(e.message));
    const first = setTimeout(read, 100);
    const again = setInterval(read, EVERY);
    return () => {
      gone = true;
      clearTimeout(first);
      clearInterval(again);
    };
  }, [revision, active, turn]);
  const mondays = index?.weeks.map((week) => week.monday) || [];
  const start = Math.max(0, mondays.indexOf(top));
  const shown = mondays.slice(start, start + count);
  const wanted = shown.join();
  const version = index?.revision;
  const readAt = useRef<Record<string, number>>({});
  useEffect(() => {
    if (!active || version === undefined) return;
    let gone = false;
    for (const monday of wanted ? wanted.split(",") : [])
      if (readAt.current[monday] !== version)
        loading.current
          .week(monday)
          .then((view) => {
            if (gone) return;
            readAt.current[monday] = version;
            setViews((all) => ({ ...all, [monday]: view }));
          })
          .catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
    };
  }, [wanted, version, active]);
  const more = useCallback(() => setCount((n) => n + 1), []);
  /** Asks at once, after something was done here. */
  const again = useCallback(() => setTurn((n) => n + 1), []);
  const pick = useCallback((monday: string) => {
    setTop(monday);
    setCount(1);
  }, []);
  return {
    index,
    error,
    again,
    top: shown[0] || "",
    pick,
    /** The weeks before and after the one on top. */
    older: mondays[start + 1],
    newer: mondays[start - 1],
    weeks: shown.flatMap((monday) => views[monday] || []),
    /** Every week asked for is there, and there are older ones. */
    rest: start + count < mondays.length && shown.every((monday) => views[monday]) ? more : undefined,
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

const Lines = ({ title, items }: { title: string; items: string[] }) =>
  items.length ? (
    <div className="journal-lines">
      <h5>{title}</h5>
      <ul>
        {items.map((item, n) => (
          <li key={n}>{item}</li>
        ))}
      </ul>
    </div>
  ) : null;
const Numbers = ({ items }: { items: DayNumber[] }) =>
  items.length ? (
    <div className="journal-numbers">
      {items.map((number, n) => (
        <NumberFigure key={n} number={number} evidence />
      ))}
    </div>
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
  return (
    <>
      {items.map((figure, n) => (
        <figure key={n}>
          <figcaption>
            <b>{figure.title}</b>
            <Act
              icon={<Copy size={14} />}
              label="그림 복사"
              done="복사했습니다"
              act={() => copyFigure(figure, image)}
              onError={onError}
            />
          </figcaption>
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
            <Picture drawing={drawFigure(figure, screenColors)} />
          )}
          <small>
            {figure.kind === "flow"
              ? flowNote
              : figure.kind === "image"
                ? `원본: ${figure.path}`
                : `근거: ${figure.evidence}${figure.missing ? " (지금은 이 파일이 없음)" : ""}`}
          </small>
        </figure>
      ))}
    </>
  );
}
const Headline = ({ lines }: { lines: string[] }) => (
  <div className="journal-headline">
    {lines.map((line, n) => (
      <p key={n}>{line}</p>
    ))}
  </div>
);

interface Shared {
  place: string;
  image(file: string): string;
  actions?: JournalActions;
  writing?: string;
  onError(message: string): void;
}
function Tools({
  view,
  date,
  write,
  again,
  place,
  actions,
  writing,
  onError,
}: Shared & { view: JournalWeekView; date?: string; write: string; again: boolean }) {
  const wanted = { ...(date ? { date } : {}), ...(place ? { place } : {}) };
  if (!actions) return null;
  return (
    <>
      <Act
        icon={<Copy size={15} />}
        label="글 복사"
        done="복사했습니다"
        act={() => copyText(view, wanted)}
        onError={onError}
      />
      <Act
        icon={<FileDown size={15} />}
        label="Word로 저장"
        act={async () =>
          actions.save({ monday: view.monday, ...wanted }, await drawings(view, wanted))
        }
        onError={onError}
      />
      <Act
        icon={<PenLine size={15} />}
        label={again ? "다시 쓰기" : "주간 정리 쓰기"}
        title={
          again
            ? "AI가 처음부터 다시 씁니다. 지금 것은 파일로 남습니다."
            : "이 주의 일지를 모아 한 장으로 씁니다."
        }
        disabled={!!writing}
        act={() => actions.write(write)}
        onError={onError}
      />
    </>
  );
}

const dayId = (date: string) => `journal-${date}`;
function Day({ day, view, ...shared }: Shared & { day: JournalDay; view: JournalWeekView }) {
  const { place, image, onError, actions } = shared;
  const projects = day.projects.filter((project) => !place || placeKey(project) === place);
  if (!projects.length) return null;
  const at = new Date(day.writtenAt);
  return (
    <article className="journal-day" id={dayId(day.date)} aria-label={journalDateLabel(day.date)}>
      <Harbor
        sky={[124, 104]}
        scene={journalDayScene(day, projects)}
      >
        <div className="scene-top">
          <h3>{journalDateLabel(day.date)}</h3>
          {actions && (
            <div className="scene-tools">
              <Tools {...shared} view={view} date={day.date} write={day.date} again />
            </div>
          )}
        </div>
        {!place && <p>{dayCounts(day).join(", ")}</p>}
      </Harbor>
      <div className="day-body">
        {!place && (
          <div className="journal-lead">
            <Headline lines={day.headline} />
            {!!day.decide.length && (
              <section className="journal-decide">
                <h4>내가 정하거나 답할 것</h4>
                <ul>
                  {day.decide.map((line, n) => (
                    <li key={n}>{line}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
        {projects.map((project) => (
          <section className="day-project" key={placeKey(project)} aria-label={project.name}>
            <header>
              <h4>{project.name}</h4>
              {project.summary && <p>{project.summary}</p>}
            </header>
            <div>
              {project.works.map((work, n) => (
                <div className="journal-work" key={n}>
                  <StateMark
                    state={work.outcome === "ongoing" ? "working" : work.outcome}
                    label={journalOutcomeLabel[work.outcome]}
                  />
                  <div>
                    <h5>{work.title}</h5>
                    {work.result && <p>{work.result}</p>}
                    {work.did && <small>한 방법: {work.did}</small>}
                    {work.why && <small>이유: {work.why}</small>}
                  </div>
                </div>
              ))}
              <Numbers items={project.numbers} />
              <Figures items={project.figures} image={image} onError={onError} />
              <Lines title="남은 일" items={project.left} />
            </div>
          </section>
        ))}
        <small className="journal-by">
          {agents[day.provider]}가 {at.getMonth() + 1}월 {at.getDate()}일 {at.getHours()}:
          {String(at.getMinutes()).padStart(2, "0")}에 씀.
          {day.missed && ` ${day.missed}`}
        </small>
      </div>
    </article>
  );
}

const showDay = (date: string) =>
  document.getElementById(dayId(date))?.scrollIntoView({
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start",
  });
function Week({
  view,
  today,
  dates,
  tools,
  children,
  ...shared
}: Shared & {
  view: JournalWeekView;
  today: string;
  /** Only on the first one: how to get to others, and the page's buttons. */
  dates?: ReactNode;
  tools?: ReactNode;
  children?: ReactNode;
}) {
  const { place, image, onError, actions, writing } = shared;
  const { week, monday } = view;
  const wanted = (one: JournalPlace) => !place || placeKey(one) === place;
  const projects = week?.projects.filter(wanted) || [];
  const over = dayAfter(monday, 7) <= today;
  const days = view.days.filter((day) => day.projects.some(wanted));
  // Only lately: a gap of last year is no news.
  const without =
    place || !actions || dayAfter(monday, 14) < today
      ? []
      : weekDates(monday).filter(
          (date) => date <= today && !view.days.some((day) => day.date === date),
        );
  return (
    <section className="journal-week" aria-label={weekLabel(monday)}>
      <Harbor
        sky={[176, 150]}
        scene={journalWeekScene(monday, days, wanted)}
        mark={(n) => {
          const date = weekDates(monday)[n];
          return days.some((day) => day.date === date)
            ? { label: `${journalDateLabel(date)} 일지로 가기`, act: () => showDay(date) }
            : undefined;
        }}
      >
        <div className="scene-top">
          <div className="scene-dates">{dates || <span>{weekRange(monday)}</span>}</div>
          {tools && <div className="scene-tools">{tools}</div>}
        </div>
        <h2>{weekLabel(monday)}</h2>
      </Harbor>
      <div className="day-body">
        {children}
        {!!view.days.length && (
          <div className="journal-summary">
            <header>
              <h3>주간 정리</h3>
              {actions && (
                <div className="day-tools">
                  <Tools {...shared} view={view} write={`week:${monday}`} again={!!week} />
                </div>
              )}
            </header>
            {week && !place && <Headline lines={week.headline} />}
            {!week && !place && (
              <p>
                {over
                  ? "이 주의 정리는 아직 없습니다."
                  : "일요일 밤에 이 주의 일지를 모아 한 장으로 씁니다."}
              </p>
            )}
            {projects.map((project) => (
              <section className="day-project" key={placeKey(project)} aria-label={project.name}>
                <header>
                  <h4>{project.name}</h4>
                </header>
                <div>
                  <Lines title="한 일" items={project.did} />
                  <Numbers items={project.numbers} />
                  <Figures items={project.figures} image={image} onError={onError} />
                  <Lines
                    title="안 된 것과 이유"
                    items={project.failed.map(({ what, why }) => (why ? `${what}: ${why}` : what))}
                  />
                  <Lines title="남은 일" items={project.left} />
                </div>
              </section>
            ))}
          </div>
        )}
        {!!without.length && (
          <p className="journal-without">
            일지가 없는 날
            {without.map((date) => (
              <Act
                key={date}
                icon={<PenLine size={14} />}
                label={`${journalDateLabel(date)} 쓰기`}
                title={
                  date === today ? "지금까지 한 일로 씁니다. 밤에 다시 씁니다." : "저장된 대화를 읽고 씁니다."
                }
                disabled={!!writing}
                act={() => actions!.write(date)}
                onError={onError}
              />
            ))}
          </p>
        )}
      </div>
      {days.map((day) => (
        <Day key={day.date} {...shared} day={day} view={view} />
      ))}
    </section>
  );
}

const clock = (minutes: number) =>
  `${Math.floor(minutes / 60)}시${minutes % 60 ? ` ${minutes % 60}분` : ""}`;
const keyLabel = (key: string) =>
  key.startsWith("week:") ? `${weekLabel(key.slice(5))} 주간 정리` : `${journalDateLabel(key)} 일지`;

export function JournalPage({
  journal,
  image,
  actions,
}: {
  journal: JournalState;
  image(file: string): string;
  actions?: JournalActions;
}) {
  const { index, weeks, rest, older, newer } = journal;
  const [only, setOnly] = useState("");
  const [failed, setFailed] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!rest || !end.current) return;
    const seen = new IntersectionObserver(
      (entries) => entries.some((entry) => entry.isIntersecting) && rest(),
      { rootMargin: "400px" },
    );
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [rest, weeks.length]);
  const page = useRef<HTMLDivElement>(null);
  const top = journal.top;
  useEffect(() => {
    page.current?.parentElement?.scrollTo?.({ top: 0 });
  }, [top]);
  if (!index)
    return (
      <div className="day-page journal-page">
        <p className="day-empty" role={journal.error ? "alert" : "status"}>
          {journal.error || "불러오는 중입니다."}
        </p>
      </div>
    );
  const place = index.projects.some((project) => placeKey(project) === only) ? only : "";
  const { settings, writing, problems } = index;
  const shared: Shared = {
    place,
    image,
    onError: setFailed,
    ...(actions ? { actions } : {}),
    ...(writing ? { writing } : {}),
  };
  const written = index.weeks[0]?.days.includes(index.today);
  const tools = actions && (
    <>
      {actions.openWindow && (
        <Act icon={<AppWindow size={15} />} label="새 창" act={actions.openWindow} onError={setFailed} />
      )}
      {actions.openBrowser && (
        <Act icon={<Globe size={15} />} label="브라우저" title="Chrome 같은 브라우저에서 같은 화면을 엽니다." act={() => actions.openBrowser!()} onError={setFailed} />
      )}
      {actions.openFolder && (
        <Act
          icon={<FolderOpen size={15} />}
          label="파일 폴더"
          title="주마다 나뉜 폴더에 웹 페이지로도 저장됩니다. Harbor 없이 열립니다."
          act={actions.openFolder}
          onError={setFailed}
        />
      )}
      <Act icon={<Settings2 size={15} />} label="설정" act={actions.settings} onError={setFailed} />
    </>
  );
  const head = (
    <>
      <div className="day-bar">
        {index.projects.length > 1 && (
          <div className="day-filter" role="group" aria-label="프로젝트 고르기">
            {[
              { key: "", name: "전체" },
              ...index.projects.map((one) => ({ key: placeKey(one), name: one.name })),
            ].map(({ key, name }) => (
              <button key={key} aria-pressed={key === place} onClick={() => setOnly(key)}>
                {name}
              </button>
            ))}
          </div>
        )}
        {actions && (
          <div className="day-tools">
            <Act
              icon={<PenLine size={15} />}
              label={written ? "오늘 것 다시 쓰기" : "오늘 것 지금 쓰기"}
              title="지금까지 한 일로 씁니다. 밤에 하루 전체로 다시 씁니다."
              disabled={!!writing}
              act={() => actions.write(index.today)}
              onError={setFailed}
            />
          </div>
        )}
      </div>
      {writing && (
        <p className="day-notice" role="status">
          {agents[settings.tidyProvider]}가 {keyLabel(writing)}를 쓰고 있습니다. 몇 분 걸립니다.
        </p>
      )}
      {(failed || journal.error) && (
        <p className="day-notice bad" role="alert">
          {failed || journal.error}
        </p>
      )}
      {problems
        .filter((problem) => problem.key !== writing)
        .slice(0, 3)
        .map((problem) => (
          <p className="day-notice bad" role="alert" key={problem.key}>
            {keyLabel(problem.key)}를 쓰지 못했습니다. {problem.text}
            {actions && (
              <Act
                icon={<PenLine size={15} />}
                label="다시 쓰기"
                disabled={!!writing}
                act={() => actions.write(problem.key)}
                onError={setFailed}
              />
            )}
          </p>
        ))}
    </>
  );
  const when = settings.journal
    ? `매일 ${clock(settings.nightAt)}에 ${agents[settings.tidyProvider]}가 그날 한 일을 씁니다. 지우지 않고 계속 쌓입니다.`
    : "지금은 밤마다 쓰지 않습니다. 설정에서 켤 수 있습니다.";
  return (
    <div className="day-page journal-page" ref={page}>
      {weeks.map((view, n) => (
        <Week
          key={view.monday}
          view={view}
          today={index.today}
          {...shared}
          {...(view.monday === top
            ? {
                tools,
                dates: (
                  <>
                    <button aria-label="앞선 주" disabled={!older} onClick={() => older && journal.pick(older)}>
                      <ChevronLeft size={18} />
                    </button>
                    <span>{weekRange(view.monday)}</span>
                    <button aria-label="다음 주" disabled={!newer} onClick={() => newer && journal.pick(newer)}>
                      <ChevronRight size={18} />
                    </button>
                  </>
                ),
              }
            : {})}
        >
          {!n && head}
          {!n && <p className="day-hint">{when}</p>}
        </Week>
      ))}
      {!index.weeks.length && (
        <>
          <Harbor
            sky={[210, 210]}
            scene={journalCalmScene(
              journalCut(index.today, settings.nightAt),
              index.today,
              settings.journal ? clock(settings.nightAt) : "",
            )}
          >
            <div className="scene-top">
              <span />
              {tools && <div className="scene-tools">{tools}</div>}
            </div>
            <h1>{settings.journal ? "오늘 밤 첫 장이 생깁니다" : "아직 일지가 없습니다"}</h1>
            <p>{when}</p>
          </Harbor>
          <div className="day-body">{head}</div>
        </>
      )}
      {rest && <div ref={end} className="journal-more" aria-hidden="true" />}
    </div>
  );
}

/** The weeks to choose from, beside the page on the PC. */
export function JournalSidebar({ journal }: { journal: JournalState }) {
  const years = useMemo(() => {
    const found = new Map<number, JournalIndex["weeks"]>();
    for (const week of journal.index?.weeks || [])
      found.set(weekYear(week.monday), [...(found.get(weekYear(week.monday)) || []), week]);
    return [...found];
  }, [journal.index]);
  return (
    <div className="day-sidebar">
      {years.map(([year, weeks]) => (
        <div key={year}>
          <div className="harbor-side-label">
            <span>{year}년</span>
          </div>
          <ul>
            {weeks.map(({ monday, days, written }) => (
              <li key={monday}>
                <button
                  className={monday === journal.top ? "active" : ""}
                  aria-current={monday === journal.top || undefined}
                  onClick={() => journal.pick(monday)}
                >
                  {weekLabel(monday)}
                  <small>{written ? "주간 정리" : `${days.length}일`}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {!years.length && <p className="journal-none">쓴 일지가 주마다 여기에 모입니다.</p>}
    </div>
  );
}
