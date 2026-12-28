import { useState } from "react";
import { MonitorUp } from "lucide-react";
import { Modal } from "./Dialogs";
export function RemoteConnectButton() {
  const [open, setOpen] = useState(false),
    [url, setUrl] = useState(""),
    [error, setError] = useState("");
  function connect() {
    try {
      const target = new URL(url.trim());
      if (
        target.protocol !== "https:" ||
        !target.hostname.endsWith(".ts.net") ||
        target.username ||
        target.password ||
        target.port
      )
        throw new Error(
          "호스트 PC에서 만든 Tailscale HTTPS 연결 링크를 입력하세요.",
        );
      target.pathname = "/desktop/";
      target.search = "";
      window.open(target.href, "_blank", "noopener,noreferrer");
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      <button
        className="icon-button"
        aria-label="다른 Harbor 연결"
        title="다른 PC의 Harbor 연결"
        onClick={() => setOpen(true)}
      >
        <MonitorUp size={17} />
      </button>
      {open && (
        <Modal
          title="다른 PC의 Harbor 연결"
          subtitle="호스트 PC의 ‘휴대폰 · 다른 PC 연결’에서 만든 링크를 붙여 넣으세요."
          onClose={() => setOpen(false)}
        >
          <div className="modal-body">
            <label className="field">
              PC 연결 링크
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://my-pc.example.ts.net/desktop/#pair=…"
              />
            </label>
            {error && (
              <div className="form-error" role="alert">
                {error}
              </div>
            )}
          </div>
          <footer className="modal-footer">
            <button className="button primary" onClick={connect}>
              연결 창 열기
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
