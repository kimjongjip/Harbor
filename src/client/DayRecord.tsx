import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronRight, HelpCircle, X } from "lucide-react";
import {
  dayAmount,
  dayBounds,
  daySpent,
  dayStateLabel,
  type DayNumber,
  type DayQuestion,
  type DaySpan,
  type DayState,
  type DayTaskView,
} from "../shared/day";
import { placeKey, spanLabel, spanTime } from "../shared/journal";
import type { HarborAnswer } from "../shared/requests";

const MINUTE = 60_000,
  HOUR = 60 * MINUTE;
const agents = { claude: "Claude Code", codex: "Codex", antigravity: "agy" };
export const clock = (at: number) => {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** One line of the page: how it stands, its name, the text, and what is at its
 * end. Without a name the text takes both places. */
export const Row = ({
  side,
  name,
  end,
  className = "",
  children,
}: {
  side?: ReactNode;
  name?: ReactNode;
  end?: ReactNode;
  className?: string;
  children?: ReactNode;
}) => (
  <div className={`journal-row ${name === undefined ? "whole" : ""} ${className}`}>
    <div className="journal-side">{side}</div>
    {name !== undefined && <div className="journal-label">{name}</div>}
    <div className="journal-main">{children}</div>
    <div className="journal-end">{end}</div>
  </div>
);
/** How a piece of work stands: always a word, never a colour alone. */
export const State = ({ state, label = dayStateLabel[state] }: { state: DayState; label?: string }) => (
  <b className={`journal-state ${state}`}>{label}</b>
);
/** A number that came out, with what it was before. */
export const Change = ({ number: { from, value, unit } }: { number: DayNumber }) => (
  <span className="journal-change">
    {from !== undefined && `${dayAmount(from)} → `}
    <b>{dayAmount(value, unit)}</b>
  </span>
);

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
    <Row
      className="journal-question"
      side={<b className="journal-state waiting">내가 답할 것</b>}
      end={`${clock(question.since)}부터`}
    >
      <h2>{question.title}</h2>
      {question.detail && <pre>{question.detail}</pre>}
      <small>
        {[question.group, question.tab, question.provider && agents[question.provider]]
          .filter(Boolean)
          .join(", ")}
      </small>
      {state === "sent" ? (
        <p role="status">답을 보냈습니다.</p>
      ) : here ? (
        <form onSubmit={submit}>
          {question.options.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={question.multi ? picked.includes(option.label) : undefined}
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
          {(question.free || question.multi) && (
            <div>
              {question.free && (
                <input
                  value={text}
                  maxLength={4000}
                  aria-label="직접 답하기"
                  placeholder={question.multi ? "더 적을 말" : "직접 답하기"}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
              <button
                className="journal-send"
                disabled={state === "busy" || (!text.trim() && !picked.length)}
              >
                보내기
              </button>
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      ) : (
        <form>
          <button type="button" onClick={() => open(question.terminalId)}>
            터미널에서 답하기
          </button>
        </form>
      )}
    </Row>
  );
}
export const Questions = ({
  questions,
  ...rest
}: {
  questions: DayQuestion[];
  answer?(question: DayQuestion, answer: HarborAnswer): Promise<unknown>;
  open(terminalId: string): void;
}) =>
  questions.length ? (
    <section className="journal-part" aria-label="내가 답할 것">
      {questions.map((question) => (
        <Question key={question.id} question={question} {...rest} />
      ))}
    </section>
  ) : null;

/** A task's spans, the last one up to now while it goes on. */
const spansOf = (task: DayTaskView, now: number) =>
  task.spans.map(([from, to, kind], index): DaySpan => [
    from,
    task.open && index === task.spans.length - 1 ? Math.max(to, now) : to,
    kind,
  ]);
/** The time in which at least one of them was at work. */
export const worked = (tasks: DayTaskView[], now: number) =>
  spanTime(
    tasks.flatMap((task) =>
      spansOf(task, now).flatMap(([from, to, kind]): [number, number][] =>
        kind === "work" ? [[from, to]] : [],
      ),
    ),
  );

export interface Lane {
  key: string;
  name: string;
  /** Which AI. */
  note?: string;
  spans: DaySpan[];
  /** How it stands now; its last span goes on. */
  state?: DayState;
  end: ReactNode;
  open?(): void;
}
/** One line for each conversation, in the order they began. */
export function conversationLanes(
  tasks: DayTaskView[],
  now: number,
  open: (terminalId: string) => void,
): Lane[] {
  const found = new Map<string, DayTaskView[]>();
  for (const task of [...tasks].sort((a, b) => a.spans[0][0] - b.spans[0][0])) {
    const key = `${task.terminalId || task.id}\n${task.provider}`;
    found.set(key, [...(found.get(key) || []), task]);
  }
  return [...found].map(([key, list]): Lane => {
    const task = list.at(-1)!;
    const spans = list.flatMap((one) => spansOf(one, now)).sort((a, b) => a[0] - b[0]);
    const state = (["waiting", "working"] as const).find((state) =>
      list.some((one) => one.state === state),
    );
    return {
      key,
      name: task.tab || agents[task.provider],
      note: agents[task.provider],
      spans,
      ...(state ? { state } : {}),
      end: spanLabel(daySpent(spans)),
      ...(task.live ? { open: () => open(task.terminalId) } : {}),
    };
  });
}

/** More lines than this would push the work itself off the screen. */
const LANES = 6;
/** When each of them worked, over the hours in which something happened. */
export function Timetable({ date, lanes, now }: { date: string; lanes: Lane[]; now?: number }) {
  const [every, setEvery] = useState(false);
  const all = lanes.flatMap((lane) => lane.spans);
  if (!all.length) return null;
  const [, dayTo] = dayBounds(date);
  const hour = (at: number, up: boolean) => {
    const d = new Date(at);
    d.setMinutes(up && (d.getMinutes() || d.getSeconds()) ? 60 : 0, 0, 0);
    return d.getTime();
  };
  // A page can begin the evening before, where the last one ended.
  let from = hour(Math.min(...all.map(([at]) => at)), false);
  const end = Math.min(dayTo + 12 * HOUR, hour(now ?? Math.max(...all.map(([, at]) => at)), true));
  // A short time gets some room around it, but none after midnight.
  const to = Math.max(end, Math.min(from + 3 * HOUR, dayTo));
  from = Math.min(from, to - (now ? 4 : 3) * HOUR);
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 7) || 8;
  const marks: number[] = [];
  for (let at = from; at <= to; at += step * HOUR) marks.push(at);
  const part = (at: number) => (100 * (at - from)) / (to - from);
  const left = (at: number) => `${part(at).toFixed(2)}%`;
  const waits = all.some(([, , kind]) => kind === "wait");
  // What goes on now and what took longest is seen first.
  const first = new Set(
    lanes.length > LANES + 1
      ? [...lanes]
          .sort(
            (a, b) =>
              Number(!!b.state) - Number(!!a.state) || daySpent(b.spans) - daySpent(a.spans),
          )
          .slice(0, LANES)
      : lanes,
  );
  const rest = lanes.length - first.size;
  const draw = (lane: Lane) => (
    <Row
      key={lane.key}
      className="journal-lane"
      side={lane.state && <State state={lane.state} />}
      name={
        <>
          {lane.open ? (
            <button type="button" title="이 대화 열기" onClick={lane.open}>
              {lane.name}
            </button>
          ) : (
            <span>{lane.name}</span>
          )}
          {lane.note && <small>{lane.note}</small>}
        </>
      }
      end={lane.end}
    >
      <div
        className="journal-track"
        role="img"
        aria-label={lane.spans
          .map(([a, b, kind]) => `${clock(a)}~${clock(b)} ${kind === "wait" ? "답을 기다림" : "일함"}`)
          .join(", ")}
      >
        {marks.map((at) => (
          <i key={at} className="mark" style={{ left: left(at) }} />
        ))}
        {lane.spans.map(([a, b, kind], n) => (
          <i
            key={n}
            className={`${kind}${lane.state && n === lane.spans.length - 1 ? " live" : ""}`}
            style={{
              left: left(a),
              width: `${Math.max(0, (100 * (Math.min(b, to) - a)) / (to - from))}%`,
            }}
            title={`${clock(a)}~${clock(b)}`}
          />
        ))}
        {now && <i className="now" style={{ left: left(now) }} />}
      </div>
    </Row>
  );
  return (
    <section className="journal-part journal-time" aria-label="일한 시간">
      <Row className="journal-hours" name="" end="일한 시간">
        {marks.map((at) => (
          <span key={at} className={at === to ? "last" : undefined} style={{ left: left(at) }}>
            {at === dayTo ? 24 : new Date(at).getHours()}시
          </span>
        ))}
      </Row>
      {lanes.filter((lane) => every || first.has(lane)).map(draw)}
      {(waits || now || !!rest) && (
        <Row
          className="journal-hours under"
          name={
            !!rest && (
              <button type="button" aria-expanded={every} onClick={() => setEvery(!every)}>
                {every ? "줄여 보기" : `그 밖의 ${rest}개 보기`}
              </button>
            )
          }
        >
          {/* It stays under its line, but inside the table. */}
          {now && (
            <b style={{ left: `clamp(2.5em, ${left(now)}, 100% - 2.5em)` }}>지금 {clock(now)}</b>
          )}
          {waits && (
            <span style={now && part(now) < 50 ? { right: 0 } : { left: 0 }}>
              가는 선은 내 답을 기다린 시간
            </span>
          )}
        </Row>
      )}
    </section>
  );
}

/** At the end of a line that opens. */
export const Opens = ({ children }: { children?: ReactNode }) => (
  <div className="journal-end">
    {children}
    <ChevronRight size={14} aria-hidden="true" />
  </div>
);
const checkMark = (ok?: boolean) =>
  ok === undefined ? (
    <HelpCircle size={13} aria-label="통과했는지 알 수 없음" />
  ) : ok ? (
    <Check size={13} aria-label="통과" />
  ) : (
    <X size={13} className="bad" aria-label="실패" />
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
  const spans = spansOf(task, now);
  const waited = daySpent(spans, "wait");
  const { result } = task;
  return (
    <details className="journal-item journal-task">
      <summary className={result ? "journal-row" : "journal-row whole"}>
        <div className="journal-side">
          <State state={task.state} />
        </div>
        {result && (
          <div className="journal-label">
            <h3>{result.title}</h3>
          </div>
        )}
        <div className="journal-main">
          {result ? (
            <p>
              {result.text}
              {result.number && (
                <>
                  {/* This space stays behind when the number goes to the next line. */}
                  {"\u2003"}
                  <small>
                    {result.number.name} <Change number={result.number} />
                  </small>
                </>
              )}
            </p>
          ) : task.ask ? (
            <p className="journal-said">“{task.ask}”</p>
          ) : (
            <p className="journal-none">무엇을 시켰는지 기록되지 않음</p>
          )}
        </div>
        <Opens>
          <time>{spanLabel(daySpent(spans))}</time>
        </Opens>
      </summary>
      <Row className="journal-facts">
        <dl>
          {task.ask && (
            <>
              <dt>{task.auto ? "시작한 알림" : "시킨 말"}</dt>
              <dd>
                {task.ask}
                {!task.auto && task.more.map((said, index) => <span key={index}>{said}</span>)}
              </dd>
            </>
          )}
          {task.auto && !!task.more.length && (
            <>
              <dt>시킨 말</dt>
              <dd>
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
            {clock(spans[0][0])}~{task.open ? "지금" : clock(spans.at(-1)![1])}
            {waited >= MINUTE && `, 그중 ${spanLabel(waited)}은 답을 기다림`}
          </dd>
          {!!task.checks.length && (
            <>
              <dt>검사</dt>
              <dd>
                {task.checks.map((check) => (
                  <span key={check.text}>
                    {checkMark(check.ok)} {check.text}
                  </span>
                ))}
              </dd>
            </>
          )}
          {!!task.files.length && (
            <>
              <dt>바뀐 파일</dt>
              <dd>
                {task.files.map((file) => (
                  <span key={file}>{file}</span>
                ))}
                {!!task.moreFiles && <span>그 밖에 {task.moreFiles}개</span>}
              </dd>
            </>
          )}
          {result?.number && (
            <>
              <dt>근거 파일</dt>
              <dd>
                {result.number.evidence}
                {result.number.missing && " (지금은 이 파일이 없음)"}
              </dd>
            </>
          )}
        </dl>
        {task.live && (
          <button type="button" className="journal-link" onClick={() => open(task.terminalId)}>
            이 대화 열기
          </button>
        )}
      </Row>
    </details>
  );
}

/** What was done, project by project: what goes on now and is newest first. */
export function Tasks({
  tasks,
  now,
  open,
}: {
  tasks: DayTaskView[];
  now: number;
  open(terminalId: string): void;
}) {
  const groups = useMemo(() => {
    const found = new Map<string, DayTaskView[]>();
    for (const task of tasks) {
      const key = placeKey({ name: task.group, ...(task.projectId ? { projectId: task.projectId } : {}) });
      found.set(key, [...(found.get(key) || []), task]);
    }
    const latest = (list: DayTaskView[]) =>
      Math.max(...list.map((task) => (task.open ? Infinity : task.spans.at(-1)![1])));
    return [...found]
      .sort(([, a], [, b]) => {
        const x = latest(a),
          y = latest(b);
        return x === y ? 0 : y > x ? 1 : -1;
      })
      .map(([key, list]) => ({
        key,
        list: list.sort((a, b) => Number(b.open) - Number(a.open) || b.spans[0][0] - a.spans[0][0]),
      }));
  }, [tasks]);
  return groups.map(({ key, list }) => {
    const talks = list.filter((task) => task.talk);
    const files = new Set(list.flatMap((task) => task.files)).size;
    return (
      <section className="journal-part" key={key} aria-label={list[0].group}>
        <Row
          className="journal-name"
          name={<h2>{list[0].group}</h2>}
          end={spanLabel(worked(list, now))}
        >
          {!!files && <small>바뀐 파일 {files}개</small>}
        </Row>
        {list
          .filter((task) => !task.talk)
          .map((task) => (
            <Task key={task.id} task={task} now={now} open={open} />
          ))}
        {!!talks.length && (
          <details className="journal-item journal-talks">
            <summary className="journal-row whole">
              <div className="journal-main">짧은 대화 {talks.length}개</div>
              <Opens />
            </summary>
            {talks.map((task) => (
              <Task key={task.id} task={task} now={now} open={open} />
            ))}
          </details>
        )}
      </section>
    );
  });
}

export const workingNow = (tasks: DayTaskView[]) =>
  new Set(tasks.filter((task) => task.state === "working").map((task) => task.terminalId)).size;
/** How today stands: first what waits for the user. */
export function standing(tasks: DayTaskView[], questions: number) {
  const working = workingNow(tasks);
  return (
    [
      ...(questions ? [`내가 답할 것 ${questions}개`] : []),
      ...(working ? [`일하는 중인 대화 ${working}개`] : []),
    ].join(", ") || (tasks.length ? "지금 일하는 AI는 없습니다." : "아직 시킨 일이 없습니다.")
  );
}
export function recordFacts(tasks: DayTaskView[], now: number) {
  const files = new Set(
    tasks.flatMap((task) => task.files.map((file) => `${task.hostId}\n${task.cwd}\n${file}`)),
  ).size;
  return [
    ...(tasks.length ? [`시킨 일 ${tasks.length}개`] : []),
    ...(files ? [`바뀐 파일 ${files}개`] : []),
    ...(tasks.length ? [`AI가 일한 시간 ${spanLabel(worked(tasks, now))}`] : []),
  ].join(", ");
}
