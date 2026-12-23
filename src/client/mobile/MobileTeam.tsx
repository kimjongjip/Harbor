import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { ArrowUp, ChevronDown, Users } from "lucide-react";
import { spanLabel } from "../../shared/journal";
import {
  TEAM_TEXT_SIZE,
  teamMemberStateNames,
  teamPermissionAnswers,
  teamRoleNames,
  type Team,
  type TeamEvent,
  type TeamMember,
  type TeamQuestion,
} from "../../shared/team";
import { teamIsOver } from "../team-list";
import { memberStanding, nameOf, overLimit, peopleOf, readsNext, type People } from "../team-words";
import { Opinions, Result, Tasks } from "./MobileTeamSheets";
import { Talk } from "./MobileTeamTalk";
import { useTeamDraft, useTeamFeed, type TeamApi, type TeamFeed } from "./team-feed";
import { useDoing, type RenderText } from "./mobile-team-parts";
import "./mobile-team.css";

type Part = "result" | "talk" | "opinions" | "tasks";
/** Sends something the user decided and shows at once what came of it. */
type Act = (what: string, body: unknown) => Promise<void>;

/** One team on the phone: what it asks, who does what, and what is said. A
 * team is started and set up, and its code looked at, on the PC. */
export const MobileTeam = memo(function MobileTeam({
  id,
  note,
  api,
  renderText,
  onTyped,
  onBack,
}: {
  id: string;
  /** Where the work stands. */
  note?: string;
  api: TeamApi;
  renderText: RenderText;
  /** Whether something is typed that is not sent. */
  onTyped(typed: boolean): void;
  onBack(): void;
}) {
  /** Somebody who reads far above keeps what is there. */
  const away = useRef(false);
  const { feed, problem, loading, older, read } = useTeamFeed(
    id,
    api,
    useCallback(() => !away.current, []),
  );
  const act = useCallback<Act>(
    async (what, body) => {
      try {
        await api(`/teams/${encodeURIComponent(id)}/${what}`, body);
      } catch (error) {
        // Perhaps somebody was faster on the PC: show how it stands now.
        void read();
        throw error;
      }
      await read();
    },
    [id, api, read],
  );
  if (!feed || problem?.gone)
    return (
      <main className="page" aria-label="팀">
        <div className="empty-state" role="status">
          <Users size={28} />
          <p>{problem?.text || "팀을 불러오는 중…"}</p>
          {problem && <button onClick={onBack}>세션 목록</button>}
        </div>
      </main>
    );
  return (
    <OpenTeam
      id={id}
      feed={feed}
      trouble={problem?.text}
      loading={loading}
      older={older}
      away={away}
      note={note}
      act={act}
      onSeen={(seq) => api(`/teams/${encodeURIComponent(id)}/seen`, { seq })}
      renderText={renderText}
      onTyped={onTyped}
    />
  );
});

function OpenTeam({
  id,
  feed,
  trouble,
  loading,
  older,
  away,
  note,
  act,
  onSeen,
  renderText,
  onTyped,
}: {
  id: string;
  feed: TeamFeed;
  trouble?: string;
  loading: boolean;
  older(show: (event: TeamEvent) => boolean): Promise<void>;
  away: RefObject<boolean>;
  note?: string;
  act: Act;
  onSeen(seq: number): Promise<unknown>;
  renderText: RenderText;
  onTyped(typed: boolean): void;
}) {
  const { team, log, more, live, seq } = feed;
  const over = teamIsOver(team);
  const people = useMemo(() => peopleOf(team), [team.members]);
  const [part, setPart] = useState<Part>(over ? "result" : "talk");
  const [latest, setLatest] = useState(0);
  const [atNewest, setAtNewest] = useState(true);
  const place = useCallback((newest: boolean) => {
    away.current = !newest;
    setAtNewest(newest);
  }, []);
  useEffect(() => {
    if (part !== "talk") place(true);
  }, [part]);

  // What was new when the page was opened stays marked until it is left.
  const [mark] = useState(team.seen < seq ? team.seen : 0);
  const seen = useRef(team.seen);
  const looking = part === "result" || (part === "talk" && atNewest);
  useEffect(() => {
    if (!looking || seq <= seen.current || document.visibilityState !== "visible") return;
    seen.current = seq;
    onSeen(seq).catch(() => (seen.current = 0));
  }, [looking, feed]);

  const [draft, setDraft] = useTeamDraft(id);
  const questions = team.questions.filter((question) => question.state === "open");
  const typed =
    !!draft.text.trim() || questions.some((question) => !!draft.answers[question.id]?.trim());
  useEffect(() => onTyped(typed), [typed]);
  useEffect(() => () => onTyped(false), []);

  const parts: [id: Part, name: string, count?: number][] = [
    ...(over || team.result ? [["result", "결과"] as [Part, string]] : []),
    ["talk", "말"],
    ["opinions", "의견", team.opinions.length],
    ["tasks", "할 일", team.tasks.length],
  ];
  return (
    <main className="team-page" aria-label={team.title}>
      {trouble && (
        <p className="team-trouble" role="status">
          {trouble}
        </p>
      )}
      {!!questions.length && (
        <section className="team-questions" aria-label="답할 것">
          {questions.map((question) => (
            <Question
              key={question.id}
              question={question}
              who={nameOf(people, question.member)}
              answer={draft.answers[question.id] || ""}
              onWrite={(text) =>
                setDraft((old) => ({ ...old, answers: { ...old.answers, [question.id]: text } }))
              }
              act={act}
            />
          ))}
        </section>
      )}
      {!over && !questions.length && (
        <Crew members={team.members} live={live} people={people} note={note} />
      )}
      <Bar team={team} over={over} parts={parts} part={part} onPart={setPart} act={act} />
      <div className="team-stage">
        {part === "talk" ? (
          <Talk
            team={team}
            people={people}
            log={log}
            more={more}
            loading={loading}
            older={older}
            mark={mark}
            latest={latest}
            onPlace={place}
            renderText={renderText}
          />
        ) : part === "opinions" ? (
          <Opinions
            opinions={team.opinions}
            gatherings={team.gatherings}
            people={people}
            renderText={renderText}
          />
        ) : part === "tasks" ? (
          <Tasks tasks={team.tasks} plan={team.plan} people={people} renderText={renderText} />
        ) : (
          <Result team={team} renderText={renderText} />
        )}
      </div>
      <Composer
        feed={feed}
        people={people}
        over={over}
        to={draft.to}
        text={draft.text}
        onWrite={(change) => setDraft((old) => ({ ...old, ...change }))}
        act={act}
        onSent={() => {
          setPart("talk");
          setLatest((n) => n + 1);
        }}
      />
    </main>
  );
}

