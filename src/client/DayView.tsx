import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Anchor,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  CircleStop,
  CircleX,
  Contrast,
  HelpCircle,
  Sailboat,
  X,
} from "lucide-react";
import {
  daySpent,
  dayStateLabel,
  type DayQuestion,
  type DaySpan,
  type DayState,
  type DayTaskView,
  type DayView as Day,
} from "../shared/day";
import type { SceneLane } from "../shared/harbor-scene";
import { spanTime } from "../shared/journal";
import type { HarborAnswer } from "../shared/requests";
import { Harbor, NumberFigure } from "./Scene";
import "./day.css";

const MINUTE = 60_000,
  HOUR = 60 * MINUTE;
const agents = { claude: "Claude Code", codex: "Codex", antigravity: "agy" };
const clock = (at: number) => {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
export const dayLength = (ms: number) => {
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 1) return ms > 0 ? "1분 미만" : "";
  if (minutes < 60) return `${minutes}분`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}시간${rest ? ` ${rest}분` : ""}`;
};
export const dayDateLabel = (date: string, today: string) => {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const text = day.toLocaleDateString("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });
  const [ty, tm, td] = today.split("-").map(Number);
  const back = Math.round(
    (new Date(ty, tm - 1, td).getTime() - day.getTime()) / (24 * HOUR),
  );
  return back === 0 ? `오늘, ${text}` : back === 1 ? `어제, ${text}` : text;
};

/** Keeps one day on screen up to date: again when something was recorded, and
 * after a while without that. A failure keeps what is shown. */
export function useDay(
  load: (date: string) => Promise<Day>,
  date: string,
  revision: number | undefined,
  active = true,
) {
  const [day, setDay] = useState<Day>();
  const [error, setError] = useState("");
  /** The other computer's clock can differ from this one's. */
  const [ahead, setAhead] = useState(0);
  const loading = useRef(load);
  loading.current = load;
  useEffect(() => {
    if (!active) return;
    let gone = false;
    const read = () =>
      loading
        .current(date)
        .then((next) => {
          if (gone) return;
          setDay(next);
          setAhead(next.now - Date.now());
          setError("");
        })
        .catch((e: Error) => !gone && setError(e.message));
    // Changes come in groups.
    const first = setTimeout(read, 150);
    const again = setInterval(read, 60_000);
    return () => {
      gone = true;
      clearTimeout(first);
      clearInterval(again);
    };
  }, [date, revision, active]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(timer);
  }, [active]);
  const shown = day && (!date || day.date === date) ? day : undefined;
  return { day: shown, error, now: Date.now() + ahead };
}

function Question({
  question,
  answer,
  open,
}: {
  question: DayQuestion;
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
}) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  const here = !!question.requestId && !!answer;
  async function send(value: HarborAnswer) {
    setState("busy");
    setError("");
    try {
      await answer!(question, value);
      setState("sent");
    } catch (e) {
      setError((e as Error).message);
      setState("");
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const said = [...picked, text.trim()].filter(Boolean).join(", ");
    if (said) void send({ text: said });
  };
  return (
    <li className="day-question">
      <div>
        <b>{question.title}</b>
        {question.detail && <pre>{question.detail}</pre>}
        <small>
          {[question.group, question.tab, question.provider && agents[question.provider]]
            .filter(Boolean)
            .join(", ")}
          , {clock(question.since)}부터 기다림
        </small>
      </div>
      {state === "sent" ? (
        <p role="status">답을 보냈습니다.</p>
      ) : here ? (
        <form onSubmit={submit}>
          {!!question.options.length && (
            <div className="day-options">
              {question.options.map((option, index) => (
                <button
                  key={option.id}
                  type="button"
                  className={index || question.multi ? "" : "first"}
                  aria-pressed={
                    question.multi ? picked.includes(option.label) : undefined
                  }
                  title={option.description}
                  disabled={state === "busy"}
                  onClick={() =>
                    question.multi
                      ? setPicked((all) =>
                          all.includes(option.label)
                            ? all.filter((label) => label !== option.label)
                            : [...all, option.label],
                        )
                      : void send({ text: "", optionId: option.id })
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {question.free && (
            <div className="day-free">
              <input
                value={text}
                maxLength={4000}
                aria-label="직접 답하기"
                placeholder={question.multi ? "더 적을 말" : "직접 답하기"}
                onChange={(e) => setText(e.target.value)}
              />
              <button disabled={state === "busy" || (!text.trim() && !picked.length)}>
                보내기
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      ) : (
        <div className="day-options">
          <button className="first" onClick={() => open(question.terminalId)}>
            터미널에서 답하기
          </button>
        </div>
      )}
    </li>
  );
}

/** A task's spans, the last one up to now while it goes on. */
const spansOf = (task: DayTaskView, now: number) =>
  task.spans.map(([from, to, kind], index): DaySpan => [
    from,
    task.open && index === task.spans.length - 1 ? Math.max(to, now) : to,
    kind,
  ]);
/** Whole hours around what happened, and marks that do not crowd. Early in a
 * day the evening before fills the picture: the present stands at its right. */
function dayScale(day: Day, tasks: DayTaskView[], now: number) {
  const today = day.date === day.today;
  const hour = (at: number, up: boolean) => {
    const d = new Date(at);
    d.setMinutes(up && (d.getMinutes() || d.getSeconds()) ? 60 : 0, 0, 0);
    return d.getTime();
  };
  const start = tasks.length
      ? Math.min(...tasks.map((task) => task.spans[0][0]))
      : today
        ? now - 5 * HOUR
        : day.from + 9 * HOUR,
    end = today ? now : tasks.length ? Math.max(...tasks.map((task) => task.spans.at(-1)![1])) : day.from + 21 * HOUR;
  let from = Math.max(day.from, hour(start, false)),
    to = Math.min(day.to, hour(end, true));
  if (today) from = Math.min(from, to - 4 * HOUR);
  else to = Math.max(to, from + 3 * HOUR);
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 8) || 6;
  const marks: { at: number; label: string }[] = [];
  for (let at = from; at <= to; at += step * HOUR)
    marks.push({ at, label: `${at === day.to ? 24 : new Date(at).getHours()}시` });
  return { from, to, marks };
}
/** One boat for each conversation, in the order they set out. */
function dayFleet(tasks: DayTaskView[], now: number) {
  const found = new Map<string, DayTaskView[]>();
  for (const task of tasks) {
    const key = `${task.terminalId || task.id}\n${task.provider}`;
    found.set(key, [...(found.get(key) || []), task]);
  }
  return [...found.values()].map((list): { task: DayTaskView; lane: SceneLane } => {
    const task = list.at(-1)!;
    const spans = list.flatMap((one) => spansOf(one, now)).sort((a, b) => a[0] - b[0]);
    const state = (["waiting", "working"] as const).find((state) => list.some((one) => one.state === state));
    return {
      task,
      lane: {
        name: task.tab || agents[task.provider],
        note: agents[task.provider],
        sail: task.provider,
        spans,
        ...(state ? { state } : {}),
        end:
          state === "waiting" ? "답 기다림" : state === "working" ? "일하는 중" : dayLength(daySpent(spans)),
      },
    };
  });
}

/** The time in which at least one of them was at work. */
const worked = (tasks: DayTaskView[], now: number) =>
  spanTime(
    tasks.flatMap((task) =>
      spansOf(task, now).flatMap(([from, to, kind]): [number, number][] => (kind === "work" ? [[from, to]] : [])),
    ),
  );
const COUNTED = ["", "하나가", "둘이", "셋이", "넷이", "다섯이", "여섯이", "일곱이", "여덟이", "아홉이", "열이"];
/** The page's title says how the day stands. */
function dayTitle(day: Day, tasks: DayTaskView[], questions: number, now: number) {
  const today = day.date === day.today;
  const working = new Set(
    tasks.filter((task) => task.state === "working").map((task) => task.terminalId),
  ).size;
  if (questions) return `내 답을 기다리는 질문이 ${questions}개 있습니다`;
  if (today && working) return `지금 AI ${COUNTED[working] || `${working}개가`} 일하고 있습니다`;
  if (!tasks.length) return today ? "아직 시킨 일이 없습니다" : "기록된 일이 없습니다";
  return `${today ? "오늘" : "이날"} AI가 ${dayLength(worked(tasks, now)) || "잠깐"} 일했습니다`;
}
function dayFacts(day: Day, tasks: DayTaskView[], questions: number) {
  const results = tasks.filter((task) => task.result).length,
    files = new Set(tasks.flatMap((task) => task.files.map((file) => `${task.hostId}\n${task.cwd}\n${file}`))).size;
  const said = [
    ...(tasks.length ? [`시킨 일 ${tasks.length}개`] : []),
    ...(results ? [`나온 결과 ${results}개`] : []),
    ...(files ? [`바뀐 파일 ${files}개`] : []),
  ].join(", ");
  return [
    ...(said ? [`${said}.`] : []),
    ...(day.date === day.today && !questions ? ["지금 답할 것은 없습니다."] : []),
  ].join(" ");
}

const marks: Record<DayState, typeof Check> = {
  working: Sailboat,
  waiting: CircleHelp,
  done: CircleCheck,
  partial: Contrast,
  failed: CircleX,
  stopped: CircleStop,
  ended: Anchor,
};
/** How a piece of work stands: a sign and a word, never a colour alone. */
export function StateMark({ state, label = dayStateLabel[state] }: { state: DayState; label?: string }) {
  const Icon = marks[state];
  return (
    <span className={`day-state ${state}`}>
      <Icon size={17} aria-hidden="true" /> {label}
    </span>
  );
}

const checkMark = (ok?: boolean) =>
  ok === undefined ? (
    <HelpCircle size={14} aria-label="통과했는지 알 수 없음" />
  ) : ok ? (
    <Check size={14} className="ok" aria-label="통과" />
  ) : (
    <X size={14} className="bad" aria-label="실패" />
  );
function Task({
  task,
  now,
  open,
}: {
  task: DayTaskView;
  now: number;
  open(terminalId: string): void;
}) {
  const last = task.spans.length - 1;
  const spans = spansOf(task, now);
  const waited = daySpent(spans, "wait");
  const { result } = task;
  return (
    <details className="day-task">
      <summary>
        <StateMark state={task.state} />
        <div>
          {result ? (
            <>
              <h3>{result.title}</h3>
              <p>{result.text}</p>
              {result.number && <NumberFigure number={result.number} />}
            </>
          ) : (
            <h3 className={task.ask ? "said" : "unknown"}>
              {task.ask || "무엇을 시켰는지 기록되지 않음"}
            </h3>
          )}
        </div>
        <time>{dayLength(daySpent(spans))}</time>
        <ChevronDown size={18} className="day-fold" aria-hidden="true" />
      </summary>
      <div className="day-more">
        <dl>
          {task.ask && (
            <>
              <dt>{task.auto ? "시작한 알림" : "시킨 말"}</dt>
              <dd>
                {task.ask}
                {task.more.map((said, index) => (
                  <span key={index}>{said}</span>
                ))}
              </dd>
            </>
          )}
          <dt>한 AI</dt>
          <dd>{[agents[task.provider], task.tab, task.host].filter(Boolean).join(", ")}</dd>
          <dt>시각</dt>
          <dd>
            {clock(spans[0][0])}~{task.open ? "지금" : clock(spans[last][1])}
            {waited >= MINUTE && `, 그중 ${dayLength(waited)}은 답을 기다림`}
          </dd>
          <dt>검사</dt>
          <dd>
            {task.checks.length
              ? task.checks.map((check) => (
                  <span key={check.text}>
                    {checkMark(check.ok)} {check.text}
                  </span>
                ))
              : "기록 없음"}
          </dd>
          <dt>바뀐 파일</dt>
          <dd>
            {task.files.length ? task.files.map((file) => <span key={file}>{file}</span>) : "기록 없음"}
            {!!task.moreFiles && <span>그 밖에 {task.moreFiles}개</span>}
          </dd>
          {result?.number && (
            <>
              <dt>근거 파일</dt>
              <dd>{result.number.evidence}</dd>
            </>
          )}
        </dl>
        {task.live ? (
          <button onClick={() => open(task.terminalId)}>
            이 대화 열기 <ArrowUpRight size={14} />
          </button>
        ) : (
          <small>이 대화의 터미널은 닫혔습니다.</small>
        )}
      </div>
    </details>
  );
}

/** The page of the day, the same on the PC and the phone. */
export function DayPage({
  day,
  error,
  now,
  onDate,
  answer,
  open,
  tools,
}: {
  day?: Day;
  error: string;
  now: number;
  onDate(date: string): void;
  /** Without it, questions are answered in their terminal. */
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
  /** Buttons in the sky. */
  tools?: ReactNode;
}) {
  const [only, setOnly] = useState("");
  const groups = useMemo(() => {
    const found = new Map<string, DayTaskView[]>();
    for (const task of day?.tasks || [])
      found.set(task.group, [...(found.get(task.group) || []), task]);
    const latest = (tasks: DayTaskView[]) =>
      Math.max(...tasks.map((task) => (task.open ? Infinity : task.spans.at(-1)![1])));
    return [...found].sort(([, a], [, b]) => {
      const x = latest(a),
        y = latest(b);
      return x === y ? 0 : y > x ? 1 : -1;
    });
  }, [day]);
  if (!day)
    return (
      <div className="day-page">
        <p className="day-empty" role={error ? "alert" : "status"}>
          {error || "불러오는 중입니다."}
        </p>
      </div>
    );
  const today = day.date === day.today;
  const names = groups.map(([name]) => name);
  const chosen = names.includes(only) ? only : "";
  const shown = groups.filter(([name]) => !chosen || name === chosen);
  const tasks = shown.flatMap(([, list]) => list).sort((a, b) => a.spans[0][0] - b.spans[0][0]);
  const older = day.days.find((date) => date < day.date);
  const newer =
    [...day.days].reverse().find((date) => date > day.date) || (today ? "" : day.today);
  const questions = day.questions.filter((q) => !chosen || q.group === chosen);
  const fleet = dayFleet(tasks, now);
  return (
    <div className="day-page">
      <Harbor
        sky={[184, 196]}
        scene={{
          ...dayScale(day, tasks, now),
          seed: day.date,
          ...(today ? { now } : {}),
          lanes: fleet.map(({ lane }) => lane),
          ...(fleet.length > 5 ? { row: 34 } : {}),
        }}
        lane={(n) =>
          fleet[n]?.task.live
            ? { label: `${fleet[n].lane.name} 대화 열기`, act: () => open(fleet[n].task.terminalId) }
            : undefined
        }
      >
        <div className="scene-top">
          <div className="scene-dates">
            <button aria-label="앞선 날" disabled={!older} onClick={() => older && onDate(older)}>
              <ChevronLeft size={18} />
            </button>
            <span>{dayDateLabel(day.date, day.today)}</span>
            <button
              aria-label="다음 날"
              disabled={today}
              onClick={() => onDate(newer === day.today ? "" : newer)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          {tools && <div className="scene-tools">{tools}</div>}
        </div>
        <h1>{dayTitle(day, tasks, today ? questions.length : 0, now)}</h1>
        <p>{dayFacts(day, tasks, questions.length)}</p>
      </Harbor>
      {error && (
        <p className="day-notice" role="alert">
          최신 내용을 불러오지 못했습니다. {error}
        </p>
      )}
      {today && !!questions.length && (
        <section className="day-ask" aria-label="내가 답해야 하는 것">
          <ul>
            {questions.map((question) => (
              <Question key={question.id} question={question} answer={answer} open={open} />
            ))}
          </ul>
        </section>
      )}
      <div className="day-body">
        {names.length > 1 && (
          <div className="day-filter" role="group" aria-label="프로젝트 고르기">
            {["", ...names].map((name) => (
              <button key={name} aria-pressed={name === chosen} onClick={() => setOnly(name)}>
                {name || "전체"}
              </button>
            ))}
          </div>
        )}
        {shown.map(([name, list]) => {
          const newest = [...list].sort(
            (a, b) => Number(b.open) - Number(a.open) || b.spans[0][0] - a.spans[0][0],
          );
          const talks = newest.filter((task) => task.talk);
          const files = new Set(list.flatMap((task) => task.files)).size;
          return (
            <section className="day-project" key={name} aria-label={name}>
              <header>
                <h2>{name}</h2>
                <p>
                  {dayLength(worked(list, now)) || "잠깐"} 일함
                  {!!files && `, 바뀐 파일 ${files}개`}
                </p>
              </header>
              <div>
                {newest
                  .filter((task) => !task.talk)
                  .map((task) => (
                    <Task key={task.id} task={task} now={now} open={open} />
                  ))}
                {!!talks.length && (
                  <details className="day-talks">
                    <summary>
                      짧은 대화 {talks.length}개
                      <ChevronDown size={16} className="day-fold" aria-hidden="true" />
                    </summary>
                    {talks.map((task) => (
                      <Task key={task.id} task={task} now={now} open={open} />
                    ))}
                  </details>
                )}
              </div>
            </section>
          );
        })}
        {!tasks.length && (
          <p className="day-empty">
            {today
              ? "터미널에서 AI에게 일을 시키면 배 한 척이 나타나고, 한 일이 여기에 쌓입니다."
              : "이날은 AI가 일한 기록이 없습니다."}
          </p>
        )}
        {today && tasks.some((task) => !task.projectId && !task.result && !task.talk) && (
          <p className="day-hint">
            무엇이 나왔는지 한 줄로 보려면 PC의 터미널 위쪽 "어느 프로젝트?"에서 프로젝트를 고르세요.
          </p>
        )}
      </div>
    </div>
  );
}

/** The days to choose from, beside the page on the PC. */
export function DaySidebar({
  day,
  onDate,
}: {
  day?: Day;
  onDate(date: string): void;
}) {
  const pick = useCallback((date: string) => () => onDate(date), [onDate]);
  const dates = day
    ? [...new Set([day.today, day.date, ...day.days])].sort().reverse()
    : [];
  return (
    <div className="day-sidebar">
      <div className="harbor-side-label">
        <span>날짜</span>
      </div>
      <ul>
        {dates.map((date) => (
          <li key={date}>
            <button
              className={date === day!.date ? "active" : ""}
              aria-current={date === day!.date || undefined}
              onClick={pick(date === day!.today ? "" : date)}
            >
              {dayDateLabel(date, day!.today)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
