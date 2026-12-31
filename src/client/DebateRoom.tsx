import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import {
  FastForward,
  FilePenLine,
  FileText,
  Gavel,
  MessagesSquare,
  Pause,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings2,
  SkipForward,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { api } from "./api";
import { Markdown } from "./RichMarkdown";
import {
  CrewCharacter,
  crewCharacters,
  crewOf,
  type CrewCharacterKind,
} from "./CrewCharacter";
import { CrewMotion, useCrewMotion, useRestPose } from "./crew-motion";
import { statePose, workPose, type CrewPose } from "./crew-poses";
import { DebateTable } from "./DebateTable";
import { keepDebate } from "./debate-keep";
import { modelName } from "./team-words";
import { useCatalog } from "./AgentPicker";
import { when } from "./when";
import type { TerminalAgentState } from "../shared/terminal-agents";
import type { HostView } from "../shared/types";
import {
  DEBATE_BRIEF_ORIGINAL,
  DEBATE_MAX_PARTICIPANTS,
  DEBATE_MAX_ROUNDS,
  DEBATE_MODERATOR_NAME,
  DEBATE_SCRIBE_NAME,
  DEBATE_TEXT_LIMIT,
  debateAccesses,
  debateAccessLabel,
  debateEffortLabel,
  debateGoalLabel,
  debateGoals,
  debateEfforts,
  debateProviderName,
  debateProviders,
  debateProviderTool,
  debateRecordFile,
  debateStances,
  debateCriticStance,
  debateDivergentRounds,
  debateIdeaStage,
  debateIdeaStageLabel,
  debateOpeningSpeakers,
  debateStatusLabel,
  type Debate,
  type DebateGoal,
  type DebateGpu,
  type DebateMessage,
  type DebateModerator,
  type DebateParticipant,
  type DebateProvider,
  type DebateScribe,
  type DebateSettings,
  type DebateSummary,
} from "../shared/debate";
import "./terminal-crew.css";
import "./debate-room.css";

const changed = "harbor:debates-changed";
const COMPOSER_KEY = "harbor.debateComposerHeight";
const COMPOSER_DEFAULT = 76;
const COMPOSER_MIN = 48;
function savedComposerHeight() {
  try {
    const value = Number(localStorage.getItem(COMPOSER_KEY));
    return Number.isFinite(value) && value >= COMPOSER_MIN
      ? Math.round(value)
      : COMPOSER_DEFAULT;
  } catch {
    return COMPOSER_DEFAULT;
  }
}

/** The bar on top of the input: drag it up to write longer prompts. */
function ComposerGrip({
  height,
  onChange,
}: {
  height: number;
  onChange(height: number, done: boolean): void;
}) {
  const [dragging, setDragging] = useState(false);
  // The conversation keeps at least a third of the room.
  const limit = (element: Element) =>
    Math.max(
      COMPOSER_MIN + 40,
      Math.round(
        (element.closest(".debate-main")?.clientHeight || 600) * 0.66,
      ),
    );
  const clamp = (value: number, element: Element) =>
    Math.round(Math.min(limit(element), Math.max(COMPOSER_MIN, value)));
  return (
    <div
      className="debate-composer-grip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="입력칸 높이"
      aria-valuenow={height}
      aria-valuemin={COMPOSER_MIN}
      tabIndex={0}
      title="끌어서 입력칸 높이 조절 · 두 번 누르면 기본 크기"
      data-dragging={dragging || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const element = event.currentTarget;
        const startY = event.clientY,
          startHeight = height;
        element.setPointerCapture(event.pointerId);
        setDragging(true);
        const move = (e: PointerEvent) =>
          onChange(clamp(startHeight + startY - e.clientY, element), false);
        const end = (e: PointerEvent) => {
          element.removeEventListener("pointermove", move);
          element.removeEventListener("pointerup", end);
          element.removeEventListener("pointercancel", end);
          setDragging(false);
          onChange(clamp(startHeight + startY - e.clientY, element), true);
        };
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", end);
        element.addEventListener("pointercancel", end);
      }}
      onDoubleClick={() => onChange(COMPOSER_DEFAULT, true)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 80 : 20;
        const next =
          event.key === "ArrowUp"
            ? height + step
            : event.key === "ArrowDown"
              ? height - step
              : event.key === "Home"
                ? COMPOSER_DEFAULT
                : undefined;
        if (next === undefined) return;
        event.preventDefault();
        onChange(clamp(next, event.currentTarget), true);
      }}
    />
  );
}
const announce = () => window.dispatchEvent(new Event(changed));
const message = (error: unknown) =>
  (error as Error)?.message || String(error);

/** The debate list for tabs: titles and who is answering. */
export function useDebateSummaries(enabled: boolean) {
  const [list, setList] = useState<DebateSummary[]>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refresh = () =>
      void api<{ debates: DebateSummary[] }>("/debates", undefined, "GET")
        .then((result) => active && setList(result.debates))
        .catch(() => {
          /* the next refresh retries */
        });
    refresh();
    const timer = setInterval(refresh, 4000);
    window.addEventListener(changed, refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener(changed, refresh);
    };
  }, [enabled]);
  return list;
}

/** A new room starts with a moderator, who chairs and writes the summary. */
export async function createDebate(hostId: string, cwd: string) {
  const { debate } = await api<{ debate: Debate }>("/debates", {
    hostId,
    cwd,
    moderator: { provider: "claude" },
  });
  announce();
  return debate;
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes}분 ${seconds % 60}초` : `${minutes}분`;
}
/** A turn has no time limit; a quiet CLI is only pointed out. */
const QUIET_NOTICE = 60000;
const quietFor = (status: { startedAt?: number; activityAt?: number }, now: number) =>
  Math.max(0, now - (status.activityAt ?? status.startedAt ?? now));
const effortText = (effort: string) => debateEffortLabel[effort] || effort;
/** The CLI behind a name, unless the name says it. */
const toolOf = (provider: DebateProvider, name: string) =>
  name.toLowerCase().includes(debateProviderName[provider].toLowerCase())
    ? ""
    : debateProviderTool[provider];
const gib = (mib: number) =>
  mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${mib} MiB`;
const gpuText = (g: DebateGpu) =>
  `${g.host} GPU ${g.gpu}${g.memoryMiB ? `, ${gib(g.memoryMiB)}` : ""}`;
/** Each provider keeps its usual character; a second one of a kind gets another. */
function characters(participants: readonly DebateParticipant[]) {
  const used = new Set<CrewCharacterKind>();
  const result = new Map<string, CrewCharacterKind>();
  for (const p of participants) {
    let kind: CrewCharacterKind = crewOf[p.provider];
    if (used.has(kind))
      kind = crewCharacters.find((k) => !used.has(k)) || kind;
    used.add(kind);
    result.set(p.id, kind);
  }
  return result;
}

