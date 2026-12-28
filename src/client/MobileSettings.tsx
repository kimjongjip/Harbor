import { useEffect, useState } from "react";
import { Modal } from "./Dialogs";
import { api } from "./api";
import "./mobile-settings.css";
import { TailscaleOnboarding } from "./TailscaleOnboarding";
import type {
  MobileSettings as Settings,
  MobileNetworkStatus,
} from "../shared/mobile";
export default function MobileSettings({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState<Settings>(),
    [origin, setOrigin] = useState(""),
    [port, setPort] = useState(4318),
    [mode, setMode] = useState<"private" | "funnel">("funnel"),
    [network, setNetwork] = useState<MobileNetworkStatus>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [invite, setInvite] = useState<{
      url: string;
      expiresAt: number;
      kind?: "mobile" | "desktop";
    }>();
  useEffect(() => {
    void api<Settings>("/mobile", undefined, "GET")
      .then((v) => {
        setValue(v);
        setOrigin(v.origin);
        setPort(v.port);
        setMode(v.enabled ? v.mode || "private" : "funnel");
      })
      .catch((e) => setError(e.message));
  }, []);
  const supportsNetwork = value?.mode !== undefined;
  const dirty =
    !!value &&
    (origin.trim().replace(/\/$/, "") !== value.origin ||
      port !== value.port ||
      (supportsNetwork && mode !== value.mode));
  const approvalPending = !!network?.approvalUrl && !network.connected;
  const routeReady =
    !!value?.listening &&
    !!network?.connected &&
    network.mode === value.mode &&
    !dirty;
  async function detect() {
    setBusy(true);
    setError("");
    try {
      const result = await api<MobileNetworkStatus>(
        "/mobile/network",
        undefined,
        "GET",
      );
      setOrigin(result.origin);
      setNetwork(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(enabled: boolean, connect = false) {
    setBusy(true);
    setError("");
    setInvite(undefined);
    setNetwork(undefined);
    try {
      let address = origin.trim().replace(/\/$/, "");
      if (enabled && !address && supportsNetwork) {
        address = (
          await api<MobileNetworkStatus>("/mobile/network", undefined, "GET")
        ).origin;
        setOrigin(address);
      }
      const saved = await api<Settings>(
        "/mobile",
        {
          enabled,
          origin: enabled ? address : value!.origin,
          port: enabled ? port : value!.port,
          ...(supportsNetwork ? { mode: enabled ? mode : value!.mode } : {}),
        },
        "PUT",
      );
      setValue(saved);
      if (connect && saved.listening && supportsNetwork) {
        const result = await api<MobileNetworkStatus>("/mobile/network", {});
        setNetwork(result);
        if (result.error) setError(result.error);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function pair(kind: "mobile" | "desktop" = "mobile") {
    setBusy(true);
    setError("");
    try {
      setInvite(await api("/mobile/pair", { kind }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="휴대폰 · 다른 PC 연결" onClose={onClose}>
      <div className="mobile-settings">
        <TailscaleOnboarding
          onAddress={(address) => setOrigin((current) => current || address)}
        />
        <h3>2. 연결 경로 설정</h3>
        <label>
          연결 방식
          <select
            aria-label="모바일 연결 방식"
            value={mode}
            disabled={busy || !supportsNetwork}
            onChange={(e) => {
              setMode(e.target.value as "private" | "funnel");
              setNetwork(undefined);
              setInvite(undefined);
              setError("");
            }}
          >
            <option value="funnel">VPN 없이 연결 · Tailscale Funnel</option>
            <option value="private">VPN으로 연결 · Tailscale Serve</option>
          </select>
        </label>
        <p>
          {mode === "funnel"
            ? "주소는 인터넷에 공개되고, 등록한 기기만 볼 수 있습니다."
            : "iPhone에도 Tailscale을 설치하고 같은 계정으로 로그인하세요."}
        </p>
        {value && !supportsNetwork && (
          <p role="alert">
            VPN 없는 연결은 Harbor를 다시 실행하면 쓸 수 있습니다.
          </p>
        )}
        <label>
          Tailscale HTTPS 주소
          <input
            aria-label="모바일 HTTPS 주소"
            placeholder="https://my-pc.example.ts.net"
            value={origin}
            disabled={busy}
            onChange={(e) => {
              setOrigin(e.target.value);
              setNetwork(undefined);
              setInvite(undefined);
            }}
          />
        </label>
        {supportsNetwork && (
          <button disabled={busy} onClick={() => void detect()}>
            PC 주소 확인
          </button>
        )}
        <label>
          포트
          <input
            type="number"
            value={port}
            min={1024}
            max={65535}
            disabled={busy}
            onChange={(e) => {
              setPort(Number(e.target.value));
              setNetwork(undefined);
              setInvite(undefined);
            }}
          />
        </label>
        <div>
          <button
            className="button primary"
            disabled={busy || !value}
            onClick={() => void save(true, true)}
          >
            {busy
              ? "처리 중…"
              : supportsNetwork
                ? "저장하고 연결 설정"
                : "모바일 연결 켜기 · 저장"}
          </button>{" "}
          <button
            disabled={busy || !value?.enabled}
            onClick={() => void save(false)}
          >
            끄기
          </button>
        </div>
        {value && (
          <div>
            상태:{" "}
            {routeReady ? (
              <span role="status">연결 가능</span>
            ) : value.listening ? (
              approvalPending ? (
                "Tailscale 승인 대기"
              ) : network && !network.connected ? (
                "켜짐 · 외부 연결 안 됨"
              ) : (
                "켜짐"
              )
            ) : value.enabled ? (
              "실행 실패"
            ) : (
              "꺼짐"
            )}
            {value.error && <p role="alert">{value.error}</p>}
          </div>
        )}
        {network?.conflict && (
          <p role="alert">
            PC의 HTTPS 443을 다른 서비스가 사용 중입니다. Tailscale 설정을 먼저
            확인하세요.
          </p>
        )}
        {network?.approvalUrl && (
          <div className="mobile-approval">
            <strong>공개 연결 승인이 필요합니다</strong>
            <a
              className="button primary"
              href={network.approvalUrl}
              target="_blank"
              rel="noreferrer"
            >
              Tailscale에서 연결 허용
            </a>
            <button disabled={busy} onClick={() => void save(true, true)}>
              승인 후 다시 확인
            </button>
          </div>
        )}
        {dirty && <p>저장한 뒤 연결 링크를 만드세요.</p>}
        <details>
          <summary>직접 설정 · PowerShell 명령</summary>
          <p>PC용 4317 포트는 연결하지 마세요.</p>
          <pre style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>
            {`& "$env:ProgramFiles\\Tailscale\\tailscale.exe" ${supportsNetwork && mode === "funnel" ? "funnel" : "serve"} --bg --https=443 http://127.0.0.1:${port}`}
          </pre>
          {supportsNetwork && (
            <button disabled={busy || !value} onClick={() => void save(true)}>
              Harbor 설정만 저장
            </button>
          )}
        </details>
        <h3>3. 사용할 기기 등록</h3>
        <button
          disabled={
            busy ||
            !value?.listening ||
            dirty ||
            approvalPending ||
            !!network?.conflict
          }
          onClick={() => void pair()}
        >
          휴대폰 연결 링크 만들기
        </button>
        <button
          disabled={
            busy ||
            !value?.listening ||
            dirty ||
            approvalPending ||
            !!network?.conflict
          }
          onClick={() => void pair("desktop")}
        >
          PC 연결 링크 만들기
        </button>
        {invite && (
          <>
            <label>
              10분 동안 유효 · 한 기기만 등록
              <input
                readOnly
                value={invite.url}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(invite.url)
                  .catch(() => setError("위 링크를 선택해 복사하세요."))
              }
            >
              링크 복사
            </button>
            <p>
              {invite.kind === "desktop"
                ? "다른 PC의 브라우저에서 이 링크를 여세요."
                : "iPhone Safari에서 열고 공유 → 홈 화면에 추가를 누르세요."}
            </p>
          </>
        )}
        <h3>연결된 기기</h3>
        {value?.devices.map((d) => (
          <div
            key={d.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span title={d.notifications ? "알림 켜짐" : "알림 꺼짐"}>
              {d.name} · {d.kind === "desktop" ? "PC" : "모바일"}
              <small>만료 {new Date(d.expiresAt).toLocaleDateString()}</small>
            </span>
            <button
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api<Settings>(
                  `/mobile/devices/${d.id}`,
                  undefined,
                  "DELETE",
                )
                  .then(setValue)
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              연결 해제
            </button>
          </div>
        ))}
        {value && !value.devices.length && <p>등록된 기기가 없습니다.</p>}
        {error && !approvalPending && <p role="alert">{error}</p>}
        <p>PC와 Harbor가 켜져 있어야 연결됩니다.</p>
      </div>
    </Modal>
  );
}
