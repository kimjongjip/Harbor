import { useEffect, useState } from "react";
import { ExternalLink, Play, Send } from "lucide-react";
import { providerName } from "../shared/agent-provider";
import type { AppState } from "../shared/types";
import type {
  ResearchLab,
  ResearchLabView,
  ResearchConversation,
  ResearchEffort,
  ResearchPlanRequest,
} from "../shared/research";
import { api } from "./api";
import { insertTerminalDraft } from "./terminalDraft";
import { writeLocalClipboard } from "./terminalSelection";
import { Modal } from "./Dialogs";
import { researchEffortsFor } from "../shared/research";
import { ResearchSettingsFields, settingsLine } from "./ResearchSettings";

const criteriaFor = {
  ideas: [
    "서로 다른 접근을 비교하고 추천 이유를 설명한다",
    "가정·한계와 검증할 다음 단계를 정리한다",
  ],
  code: ["요구한 동작을 구현한다", "관련 검증 결과와 변경 위치를 기록한다"],
  research: [
    "질문에 대한 근거와 재현 가능한 결과를 제시한다",
    "한계와 남은 불확실성을 명시한다",
  ],
};
function available(state: AppState) {
  return state.terminals.filter(
    (t) =>
      !t.exited &&
      !!t.agentKind &&
      !state.researchLabs?.some(
        (l) =>
          l.status !== "completed" &&
          l.participants.some((p) => p.terminalId === t.id),
      ),
  );
}

type Participant = ResearchLabView["participants"][number];
const connectionWords: Partial<Record<Participant["connection"], string>> = {
  connecting: "연결 중",
  offline: "연결 종료",
  changed: "대화가 바뀜",
};
const activityWords = { waiting: "승인 대기", working: "작업 중", idle: "" };

/** One AI of the work: where it runs and what it does. Opens its terminal. */
export function ResearchParticipantRow({
  state,
  lab,
  participant: p,
  onOpen,
}: {
  state: AppState;
  lab: ResearchLabView;
  participant: Participant;
  onOpen(id: string): void;
}) {
  const facts = [
    state.hosts.find((h) => h.id === (p.hostId || lab.hostId))?.name,
    connectionWords[p.connection] || (p.activity && activityWords[p.activity]),
  ];
  return (
    <button
      className="research-participant"
      title={settingsLine(p.settings) || undefined}
      onClick={() => onOpen(p.terminalId)}
    >
      <span className={`research-dot ${p.connection}`} />
      <span>
        <b>{p.name}</b>
        <small>{facts.filter(Boolean).join(" · ")}</small>
      </span>
      <ExternalLink size={13} />
    </button>
  );
}