/* ---- what the team waits for ------------------------------------------------ */

/** A tap on it leaves the keyboard open. */
const keepKeyboard = (event: PointerEvent) => event.preventDefault();
/** A field that grows with its text. */
function Field({
  label,
  hint,
  value,
  busy,
  onChange,
}: {
  label: string;
  hint: string;
  value: string;
  busy: boolean;
  onChange(text: string): void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = box.current!;
    field.style.height = "0px";
    field.style.height = `${Math.max(44, Math.min(132, field.scrollHeight + 4))}px`;
  }, [value]);
  return (
    <textarea
      ref={box}
      rows={1}
      aria-label={label}
      placeholder={hint}
      value={value}
      readOnly={busy}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
const Send = ({ label, disabled }: { label: string; disabled: boolean }) => (
  <button
    className="primary send-button"
    aria-label={label}
    disabled={disabled}
    onPointerDown={keepKeyboard}
  >
    <ArrowUp size={22} />
  </button>
);

function Question({
  question: { id, kind, text, detail, part, options },
  who,
  answer,
  onWrite,
  act,
}: {
  question: TeamQuestion;
  who: string;
  answer: string;
  onWrite(text: string): void;
  act: Act;
}) {
  const { busy, failure, run } = useDoing();
  const permission = kind === "permission";
  const choices = options?.length ? options : permission ? teamPermissionAnswers : [];
  const send = (words: string) =>
    void run(async () => {
      await act(`questions/${id}`, { answer: words });
      onWrite("");
    });
  return (
    <article className="team-question">
      <small>{permission ? `${who} · 허락이 필요한 명령` : `${who}의 질문`}</small>
      <p>{text}</p>
      <div>
        {part && <small>멈춘 부분</small>}
        {(part || detail) && <pre>{part || detail}</pre>}
        {part && detail && (
          <details>
            <summary>명령 전체 보기 · {detail.length.toLocaleString()}자</summary>
            <pre>{detail}</pre>
          </details>
        )}
        {!!choices.length && (
          <div className="actions">
            {choices.map((choice) => (
              <button
                key={choice}
                disabled={busy}
                onPointerDown={keepKeyboard}
                onClick={() => send(choice)}
              >
                {choice}
              </button>
            ))}
          </div>
        )}
      </div>
      {!permission && (
        <form
          className="compose-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim()) send(answer.trim());
          }}
        >
          <Field
            label={`${who}에게 직접 답하기`}
            hint="직접 답하기"
            value={answer}
            busy={busy}
            onChange={onWrite}
          />
          <Send label="답 보내기" disabled={busy || !answer.trim()} />
        </form>
      )}
      {failure && <p role="alert">{failure}</p>}
    </article>
  );
}

/* ---- who does what ----------------------------------------------------------- */

type Live = TeamFeed["live"];
const stateOf = (member: TeamMember, live: Live) => live[member.id]?.state ?? member.state;
function doingOf(member: TeamMember, live: Live, people: People) {
  const state = stateOf(member, live);
  if (state === "working")
    return live[member.id]?.warning || live[member.id]?.doing || "생각하는 중";
  if (state === "failed" && member.error) return `${teamMemberStateNames.failed}: ${member.error}`;
  return memberStanding({ ...member, state }, people);
}

