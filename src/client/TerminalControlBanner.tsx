import { createContext, useContext } from "react";
import { createPortal } from "react-dom";
import { Eye } from "lucide-react";
import "./terminal-control.css";

export const TerminalControlToolbar = createContext<{
  target: HTMLDivElement | null;
  terminalId: string;
} | null>(null);

export function TerminalControlBanner({
  id,
  readOnly,
  checking = false,
  busy = false,
  owner,
  error,
  onClaim,
}: {
  id: string;
  readOnly: boolean;
  checking?: boolean;
  busy?: boolean;
  owner?: string;
  error?: string;
  onClaim(): void;
}) {
  const toolbar = useContext(TerminalControlToolbar);
  if (toolbar && (!toolbar.target || toolbar.terminalId !== id)) return null;
  const mode = checking ? "checking" : readOnly ? "view" : "control";
  const description =
    error || (mode === "view" && owner ? `${owner}에서 입력 중` : "");
  // Only what is unusual is drawn: this window without control, or an error.
  const quiet = !error && mode !== "view";
  const status = (
    <div
      className={`terminal-control-bar${toolbar ? " in-toolbar" : ""}${error ? " failed" : ""}${quiet ? " quiet" : ""}`}
      role="status"
      aria-label="터미널 제어 상태"
      data-control-mode={mode}
      data-control-terminal={id}
      title={description || undefined}
    >
      {quiet ? (
        mode === "control" && "이 창에서 제어"
      ) : (
        <>
          {mode === "view" && (
            <strong className="terminal-control-mode">
              <Eye size={16} aria-hidden="true" />
              보기 전용
            </strong>
          )}
          {description && (
            <span className="terminal-control-description">{description}</span>
          )}
          {readOnly && (
            <button type="button" disabled={busy} onClick={onClaim}>
              {busy ? "가져오는 중…" : "여기서 제어"}
            </button>
          )}
        </>
      )}
    </div>
  );
  return toolbar?.target ? createPortal(status, toolbar.target) : status;
}
