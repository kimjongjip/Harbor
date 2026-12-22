import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  X,
} from "lucide-react";
import {
  dayNumberLabel,
  daySpent,
  dayStateLabel,
  type DayQuestion,
  type DaySpan,
  type DayTaskView,
  type DayView as Day,
} from "../shared/day";
import type { HarborAnswer } from "../shared/requests";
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

/** Whole hours around what happened, and marks that never crowd. */
function dayScale(day: Day, tasks: DayTaskView[], now: number) {
  const today = day.date === day.today;
  const starts = tasks.map((task) => task.spans[0][0]);
  const ends = tasks.map((task) => task.spans.at(-1)![1]);
  const start = Math.min(...starts),
    end = today ? now : Math.max(...ends);
  const hour = (at: number, up: boolean) => {
    const d = new Date(at);
    d.setMinutes(up && (d.getMinutes() || d.getSeconds()) ? 60 : 0, 0, 0);
    return d.getTime();
  };
  const from = Math.max(day.from, hour(start, false)),
    to = Math.min(day.to, Math.max(hour(end, true), from + HOUR));
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 7) || 6;
  const marks: number[] = [];
  for (let at = from; at < to; at += step * HOUR) marks.push(at);
  if (marks.length > 1 && to - marks.at(-1)! < 0.6 * step * HOUR) marks.pop();
  marks.push(to);
  const place = (at: number) =>
    (100 * (Math.min(to, Math.max(from, at)) - from)) / (to - from);
  return { marks, place };
}
function Timeline({ day, tasks, now }: { day: Day; tasks: DayTaskView[]; now: number }) {
  const rows = useMemo(() => {
    const found = new Map<string, { key: string; task: DayTaskView; spans: [DaySpan, boolean][] }>();
    for (const task of tasks) {
      const key = `${task.terminalId || task.id}\n${task.provider}`;
      const row = found.get(key) || { key, task, spans: [] };
      row.task = task;
      row.spans.push(
        ...task.spans.map((span, index): [DaySpan, boolean] => [
          span,
          task.open && index === task.spans.length - 1,
        ]),
      );
      found.set(key, row);
    }
    return [...found.values()];
  }, [tasks]);
  const { marks, place } = dayScale(day, tasks, now);
  return (
    <div className="day-timeline">
      {rows.map(({ key, task, spans }) => (
        <div className="day-row" key={key}>
          <span>
            <b title={task.tab}>{task.tab || agents[task.provider]}</b>
            <small>{agents[task.provider]}</small>
          </span>
          <div
            className="day-track"
            role="img"
            aria-label={spans
              .map(([[from, to, kind]]) => `${clock(from)}~${clock(to)} ${kind === "wait" ? "답 기다림" : "일함"}`)
              .join(", ")}
          >
            {spans.map(([[from, to, kind], going], index) => {
              const end = going ? Math.max(to, now) : to;
              return (
                <i
                  key={index}
                  className={kind === "wait" ? "wait" : going ? "now" : ""}
                  title={`${clock(from)}~${going ? "지금" : clock(end)} ${kind === "wait" ? "답 기다림" : "일함"}`}
                  style={{
                    left: `${place(from)}%`,
                    width: `max(3px, ${place(end) - place(from)}%)`,
                  }}
                />
              );
            })}
          </div>
        </div>
      ))}
      <div className="day-hours" aria-hidden="true">
        {marks.map((at) => (
          <span key={at} style={{ left: `${place(at)}%` }}>
            {at === day.to ? "24" : new Date(at).getHours()}시
          </span>
        ))}
      </div>
      <div className="day-key">
        <span>
          <i /> 일함
        </span>
        <span>
          <i className="now" /> 지금 일하는 중
        </span>
        <span>
          <i className="wait" /> 내 답을 기다림
        </span>
      </div>
    </div>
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
  const spans = task.spans.map(([from, to, kind], index): DaySpan => [
    from,
    task.open && index === last ? Math.max(to, now) : to,
    kind,
  ]);
  const waited = daySpent(spans, "wait");
  const { result } = task;
  const title = result?.title || task.ask;
  return (
    <details className="day-task">
      <summary>
        <span className={`day-state ${task.state}`}>{dayStateLabel[task.state]}</span>
        <b className={title ? "" : "unknown"}>{title || "무엇을 시켰는지 기록되지 않음"}</b>
        <time>{dayLength(daySpent(spans))}</time>
        {result && (
          <p>
            {result.text}
            {result.number && (
              <span className={result.number.missing ? "day-number missing" : "day-number"}>
                {result.number.name} <b>{dayNumberLabel(result.number)}</b>
                {result.number.missing && " (근거 파일 없음)"}
              </span>
            )}
          </p>
        )}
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
              <dt>숫자의 근거</dt>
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
}: {
  day?: Day;
  error: string;
  now: number;
  onDate(date: string): void;
  /** Without it, questions are answered in their terminal. */
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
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
  return (
    <div className="day-page">
      <header>
        <div>
          <h1>{today ? "오늘 한 일" : "한 일"}</h1>
          <div className="day-dates">
            <button aria-label="앞선 날" disabled={!older} onClick={() => older && onDate(older)}>
              <ChevronLeft size={16} />
            </button>
            <span>{dayDateLabel(day.date, day.today)}</span>
            <button
              aria-label="다음 날"
              disabled={today}
              onClick={() => onDate(newer === day.today ? "" : newer)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        {names.length > 1 && (
          <div className="day-filter" role="group" aria-label="프로젝트 고르기">
            {["", ...names].map((name) => (
              <button key={name} aria-pressed={name === chosen} onClick={() => setOnly(name)}>
                {name || "전체"}
              </button>
            ))}
          </div>
        )}
      </header>
      {error && (
        <p className="day-empty" role="alert">
          최신 내용을 불러오지 못했습니다. {error}
        </p>
      )}
      {today && (
        <section className={questions.length ? "day-ask" : "day-ask none"} aria-label="내가 답해야 하는 것">
          <h2>
            내가 답해야 하는 것{!!questions.length && ` ${questions.length}개`}
          </h2>
          {questions.length ? (
            <ul>
              {questions.map((question) => (
                <Question key={question.id} question={question} answer={answer} open={open} />
              ))}
            </ul>
          ) : (
            <p>없습니다. 새 질문이 오면 여기에 나옵니다.</p>
          )}
        </section>
      )}
      {tasks.length ? (
        <>
          <section aria-label="누가 언제 일했나">
            <h2>누가 언제 일했나</h2>
            <Timeline day={day} tasks={tasks} now={now} />
          </section>
          <section aria-label="작업">
            <h2>작업</h2>
            {today && tasks.some((task) => !task.projectId && !task.result && !task.talk) && (
              <small>
                결과 한 줄은 프로젝트를 고른 폴더에만 나옵니다. PC의 터미널 위쪽 "어느
                프로젝트?"에서 고릅니다.
              </small>
            )}
            {shown.map(([name, list]) => {
              const newest = [...list].sort(
                (a, b) => Number(b.open) - Number(a.open) || b.spans[0][0] - a.spans[0][0],
              );
              const talks = newest.filter((task) => task.talk);
              return (
                <div className="day-group" key={name}>
                  <h3>{name}</h3>
                  {newest
                    .filter((task) => !task.talk)
                    .map((task) => (
                      <Task key={task.id} task={task} now={now} open={open} />
                    ))}
                  {!!talks.length && (
                    <details className="day-talks">
                      <summary>짧은 대화 {talks.length}개</summary>
                      {talks.map((task) => (
                        <Task key={task.id} task={task} now={now} open={open} />
                      ))}
                    </details>
                  )}
                </div>
              );
            })}
          </section>
        </>
      ) : (
        <p className="day-empty">
          {today
            ? "아직 기록된 일이 없습니다. 터미널에서 AI에게 일을 시키면 여기에 나옵니다."
            : "이날은 기록된 일이 없습니다."}
        </p>
      )}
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