/** Those at work in a line each. A tap shows everybody. */
function Crew({
  members,
  live,
  people,
  note,
}: {
  members: TeamMember[];
  live: Live;
  people: People;
  note?: string;
}) {
  const here = members.filter((member) => member.state !== "left");
  const busy = here.filter((member) => /^(working|failed)$/.test(stateOf(member, live)));
  const now = Date.now();
  const since = (member: TeamMember) =>
    member.turnStartedAt && stateOf(member, live) === "working"
      ? spanLabel(Math.max(1, now - member.turnStartedAt))
      : "";
  return (
    <details className="team-crew">
      <summary>
        {note && <p>{note}</p>}
        {busy.slice(0, 4).map((member) => (
          <span key={member.id} data-state={stateOf(member, live)}>
            <b>{member.name}</b>
            <i>{doingOf(member, live, people)}</i>
            <small>{since(member)}</small>
          </span>
        ))}
        <em>
          {busy.length > 4 ? `${busy.length}명 일하는 중 · ` : ""}팀원 {here.length}명
          <ChevronDown size={14} aria-hidden="true" />
        </em>
      </summary>
      <ul>
        {here.map((member) => (
          <li key={member.id} data-state={stateOf(member, live)}>
            <b>{member.name}</b>
            <small>
              {teamRoleNames[member.role]}
              {member.job && ` · ${member.job}`}
            </small>
            <p>
              {doingOf(member, live, people)}
              {since(member) && ` · ${since(member)}`}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

/* ---- what to look at, and how it goes on --------------------------------------- */

function Bar({
  team,
  over,
  parts,
  part,
  onPart,
  act,
}: {
  team: Team;
  over: boolean;
  parts: [id: Part, name: string, count?: number][];
  part: Part;
  onPart(part: Part): void;
  act: Act;
}) {
  const [ending, setEnding] = useState(false);
  const { busy, failure, run } = useDoing();
  const control = (action: "pause" | "resume" | "finish") =>
    void run(async () => {
      await act("control", { action });
      setEnding(false);
    });
  const paused = team.status === "paused";
  return (
    <>
      <div className="team-bar">
        <div className="view-switch" role="group" aria-label="보기">
          {parts.map(([id, name, count]) => (
            <button key={id} aria-pressed={part === id} onClick={() => onPart(id)}>
              {name}
              {!!count && <small>{count}</small>}
            </button>
          ))}
        </div>
        {!over && (
          <>
            <button disabled={busy} onClick={() => control(paused ? "resume" : "pause")}>
              {paused ? "이어서" : "멈춤"}
            </button>
            {team.phase !== "wrap" && (
              <button aria-expanded={ending} onClick={() => setEnding(!ending)}>
                끝내기
              </button>
            )}
          </>
        )}
      </div>
      {ending && !over && (
        <div className="team-ending" role="group" aria-label="끝내기">
          <p>리더가 지금 있는 것으로 결과를 정리하고 끝냅니다.</p>
          <button className="primary" disabled={busy} onClick={() => control("finish")}>
            끝내기
          </button>
          <button disabled={busy} onClick={() => setEnding(false)}>
            취소
          </button>
        </div>
      )}
      {failure && (
        <p className="team-trouble" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

/** Speaks to everybody or to one member. */
function Composer({
  feed,
  people,
  over,
  to: chosen,
  text,
  onWrite,
  act,
  onSent,
}: {
  feed: TeamFeed;
  people: People;
  over: boolean;
  to: string;
  text: string;
  onWrite(change: { to?: string; text?: string }): void;
  act: Act;
  onSent(): void;
}) {
  const { busy, failure, run } = useDoing();
  const here = Object.values(people).filter((person) => !person.left);
  const to = here.some((person) => person.id === chosen) ? chosen : "all";
  /** The same words sent again after a failure are the same message. */
  const sent = useRef({ to: "", text: "", key: "" });
  const name = nameOf(people, to);
  return (
    <form
      className="composer team-composer"
      data-activity=""
      onSubmit={(event) => {
        event.preventDefault();
        const words = text.trim();
        if (!words) return;
        void run(async () => {
          const long = overLimit(words, TEAM_TEXT_SIZE);
          if (long) throw Object.assign(new Error(long), { status: 400 });
          if (sent.current.to !== to || sent.current.text !== words)
            sent.current = { to, text: words, key: crypto.randomUUID() };
          await act("say", sent.current);
          sent.current = { to: "", text: "", key: "" };
          onWrite({ text: "" });
          onSent();
        });
      }}
    >
      {failure && <p role="alert">{failure}</p>}
      <div className="compose-row">
        <label className="team-to">
          <span aria-hidden="true">
            <b>{name}</b>
            <ChevronDown size={14} />
          </span>
          <select
            aria-label="받는 사람"
            value={to}
            disabled={busy}
            onChange={(event) => onWrite({ to: event.target.value })}
          >
            <option value="all">모두</option>
            {here.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.job && ` · ${person.job}`}
              </option>
            ))}
          </select>
        </label>
        <Field
          label={`${name}에게 말하기`}
          hint={over ? "물어보거나 더 시키기" : readsNext(feed, to) || `${name}에게 말하기`}
          value={text}
          busy={busy}
          onChange={(words) => onWrite({ text: words })}
        />
        <Send label="보내기" disabled={busy || !text.trim()} />
      </div>
    </form>
  );
}