export function DebateSidebar({
  selectedId,
  onSelect,
  onNew,
  creating,
}: {
  selectedId: string;
  onSelect(id: string): void;
  onNew(): void;
  creating: boolean;
}) {
  const [list, setList] = useState<DebateSummary[]>();
  const refresh = useCallback(() => {
    void api<{ debates: DebateSummary[] }>("/debates", undefined, "GET")
      .then((result) => setList(result.debates))
      .catch(() => {
        /* the next refresh retries */
      });
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 4000);
    window.addEventListener(changed, refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener(changed, refresh);
    };
  }, [refresh]);
  return (
    <div className="debate-sidebar">
      <div className="harbor-side-label">
        <span>토론방</span>
        <button
          className="icon-button compact"
          aria-label="새 토론방"
          title="새 토론방"
          disabled={creating}
          onClick={onNew}
        >
          <Plus size={14} />
        </button>
      </div>
      <ul className="debate-list">
        {list?.map((d) => (
          <li key={d.id}>
            <button
              className={d.id === selectedId ? "active" : ""}
              aria-current={d.id === selectedId || undefined}
              onClick={() => onSelect(d.id)}
            >
              <span className="debate-list-title">
                <b title={d.title}>{d.title}</b>
                <span className="debate-chip" data-status={d.status}>
                  {d.working && d.status !== "running" ? "답하는 중" : debateStatusText(d)}
                </span>
              </span>
              <small>{d.participants.map((p) => p.name).join(", ")}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Draft = Omit<DebateParticipant, "id"> & { id?: string; file?: string };
/** Adds or edits a participant, or with `scribe` the debate's scribe, or
 * with `moderator` its moderator (AI, model and effort only). */
function ParticipantEditor({
  hostId,
  initial,
  scribe,
  moderator,
  readOnly,
  onSave,
  onCancel,
}: {
  hostId: string;
  initial?: Draft;
  scribe?: { suggested: string };
  moderator?: boolean;
  /** The room lets its participants read files, which Gemini cannot. */
  readOnly?: boolean;
  onSave(value: Draft): Promise<boolean>;
  onCancel(): void;
}) {
  const role = !!scribe || !!moderator;
  const roleName = scribe ? DEBATE_SCRIBE_NAME : DEBATE_MODERATOR_NAME;
  const id = useId();
  const [provider, setProvider] = useState<DebateProvider>(
    initial?.provider || "claude",
  );
  const [name, setName] = useState(initial?.name || "");
  const [model, setModel] = useState(initial?.model || "");
  const [effort, setEffort] = useState(initial?.effort || "");
  const [stance, setStance] = useState(initial?.stance || "");
  // Follows the role until the user picks it themselves.
  const [afterOpening, setAfterOpening] = useState<boolean | undefined>(
    initial?.afterOpening,
  );
  const waits = afterOpening ?? debateCriticStance(stance);
  const [file, setFile] = useState(initial?.file || "");
  const [saving, setSaving] = useState(false);
  const { catalog, error, reload } = useCatalog(hostId, provider);
  const usual = catalog?.models.find((m) => m.isDefault);
  const chosen = model ? catalog?.models.find((m) => m.id === model) : usual;
  const efforts =
    chosen?.efforts ?? catalog?.efforts ?? debateEfforts(provider);
  const free = provider === "claude" || !!error || !catalog;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const ok = await onSave({
      ...(initial?.id ? { id: initial.id } : {}),
      provider,
      name: name.trim(),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(effort ? { effort } : {}),
      ...(stance.trim() ? { stance: stance.trim() } : {}),
      ...(!role && afterOpening !== undefined ? { afterOpening } : {}),
      ...(scribe ? { file: file.trim() } : {}),
    });
    setSaving(false);
    if (ok) onCancel();
  };
  return (
    <form
      className="debate-editor"
      onSubmit={submit}
      aria-label={
        role
          ? initial
            ? `${roleName} 설정`
            : `${roleName} 두기`
          : initial
            ? `${initial.name} 설정`
            : "참여자 추가"
      }
    >
      {(!initial || role) && (
        <div className="debate-provider-pick" role="radiogroup" aria-label="AI 종류">
          {debateProviders.map((value) => (
            <button
              type="button"
              key={value}
              role="radio"
              aria-checked={provider === value}
              data-provider={value}
              onClick={() => {
                setProvider(value);
                setModel("");
                setEffort("");
              }}
            >
              {debateProviderName[value]}
            </button>
          ))}
        </div>
      )}
      {!role && (
      <label>
        이름
        <input
          value={name}
          maxLength={24}
          placeholder={initial?.name || debateProviderName[provider]}
          onChange={(e) => setName(e.target.value.replace(/[\s@:：*[\]]/g, ""))}
        />
      </label>
      )}
      <label>
        모델
        {free ? (
          <>
            <input
              aria-label="모델"
              value={model}
              list={id + "-models"}
              maxLength={150}
              title={catalog?.note}
              placeholder={catalog || error ? "기본 모델" : "불러오는 중…"}
              onChange={(e) => setModel(e.target.value.trim())}
            />
            <datalist id={id + "-models"}>
              {catalog?.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </datalist>
          </>
        ) : (
          <select
            aria-label="모델"
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setEffort("");
            }}
          >
            <option value="">{usual ? `기본 (${usual.name})` : "기본"}</option>
            {model && !catalog?.models.some((m) => m.id === model) && (
              <option value={model}>{model} · 목록에 없음</option>
            )}
            {catalog?.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </label>
      <label>
        effort
        <select
          aria-label="effort"
          value={effort}
          disabled={!!chosen && !efforts.length}
          onChange={(e) => setEffort(e.target.value)}
        >
          <option value="">
            {chosen?.defaultEffort ? `기본 (${effortText(chosen.defaultEffort)})` : "기본"}
          </option>
          {effort && !efforts.includes(effort) && (
            <option value={effort}>{effortText(effort)} · 이 모델에 없음</option>
          )}
          {efforts.map((value) => (
            <option key={value} value={value}>
              {effortText(value)}
            </option>
          ))}
        </select>
      </label>
      {!!chosen && !efforts.length && (
        <p className="debate-editor-note">이 모델은 effort를 고를 수 없습니다.</p>
      )}
      {scribe ? (
        <label>
          기록 파일
          <input
            aria-label="기록 파일"
            value={file}
            maxLength={200}
            placeholder={scribe.suggested}
            onChange={(e) => setFile(e.target.value)}
          />
        </label>
      ) : !moderator && (
      <label>
        역할
        <input
          value={stance}
          list={id + "-stances"}
          maxLength={200}
          placeholder="없음"
          onChange={(e) => setStance(e.target.value)}
        />
        <datalist id={id + "-stances"}>
          {debateStances.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      )}
      {!role && (
        <label className="debate-editor-check">
          <input
            aria-label="1라운드는 쉬고 2라운드부터 참여"
            type="checkbox"
            checked={waits}
            onChange={(e) => setAfterOpening(e.target.checked)}
          />
          1라운드는 쉬고 2라운드부터 참여
        </label>
      )}
      {scribe && (
        <p className="debate-editor-note">라운드가 끝날 때마다 이 파일을 고쳐 씁니다.</p>
      )}
      {readOnly && provider === "antigravity" && (
        <p className="debate-editor-note">Gemini는 ‘모든 권한’에서만 파일을 엽니다.</p>
      )}
      {error && (
        <p className="debate-editor-note" role="status" title={error}>
          모델 목록을 불러오지 못했습니다. 이름을 직접 입력하세요.
          <button type="button" className="debate-link" onClick={reload}>
            <RefreshCw size={11} /> 다시 확인
          </button>
        </p>
      )}
      <div className="debate-editor-actions">
        <button
          type="submit"
          className="button primary small"
          title={initial && "다음 차례부터 적용됩니다"}
          disabled={saving}
        >
          {initial ? "저장" : "추가"}
        </button>
        <button type="button" className="button secondary small" onClick={onCancel}>
          취소
        </button>
      </div>
    </form>
  );
}

function artState(
  d: Debate,
  p: DebateParticipant,
  asked: boolean,
  now: number,
): TerminalAgentState {
  const status = d.participantStatus[p.id];
  if (!status) return "unknown";
  if (status.state === "working") return "working";
  if (status.state === "failed") return "failed";
  if (d.status === "stopped") return "stopped";
  if (status.lastAnswerAt && now - status.lastAnswerAt < 7000) return "completed";
  if (asked) return "waiting";
  return "idle";
}

/** "파일 읽는 중: 찾기.md": what is behind the colon is only a name. */
const activityPose = (activity: string) => workPose(activity.split(": ")[0]);
/** Somebody at the table: at work as `works` says, else as its state is. */
const Seated = memo(function Seated({
  id,
  character,
  state,
  works,
  since,
}: {
  id: string;
  character: CrewCharacterKind;
  state: TerminalAgentState;
  works: CrewPose;
  /** When it last answered: since then it has its break. */
  since?: number;
}) {
  const rest = useRestPose(id, state === "idle", state === "idle", since);
  return (
    <CrewCharacter
      character={character}
      pose={rest || (state === "working" ? works : statePose(state))}
      seed={id}
      still={state === "stopped" || state === "unknown"}
    />
  );
});

/** The model that answered last, else the one chosen, and the effort. After
 * a change the last answer is still the old model's. */
function ModelLine({
  model,
  effort,
  answered,
}: {
  model?: string;
  effort?: string;
  answered?: string;
}) {
  const used = answered && (!model || answered.includes(model)) ? answered : model;
  if (!used && !effort) return null;
  return (
    <div
      className="debate-member-model"
      title={answered && used !== answered ? `마지막 답변: ${answered}` : used}
    >
      {used
        ? [modelName(used), effort && effortText(effort)].filter(Boolean).join(" · ")
        : `effort ${effortText(effort!)}`}
    </div>
  );
}

/** What an AI does or where it stands; nothing when there is nothing to say. */
const StateLine = ({ state, text, title = text }: { state?: string; text: string; title?: string }) =>
  text ? (
    <div className="debate-member-status" data-state={state}>
      <i />
      <span title={title}>{text}</span>
    </div>
  ) : null;

/** What a running CLI has not said for a while, and what it warned about. */
function LiveNotes({
  status,
  now,
}: {
  status?: { state: string; activityAt?: number; startedAt?: number; warning?: string; gpu?: DebateGpu[] };
  now: number;
}) {
  const working = status?.state === "working";
  const quiet = working && status ? quietFor(status, now) : 0;
  return (
    <>
      {working && quiet >= QUIET_NOTICE && (
        <small className="debate-member-quiet" title="제한 시간은 없습니다">
          {status!.activityAt ? `${duration(quiet)}째 새 출력 없음` : "아직 출력 없음"}
        </small>
      )}
      {working && status!.warning && (
        <small className="debate-member-warning" role="status" title={status!.warning}>
          경고: {status!.warning}
        </small>
      )}
      {working &&
        status!.gpu?.map((g) => (
          <small
            key={`${g.hostId}-${g.gpu}`}
            className="debate-member-gpu"
            title={g.task ? `실행 중: ${g.task}` : undefined}
          >
            {gpuText(g)}
          </small>
        ))}
    </>
  );
}

const Member = memo(function Member({
  debate,
  participant: p,
  character,
  asked,
  askedBy,
  now,
  editing,
  onEdit,
  onRemove,
  onSkip,
  onSave,
}: {
  debate: Debate;
  participant: DebateParticipant;
  character: CrewCharacterKind;
  asked: boolean;
  askedBy: string[];
  now: number;
  editing: boolean;
  onEdit(): void;
  onRemove(): void;
  onSkip(): void;
  onSave(value: Draft): Promise<boolean>;
}) {
  const status = debate.participantStatus[p.id];
  const working = status?.state === "working";
  // With a moderator, it writes the summary (a summarizer only steps in when
  // the moderator fails).
  const summarizing =
    debate.phase === "summary" &&
    debate.settings.summarizerId === p.id &&
    (!debate.moderator || working);
  const state = artState(debate, p, asked, now);
  const critic = debateCriticStance(p.stance);
  // Sits out the opening round to read the others' first answers.
  const later = !debateOpeningSpeakers(
    debate.participants,
    debate.settings.maxRounds,
  ).includes(p);
  const tool = toolOf(p.provider, p.name);
  const text = working
    ? status.activity || (summarizing ? "토론 정리 중" : "답 작성 중")
    : status?.state === "queued"
      ? "차례를 기다리는 중"
      : status?.state === "failed"
        ? `실패 · ${status.error || "답변을 받지 못했습니다"}`
        : asked
          ? `질문 받음 · ${askedBy.join(", ")}`
          : status?.state === "done" && status.position
            ? { settled: "합의", question: "질문을 남김", open: "이견 있음" }[status.position]
            : "";
  return (
    <div
      className="debate-member"
      data-provider={p.provider}
      data-state={state}
      data-participant={p.name}
      data-role={critic ? "critic" : undefined}
    >
      <div className="debate-member-row">
        <div className="debate-member-stage">
          <Seated
            id={p.id}
            character={character}
            state={state}
            works={
              status?.activity
                ? activityPose(status.activity)
                : summarizing
                  ? "write"
                  : debate.round <= 1
                    ? "type"
                    : "read"
            }
            since={status?.lastAnswerAt}
          />
        </div>
        <div className="debate-member-main">
          <div className="debate-member-head">
            <b>{p.name}</b>
            {tool && <span className="debate-member-tool">{tool}</span>}
            <span className="debate-member-actions">
              {working && (
                <button
                  type="button"
                  aria-label={`${p.name} 차례 건너뛰기`}
                  title="이 차례 건너뛰기 · CLI를 멈추고 다음 차례로 넘어갑니다"
                  onClick={onSkip}
                >
                  <FastForward size={13} />
                </button>
              )}
              <button
                type="button"
                aria-label={`${p.name} 설정`}
                title="모델, effort, 역할"
                aria-expanded={editing}
                onClick={onEdit}
              >
                <Settings2 size={13} />
              </button>
              <button
                type="button"
                aria-label={`${p.name} 빼기`}
                title={status?.state === "working" ? "답변하는 중에는 뺄 수 없습니다" : "토론에서 빼기"}
                disabled={status?.state === "working" || debate.participants.length < 2}
                onClick={onRemove}
              >
                <X size={13} />
              </button>
            </span>
          </div>
          {later && debate.round <= 1 && (
            <div className="debate-member-tags">
              <span className="debate-tag" title="1라운드는 쉬고 다른 참여자의 첫 답을 읽은 뒤 발언합니다">
                2라운드부터
              </span>
            </div>
          )}
          <ModelLine model={p.model} effort={p.effort} answered={status?.lastModel} />
        </div>
      </div>
      {p.stance && <div className="debate-member-stance">{p.stance}</div>}
      <StateLine state={status?.state} text={text} />
      <LiveNotes status={status} now={now} />
      {editing && (
        <ParticipantEditor
          hostId={debate.hostId}
          initial={p}
          readOnly={debate.settings.files === "read"}
          onSave={onSave}
          onCancel={onEdit}
        />
      )}
    </div>
  );
});

const explores = (d: Debate) => d.settings.goal === "explore";
const ideates = (d: Debate) => d.settings.goal === "ideate";
/** The room's state; talking with the moderator after a topic is about
 * its results, before the first one it shapes the topic. */
export const debateStatusText = (d: Pick<Debate, "status" | "topic">) =>
  d.status === "framing" && d.topic ? "결과 이야기" : debateStatusLabel[d.status];
/** What the moderator is doing in the current phase. */
function moderatorTask(d: Debate) {
  return d.status === "framing"
    ? d.topic
      ? "결과 이야기에 답하는 중"
      : "주제 다듬는 중"
    : d.phase === "opening"
      ? explores(d)
        ? "탐색 방향 정하는 중"
        : "쟁점 정리 중"
      : d.phase === "summary"
        ? "최종 정리 작성 중"
        : ideates(d) && d.round === debateDivergentRounds(d.settings.maxRounds)
          ? "검증할 후보 고르는 중"
          : `${d.round}라운드 정리 중`;
}
/** The moderator's opening, by what it does in this room. */
const openingName = (d: Debate) => (explores(d) ? "탐색 방향" : "쟁점 제시");

/** The moderator chairs the rounds and writes the summary; it never argues. */
function ModeratorCard({
  debate,
  moderator,
  now,
  editing,
  onEdit,
  onSave,
  onRemove,
  onSkip,
}: {
  debate: Debate;
  moderator: DebateModerator;
  now: number;
  editing: boolean;
  onEdit(): void;
  onSave(value: Draft): Promise<boolean>;
  onRemove(): void;
  onSkip(): void;
}) {
  const status = debate.participantStatus[moderator.id];
  const working = status?.state === "working";
  const state: TerminalAgentState = working
    ? "working"
    : status?.state === "failed"
      ? "failed"
      : debate.status === "stopped"
        ? "stopped"
        : status?.lastAnswerAt && now - status.lastAnswerAt < 7000
          ? "completed"
          : "idle";
  const last = [...debate.messages]
    .reverse()
    .find(
      (m) =>
        m.participantId === moderator.id &&
        m.topic === debate.topic &&
        !m.stage &&
        !m.relay &&
        (m.kind === "moderator" || m.kind === "summary") &&
        !m.failed,
    );
  const framed = debate.messages
    .filter((m) => m.stage === "framing" && m.topic === debate.topic + 1 && m.kind !== "notice")
    .at(-1);
  const text = working
    ? status.activity || (status.aside ? "내 말에 답하는 중" : moderatorTask(debate))
    : status?.state === "failed"
      ? `실패 · ${status.error || "진행하지 못했습니다"}`
      : debate.status === "framing"
        ? // Talking the results over, only a proposed topic waits for the user.
          framed?.kind === "moderator" && (!debate.topic || framed.brief)
          ? "내 답 기다림"
          : ""
        : last?.kind === "summary"
          ? "최종 정리를 씀"
          : last?.round === 0
            ? `${explores(debate) ? "탐색 방향" : "쟁점"} 제시함`
            : last
              ? `${last.round}라운드 정리함`
              : "";
  return (
    <div
      className="debate-member debate-moderator"
      data-provider={moderator.provider}
      data-state={state}
      aria-label={DEBATE_MODERATOR_NAME}
    >
      <div className="debate-member-row">
        <div className="debate-member-stage">
          <Seated
            id={moderator.id}
            character="human"
            state={state}
            works={status?.activity ? activityPose(status.activity) : "write"}
            since={status?.lastAnswerAt}
          />
        </div>
        <div className="debate-member-main">
          <div className="debate-member-head">
            <Gavel size={13} className="debate-moderator-icon" aria-hidden />
            <b>{DEBATE_MODERATOR_NAME}</b>
            <span className="debate-member-tool">{debateProviderTool[moderator.provider]}</span>
            <span className="debate-member-actions">
              {working && (
                <button
                  type="button"
                  aria-label="사회자 차례 건너뛰기"
                  title="이번 진행을 건너뜁니다 · 참여자들의 입장으로 다음 단계를 정합니다"
                  onClick={onSkip}
                >
                  <FastForward size={13} />
                </button>
              )}
              <button
                type="button"
                aria-label="사회자 설정"
                title="AI, 모델, effort"
                aria-expanded={editing}
                onClick={onEdit}
              >
                <Settings2 size={13} />
              </button>
              <button
                type="button"
                aria-label="사회자 빼기"
                title={working ? "진행하는 중에는 뺄 수 없습니다" : "사회자 빼기 · 정리 담당 참여자가 정리합니다"}
                disabled={working}
                onClick={onRemove}
              >
                <X size={13} />
              </button>
            </span>
          </div>
          <ModelLine model={moderator.model} effort={moderator.effort} />
        </div>
      </div>
      <StateLine state={status?.state} text={text} />
      <LiveNotes status={status} now={now} />
      {editing && (
        <ParticipantEditor
          hostId={debate.hostId}
          initial={{ ...moderator, name: DEBATE_MODERATOR_NAME }}
          moderator
          onSave={onSave}
          onCancel={onEdit}
        />
      )}
    </div>
  );
}

/** The scribe keeps the record file; it never speaks in the rounds. */
function ScribeCard({
  debate,
  scribe,
  now,
  editing,
  onEdit,
  onSave,
  onRemove,
  onSkip,
  onRecord,
}: {
  debate: Debate;
  scribe: DebateScribe;
  now: number;
  editing: boolean;
  onEdit(): void;
  onSave(value: Draft): Promise<boolean>;
  onRemove(): void;
  onSkip(): void;
  onRecord(): void;
}) {
  const status = debate.scribeStatus;
  const working = status?.state === "working";
  const file = scribe.file || debateRecordFile(debate.title);
  const unrecorded = debate.messages
    .slice(status?.recorded || 0)
    .some((m) => m.kind !== "notice" && !m.stage);
  // The scribe has no row in the talk: how long it takes stands here, and
  // the file it writes is named above.
  const text = working
    ? [
        (status.activity || "기록 작성 중").split(" · ")[0],
        status.startedAt !== undefined && duration(now - status.startedAt),
      ]
        .filter(Boolean)
        .join(" · ")
    : status?.state === "failed"
      ? `실패 · ${status.error || "기록하지 못했습니다"}`
      : status?.recordedAt
        ? `${when(status.recordedAt)}에 기록함`
        : "아직 기록 전";
  return (
    <div
      className="debate-member debate-scribe"
      data-provider={scribe.provider}
      data-state={working ? "working" : status?.state === "failed" ? "failed" : "idle"}
      aria-label={DEBATE_SCRIBE_NAME}
    >
      <div className="debate-member-head">
        <FilePenLine size={13} className="debate-scribe-icon" aria-hidden />
        <b>{DEBATE_SCRIBE_NAME}</b>
        <span className="debate-member-tool">{debateProviderTool[scribe.provider]}</span>
        <span className="debate-member-actions">
          {working ? (
            <button
              type="button"
              aria-label="서기 기록 멈추기"
              title="이번 기록을 멈춥니다 · 다음 라운드가 끝나면 빠진 내용까지 다시 기록합니다"
              onClick={onSkip}
            >
              <FastForward size={13} />
            </button>
          ) : (
            <button
              type="button"
              aria-label="지금 기록"
              title={unrecorded ? "지금까지의 토론을 바로 기록합니다" : "기록할 새 내용이 없습니다"}
              disabled={!unrecorded}
              onClick={onRecord}
            >
              <RefreshCw size={13} />
            </button>
          )}
          <button
            type="button"
            aria-label="서기 설정"
            title="AI, 모델, effort, 기록 파일"
            aria-expanded={editing}
            onClick={onEdit}
          >
            <Settings2 size={13} />
          </button>
          <button type="button" aria-label="서기 빼기" title="서기 빼기 · 기록 파일은 남습니다" onClick={onRemove}>
            <X size={13} />
          </button>
        </span>
      </div>
      <ModelLine model={scribe.model} effort={scribe.effort} />
      <div className="debate-scribe-file" title={debate.cwd.replace(/[\\/]+$/, "") + "/" + file}>
        <FileText size={12} aria-hidden /> {file}
      </div>
      <StateLine
        state={status?.state}
        text={text}
        title={working ? status.activity : status?.state === "failed" ? undefined : status?.note}
      />
      <LiveNotes status={status} now={now} />
      {editing && (
        <ParticipantEditor
          hostId={debate.hostId}
          initial={{ ...scribe, name: DEBATE_SCRIBE_NAME }}
          scribe={{ suggested: debateRecordFile(debate.title) }}
          onSave={onSave}
          onCancel={onEdit}
        />
      )}
    </div>
  );
}

function DebateSettingsPanel({
  debate,
  onChange,
}: {
  debate: Debate;
  onChange(settings: Partial<DebateSettings>): void;
}) {
  const s = debate.settings;
  return (
    <div className="debate-settings" aria-label="진행 설정">
      <label>
        목표
        <select
          aria-label="토론 목표"
          value={s.goal || "decide"}
          onChange={(e) => onChange({ goal: e.target.value as DebateGoal })}
        >
          {debateGoals.map((value) => (
            <option key={value} value={value}>
              {debateGoalLabel[value]}
            </option>
          ))}
        </select>
      </label>
      <label>
        라운드
        <select
          aria-label="라운드 수"
          value={s.maxRounds}
          onChange={(e) => onChange({ maxRounds: Number(e.target.value) })}
        >
          {Array.from({ length: DEBATE_MAX_ROUNDS }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "1라운드 (각자 답변만)" : `${n}라운드`}
            </option>
          ))}
        </select>
      </label>
      <label>
        진행
        <select
          aria-label="진행 방식"
          value={s.progress}
          onChange={(e) => onChange({ progress: e.target.value as DebateSettings["progress"] })}
        >
          <option value="auto">자동으로 끝까지</option>
          <option value="step">라운드마다 내가 확인</option>
        </select>
      </label>
      <label>
        발언 순서
        <select
          aria-label="발언 순서"
          value={s.order}
          onChange={(e) => onChange({ order: e.target.value as DebateSettings["order"] })}
        >
          <option value="turns">차례로</option>
          <option value="parallel">동시에</option>
        </select>
      </label>
      <label>
        권한
        <select
          aria-label="참여자 권한"
          value={s.files}
          onChange={(e) => onChange({ files: e.target.value as DebateSettings["files"] })}
        >
          {debateAccesses.map((value) => (
            <option key={value} value={value}>
              {debateAccessLabel[value]}
            </option>
          ))}
        </select>
      </label>
      <label title={debate.moderator ? "사회자가 정리하지 못하면 이 참여자가 정리합니다" : undefined}>
        {debate.moderator ? "사회자 대신 정리" : "정리 담당"}
        <select
          aria-label="정리 담당"
          value={s.summarizerId || ""}
          onChange={(e) => onChange({ summarizerId: e.target.value })}
        >
          {debate.participants.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {s.files === "full" && (
        <p>
          참여자가 이 폴더의 파일을 고치고 명령을 실행합니다.{" "}
          {s.order === "turns" && "1라운드에는 "}동시에 일하므로 같은 파일을 겹쳐 고칠 수 있습니다.
        </p>
      )}
      {s.files === "read" && debate.participants.some((p) => p.provider === "antigravity") && (
        <p>Gemini는 파일을 읽지 못합니다.</p>
      )}
    </div>
  );
}

/** A long question folds until the user opens it. */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 1400;
  return (
    <>
      <div className="debate-long" data-clipped={(long && !open) || undefined}>
        <Markdown text={text} />
      </div>
      {long && (
        <button type="button" className="debate-link debate-long-toggle" onClick={() => setOpen((v) => !v)}>
          {open ? "접기" : "전체 보기"}
        </button>
      )}
    </>
  );
}

/** The moderator's proposed brief while shaping a topic; the latest one
 * starts the debate, as it is or as the user corrects it. */
function BriefCard({
  brief,
  active,
  onBegin,
}: {
  brief: string;
  active: boolean;
  onBegin(brief: string): Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(brief);
  const [busy, setBusy] = useState(false);
  const start = async (value: string) => {
    if (!value.trim() || busy) return;
    setBusy(true);
    const ok = await onBegin(value);
    setBusy(false);
    if (ok) setEditing(false);
  };
  return (
    <section className="debate-brief" aria-label="주제안" data-active={active || undefined}>
      <b>{active ? "주제안" : "이전 주제안"}</b>
      {editing ? (
        <textarea
          aria-label="주제안 고치기"
          value={text}
          maxLength={DEBATE_TEXT_LIMIT}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <Markdown text={brief} />
      )}
      {active && (
        <div className="debate-brief-actions">
          {editing ? (
            <>
              <button
                type="button"
                className="button primary small"
                title="내가 쓴 글도 함께 전달됩니다"
                disabled={busy || !text.trim()}
                onClick={() => void start(text)}
              >
                <Play size={13} /> 고친 내용으로 토론 시작
              </button>
              <button
                type="button"
                className="button secondary small"
                onClick={() => {
                  setEditing(false);
                  setText(brief);
                }}
              >
                취소
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="button primary small"
                title="내가 쓴 글도 함께 전달됩니다"
                disabled={busy}
                onClick={() => void start(brief)}
              >
                <Play size={13} /> 이 주제로 토론 시작
              </button>
              <button type="button" className="button secondary small" onClick={() => setEditing(true)}>
                <PenLine size={13} /> 고쳐서 시작
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Where a message sits: debaters on the left, critics on the right, and
 * what steers the debate (the question, the moderator, the summary, the
 * user cutting in) across the middle. */
type Side = "left" | "right" | "center";

// A room re-renders with the whole window, even hidden, and every second
// while a turn runs. Its messages render again only when they change.
const Transcript = memo(function Transcript({
  debate,
  now,
  onBegin,
}: {
  debate: Debate;
  now: number;
  onBegin(brief: string): Promise<boolean>;
}) {
  const { participants, moderator: chair } = debate;
  const moderator = useMemo(
    () => chair && { ...chair, name: DEBATE_MODERATOR_NAME },
    [chair],
  );
  const byId = useMemo(
    () =>
      new Map(
        [...participants, ...(moderator ? [moderator] : [])].map((p) => [p.id, p]),
      ),
    [participants, moderator],
  );
  const critics = new Set(
    debate.participants.filter((p) => debateCriticStance(p.stance)).map((p) => p.id),
  );
  // The brief that can start the debate: the moderator's latest.
  const latest =
    debate.status === "framing"
      ? debate.messages
          .filter((m) => m.stage === "framing" && m.topic === debate.topic + 1 && m.brief)
          .at(-1)?.id
      : undefined;
  const rows: ReactElement[] = [];
  let topic = -1,
    round = -1,
    summary = false,
    framing = -1,
    asked = -1;
  for (const m of debate.messages) {
    // Talking with the moderator belongs to the next topic, which starts
    // only if the user starts it; after a topic it talks over its results.
    if (m.stage === "framing") {
      if (framing !== m.topic) {
        framing = m.topic;
        rows.push(
          <div className="debate-divider is-framing" key={"f" + m.id}>
            {m.topic > 1 ? "결과 이야기" : "주제 다듬기"}
          </div>,
        );
      }
      rows.push(
        <FramingMessage
          key={m.id}
          message={m}
          active={m.id === latest}
          onBegin={onBegin}
        />,
      );
      continue;
    }
    if (m.topic !== topic) {
      topic = m.topic;
      round = -1;
      summary = false;
      if (debate.topic > 1 || topic > 1)
        rows.push(
          <div className="debate-divider is-topic" key={"t" + m.id}>
            주제 {topic}
          </div>,
        );
    }
    // Talking privately with the moderator while the topic runs.
    if (m.stage === "aside") {
      rows.push(<AsideMessage key={m.id} message={m} />);
      continue;
    }
    if (m.kind === "summary" && !summary) {
      summary = true;
      rows.push(
        <div className="debate-divider" key={"s" + m.id}>
          정리
        </div>,
      );
    } else if (m.kind === "answer" && m.round !== round) {
      round = m.round;
      rows.push(
        <div className="debate-divider" key={"r" + m.id}>
          {m.round}라운드
          {ideates(debate) &&
            ` · ${debateIdeaStageLabel[debateIdeaStage(debate.settings.maxRounds, m.round)]}`}
        </div>,
      );
    }
    const question = m.kind === "user" && asked !== m.topic;
    if (question) asked = m.topic;
    const side: Side =
      m.kind === "answer" && m.participantId
        ? critics.has(m.participantId)
          ? "right"
          : "left"
        : "center";
    rows.push(
      <Message
        key={m.id}
        message={m}
        participant={m.participantId ? byId.get(m.participantId) : undefined}
        names={byId}
        side={side}
        question={question}
        opening={openingName(debate)}
      />,
    );
  }
  const working = [...(moderator ? [moderator] : []), ...debate.participants].filter(
    (p) => debate.participantStatus[p.id]?.state === "working",
  );
  return (
    <>
      {rows}
      {working.map((p) => {
        const status = debate.participantStatus[p.id];
        const started = status?.startedAt;
        const chair = p.id === moderator?.id;
        const doing = chair
          ? status?.aside
            ? "가 내 말에 답하는 중"
            : debate.status === "framing"
            ? debate.topic
              ? "가 답하는 중"
              : "가 주제를 함께 다듬는 중"
            : debate.phase === "opening"
              ? explores(debate)
                ? "가 탐색 방향을 정하는 중"
                : "가 쟁점을 정리하는 중"
              : debate.phase === "summary"
                ? "가 토론을 정리하는 중"
                : `가 ${debate.round}라운드를 정리하는 중`
          : debate.phase === "summary"
            ? "가 토론을 정리하는 중"
            : critics.has(p.id)
              ? "가 다른 안을 검토하는 중"
              : "가 답변을 쓰는 중";
        return (
          <div
            className="debate-typing"
            data-provider={p.provider}
            data-role={chair ? "moderator" : undefined}
            data-side={chair ? "center" : critics.has(p.id) ? "right" : "left"}
            key={"w" + p.id}
          >
            <span className="debate-avatar" data-provider={p.provider}>
              {chair ? <Gavel size={14} aria-hidden /> : p.name.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <b>{p.name}</b>
              {doing}
              {started !== undefined ? ` · ${duration(now - started)}` : ""}
            </span>
            <i />
            <i />
            <i />
          </div>
        );
      })}
    </>
  );
});

/** Which model answered, else its CLI, and how long it took. */
function Meta({ message: m, tool }: { message: DebateMessage; tool?: string }) {
  const text = [m.model ? modelName(m.model) : tool, m.ms !== undefined && duration(m.ms)]
    .filter(Boolean)
    .join(" · ");
  return text ? (
    <span
      className="debate-meta"
      title={[m.model, m.effort && effortText(m.effort)].filter(Boolean).join(" · ") || undefined}
    >
      {text}
    </span>
  ) : null;
}

/** The user's private message to the moderator during a topic and its
 * reply. The debaters never see these. */
const AsideMessage = memo(function AsideMessage({ message: m }: { message: DebateMessage }) {
  if (m.kind === "notice")
    return (
      <p className="debate-notice is-aside" data-failed={m.failed || undefined}>
        {m.text}
      </p>
    );
  const user = m.kind === "user";
  return (
    <article
      className={`debate-message kind-${m.kind} is-framing is-aside`}
      data-side={user ? "right" : "left"}
      data-role={user ? undefined : "moderator"}
      data-provider={user ? undefined : "moderator"}
    >
      <span className="debate-avatar" data-provider={user ? "user" : undefined}>
        {user ? "나" : <Gavel size={14} aria-hidden />}
      </span>
      <div className="debate-bubble">
        <header>
          <b title="참여자는 보지 못합니다">{user ? "나 → 사회자" : "사회자 → 나"}</b>
          <Meta message={m} />
        </header>
        {user ? <LongText text={m.text} /> : <Markdown text={m.text} />}
      </div>
    </article>
  );
});

/** A message while shaping the topic: the user's on the right, the
 * moderator's on the left with its brief. */
const FramingMessage = memo(function FramingMessage({
  message: m,
  active,
  onBegin,
}: {
  message: DebateMessage;
  active: boolean;
  onBegin(brief: string): Promise<boolean>;
}) {
  if (m.kind === "notice")
    return (
      <p className="debate-notice" data-failed={m.failed || undefined}>
        {m.text}
      </p>
    );
  const user = m.kind === "user";
  return (
    <article
      className={`debate-message kind-${m.kind} is-framing`}
      data-side={user ? "right" : "left"}
      data-role={user ? undefined : "moderator"}
      data-provider={user ? undefined : "moderator"}
    >
      <span className="debate-avatar" data-provider={user ? "user" : undefined}>
        {user ? "나" : <Gavel size={14} aria-hidden />}
      </span>
      <div className="debate-bubble">
        <header>
          <b>{user ? "나" : DEBATE_MODERATOR_NAME}</b>
          {m.ms !== undefined && <span className="debate-meta">{duration(m.ms)}</span>}
        </header>
        {user ? <LongText text={m.text} /> : <Markdown text={m.text} />}
        {m.brief && <BriefCard brief={m.brief} active={active} onBegin={onBegin} />}
      </div>
    </article>
  );
});

const Message = memo(function Message({
  message: m,
  participant: p,
  names,
  side,
  question,
  opening,
}: {
  message: DebateMessage;
  participant?: DebateParticipant;
  names: Map<string, DebateParticipant>;
  side: Side;
  /** The question that opened the topic. */
  question: boolean;
  /** What the moderator's opening is called in this room. */
  opening: string;
}) {
  if (m.kind === "notice")
    return (
      <p className="debate-notice" data-failed={m.failed || undefined}>
        {m.text}
      </p>
    );
  const provider = p?.provider;
  const chair = p?.name === DEBATE_MODERATOR_NAME;
  if (m.kind === "user") {
    const [brief, original] = m.framed
      ? m.text.split(DEBATE_BRIEF_ORIGINAL)
      : [m.text, undefined];
    return (
      <article
        className={`debate-message kind-user${question ? " is-question" : ""}`}
        data-side="center"
      >
        <div className="debate-bubble">
          <header>
            <span className="debate-avatar" data-provider="user">
              나
            </span>
            <b>{question ? "주제" : "나"}</b>
          </header>
          <LongText text={brief} />
          {original !== undefined && (
            <details className="debate-original">
              <summary>내가 쓴 글 원문</summary>
              <Markdown text={original} />
            </details>
          )}
        </div>
      </article>
    );
  }
  const askedWhat =
    m.kind === "moderator" ? (m.round === 0 ? "탐색 방향" : "과제") : "질문";
  return (
    <article
      className={`debate-message kind-${m.kind}`}
      data-provider={provider}
      data-role={chair ? "moderator" : side === "right" ? "critic" : undefined}
      data-side={side}
      data-failed={m.failed || undefined}
    >
      <span className="debate-avatar" data-provider={provider || "user"}>
        {chair ? <Gavel size={14} aria-hidden /> : (m.speaker || "?").slice(0, 1).toUpperCase()}
      </span>
      <div className="debate-bubble">
        <header>
          <b>{m.speaker}</b>
          {side === "right" && <span className="debate-tag is-critic">허점 찾기</span>}
          {m.kind === "moderator" &&
            (m.relay ? (
              <span className="debate-tag is-relay" title="사회자에게 따로 한 말에서 참여자에게 필요한 것만 전했습니다">
                내 요청 전달
              </span>
            ) : (
              <span className="debate-tag">{m.round === 0 ? opening : `${m.round}라운드 정리`}</span>
            ))}
          {m.decision && (
            <span className="debate-decision" data-decision={m.decision}>
              {m.decision === "conclude" ? "→ 정리" : "→ 다음 라운드"}
            </span>
          )}
          <Meta message={m} tool={provider && !m.relay ? toolOf(provider, m.speaker || "") : ""} />
          {m.position && (
            <span className="debate-position" data-position={m.position}>
              {m.position === "settled" ? "합의" : m.position === "question" ? "질문" : "이견"}
            </span>
          )}
        </header>
        {!!m.to?.length && (
          <div className="debate-asks" data-kind={m.kind === "moderator" ? "task" : "question"}>
            → {m.to.map((id) => names.get(id)?.name || "참여자").join(", ")}에게 {askedWhat}
          </div>
        )}
        {m.failed ? (
          <p className="debate-failed">답변을 받지 못했습니다 · {m.text}</p>
        ) : (
          <Markdown text={m.text} />
        )}
        {!!m.gpu?.length && (
          <div className="debate-gpu-used" title="이 차례에 시작한 GPU 작업">
            {m.gpu.map((g) => (
              <span key={`${g.hostId}-${g.gpu}`} title={g.task || undefined}>
                {gpuText(g)}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
});

export function DebateRoom({
  id,
  hosts,
  visible,
  onError,
  onNew,
  onDeleted,
  creating,
}: {
  id: string;
  hosts: HostView[];
  visible: boolean;
  onError(message: string): void;
  onNew(): void;
  onDeleted(): void;
  creating: boolean;
}) {
  const [debate, setDebate] = useState<Debate>();
  const [missing, setMissing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [text, setText] = useState("");
  const [composerHeight, setComposerHeight] = useState(savedComposerHeight);
  const resizeComposer = useCallback((height: number, done: boolean) => {
    setComposerHeight(height);
    if (done)
      try {
        localStorage.setItem(COMPOSER_KEY, String(height));
      } catch {}
  }, []);
  const [sending, setSending] = useState(false);
  // While a topic runs: to every debater, or privately to the moderator.
  const [target, setTarget] = useState<"all" | "chair">("all");
  const [settings, setSettings] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const motion = useCrewMotion(visible);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const current = debate?.id === id ? debate : undefined;
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const result = await api<{ debate: Debate }>(
        `/debates/${encodeURIComponent(id)}`,
        undefined,
        "GET",
      );
      setDebate((previous) => keepDebate(previous, result.debate));
      setMissing(false);
    } catch (error) {
      if ((error as { status?: number }).status === 404) setMissing(true);
    }
  }, [id]);
  useEffect(() => {
    setDebate(undefined);
    setMissing(false);
    setAdding(false);
    setEditing("");
    setConfirmDelete(false);
    pinned.current = true;
  }, [id]);
  // While shaping a topic, the moderator owes an answer after each of the
  // user's messages.
  // A notice after it (stopped, skipped, failed) ends the wait.
  const framingWait =
    current?.status === "framing" &&
    current.messages.filter((m) => m.stage === "framing").at(-1)?.kind === "user";
  // The moderator owes an answer to the user's private message.
  const asideWait =
    !!current &&
    current.messages.filter((m) => m.stage === "aside" && m.topic === current.topic).at(-1)
      ?.kind === "user";
  const running = current?.status === "running" || framingWait || asideWait;
  useEffect(() => {
    if (!id || !visible) return;
    void load();
    const timer = setInterval(() => void load(), running ? 1000 : 4000);
    return () => clearInterval(timer);
  }, [id, visible, running, load]);
  // Participants and the moderator; all keep their status by id.
  const speakers = current
    ? Object.values(current.participantStatus)
    : [];
  const working = speakers.some((s) => s.state === "working");
  const recent = speakers.some((s) => Date.now() - (s.lastAnswerAt || 0) < 8000);
  useEffect(() => {
    setNow(Date.now());
    if (!working && !recent) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working, recent]);
  useEffect(() => {
    if (current) {
      setTitle(current.title);
      setFolder(current.cwd);
    }
  }, [current?.id, current?.title, current?.cwd]);
  const count = current?.messages.length || 0;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [count, working, current?.id]);
  const act = async (path: string, body?: unknown, method = "POST") => {
    try {
      const result = await api<{ debate?: Debate }>(
        `/debates/${encodeURIComponent(id)}${path}`,
        body,
        method,
      );
      const next = result.debate;
      if (next) setDebate((previous) => keepDebate(previous, next));
      announce();
      return true;
    } catch (error) {
      onError(message(error));
      return false;
    }
  };
  const patch = (body: Record<string, unknown>) => act("", body, "PATCH");
  const saveScribe = (value: Draft) =>
    patch({
      scribe: {
        provider: value.provider,
        ...(value.model ? { model: value.model } : {}),
        ...(value.effort ? { effort: value.effort } : {}),
        file: value.file || "",
      },
    });
  const saveModerator = (value: Draft) =>
    patch({
      moderator: {
        provider: value.provider,
        ...(value.model ? { model: value.model } : {}),
        ...(value.effort ? { effort: value.effort } : {}),
      },
    });
  const participants = (list: Draft[]) =>
    patch({
      participants: list.map((p) => ({
        ...(p.id ? { id: p.id } : {}),
        provider: p.provider,
        ...(p.name ? { name: p.name } : {}),
        ...(p.model ? { model: p.model } : {}),
        ...(p.effort ? { effort: p.effort } : {}),
        ...(p.stance ? { stance: p.stance } : {}),
        ...(p.afterOpening !== undefined
          ? { afterOpening: p.afterOpening }
          : {}),
      })),
    });
  const asked = useMemo(() => {
    const result = new Map<string, string[]>();
    if (!current) return result;
    for (const p of current.participants) {
      let lastAnswer = -1;
      current.messages.forEach((m, index) => {
        if (m.kind === "answer" && m.participantId === p.id && !m.failed)
          lastAnswer = index;
      });
      // A question from a participant or a task from the moderator.
      const askers = current.messages
        .slice(lastAnswer + 1)
        .filter(
          (m) =>
            (m.kind === "answer" || m.kind === "moderator") &&
            m.to?.includes(p.id),
        )
        .map((m) => m.speaker || "참여자");
      if (askers.length) result.set(p.id, [...new Set(askers)]);
    }
    return result;
  }, [current]);
  const cast = useMemo(
    () => characters(current?.participants || []),
    [current?.participants],
  );
  // The transcript keeps one handler; it calls the room's latest.
  const latestBegin = useRef(async (_brief: string) => false);
  const onBegin = useCallback(
    (brief: string) => latestBegin.current(brief),
    [],
  );
  if (!id)
    return (
      <div className="debate-room is-empty">
        <div className="debate-welcome">
          <MessagesSquare size={34} />
          <h2>토론방</h2>
          <button className="button primary" onClick={onNew} disabled={creating}>
            <Plus size={15} /> 새 토론방 만들기
          </button>
        </div>
      </div>
    );
  if (missing)
    return (
      <div className="debate-room is-empty">
        <div className="debate-welcome">
          <p>이 토론방을 찾지 못했습니다. 삭제됐을 수 있습니다.</p>
          <button className="button secondary" onClick={onDeleted}>
            목록으로
          </button>
        </div>
      </div>
    );
  if (!current)
    return (
      <div className="debate-room is-empty">
        <p className="muted">불러오는 중…</p>
      </div>
    );
  const d = current;
  const atLimit = d.participants.length >= DEBATE_MAX_PARTICIPANTS;
  const live = d.status === "running" || d.status === "paused";
  const editable = !live;
  const host = hosts.find((h) => h.id === d.hostId);
  const framing = d.status === "framing";
  const chairBusy =
    !!d.moderator && d.participantStatus[d.moderator.id]?.state === "working";
  // With a moderator, a new topic is first shaped together with it; the
  // user can still start the debate on their own words right away.
  const shaping = !!d.moderator && !live;
  // While a topic runs the user can talk to the moderator alone.
  const chairable = live && !!d.moderator && d.phase !== "summary" && !d.summaryRequested;
  const toChair = chairable && target === "chair";
  const send = async (event?: FormEvent, direct = false) => {
    event?.preventDefault();
    if (!text.trim() || sending) return;
    if (shaping && !direct && framing && (chairBusy || framingWait)) return;
    if (toChair && asideWait) return;
    setSending(true);
    pinned.current = true;
    if (
      await act(
        toChair ? "/aside" : shaping && !direct ? "/frame" : "/messages",
        { text },
      )
    )
      setText("");
    setSending(false);
  };
  const begin = async (brief: string) => {
    pinned.current = true;
    return act("/begin", { brief });
  };
  latestBegin.current = begin;
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      void send();
    }
  };
  const nextIsSummary = d.phase === "summary";
  const placeholder = toChair
    ? asideWait
      ? "사회자가 답하는 중입니다…"
      : "사회자에게만 보냅니다"
    : live
      ? "모두에게 보냅니다. @이름:으로 물으면 그 AI가 답합니다."
      : framing
        ? chairBusy || framingWait
          ? "사회자가 답하는 중입니다…"
          : d.topic
            ? "사회자에게 말하기"
            : "사회자에게 답하기"
        : shaping
          ? d.status === "draft"
            ? "토론할 주제"
            : "결과에 대한 질문이나 다음 주제"
          : d.status === "draft"
            ? "토론할 질문"
            : "다음 질문";
  const stage =
    !d.topic || framing || d.status === "draft"
      ? ""
      : nextIsSummary && d.status !== "done"
        ? "정리"
        : d.phase === "opening" && d.status !== "done"
          ? openingName(d)
          : `${d.round}/${d.settings.maxRounds}라운드${
              d.phase === "moderate" && d.status !== "done" ? " 정리" : ""
            }`;
  return (
    <div className="debate-room">
      <section className="debate-main" aria-label="토론 내용">
        <header className="debate-header">
          <div className="debate-title">
            <MessagesSquare size={17} />
            <input
              aria-label="토론방 이름"
              value={title}
              maxLength={80}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => {
                if (title.trim() && title !== d.title) void patch({ title: title.trim() });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
            <span className="debate-chip" data-status={d.status}>
              {debateStatusText(d)}
              {stage && ` · ${stage}`}
            </span>
          </div>
          <div className="debate-actions">
            {framing && chairBusy && (
              <button className="button secondary small" onClick={() => void act("/stop")}>
                <Pause size={14} /> 사회자 멈춤
              </button>
            )}
            {(d.status === "running" || d.status === "paused") && (
              <>
                {d.status === "paused" && (
                  <button className="button primary small" onClick={() => void act("/next")}>
                    {nextIsSummary ? <FileText size={14} /> : <SkipForward size={14} />}
                    {nextIsSummary ? "정리하기" : "다음 라운드"}
                  </button>
                )}
                {!nextIsSummary && d.participants.length > 1 && (
                  <button
                    className="button secondary small"
                    disabled={d.summaryRequested}
                    title="지금 라운드가 끝나면 정리합니다"
                    onClick={() => void act("/summary")}
                  >
                    <FileText size={14} />
                    {d.summaryRequested ? "정리 예약됨" : "지금 정리"}
                  </button>
                )}
                <button className="button secondary small" onClick={() => void act("/stop")}>
                  {d.status === "paused" ? <Square size={13} /> : <Pause size={14} />}
                  멈춤
                </button>
              </>
            )}
            {d.status === "stopped" && (
              <button className="button primary small" onClick={() => void act("/next")}>
                <Play size={14} /> 이어가기
              </button>
            )}
            {(d.status === "done" || (framing && !!d.topic && !chairBusy && !framingWait)) && (
              <button
                className="button secondary small"
                title="같은 주제로 한 라운드 더 토론합니다"
                onClick={() => void act("/next")}
              >
                <SkipForward size={14} /> 한 라운드 더
              </button>
            )}
            <button
              className="icon-button"
              aria-label="진행 설정"
              title="진행 설정"
              aria-expanded={settings}
              onClick={() => setSettings((v) => !v)}
            >
              <Settings2 size={16} />
            </button>
            <button
              className={`icon-button ${confirmDelete ? "is-danger" : ""}`}
              aria-label={confirmDelete ? "정말 삭제" : "토론방 삭제"}
              title={confirmDelete ? "한 번 더 누르면 삭제합니다" : "토론방 삭제"}
              onBlur={() => setConfirmDelete(false)}
              onClick={async () => {
                if (!confirmDelete) return setConfirmDelete(true);
                if (await act("", undefined, "DELETE")) onDeleted();
              }}
            >
              <Trash2 size={16} />
              {confirmDelete && <span>정말 삭제</span>}
            </button>
          </div>
          <div className="debate-where">
            <label>
              서버
              <select
                value={d.hostId}
                disabled={!editable}
                onChange={(e) => {
                  const next = hosts.find((h) => h.id === e.target.value);
                  void patch({ hostId: e.target.value, cwd: next?.defaultCwd || "~" });
                }}
              >
                {!host && <option value={d.hostId}>알 수 없는 서버</option>}
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="debate-folder">
              프로젝트 폴더
              <input
                value={folder}
                disabled={!editable}
                title={d.cwd}
                onChange={(e) => setFolder(e.target.value)}
                onBlur={() => {
                  if (folder.trim() && folder !== d.cwd) void patch({ cwd: folder.trim() });
                  else setFolder(d.cwd);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
              />
            </label>
            <span className="debate-where-note" title="참여자 권한">
              {debateAccessLabel[d.settings.files]}
            </span>
          </div>
        </header>
        {settings && (
          <DebateSettingsPanel debate={d} onChange={(s) => void patch({ settings: s })} />
        )}
        <div
          className="debate-transcript"
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
        >
          {!d.messages.length && <p className="debate-intro">아직 주제가 없습니다.</p>}
          <Transcript debate={d} now={now} onBegin={onBegin} />
        </div>
        <form className="debate-composer" onSubmit={send}>
          <ComposerGrip height={composerHeight} onChange={resizeComposer} />
          <textarea
            style={{ height: composerHeight }}
            aria-label="토론 입력"
            value={text}
            maxLength={DEBATE_TEXT_LIMIT}
            placeholder={placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={keyDown}
            disabled={!d.participants.length}
          />
          {chairable ? (
            <div className="debate-composer-actions">
              <div className="debate-target" role="radiogroup" aria-label="받는 쪽">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!toChair}
                  title="모든 참여자가 보는 끼어들기 · 다음 차례부터 반영됩니다"
                  onClick={() => setTarget("all")}
                >
                  전체에게
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={toChair}
                  title="사회자와만 이야기합니다 · 참여자에게는 사회자가 필요한 것만 전합니다"
                  onClick={() => setTarget("chair")}
                >
                  사회자에게
                </button>
              </div>
              <button
                type="submit"
                className="button primary"
                aria-label={toChair ? "사회자에게 보내기" : "끼어들기"}
                disabled={!text.trim() || sending || (toChair && asideWait)}
              >
                {toChair ? <Gavel size={15} /> : <Send size={15} />}
                {toChair ? "보내기" : "끼어들기"}
              </button>
            </div>
          ) : shaping ? (
            <div className="debate-composer-actions">
              <button
                type="submit"
                className="button primary"
                title={
                  d.topic
                    ? "토론 결과를 두고 사회자와 이야기합니다 · Enter"
                    : "사회자와 대화하며 토론 주제를 다듬습니다 · Enter"
                }
                disabled={!text.trim() || sending || (framing && (chairBusy || framingWait))}
              >
                <Gavel size={15} />
                {d.topic ? "사회자와 이야기" : "사회자와 다듬기"}
              </button>
              <button
                type="button"
                className="button secondary small"
                title="다듬지 않고 이 글을 그대로 질문으로 토론을 시작합니다"
                disabled={!text.trim() || sending}
                onClick={() => void send(undefined, true)}
              >
                <Play size={13} />
                바로 토론 시작
              </button>
            </div>
          ) : (
            <button
              type="submit"
              className="button primary"
              aria-label={d.status === "draft" ? "토론 시작" : "보내기"}
              disabled={!text.trim() || sending}
            >
              <Send size={15} />
              {d.status === "draft" ? "토론 시작" : live ? "끼어들기" : "보내기"}
            </button>
          )}
        </form>
      </section>
      <CrewMotion.Provider value={motion}>
        <aside
          className="debate-cast"
          aria-label="토론 참여자"
          data-motion={motion ? "on" : "off"}
        >
          <DebateTable debate={d} motion={motion} />
          {!d.moderator && (
            <div className="debate-cast-heading debate-moderator-heading">
              <b>{DEBATE_MODERATOR_NAME}</b>
              <button
                type="button"
                className="button secondary small"
                title="주제를 함께 다듬고 라운드마다 정리합니다"
                aria-expanded={editing === "moderator"}
                onClick={() => setEditing((v) => (v === "moderator" ? "" : "moderator"))}
              >
                <Gavel size={13} /> 사회자 두기
              </button>
            </div>
          )}
          {!d.moderator && editing === "moderator" && (
            <ParticipantEditor
              hostId={d.hostId}
              moderator
              onSave={saveModerator}
              onCancel={() => setEditing("")}
            />
          )}
          {d.moderator && (
            <ModeratorCard
              debate={d}
              moderator={d.moderator}
              now={now}
              editing={editing === "moderator"}
              onEdit={() => setEditing((v) => (v === "moderator" ? "" : "moderator"))}
              onSave={saveModerator}
              onRemove={() => void patch({ moderator: null })}
              onSkip={() => void act(`/participants/${encodeURIComponent(d.moderator!.id)}/skip`)}
            />
          )}
          <div className="debate-cast-heading">
            <b>참여자</b>
            <button
              type="button"
              className="button secondary small"
              title={atLimit ? `참여자는 ${DEBATE_MAX_PARTICIPANTS}명까지입니다` : undefined}
              disabled={atLimit}
              aria-expanded={adding}
              onClick={() => setAdding((v) => !v)}
            >
              <Plus size={13} /> 참여자 추가
            </button>
          </div>
          {adding && (
            <ParticipantEditor
              hostId={d.hostId}
              readOnly={d.settings.files === "read"}
              onSave={(value) => participants([...d.participants, value])}
              onCancel={() => setAdding(false)}
            />
          )}
          {d.participants.map((p) => (
            <Member
              key={p.id}
              debate={d}
              participant={p}
              character={cast.get(p.id) || "robot"}
              asked={asked.has(p.id) && d.participantStatus[p.id]?.state !== "working"}
              askedBy={asked.get(p.id) || []}
              now={now}
              editing={editing === p.id}
              onEdit={() => setEditing((v) => (v === p.id ? "" : p.id))}
              onRemove={() => void participants(d.participants.filter((x) => x.id !== p.id))}
              onSkip={() => void act(`/participants/${encodeURIComponent(p.id)}/skip`)}
              onSave={(value) =>
                participants(d.participants.map((x) => (x.id === p.id ? value : x)))
              }
            />
          ))}
          {!d.scribe && (
            <div className="debate-cast-heading debate-scribe-heading">
              <b>{DEBATE_SCRIBE_NAME}</b>
              <button
                type="button"
                className="button secondary small"
                title="토론 내용을 Markdown 파일로 남깁니다"
                aria-expanded={editing === "scribe"}
                onClick={() => setEditing((v) => (v === "scribe" ? "" : "scribe"))}
              >
                <FilePenLine size={13} /> 서기 두기
              </button>
            </div>
          )}
          {!d.scribe && editing === "scribe" && (
            <ParticipantEditor
              hostId={d.hostId}
              scribe={{ suggested: debateRecordFile(d.title) }}
              onSave={saveScribe}
              onCancel={() => setEditing("")}
            />
          )}
          {d.scribe && (
            <ScribeCard
              debate={d}
              scribe={d.scribe}
              now={now}
              editing={editing === "scribe"}
              onEdit={() => setEditing((v) => (v === "scribe" ? "" : "scribe"))}
              onSave={saveScribe}
              onRemove={() => void patch({ scribe: null })}
              onSkip={() => void act("/scribe/skip")}
              onRecord={() => void act("/scribe")}
            />
          )}
        </aside>
      </CrewMotion.Provider>
    </div>
  );
}
