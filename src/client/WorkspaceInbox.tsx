import { useState } from "react";
import {
  ArrowUpRight,
  Bell,
  CheckCheck,
  CircleHelp,
  Inbox,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import type { AppState } from "../shared/types";
import type { HarborRequest } from "../shared/requests";
import { api } from "./api";
import SessionMessages from "./SessionMessages";
import { useNotifications } from "./Notifications";
import { ReportNoticeDialog } from "./ReportNotifications";
import { TeamAskBox } from "./TeamAsk";
import { when } from "./when";
import { tabKeys, tabStop } from "./tab-keys";

export type InboxTab = "requests" | "messages" | "notifications";
const noticeAction = {
  report: "보고서 읽기",
  team: "팀 열기",
  terminal: "터미널 열기",
  session: "터미널 열기",
};
function RequestCard({
  request,
  onOpen,
}: {
  request: HarborRequest;
  onOpen: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const [optionId, setOptionId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = request.status === "pending";
  return (
    <article className={`inbox-request ${pending ? "pending" : "resolved"}`}>
      <div className="inbox-source">
        {request.terminal.hostName && (
          <span>{request.terminal.hostName} /</span>
        )}
        <button
          onClick={() =>
            request.terminal.terminalId && onOpen(request.terminal.terminalId)
          }
        >
          {request.terminal.title}
          <ArrowUpRight size={12} />
        </button>
      </div>
      <h3>{request.title}</h3>
      {request.kind === "permission" && (
        <div className="inbox-permission">
          {request.permission?.cwd && <small>{request.permission.cwd}</small>}
          {request.permission?.command && (
            <pre>{request.permission.command}</pre>
          )}
          {request.permission?.detail && <p>{request.permission.detail}</p>}
        </div>
      )}
      <p className="inbox-question">{request.question}</p>
      {pending ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await api(`/requests/${request.id}/respond`, {
                text: [...picked, text.trim()].filter(Boolean).join(", "),
                ...(optionId ? { optionId } : {}),
              });
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {!!request.options.length && (
            <fieldset disabled={busy} aria-label="답변 선택">
              {request.options.map((option) => (
                <label
                  key={option.id}
                  className={
                    optionId === option.id || picked.includes(option.label)
                      ? "selected"
                      : ""
                  }
                >
                  {request.multi ? (
                    <input
                      type="checkbox"
                      checked={picked.includes(option.label)}
                      onChange={() =>
                        setPicked((all) =>
                          all.includes(option.label)
                            ? all.filter((label) => label !== option.label)
                            : [...all, option.label],
                        )
                      }
                    />
                  ) : (
                    <input
                      type="radio"
                      name={request.id}
                      value={option.id}
                      checked={optionId === option.id}
                      onChange={() => setOptionId(option.id)}
                    />
                  )}
                  <span>
                    {option.label}
                    {option.description && <small>{option.description}</small>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {/* An approval is answered by its two options alone. */}
          {request.kind !== "permission" && (
            <textarea
              rows={3}
              value={text}
              disabled={busy}
              maxLength={16000}
              onChange={(e) => setText(e.target.value)}
              aria-label={`${request.title} 답변`}
              placeholder="직접 답하기"
            />
          )}
          {error && (
            <p className="inbox-error" role="alert">
              {error}
            </p>
          )}
          <div className="inbox-request-actions">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api(`/requests/${request.id}/cancel`, {});
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {request.kind === "permission" || request.native
                ? "터미널에서 처리"
                : "요청 취소"}
            </button>
            <button
              className="button primary"
              disabled={
                busy ||
                (request.kind === "permission"
                  ? !optionId
                  : !text.trim() && !optionId && !picked.length)
              }
            >
              {busy ? (
                <LoaderCircle className="spin" size={13} />
              ) : (
                <Send size={13} />
              )}
              {request.kind === "permission" ? "선택 적용" : "답 보내기"}
            </button>
          </div>
        </form>
      ) : (
        <div className="inbox-request-result">
          <b>
            {request.answeredBy === "automatic"
              ? "자동 수락"
              : request.status === "consumed"
                ? "전달됨"
                : request.status === "answered"
                  ? "전달 중"
                  : "요청 종료"}
          </b>
          <p>{request.answer?.text || request.cancellationReason}</p>
        </div>
      )}
    </article>
  );
}
export default function WorkspaceInbox({
  state,
  tab,
  onTab,
  terminalId,
  onOpen,
  onOpenTeam,
  onError,
  onClose,
}: {
  state: AppState;
  tab: InboxTab;
  onTab: (tab: InboxTab) => void;
  terminalId: string;
  onOpen: (id: string) => void;
  onOpenTeam: (id: string) => void;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const { notices, read } = useNotifications();
  const [report, setReport] = useState<{ hostId: string; id: string } | null>(
    null,
  );
  const [showDone, setShowDone] = useState(false);
  const requests = state.requests || [];
  const pending = requests.filter((r) => r.status === "pending");
  const visible = showDone ? requests : pending;
  const questions = (state.teams?.teams || []).flatMap((team) =>
    team.asking.map((ask) => ({ team, ask })),
  );
  const waiting = pending.length + questions.length;
  const unread = notices.filter((n) => !n.read).length;
  return (
    <section className="workspace-inbox" aria-label="왼쪽 받은함">
      <header>
        <Inbox size={17} />
        <h2>받은함</h2>
        <button
          className="icon-button inbox-close"
          aria-label="받은함 닫기"
          title="닫기"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <div
        className="inbox-tabs"
        role="tablist"
        aria-label="받은함 종류"
        onKeyDown={tabKeys}
      >
        <button
          role="tab"
          aria-selected={tab === "requests"}
          tabIndex={tabStop(tab === "requests")}
          onClick={() => onTab("requests")}
        >
          <CircleHelp size={14} />
          요청{waiting > 0 && <b>{waiting}</b>}
        </button>
        <button
          role="tab"
          aria-selected={tab === "messages"}
          tabIndex={tabStop(tab === "messages")}
          onClick={() => onTab("messages")}
        >
          <MessageSquare size={14} />
          메시지
        </button>
        <button
          role="tab"
          aria-selected={tab === "notifications"}
          tabIndex={tabStop(tab === "notifications")}
          onClick={() => onTab("notifications")}
        >
          <Bell size={14} />
          알림{unread > 0 && <b>{unread}</b>}
        </button>
      </div>
      {tab === "requests" && (
        <>
          <label className="inbox-history-toggle">
            <input
              type="checkbox"
              checked={showDone}
              onChange={(e) => setShowDone(e.target.checked)}
            />
            처리한 요청 함께 보기
          </label>
          <div className="inbox-scroll">
            {questions.map(({ team, ask }) => (
              <article
                key={`${team.id}/${ask.id}`}
                className="inbox-request pending"
              >
                <div className="inbox-source">
                  <span>팀 /</span>
                  <button title="팀 열기" onClick={() => onOpenTeam(team.id)}>
                    {team.title}
                    <ArrowUpRight size={12} />
                  </button>
                </div>
                <TeamAskBox teamId={team.id} ask={ask} />
              </article>
            ))}
            {visible.map((request) => (
              <RequestCard key={request.id} request={request} onOpen={onOpen} />
            ))}
            {!visible.length && !questions.length && (
              <div className="inbox-empty">
                <CircleHelp size={27} />
                <b>
                  {state.requests
                    ? "대기 중인 요청이 없습니다"
                    : "Harbor를 다시 시작해야 합니다"}
                </b>
                {!state.requests && (
                  <p>
                    진행 중인 작업을 마친 뒤 Harbor를 완전히 종료하고 다시
                    실행하세요.
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {tab === "messages" && (
        <SessionMessages
          terminalId={terminalId}
          terminals={state.terminals}
          hosts={state.hosts}
          messages={state.mailbox || []}
          onError={onError}
        />
      )}
      {tab === "notifications" && (
        <>
          <div className="inbox-notice-toolbar">
            <button
              aria-label="조사 알림 새로고침"
              title="새로고침"
              onClick={() =>
                window.dispatchEvent(new Event("harbor-reports-refresh"))
              }
            >
              <RefreshCw size={13} />
            </button>
            <button onClick={() => read()}>
              <CheckCheck size={13} />
              모두 읽음
            </button>
          </div>
          <div className="inbox-scroll">
            {notices.map((notice) => (
              <button
                className={`inbox-notice ${notice.read ? "" : "unread"}`}
                key={notice.id}
                title={noticeAction[notice.target]}
                onClick={() => {
                  read(notice.targetId);
                  if (notice.target === "report" && notice.report)
                    setReport(notice.report);
                  else if (notice.target === "team")
                    onOpenTeam(notice.targetId);
                  else onOpen(notice.targetId);
                }}
              >
                <span>
                  <b>{notice.title}</b>
                  <time>
                    {/* A report belongs to a day. */}
                    {notice.target === "report"
                      ? new Date(notice.at).toLocaleDateString("ko-KR", {
                          month: "long",
                          day: "numeric",
                        })
                      : when(notice.at)}
                  </time>
                </span>
                <p>{notice.body}</p>
              </button>
            ))}
            {!notices.length && (
              <div className="inbox-empty">
                <Bell size={27} />
                <b>아직 알림이 없습니다</b>
              </div>
            )}
          </div>
        </>
      )}
      {report && (
        <ReportNoticeDialog target={report} onClose={() => setReport(null)} />
      )}
    </section>
  );
}
