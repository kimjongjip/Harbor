import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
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
  type CrewCharacterKind,
} from "./CrewCharacter";
import { DebateTable, gpuText } from "./DebateTable";
import { keepDebate } from "./debate-keep";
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
  type DebateCatalog,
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
const effortText = (effort?: string) =>
  effort ? debateEffortLabel[effort] || effort : "기본 effort";
const providerCharacter: Record<DebateProvider, CrewCharacterKind> = {
  claude: "cat",
  codex: "robot",
  antigravity: "fox",
};
/** Each provider keeps its usual character; a second one of a kind gets another. */
function characters(participants: readonly DebateParticipant[]) {
  const used = new Set<CrewCharacterKind>();
  const result = new Map<string, CrewCharacterKind>();
  for (const p of participants) {
    let kind = providerCharacter[p.provider];
    if (used.has(kind))
      kind = crewCharacters.find((k) => !used.has(k)) || kind;
    used.add(kind);
    result.set(p.id, kind);
  }
  return result;
}
function motionPreference() {
  try {
    return (
      JSON.parse(localStorage.getItem("harbor.crewAppearance") || "{}")
        ?.motion !== false
    );
  } catch {
    return true;
  }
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
      {list && !list.length && (
        <p className="debate-sidebar-hint">
          질문 하나에 여러 AI가 각자 답한 뒤 서로의 답을 읽고 토론합니다.
        </p>
      )}
      {list && !list.length && (
        <button className="debate-sidebar-empty" onClick={onNew} disabled={creating}>
          <Plus size={14} /> 첫 토론방 만들기
        </button>
      )}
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
                  {d.working ? `${d.working}명 답변 중` : debateStatusText(d)}
                </span>
              </span>
              <small>
                {d.participants.map((p) => p.name).join(" · ")}
                {d.topic ? ` · 주제 ${d.topic}` : ""}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const catalogs = new Map<string, Promise<DebateCatalog>>();
function useCatalog(hostId: string, provider: DebateProvider) {
  const [state, setState] = useState<{
    key: string;
    catalog?: DebateCatalog;
    error?: string;
  }>();
  const [refresh, setRefresh] = useState(0);
  const key = hostId + "\0" + provider;
  useEffect(() => {
    if (!hostId) return;
    let active = true;
    let pending = catalogs.get(key);
    if (!pending || refresh) {
      pending = api<{ catalog: DebateCatalog }>(
        `/hosts/${encodeURIComponent(hostId)}/debate-models?provider=${provider}${refresh ? "&refresh=1" : ""}`,
        undefined,
        "GET",
      ).then((r) => r.catalog);
      catalogs.set(key, pending);
      pending.catch(() => catalogs.delete(key));
    }
    setState({ key });
    pending.then(
      (catalog) => active && setState({ key, catalog }),
      (error) => active && setState({ key, error: message(error) }),
    );
    return () => {
      active = false;
    };
  }, [key, refresh]);
  return {
    catalog: state?.key === key ? state.catalog : undefined,
    error: state?.key === key ? state.error : undefined,
    reload: () => setRefresh((n) => n + 1),
  };
}

type Draft = Omit<DebateParticipant, "id"> & { id?: string; file?: string };
/** Adds or edits a participant, or with `scribe` the debate's scribe, or
 * with `moderator` its moderator (AI, model and effort only). */
function ParticipantEditor({
  hostId,
  initial,
  scribe,
  moderator,
  onSave,
  onCancel,
}: {
  hostId: string;
  initial?: Draft;
  scribe?: { suggested: string };
  moderator?: boolean;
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
  const chosen = model
    ? catalog?.models.find((m) => m.id === model)
    : catalog?.models.find((m) => m.isDefault);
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
              placeholder="비워 두면 CLI 기본 모델"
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
            <option value="">
              CLI 기본 모델
              {catalog?.models.find((m) => m.isDefault)
                ? ` · ${catalog.models.find((m) => m.isDefault)!.name}`
                : ""}
            </option>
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
            CLI 기본
            {chosen?.defaultEffort ? ` · ${effortText(chosen.defaultEffort)}` : ""}
          </option>
          {effort && !efforts.includes(effort) && (
            <option value={effort}>{effortText(effort)} · 이 모델에 없음</option>
          )}
          {efforts.map((value) => (
            <option key={value} value={value}>
              {effortText(value)} · {value}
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
          placeholder="없음 · 자유롭게 토론"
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
            aria-describedby={id + "-later"}
            type="checkbox"
            checked={waits}
            onChange={(e) => setAfterOpening(e.target.checked)}
          />
          <span>
            1라운드는 쉬고 2라운드부터 참여
            <small id={id + "-later"}>
              다른 참여자의 첫 답을 읽은 뒤 처음 발언합니다. 허점 찾기·반박 역할에 맞습니다.
              라운드가 1개뿐이거나 모두 이 설정이면 1라운드에 함께 답합니다.
            </small>
          </span>
        </label>
      )}
      {scribe && (
        <p className="debate-editor-note">
          라운드가 끝날 때마다 다음 라운드와 함께 백그라운드에서 이 Markdown 파일을 고쳐 씁니다.
          경로는 토론 폴더 기준이며, 비워 두면 첫 기록 때 위 이름으로 정합니다. 서기는 파일만
          고치고 토론에는 끼어들지 않습니다.
        </p>
      )}
      {moderator && (
        <p className="debate-editor-note">
          사회자는 편을 들지 않고 토론을 이끕니다. 시작 전에는 나와 대화하며 주제를 다듬고, 처음에
          탐색 방향이나 쟁점을 나눠 주고, 라운드마다 상태를 정리하며 다음 라운드 과제를 줍니다.
          질문에서 벗어나거나 정한 조건을 깨거나 근거로 이미 무너진 아이디어는 짚어 바로잡습니다.
          진행 중에는 ‘사회자에게’로 나와 따로 이야기하고, 필요한 것만 참여자에게 전합니다. 더
          할지 정리할지도 정하고, 마지막 정리를 씁니다. 파일은 읽기만 합니다.
        </p>
      )}
      <p className="debate-editor-note" role="status">
        {error
          ? `모델 목록을 확인하지 못했습니다. 모델 ID를 직접 입력할 수 있습니다. (${error})`
          : !catalog
            ? "이 서버의 모델 목록을 확인하는 중…"
            : catalog.verified
              ? `이 서버의 ${debateProviderTool[provider]} 계정에서 모델 ${catalog.models.length}개를 확인했습니다.`
              : catalog.note}
        {provider === "antigravity" &&
          !role &&
          " Gemini는 '모든 권한'일 때만 프로젝트 파일을 열고, 그 밖에는 대화 내용으로 참여합니다."}
        {(catalog || error) && (
          <button type="button" className="debate-link" onClick={reload}>
            <RefreshCw size={11} /> 다시 확인
          </button>
        )}
      </p>
      <div className="debate-editor-actions">
        <button type="submit" className="button primary small" disabled={saving}>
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

/** The small numbers at the bottom of a card. */
function Facts({ items }: { items: [string, string][] }) {
  return (
    <dl className="debate-member-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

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
        <small
          className="debate-member-quiet"
          title="제한 시간은 없습니다. CLI가 끝나거나 오류를 알리거나 연결이 끊기면 바로 표시합니다."
        >
          {status!.activityAt
            ? `${duration(quiet)}째 새 출력 없음 · CLI 실행 중`
            : "아직 출력 없음 · CLI 실행 중"}
        </small>
      )}
      {working && status!.warning && (
        <small className="debate-member-warning" role="status" title={status!.warning}>
          CLI 경고 · {status!.warning}
        </small>
      )}
      {working &&
        status!.gpu?.map((g) => (
          <small
            key={`${g.hostId}-${g.gpu}`}
            className="debate-member-gpu"
            title={g.task ? `실행 중: ${g.task}` : undefined}
          >
            GPU · {gpuText(g)}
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
  // With a moderator, it writes the summary (a summarizer only steps in when
  // the moderator fails).
  const summarizer = !debate.moderator && debate.settings.summarizerId === p.id;
  const summarizing =
    debate.phase === "summary" &&
    (summarizer || (!!debate.moderator && debate.settings.summarizerId === p.id && status?.state === "working"));
  const state = artState(debate, p, asked, now);
  const elapsed =
    status?.startedAt !== undefined ? ` · ${duration(now - status.startedAt)}` : "";
  const working = status?.state === "working";
  const critic = debateCriticStance(p.stance);
  // Sits out the opening round to read the others' first answers.
  const later = !debateOpeningSpeakers(
    debate.participants,
    debate.settings.maxRounds,
  ).includes(p);
  const waiting =
    later && debate.round <= 1 && debate.phase !== "summary" && !working;
  const text =
    working
      ? `${status.activity || (summarizing ? "토론 정리 중" : debate.round <= 1 ? "답변 작성 중" : "의견 검토·작성 중")}${elapsed}`
      : status?.state === "queued"
        ? "차례를 기다리는 중"
        : status?.state === "failed"
          ? `실패 · ${status.error || "답변을 받지 못했습니다"}`
          : waiting && debate.status === "running"
            ? "첫 답을 읽고 2라운드부터 발언"
            : waiting && (debate.status === "draft" || debate.status === "framing")
              ? "준비됨 · 2라운드부터 발언"
              : asked
                ? `질문 받음 · ${askedBy.join(", ")}`
                : status?.state === "done"
                  ? status.position === "settled"
                    ? "합의"
                    : status.position === "question"
                      ? "질문을 남김"
                      : status.position === "open"
                        ? "이견 있음"
                        : "답변함"
                  : debate.status === "draft" || debate.status === "framing"
                    ? "준비됨"
                    : "대기";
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
          <CrewCharacter
            character={character}
            state={state}
            activity={
              summarizing ? "정리 문서 작성" : debate.round <= 1 ? "답변 작성" : "의견 검토"
            }
            leader={summarizing}
            miniature
          />
        </div>
        <div className="debate-member-main">
          <div className="debate-member-head">
            <b>{p.name}</b>
            <span className="debate-member-tool">{debateProviderTool[p.provider]}</span>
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
                title="모델 · effort · 역할"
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
          <div className="debate-member-tags">
            {summarizer && debate.participants.length > 1 && (
              <span className="debate-tag">정리 담당</span>
            )}
            {critic && (
              <span className="debate-tag is-critic" title="2라운드부터 매 라운드 맨 앞에서 다른 참여자의 안을 검토합니다">
                허점 찾기{debate.settings.order === "turns" ? " · 먼저 발언" : ""}
              </span>
            )}
            {later && (
              <span className="debate-tag" title="1라운드는 쉬고 다른 참여자의 첫 답을 읽은 뒤 발언합니다">
                2라운드부터
              </span>
            )}
          </div>
          <div className="debate-member-model">
            {p.model || "기본 모델"} · {effortText(p.effort)}
          </div>
        </div>
      </div>
      {p.stance && <div className="debate-member-stance">역할 · {p.stance}</div>}
      <div className="debate-member-status" data-state={status?.state}>
        <i />
        <span title={text}>{text}</span>
      </div>
      <LiveNotes status={status} now={now} />
      <Facts
        items={[
          ["발언", `${status?.turns || 0}회`],
          ["누적 시간", duration(status?.workedMs || 0)],
          ["글자", (status?.characters || 0).toLocaleString()],
        ]}
      />
      {status?.lastModel && status.lastModel !== p.model && (
        <small className="debate-member-reported" title="CLI가 마지막 답변에서 알려 준 모델">
          CLI 보고 · {status.lastModel}
        </small>
      )}
      {editing && (
        <ParticipantEditor
          hostId={debate.hostId}
          initial={p}
          onSave={onSave}
          onCancel={onEdit}
        />
      )}
    </div>
  );
});

const clock = (at: number) =>
  new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

const explores = (d: Debate) => d.settings.goal === "explore";
const ideates = (d: Debate) => d.settings.goal === "ideate";
/** The room's state; talking with the moderator after a topic is about
 * its results, before the first one it shapes the topic. */
const debateStatusText = (d: Pick<Debate, "status" | "topic">) =>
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
        : ideates(d) && d.round < debateDivergentRounds(d.settings.maxRounds)
          ? `${d.round}라운드 아이디어 풀 정리 중`
          : ideates(d) && d.round === debateDivergentRounds(d.settings.maxRounds)
            ? "검증할 후보 고르는 중"
            : `${d.round}라운드 정리 중`;
}
/** The moderator's opening, by what it does in this room. */
const openingName = (d: Debate) => (explores(d) ? "탐색 방향" : "쟁점 제시");
/** The opening name with its object particle. */
const openingObject = (d: Debate) => (explores(d) ? "탐색 방향을" : "쟁점 제시를");

/** How an "ideate" room runs, shown before its first topic. */
function IdeateSteps({
  debate: d,
  openers,
}: {
  debate: Debate;
  openers: DebateParticipant[];
}) {
  const max = d.settings.maxRounds;
  const generated = debateDivergentRounds(max);
  const later = d.participants.filter((p) => !openers.includes(p)).map((p) => p.name);
  const criticFirst =
    d.settings.order === "turns" && d.participants.some((p) => debateCriticStance(p.stance));
  return (
    <ol>
      {d.moderator && (
        <li>
          <b>주제 다듬기</b> · 생각을 편하게 적어 보내면 사회자가 몇 가지를 묻고 목표·조건·좋은
          답의 기준·답의 형식·이미 나온 것을 담은 주제안을 냅니다. 마음에 들면 그 주제로 시작하고,
          고쳐서 시작할 수도 있습니다. 내가 쓴 글 원문도 함께 전달됩니다.
        </li>
      )}
      <li>
        <b>1라운드 · 각자 아이디어 내기</b> · 참여자 {openers.length}명이 서로의 답을 보지 않고,
        저마다 다른 출발 각도(비용이 드는 곳, 문제 다시 보기, 조건 하나 풀기, 다른 분야에서
        빌려 오기 등)에서 아이디어를 여러 개 떠올린 뒤 가장 서로 다르고 대담한 4~6개를 냅니다.
        아무도 판단하지 않습니다.
        {later.length > 0 && ` ${later.join(", ")}는 2라운드부터 함께 아이디어를 키웁니다.`}
      </li>
      {generated > 1 && (
        <li>
          <b>{generated === 2 ? "2라운드" : "2~3라운드"} · 키우고 비틀기</b> · 남의 아이디어를
          골라 더 강하게 키우거나(메커니즘 추가, 결합) 뒤집고 극단으로 밀어 봅니다. 허점 찾기
          역할도 이때는 함께 아이디어를 냅니다. 비판·실험·질문은 하지 않습니다.
          {d.moderator && " 라운드마다 사회자가 아이디어 풀을 정리하고 누가 무엇을 이어받을지 나눕니다."}
        </li>
      )}
      {max > generated && (
        <li>
          <b>{generated + 1}라운드부터 · 후보 검증</b> ·{" "}
          {d.moderator
            ? "사회자가 아이디어를 두 개씩 비교해 먼저 검증할 후보 3~4개(대담한 안 하나 포함)와 예비 후보를 고릅니다. "
            : "각자 먼저 검증할 아이디어를 고릅니다. "}
          {criticFirst ? "허점 찾기 역할이 매 라운드 맨 앞에서 후보를 검토하고, " : ""}
          참여자가 가장 싼 확인으로 후보를 고치거나 버립니다. 후보가 죽으면 예비 후보를 올립니다.{" "}
          <code>@이름:</code>으로 질문할 수 있습니다.
        </li>
      )}
      <li>
        <b>정리</b> · {d.moderator ? "사회자가" : "정리 담당이"} 검증을 통과한 아이디어 순위,
        검증하지 못한 후보, 조건을 바꾸면 열리는 아이디어, 기각된 이유, 다음 실험을 정리합니다.
        통과한 안이 없어도 아이디어 풀은 남습니다.
      </li>
      {d.moderator && (
        <li>
          <b>정리 뒤</b> · 사회자와 결과를 이야기합니다. 사회자는 토론 전체를 읽고 답하며, 더
          토론할 거리가 생기면 다음 주제안을 냅니다.
        </li>
      )}
    </ol>
  );
}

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
    ? `${status.activity || (status.aside ? "내 말에 답하는 중" : moderatorTask(debate))}${
        status.startedAt !== undefined ? ` · ${duration(now - status.startedAt)}` : ""
      }`
    : status?.state === "failed"
      ? `실패 · ${status.error || "진행하지 못했습니다"}`
      : debate.status === "framing"
        ? framed?.kind === "moderator"
          ? framed.brief
            ? "주제안을 냄 · 내 답을 기다림"
            : "답함 · 내 답을 기다림"
          : debateStatusText(debate)
        : last?.kind === "summary"
          ? "최종 정리를 씀"
          : last?.round === 0
            ? `${openingObject(debate)} 냄 · 1라운드 진행 중`
            : last
              ? `${last.round}라운드 정리 · ${
                  last.decision === "conclude"
                    ? "정리로 넘어감"
                    : last.decision === "continue"
                      ? "다음 라운드로"
                      : "참여자 입장으로 결정"
                }`
              : debate.status === "draft"
                ? "준비됨 · 주제를 함께 다듬고 토론을 엽니다"
                : "대기";
  return (
    <div
      className="debate-member debate-moderator"
      data-provider={moderator.provider}
      data-state={state}
      aria-label={DEBATE_MODERATOR_NAME}
    >
      <div className="debate-member-row">
        <div className="debate-member-stage">
          <CrewCharacter
            character="human"
            state={state}
            activity={working ? moderatorTask(debate) : "토론 진행"}
            leader
            miniature
          />
        </div>
        <div className="debate-member-main">
          <div className="debate-member-head">
            <Gavel size={13} className="debate-moderator-icon" aria-hidden />
            <b>{DEBATE_MODERATOR_NAME}</b>
            <span className="debate-member-tool">{debateProviderTool[moderator.provider]}</span>
            <span className="debate-tag">정리 담당</span>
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
                title="AI · 모델 · effort"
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
          <div className="debate-member-model">
            {moderator.model || "기본 모델"} · {effortText(moderator.effort)}
          </div>
        </div>
      </div>
      <div className="debate-member-status" data-state={status?.state}>
        <i />
        <span title={text}>{text}</span>
      </div>
      <LiveNotes status={status} now={now} />
      <Facts
        items={[
          ["진행", `${status?.turns || 0}회`],
          ["누적 시간", duration(status?.workedMs || 0)],
          ["글자", (status?.characters || 0).toLocaleString()],
        ]}
      />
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
  const text = working
    ? `${status.activity || "기록 작성 중"}${
        status.startedAt !== undefined ? ` · ${duration(now - status.startedAt)}` : ""
      }`
    : status?.state === "failed"
      ? `실패 · ${status.error || "기록하지 못했습니다"}`
      : status?.recordedAt
        ? `${clock(status.recordedAt)}에 기록함${unrecorded ? " · 새 내용 있음" : ""}`
        : unrecorded
          ? "아직 기록 전 · 새 내용 있음"
          : "라운드가 끝나면 기록합니다";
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
            title="AI · 모델 · effort · 기록 파일"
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
      <div className="debate-member-model">
        {scribe.model || "기본 모델"} · {effortText(scribe.effort)}
      </div>
      <div className="debate-scribe-file" title={debate.cwd.replace(/[\\/]+$/, "") + "/" + file}>
        <FileText size={12} aria-hidden /> {file}
        {!scribe.file && <small> · 첫 기록 때 정해짐</small>}
      </div>
      <div className="debate-member-status" data-state={status?.state}>
        <i />
        <span title={text}>{text}</span>
      </div>
      <LiveNotes status={status} now={now} />
      {!working && status?.note && (
        <small className="debate-member-reported" title="서기가 남긴 마지막 기록 메모">
          {status.note}
        </small>
      )}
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
  const goal = s.goal || "decide";
  const generated = debateDivergentRounds(s.maxRounds);
  return (
    <div className="debate-settings" aria-label="진행 설정">
      <label>
        목표
        <select
          aria-label="토론 목표"
          value={goal}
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
              {n === 1 ? "1 · 각자 답변만" : `${n}라운드`}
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
          <option value="turns">차례로 · 대화처럼</option>
          <option value="parallel">동시에 · 빠르게</option>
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
      <p>
        {goal === "ideate"
          ? `아이디어 발산·검증: 처음 ${generated}라운드는 판단 없이 아이디어만 냅니다. 각자 다른 각도에서 여러 개를 떠올려 가장 서로 다르고 대담한 것을 내고${generated > 1 ? ", 이어서 남의 아이디어를 키우고 비틉니다" : ""}. ${s.maxRounds > generated ? `그다음 ${debate.moderator ? "사회자가 아이디어를 두 개씩 비교해 검증할 후보와 예비 후보를 고르고, " : ""}${generated + 1}라운드부터 후보를 검증합니다. ` : ""}정리에는 검증하지 못한 후보와 조건을 바꾸면 열리는 아이디어도 남습니다. `
          : goal === "explore"
            ? "아이디어 탐색: 참여자마다 다른 방향에서 아이디어를 2~3개씩 내고, 라운드마다 검토해 고치거나 합치거나 버립니다. 사회자는 아이디어 보드로 상태를 정리하고, 마지막에 순위와 다음 실험을 정리합니다. "
            : "결론 내기: 서로의 답을 검토하며 하나의 결론으로 좁히고, 마지막에 결론·합의·남은 이견을 정리합니다. "}
        {debate.moderator
          ? goal === "ideate"
            ? "사회자가 있으면 질문을 보내기 전에 사회자와 주제를 다듬을 수 있습니다. 아이디어를 내는 라운드가 끝날 때마다 사회자가 아이디어 풀을 정리하고 누가 무엇을 이어받을지 나누며, 검증 라운드부터는 다음 과제를 주고 더 할지 정리할지 정합니다."
            : "사회자가 있으면 질문을 보내기 전에 사회자와 주제를 다듬을 수 있습니다. 첫 라운드는 서로의 답을 보지 않고 동시에 답하며, 서로에게 질문하지 않습니다. 라운드가 끝날 때마다 사회자가 다음 라운드 과제를 주고 더 할지 정리할지 정합니다."
          : goal === "ideate"
            ? "첫 라운드는 서로의 답을 보지 않고 각자 답합니다. 아이디어를 내는 라운드에서는 질문·비판·실험을 하지 않고, 검증 라운드에서 서로 반박·질문하며 모두 합의하면 남은 라운드를 건너뛰고 정리합니다."
            : "첫 라운드는 서로의 답을 보지 않고 동시에 답하며, 서로에게 질문하지 않습니다. 이후 라운드에서 서로의 답을 읽고 반박·질문하며, 모두 합의하면 남은 라운드를 건너뛰고 정리합니다."}{" "}
        {s.order === "turns"
          ? goal === "ideate"
            ? "허점 찾기 역할은 아이디어를 내는 라운드에서는 함께 아이디어를 키우고, 검증 라운드부터 매 라운드 맨 앞에 말해 지적에 대한 답과 보완이 같은 라운드 안에서 나옵니다."
            : "허점 찾기 역할은 2라운드부터 매 라운드 맨 앞에 말해, 지적에 대한 답과 보완이 같은 라운드 안에서 나옵니다. 마지막 라운드에서는 그 라운드에 아직 발언하지 않은 참여자에게만 질문합니다."
          : ""}{" "}
        {s.files === "full"
          ? "모든 권한이면 참여자가 토론 폴더에서 파일을 고치고 명령·시뮬레이터를 실행할 수 있습니다. 1라운드는 동시에 답하므로 같은 파일을 함께 고칠 수 있으니, 맡길 일을 질문에서 나눠 주세요. 참여자가 Harbor에 등록된 서버의 GPU를 쓰면 어느 서버 몇 번 GPU인지 보여 줍니다."
          : s.files === "read"
            ? "Claude·Codex는 파일을 읽기만 하며 수정·명령 실행은 하지 않습니다. Gemini는 대화 내용으로 참여합니다."
            : "참여자는 파일을 열지 않고 대화 내용만으로 답합니다."}
      </p>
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
          {open ? "접기" : `전체 보기 · ${text.length.toLocaleString()}자`}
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
  next,
  onBegin,
}: {
  brief: string;
  active: boolean;
  /** Proposed while talking over a finished topic: it starts the next one. */
  next?: boolean;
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
      <header>
        <b>주제안</b>
        {active ? (
          <small>
            {next
              ? "다음 주제로 토론합니다. 참여자는 지난 토론에 이어 이 주제안과 이 대화에서 내가 쓴 글 원문을 받습니다."
              : "토론을 시작하면 이 주제안과 내가 쓴 글 원문이 함께 참여자에게 갑니다."}
          </small>
        ) : (
          <small>이전 주제안</small>
        )}
      </header>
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
  const criticsFirst = critics.size > 0 && debate.settings.order === "turns";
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
            {m.topic > 1 ? "결과 이야기" : "주제 다듬기"} · 사회자와 대화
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
          {m.round}라운드 ·{" "}
          {ideates(debate)
            ? debateIdeaStage(debate.settings.maxRounds, m.round) === "verify" && criticsFirst
              ? "후보 검증 · 허점 찾기 먼저, 이어서 확인·보완"
              : debateIdeaStageLabel[debateIdeaStage(debate.settings.maxRounds, m.round)]
            : m.round === 1
            ? explores(debate)
              ? "각자 아이디어 내기"
              : "서로 보지 않고 각자 답변"
            : criticsFirst
              ? "허점 찾기 먼저, 이어서 답변·보완"
              : "서로의 답을 읽고 토론"}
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
  // After the summary the user can talk the results over with the moderator.
  const talk =
    debate.status === "done" && !!moderator && debate.messages.at(-1)?.kind === "summary";
  return (
    <>
      {rows}
      {talk && (
        <p className="debate-notice">
          정리를 두고 궁금한 점은 아래에서 사회자와 이야기할 수 있습니다. 더 토론할 거리가 생기면
          사회자가 다음 주제안을 냅니다.
        </p>
      )}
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
              ? `가 ${openingObject(debate)} 쓰는 중`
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
              {status?.activity ? ` · ${status.activity}` : ""}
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
  const meta = [m.model, m.ms !== undefined ? duration(m.ms) : undefined].filter(Boolean);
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
          <b>{user ? "나 → 사회자" : DEBATE_MODERATOR_NAME}</b>
          <span className="debate-tag is-aside">
            {user ? "사회자에게만 · 참여자는 못 봄" : "나에게 답"}
          </span>
          {meta.length > 0 && <span className="debate-meta">{meta.join(" · ")}</span>}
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
          {!user && (
            <span className="debate-tag">{m.topic > 1 ? "결과 이야기" : "주제 다듬기"}</span>
          )}
          {m.ms !== undefined && <span className="debate-meta">{duration(m.ms)}</span>}
        </header>
        {user ? <LongText text={m.text} /> : <Markdown text={m.text} />}
        {m.brief && (
          <BriefCard
            brief={m.brief}
            active={active}
            next={m.topic > 1}
            onBegin={onBegin}
          />
        )}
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
  const meta = [
    provider ? debateProviderTool[provider] : undefined,
    m.model,
    m.effort ? effortText(m.effort) : undefined,
    m.ms !== undefined ? duration(m.ms) : undefined,
  ].filter(Boolean);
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
            <span className="debate-tag">
              {question ? (m.framed ? "사회자와 다듬은 주제" : "내 질문") : "끼어들기"}
            </span>
          </header>
          <LongText text={brief} />
          {original !== undefined && (
            <details className="debate-original">
              <summary>내가 쓴 글 원문 · {original.length.toLocaleString()}자 · 함께 전달됨</summary>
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
          {m.kind === "summary" && <span className="debate-tag">정리</span>}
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
          {meta.length > 0 && <span className="debate-meta">{meta.join(" · ")}</span>}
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
                GPU · {gpuText(g)}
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
  const [motion] = useState(motionPreference);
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
          <p>
            질문 하나를 Claude·Codex·Gemini 같은 여러 AI에게 동시에 묻고, 서로의 답을
            읽고 반박·질문하며 토론하게 합니다. AI마다 모델과 effort를 따로 정할 수
            있습니다.
          </p>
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
        <p className="muted">토론방을 불러오는 중…</p>
      </div>
    );
  const d = current;
  const openers = debateOpeningSpeakers(d.participants, d.settings.maxRounds);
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
      : "사회자에게만 보냅니다 · 참여자는 보지 못하고, 사회자가 답한 뒤 토론 방향을 바꿀 내용만 정리해 참여자에게 전합니다"
    : live
    ? "끼어들기 · 모든 참여자에게 보이고 다음 차례부터 반영됩니다. @이름: 으로 한 AI에게 물을 수 있습니다"
    : framing
      ? chairBusy || framingWait
        ? "사회자가 답하는 중입니다…"
        : d.topic
          ? "사회자와 이어서 이야기하세요. 사회자가 낸 주제안으로 다음 토론을 시작하거나 ‘한 라운드 더’로 이 주제를 이어갈 수 있습니다"
          : "사회자에게 답하거나 고칠 점을 적어 보내세요. 주제안이 마음에 들면 위에서 ‘이 주제로 토론 시작’을 누르세요"
      : shaping
        ? d.status === "draft"
          ? "다루고 싶은 주제나 아이디어를 편하게 적어 보내세요. 사회자가 질문하며 토론 주제를 함께 다듬습니다. Enter 보내기 · Shift+Enter 줄바꿈"
          : "결과를 두고 사회자와 이야기하세요. 궁금한 점, 아이디어를 어떻게 해 볼지, 정리에서 틀린 점을 물으면 토론 내용을 바탕으로 답합니다. 다음 주제를 적어도 됩니다"
        : d.status === "draft"
          ? "토론할 질문을 입력하세요. Enter로 시작, Shift+Enter로 줄바꿈"
          : "이어서 질문하면 새 주제로 다시 토론합니다";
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
              {stage ? ` · ${stage}` : framing && chairBusy ? " · 사회자 답하는 중" : ""}
            </span>
            <span className="debate-goal" title="진행 설정에서 바꿀 수 있습니다">
              {debateGoalLabel[d.settings.goal || "decide"]}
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
            <span className="debate-where-note">
              {d.settings.files === "full"
                ? "모든 권한 · 파일 수정·명령 실행"
                : d.settings.files === "read"
                  ? "Claude·Codex가 읽기만 할 수 있음"
                  : "파일 없이 대화로만"}
              {" · "}
              {d.settings.order === "turns" ? "차례로 발언" : "동시에 발언"}
              {" · "}
              {d.settings.progress === "step" ? "라운드마다 확인" : "자동 진행"}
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
          {!d.messages.length && (
            <div className="debate-intro">
              <h3>질문을 던져 토론을 시작하세요</h3>
              {ideates(d) ? (
                <IdeateSteps debate={d} openers={openers} />
              ) : (
              <ol>
                {d.moderator && (
                  <>
                    <li>
                      <b>주제 다듬기</b> · 생각을 편하게 적어 보내면 사회자가 몇 가지를 묻고
                      목표·조건·좋은 답의 기준·답의 형식을 담은 주제안을 냅니다. 마음에 들면 그
                      주제로 시작하고, 고쳐서 시작할 수도 있습니다. 내가 쓴 글 원문도 함께 전달됩니다.
                    </li>
                    <li>
                      <b>시작</b> ·{" "}
                      {explores(d)
                        ? "사회자가 참여자마다 다른 탐색 방향을 나눠 줍니다."
                        : "사회자가 답을 가를 쟁점과 그것을 판가름할 근거를 정리합니다."}
                    </li>
                  </>
                )}
                <li>
                  <b>1라운드</b> · 참여자 {openers.length}명이 서로의 답을 보지 않고 각자
                  답합니다.
                  {openers.length < d.participants.length &&
                    ` ${d.participants
                      .filter((p) => !openers.includes(p))
                      .map((p) => p.name)
                      .join(", ")}는 이 첫 답을 읽고 2라운드부터 발언합니다.`}
                </li>
                <li>
                  <b>2라운드부터</b> ·{" "}
                  {d.settings.order === "turns" &&
                  d.participants.some((p) => debateCriticStance(p.stance))
                    ? "허점 찾기 역할이 매 라운드 맨 앞에서 안을 하나씩 검토하고, 나머지가 그 지적에 답하며 안을 고치거나 합치거나 버립니다. "
                    : "서로의 답을 읽고 반박하거나 보완합니다. "}
                  <code>@이름:</code>으로 질문하면 질문받은 AI가 먼저 답합니다. 1라운드에는 서로에게
                  질문하지 않습니다.
                </li>
                {d.moderator ? (
                  <>
                    <li>
                      <b>라운드마다</b> ·{" "}
                      {explores(d)
                        ? "사회자가 아이디어 보드(유망·보완 중·보류·기각)로 상태를 정리하고, 다음 라운드 과제를 줍니다."
                        : "사회자가 입장을 요약하고, 반복·주제 이탈·근거 없는 동의를 짚고, 다음 라운드 과제를 줍니다."}{" "}
                      질문에서 벗어나거나 조건을 깨거나 근거로 무너진 아이디어는 ‘바로잡기’로 짚습니다.
                      더 할지 정리할지도 사회자가 정합니다.
                    </li>
                    <li>
                      <b>진행 중</b> · 아래에서 ‘전체에게’는 모든 참여자에게 끼어들고, ‘사회자에게’는
                      사회자와만 이야기합니다. 사회자가 답하고, 토론 방향을 바꿀 내용만 정리해
                      참여자에게 전합니다.
                    </li>
                    <li>
                      <b>정리</b> ·{" "}
                      {explores(d)
                        ? "사회자가 유망한 아이디어 순위, 보완하면 살아날 아이디어, 기각된 이유, 다음에 해 볼 실험을 정리합니다."
                        : "사회자가 결론·합의·남은 이견을 정리합니다."}
                    </li>
                    <li>
                      <b>정리 뒤</b> · 사회자와 결과를 이야기합니다. 사회자는 토론 전체를 읽고 답하며,
                      더 토론할 거리가 생기면 다음 주제안을 냅니다.
                    </li>
                  </>
                ) : (
                  <li>
                    <b>정리</b> · 모두 합의하거나 라운드가 끝나면 정리 담당이 결론·합의·이견을
                    정리합니다.
                  </li>
                )}
              </ol>
              )}
              <p>
                오른쪽에서 참여자를 추가하거나 AI마다 모델·effort·역할을 바꿀 수 있습니다. 진행 중에도
                아래 입력칸으로 끼어들 수 있고, 사회자가 있으면 사회자에게만 따로 말할 수도 있습니다.
              </p>
            </div>
          )}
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
                {toChair ? "사회자에게" : "끼어들기"}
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
      <aside
        className="debate-cast"
        aria-label="토론 참여자"
        data-motion={visible && motion ? "on" : "off"}
        style={{ "--crew-scale": 1 } as CSSProperties}
      >
        <DebateTable debate={d} motion={visible && motion} />
        <div className="debate-cast-heading debate-moderator-heading">
          <b>
            {DEBATE_MODERATOR_NAME} <small>{d.moderator ? "진행·정리" : "없음"}</small>
          </b>
          {!d.moderator && (
            <button
              type="button"
              className="button secondary small"
              aria-expanded={editing === "moderator"}
              onClick={() => setEditing((v) => (v === "moderator" ? "" : "moderator"))}
            >
              <Gavel size={13} /> 사회자 두기
            </button>
          )}
        </div>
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
        {!d.moderator && editing !== "moderator" && (
          <p className="debate-cast-note">
            사회자를 두면 시작 전에 함께 주제를 다듬고, 라운드마다 입장을 요약하고 다음 과제를
            주며, 마지막 정리를 씁니다.
          </p>
        )}
        <div className="debate-cast-heading">
          <b>
            참여자 <small>{d.participants.length}명</small>
          </b>
          <button
            type="button"
            className="button secondary small"
            disabled={d.participants.length >= DEBATE_MAX_PARTICIPANTS}
            aria-expanded={adding}
            onClick={() => setAdding((v) => !v)}
          >
            <Plus size={13} /> 참여자 추가
          </button>
        </div>
        {adding && (
          <ParticipantEditor
            hostId={d.hostId}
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
        {d.participants.length >= DEBATE_MAX_PARTICIPANTS && (
          <p className="debate-cast-note">참여자는 {DEBATE_MAX_PARTICIPANTS}명까지입니다.</p>
        )}
        <div className="debate-cast-heading debate-scribe-heading">
          <b>
            {DEBATE_SCRIBE_NAME} <small>{d.scribe ? "Markdown 기록" : "없음"}</small>
          </b>
          {!d.scribe && (
            <button
              type="button"
              className="button secondary small"
              aria-expanded={editing === "scribe"}
              onClick={() => setEditing((v) => (v === "scribe" ? "" : "scribe"))}
            >
              <FilePenLine size={13} /> 서기 두기
            </button>
          )}
        </div>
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
        {!d.scribe && editing !== "scribe" && (
          <p className="debate-cast-note">
            서기를 두면 라운드마다 누가 어떤 의견을 냈는지 토론 폴더의 Markdown 문서로 남깁니다.
          </p>
        )}
        <p className="debate-cast-note">
          참여자 설정은 다음 차례부터 적용됩니다. 각 답변은 CLI를 한 번씩 실행해 받으며, 터미널이나
          기존 대화에는 입력하지 않습니다.
        </p>
      </aside>
    </div>
  );
}
