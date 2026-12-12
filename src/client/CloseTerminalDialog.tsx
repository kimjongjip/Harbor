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
              서버에 연결하지 못해 서버의 tmux 세션을 끝내지 못했습니다. 서버가
              꺼져 있다면 세션도 이미 끝났으므로 Harbor 목록에서만 지워도
              됩니다.
            </p>
            <p>
              서버는 켜져 있고 연결만 안 되는 경우라면, 목록에서 지워도 그
              안의 작업은 서버에서 계속 실행됩니다.
            </p>
          </>
        ) : (
          <>
            {terminal.persistent && (
              <p>
                서버의 tmux 세션과 그 안의 작업을 종료합니다. 작업을
                유지하려면 취소한 뒤 Harbor 앱만 종료하세요.
              </p>
            )}
            <p>Codex·Claude가 저장한 대화 기록과 프로젝트 파일은 유지됩니다.</p>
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