export function PreparationPanel({
  state,
  lab,
  onOpen,
  onStarted,
  onRemove,
  onError,
}: {
  state: AppState;
  lab: ResearchLabView;
  onOpen(id: string): void;
  onStarted(lab: ResearchLab): void;
  onRemove(): void;
  onError(message: string): void;
}) {
  const [editing, setEditing] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [reopened, setReopened] = useState<string[]>([]);
  const [insertedRequest, setInsertedRequest] = useState("");
  const [planError, setPlanError] = useState("");
  const lead = lab.participants[0];
  const connected = ["automatic", "boundary", "manual"].includes(
    lead.connection,
  );
  const planPrompt = `Harbor 공동 작업 ${JSON.stringify(lab.id)}의 작업 계획을 지금까지의 대화로 정리해줘. harbor_lab_context로 이 공동 작업을 확인한 뒤 harbor_lab_plan에 목표, 작업 종류, 완료 기준과 배경·결정을 저장해줘. 계획만 저장하고 공동 작업은 아직 시작하지 마.`;
  function insertPlanRequest(messageId: string) {
    if (insertedRequest === messageId) {
      setNotice(
        "이미 입력칸에 넣었습니다. 지웠다면 요청문을 복사해 붙여넣으세요.",
      );
      return;
    }
    insertTerminalDraft({
      terminalId: lead.terminalId,
      sessionId: lead.sessionId || "",
      text: planPrompt,
    });
    setInsertedRequest(messageId);
    setNotice("");
  }
  useEffect(() => {
    setNotice("");
    setReopened([]);
    setInsertedRequest("");
    setPlanError("");
    setEditing(false);
  }, [lab.id]);
  const saved = lab.planRequest?.state === "saved";
  // It takes nothing by itself.
  const byHand = !saved && ["manual", "boundary"].includes(lead.connection);
  return (
    <div className="research-preparation">
      <ResearchParticipantRow
        state={state}
        lab={lab}
        participant={lead}
        onOpen={onOpen}
      />
      {!connected && lead.sessionId && (
        <div className="research-controls">
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api<{ terminalIds: string[] }>(
                  `/research/${lab.id}/reopen`,
                  {},
                );
                setReopened(r.terminalIds);
                r.terminalIds.forEach(onOpen);
              } catch (e) {
                onError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            원래 대화 다시 열기
          </button>
          {reopened.length === 1 && (
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api(`/research/${lab.id}/rebind`, {
                    terminalIds: reopened,
                  });
                  setReopened([]);
                } catch (e) {
                  onError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              연결 확인
            </button>
          )}
        </div>
      )}
      {lab.attention && (
        <p className="research-attention" role="alert">
          {lab.attention}
        </p>
      )}
      <button
        className="research-details-button"
        disabled={busy || !connected}
        onClick={async () => {
          setBusy(true);
          setPlanError("");
          setNotice("");
          try {
            const request = await api<ResearchPlanRequest>(
              `/research/${lab.id}/plan-request`,
              {},
            );
            await onOpen(lead.terminalId);
            if (
              lead.connection === "manual" ||
              (lead.connection === "boundary" && lead.activity !== "working")
            )
              insertPlanRequest(request.messageId);
          } catch (e) {
            setPlanError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Send size={14} /> 대화로 계획 정리
      </button>
      {lab.planRequest && (
        <section
          className="research-plan-status"
          aria-label="계획 정리 요청 상태"
          role="status"
        >
          <b>{saved ? "계획 저장 완료" : "계획 기다림"}</b>
          {byHand && lab.planRequest.state !== "consumed" && (
            <p>요청문을 입력칸에 넣고 Enter로 보내세요.</p>
          )}
          {byHand && (
            <div className="research-controls">
              <button
                type="button"
                disabled={busy || insertedRequest === lab.planRequest.messageId}
                onClick={async () => {
                  setPlanError("");
                  try {
                    await onOpen(lead.terminalId);
                    insertPlanRequest(lab.planRequest!.messageId);
                  } catch (e) {
                    setPlanError((e as Error).message);
                  }
                }}
              >
                {insertedRequest === lab.planRequest.messageId
                  ? "입력에 추가됨 · Enter로 전송"
                  : "계획 요청문 입력에 추가"}
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await writeLocalClipboard(planPrompt);
                    setNotice("복사했습니다.");
                  } catch (e) {
                    setPlanError((e as Error).message);
                  }
                }}
              >
                요청문 복사
              </button>
            </div>
          )}
        </section>
      )}
      {planError && (
        <p className="research-attention" role="alert">
          {planError}
        </p>
      )}
      {notice && (
        <p className="research-caption" role="status">
          {notice}
        </p>
      )}
      {lab.proposal && (
        <div className="research-proposal">
          <b>준비한 계획</b>
          <p>{lab.proposal.goal}</p>
          <ul>
            {lab.proposal.criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <button
        className="research-details-button primary"
        disabled={busy}
        onClick={() => setEditing(true)}
      >
        <Play size={14} />{" "}
        {lab.proposal
          ? "계획 확인 · 공동 작업 시작"
          : "직접 계획 작성 · 공동 작업 시작"}
      </button>
      <button
        className="research-details-button subtle"
        disabled={busy}
        onClick={onRemove}
      >
        공동 작업 기록 삭제
      </button>
      {editing && (
        <StartResearchDialog
          state={state}
          lab={lab}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setNotice("계획을 저장했습니다.");
          }}
          onStarted={(started) => {
            setEditing(false);
            onStarted(started);
          }}
        />
      )}
    </div>
  );
}

function StartResearchDialog({
  state,
  lab,
  onClose,
  onStarted,
  onSaved,
}: {
  state: AppState;
  lab: ResearchLabView;
  onClose(): void;
  onStarted(lab: ResearchLab): void;
  onSaved(): void;
}) {
  const [goal, setGoal] = useState(lab.proposal?.goal || ""),
    [kind, setKind] = useState(lab.proposal?.kind || "ideas");
  const [criteria, setCriteria] = useState(
    (lab.proposal?.criteria || criteriaFor.ideas).join("\n"),
  );
  const [context, setContext] = useState(lab.proposal?.context || ""),
    [revision, setRevision] = useState(lab.revision);
  const [mode, setMode] = useState("new"),
    [partnerKind, setPartnerKind] = useState<
      import("../shared/agent-provider").AgentProvider
    >(lab.participants[0].kind === "claude" ? "codex" : "claude");
  const [partnerModel, setPartnerModel] = useState("");
  const [partnerEffort, setPartnerEffort] = useState<ResearchEffort>(
    lab.effort,
  );
  const [partnerHostId, setPartnerHostId] = useState(lab.hostId),
    [partnerCwd, setPartnerCwd] = useState(lab.cwd),
    [partnerTerminalId, setPartnerTerminalId] = useState("");
  const [snapshot, setSnapshot] = useState<ResearchConversation>(),
    [contextError, setContextError] = useState("");
  const [manualContext, setManualContext] = useState(false),
    [loading, setLoading] = useState(true);
  const [contextAttempt, setContextAttempt] = useState(0);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const sessions = available(state),
    stale = revision !== lab.revision;
  const partnerSettings = settingsLine(
    sessions.find((t) => t.id === partnerTerminalId)?.researchSettings,
  );
  const connected = ["automatic", "boundary", "manual"].includes(
    lab.participants[0].connection,
  );
  useEffect(() => {
    let active = true;
    setLoading(true);
    setSnapshot(undefined);
    setContextError("");
    api<ResearchConversation>(
      `/research/${lab.id}/preparation-context`,
      undefined,
      "GET",
    )
      .then((value) => {
        if (active) setSnapshot(value);
      })
      .catch((e) => {
        if (active) setContextError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [lab.id, contextAttempt]);
  const payload = () => ({
    goal,
    kind,
    criteria: criteria
      .split("\n")
      .map((c) => c.trim())
      .filter(Boolean),
    context,
    revision,
  });
  const criteriaLines = payload().criteria;
  const planIssue = !goal.trim()
    ? "‘지금 두 AI에게 맡길 일’을 입력하세요."
    : !criteriaLines.length
      ? "완료 기준을 한 줄 이상 입력하세요."
      : criteriaLines.length > 12
        ? "완료 기준은 최대 12개까지 입력할 수 있습니다."
        : criteriaLines.some((line) => line.length > 1000)
          ? "각 완료 기준은 1,000자 이내로 입력하세요."
          : "";
  const startIssue = stale
    ? "계획이 바뀌었습니다. ‘최신 계획 가져오기’로 확인하세요."
    : !connected
      ? "원래 주 대화를 다시 연결하면 공동 작업을 시작할 수 있습니다."
      : planIssue ||
        (lab.participants[0].activity === "working"
          ? "주 대화의 답변이 끝난 뒤 시작할 수 있습니다."
          : mode === "existing" && !partnerTerminalId
            ? "참여할 추가 AI 대화를 선택하세요."
            : mode === "new" && !partnerHostId
              ? "추가 AI 실행 서버를 선택하세요."
              : mode === "new" &&
                  (partnerHostId !== lab.hostId || kind === "code") &&
                  !partnerCwd.trim()
                ? "추가 AI 서버의 프로젝트 폴더를 입력하세요."
                : !manualContext && loading
                  ? "대화 기록을 불러오는 중…"
                  : !manualContext && !snapshot
                    ? "대화 기록을 다시 불러오거나, ‘대화 기록 대신 위에 작성한 배경만 공유’를 선택하고 배경을 입력하세요."
                    : manualContext && !context.trim()
                      ? "대화 기록 대신 공유할 배경·결정·조건을 입력하세요."
                      : "");
  return (
    <Modal title="공동 작업 준비" onClose={onClose} wide>
      <form
        className="research-create research-start-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          if (startIssue) {
            setError(startIssue);
            return;
          }
          setBusy(true);
          setError("");
          try {
            onStarted(
              await api<ResearchLab>(`/research/${lab.id}/start`, {
                ...payload(),
                manualContext,
                partnerKind,
                ...(mode === "existing"
                  ? { partnerTerminalId }
                  : { partnerHostId, partnerCwd }),
                ...(mode === "new"
                  ? {
                      partnerSettings: {
                        model: partnerModel,
                        effort: partnerEffort,
                      },
                    }
                  : {}),
              }),
            );
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {stale && (
          <div className="research-attention" role="alert">
            대화에서 계획이 바뀌었습니다.
            <button
              type="button"
              onClick={() => {
                setGoal(lab.proposal?.goal || "");
                setKind(lab.proposal?.kind || "ideas");
                setCriteria(
                  (lab.proposal?.criteria || criteriaFor.ideas).join("\n"),
                );
                setContext(lab.proposal?.context || "");
                setRevision(lab.revision);
              }}
            >
              최신 계획 가져오기
            </button>
          </div>
        )}
        <div className="research-plan-fields">
          <label>
            지금 두 AI에게 맡길 일{" "}
            <textarea
              required
              rows={6}
              value={goal}
              maxLength={8000}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <label>
            작업 종류{" "}
            <select
              value={kind}
              onChange={(e) => {
                const next = e.target.value as typeof kind;
                setKind(next);
                setCriteria(criteriaFor[next].join("\n"));
              }}
            >
              <option value="ideas">아이디어 생성·검토</option>
              <option value="research">조사·실험</option>
              <option value="code">코드 수정·평가</option>
            </select>
          </label>
          <label>
            공유할 배경 · 결정 · 조건{" "}
            <textarea
              rows={4}
              value={context}
              maxLength={16000}
              onChange={(e) => setContext(e.target.value)}
            />
          </label>
          <label>
            완료 기준 · 한 줄에 하나{" "}
            <textarea
              required
              rows={3}
              value={criteria}
              maxLength={12000}
              onChange={(e) => setCriteria(e.target.value)}
            />
          </label>
        </div>
        <div className="research-partner-fields">
          <div className="research-proposal">
            <b>주 대화 유지</b>
            <p>{lab.participants[0].name}</p>
            <small>
              {state.hosts.find((h) => h.id === lab.hostId)?.name} ·{" "}
              {providerName(lab.participants[0].kind)}
            </small>
          </div>
          <label>
            추가 AI{" "}
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="new">새 AI 참여시키기</option>
              <option value="existing" disabled={!sessions.length}>
                열려 있는 다른 대화 선택
              </option>
            </select>
          </label>
          {mode === "existing" ? (
            <>
              <label>
                참여할 대화{" "}
                <select
                  required
                  value={partnerTerminalId}
                  onChange={(e) => setPartnerTerminalId(e.target.value)}
                >
                  <option value="">대화 선택</option>
                  {sessions.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ·{" "}
                      {state.hosts.find((h) => h.id === t.hostId)?.name}
                    </option>
                  ))}
                </select>
              </label>
              {partnerSettings && (
                <p className="research-caption">{partnerSettings}</p>
              )}
            </>
          ) : (
            <>
              <label>
                AI 종류{" "}
                <select
                  value={partnerKind}
                  onChange={(e) => {
                    const next = e.target.value as typeof partnerKind;
                    setPartnerKind(next);
                    setPartnerModel("");
                    if (!researchEffortsFor(next).includes(partnerEffort))
                      setPartnerEffort("low");
                  }}
                >
                  <option value="codex">Codex</option>
                  <option value="claude">Claude</option>
                  {partnerHostId === "local" && (
                    <option value="antigravity">Antigravity</option>
                  )}
                </select>
              </label>
              <ResearchSettingsFields
                kind={partnerKind}
                hostId={partnerHostId}
                label="추가 AI"
                model={partnerModel}
                effort={partnerEffort}
                onModel={setPartnerModel}
                onEffort={setPartnerEffort}
              />
              <label>
                추가 AI 실행 서버{" "}
                <select
                  value={partnerHostId}
                  onChange={(e) => {
                    setPartnerHostId(e.target.value);
                    if (
                      partnerKind === "antigravity" &&
                      e.target.value !== "local"
                    )
                      setPartnerKind("claude");
                    setPartnerCwd(
                      e.target.value === lab.hostId
                        ? lab.cwd
                        : state.hosts.find((h) => h.id === e.target.value)
                            ?.defaultCwd || "~",
                    );
                  }}
                >
                  {state.hosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
              </label>
              {(partnerHostId !== lab.hostId || kind === "code") && (
                <label>
                  추가 AI 서버의 프로젝트 폴더{" "}
                  <input
                    required
                    value={partnerCwd}
                    onChange={(e) => setPartnerCwd(e.target.value)}
                  />
                </label>
              )}
            </>
          )}
          <details className="research-conversation-preview">
            <summary>주 대화 기록 공유{loading && " · 불러오는 중…"}</summary>
            <p className="research-caption">최근 32,000자까지 전달합니다.</p>
            {snapshot && <pre>{snapshot.text}</pre>}
          </details>
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => setContextAttempt((n) => n + 1)}
          >
            대화 기록 다시 불러오기
          </button>
          {!loading && contextError && (
            <p className="research-attention">{contextError}</p>
          )}
          <label className="research-checkbox">
            <input
              type="checkbox"
              checked={manualContext}
              onChange={(e) => setManualContext(e.target.checked)}
            />{" "}
            대화 기록 대신 위에 작성한 배경만 공유
          </label>
          {kind === "code" && (
            <p className="research-caption">
              {mode === "new"
                ? "추가 AI는 Git 사본에서 따로 고칩니다."
                : "두 대화의 작업 폴더가 서로 달라야 합니다."}
            </p>
          )}
        </div>
        <div className="research-controls research-plan-footer">
          {error && (
            <p className="research-attention" role="alert">
              {error}
            </p>
          )}
          {startIssue && (
            <p className="research-start-reason" role="status">
              {startIssue}
            </p>
          )}
          <button type="button" disabled={busy} onClick={onClose}>
            계속 대화하기
          </button>
          <button
            type="button"
            disabled={busy || stale}
            onClick={async () => {
              if (planIssue) {
                setError(planIssue);
                return;
              }
              setBusy(true);
              setError("");
              try {
                await api(`/research/${lab.id}/proposal`, payload());
                onSaved();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            계획만 저장
          </button>
          <button className="primary" disabled={busy || !!startIssue}>
            {busy ? "공동 작업 준비 중…" : "공동 작업 시작"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
