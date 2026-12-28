import { useState } from "react";
import type { TerminalInfo } from "../shared/types";
import { api } from "./api";
import { Modal } from "./Dialogs";

export default function CloseTerminalDialog({
  terminal,
  onClose,
  onError,
}: {
  terminal: TerminalInfo;
  onClose(): void;
  onError(message: string): void;
}) {
  const [closing, setClosing] = useState(false);
  // A server terminal Harbor could not close, usually because the server is
  // off or unreachable. Only then may the user drop it from the list.
  const [failed, setFailed] = useState<string>();
  const close = async (abandon: boolean) => {
    setClosing(true);
    try {
      await api(
        `/terminals/${encodeURIComponent(terminal.id)}/close`,
        abandon ? { abandon: true } : {},
      );
      onClose();
    } catch (err) {
      if (terminal.persistent && !abandon) setFailed((err as Error).message);
      else onError((err as Error).message);
    } finally {
      setClosing(false);
    }
  };
  return (
    <Modal
      title="터미널 종료"
      subtitle={`${terminal.title}의 셸과 실행 중인 프로그램을 종료합니다.`}
      onClose={() => !closing && onClose()}
    >
      <div className="modal-body">
        {failed ? (
          <>
            <p role="alert">{failed}</p>
            <p>
              서버가 꺼져 있다면 목록에서만 지워도 됩니다. 서버가 켜져 있다면
              그 안의 작업은 계속 실행됩니다.
            </p>
          </>
        ) : (
          <>
            {terminal.persistent && (
              <p>서버 작업을 유지하려면 취소하고 Harbor만 종료하세요.</p>
            )}
            <p>대화 기록과 파일은 남습니다.</p>
          </>
        )}
      </div>
      <footer className="modal-footer">
        <button
          className="button secondary"
          disabled={closing}
          onClick={onClose}
        >
          취소
        </button>
        {failed && (
          <button
            className="button secondary"
            disabled={closing}
            onClick={() => void close(true)}
          >
            목록에서만 지우기
          </button>
        )}
        <button
          className="button primary"
          disabled={closing}
          onClick={() => void close(false)}
        >
          {closing ? "종료 중…" : failed ? "다시 종료" : "터미널 종료"}
        </button>
      </footer>
    </Modal>
  );
}
