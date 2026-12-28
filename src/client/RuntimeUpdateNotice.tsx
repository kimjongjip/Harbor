import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Modal } from "./Dialogs";
import "./runtime-update.css";

export default function RuntimeUpdateNotice({
  ready,
  optimized,
}: {
  ready: boolean;
  optimized: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!ready || optimized) return null;
  return (
    <>
      <button
        className="runtime-update-badge"
        aria-label="터미널 업데이트 적용 안내"
        title="작업을 마친 뒤 Harbor를 다시 실행하세요."
        onClick={() => setOpen(true)}
      >
        <RefreshCw size={13} />
        <span>재실행 필요</span>
      </button>
      {open && (
        <Modal title="터미널 업데이트 적용" onClose={() => setOpen(false)}>
          <div className="modal-body runtime-update-body">
            <p>
              작업을 마친 뒤 Harbor 창을 모두 닫고 다시 여세요. 열린 터미널도
              종료됩니다.
            </p>
          </div>
          <footer className="modal-footer">
            <button className="button primary" onClick={() => setOpen(false)}>
              확인
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
