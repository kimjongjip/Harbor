import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { TerminalInfo } from "../shared/types";
import { api } from "./api";
import { Modal } from "./Dialogs";
import "./terminal-control.css";

export default function TerminalAutoApproval({
  terminal,
}: {
  terminal: TerminalInfo;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = terminal.autoApproval;
  const enabled = status?.enabled || false;
  async function change(value: boolean) {
    setBusy(true);
    setError("");
    try {
      await api(
        `/terminals/${terminal.id}/auto-approval`,
        { enabled: value },
        "PATCH",
      );
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="icon-button compact terminal-auto-accept"
        aria-label={`자동 수락 설정: ${terminal.title}`}
        title={`이 세션 자동 수락 ${enabled ? "켜짐" : "꺼짐"}${status?.accepted ? ` · ${status.accepted}건 수락` : ""}`}
        aria-pressed={enabled}
        disabled={terminal.exited}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        <ShieldCheck size={14} />
        {enabled && <span>자동 수락</span>}
      </button>
      {open && (
        <Modal
          title="이 세션 자동 수락"
          subtitle={terminal.title}
          isolateEvents
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="modal-body">
            <p>
              <b>{enabled ? "켜짐" : "꺼짐"}</b>
              {!!status?.accepted && ` · 자동 수락 ${status.accepted}건`}
            </p>
            <p>
              명령 실행과 파일 삭제도 묻지 않고 허용합니다. 지금 기다리는
              승인도 포함합니다.
            </p>
            <p>
              앱을 끄거나 다른 대화로 바꾸면 꺼집니다. 질문과 계획 확인에는
              답하지 않습니다.
              {!["claude", "codex"].includes(terminal.agentKind || "") &&
                " agy는 SSH 터미널에서만 적용됩니다."}
            </p>
            {terminal.cliApprovalMode === "full-access" && (
              <p>
                승인 생략으로 시작한 터미널이라 자동 수락할 승인이 없습니다.
              </p>
            )}
            {terminal.integration !== "ready" && (
              <p role="status">이 터미널에서는 자동 수락을 쓸 수 없습니다.</p>
            )}
            {status?.detail && <p role="status">{status.detail}</p>}
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="modal-footer">
            <button
              className="button ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              닫기
            </button>
            <button
              className="button primary"
              disabled={busy || (!enabled && terminal.integration !== "ready")}
              onClick={() => void change(!enabled)}
            >
              {busy
                ? "적용 중…"
                : enabled
                  ? "이 세션 자동 수락 끄기"
                  : "이 세션 자동 수락 켜기"}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
