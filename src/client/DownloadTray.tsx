import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  X,
} from "lucide-react";
import {
  dismissDownload,
  tracksDownloads,
  useDownloads,
  type DownloadView,
} from "./downloads";
import "./download-tray.css";

/** After this long without the server starting to send, say so. */
const SLOW_START_MS = 30_000;

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
      ? `${(bytes / 1024).toFixed(1)} KB`
      : bytes < 1024 ** 3
        ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
        : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

function status(item: DownloadView, now: number) {
  switch (item.state) {
    case "preparing":
      return now - item.requestedAt > SLOW_START_MS
        ? "서버가 아직 보내기 시작하지 않았습니다. 큰 폴더는 시간이 걸릴 수 있습니다."
        : item.folder
          ? "서버에서 폴더를 압축하는 중…"
          : "서버에서 파일을 여는 중…";
    case "choosing":
      return "저장할 위치를 고르세요";
    case "progressing":
      if (item.resuming)
        return `연결이 끊겨 이어 받는 중… (${item.resuming}/5) · ${size(item.received)}${item.total > 0 ? ` / ${size(item.total)}` : ""}`;
      return item.total > 0
        ? `받는 중 · ${size(item.received)} / ${size(item.total)} · ${Math.floor((item.received / item.total) * 100)}%`
        : `받는 중 · ${size(item.received)}`;
    case "completed":
      return `다운로드 완료 · ${size(item.received)}`;
    case "cancelled":
      return "다운로드를 취소했습니다";
    case "failed":
      return item.error || "다운로드하지 못했습니다.";
  }
}

function DownloadCard({ item, now }: { item: DownloadView; now: number }) {
  const running =
    item.state === "preparing" ||
    item.state === "choosing" ||
    item.state === "progressing";
  const Icon =
    item.state === "completed"
      ? CheckCircle2
      : item.state === "failed"
        ? CircleAlert
        : running
          ? LoaderCircle
          : Download;
  const percent =
    item.state === "progressing" && item.total > 0
      ? Math.min(100, (item.received / item.total) * 100)
      : undefined;
  return (
    <li
      className={`download-card is-${item.state}`}
      data-state={item.state}
      aria-label={`${item.name} · ${status(item, now)}`}
    >
      <Icon size={18} className={running ? "spin" : undefined} aria-hidden />
      <div className="download-card-body">
        <b title={item.savePath || item.name}>{item.name}</b>
        <span className="download-card-status">{status(item, now)}</span>
        {running && (
          <div
            className={`download-card-bar ${percent === undefined ? "is-unknown" : ""}`}
            role="progressbar"
            aria-label={`${item.name} 다운로드 진행`}
            {...(percent === undefined
              ? {}
              : {
                  "aria-valuemin": 0,
                  "aria-valuemax": 100,
                  "aria-valuenow": Math.floor(percent),
                })}
          >
            <i style={percent === undefined ? undefined : { width: `${percent}%` }} />
          </div>
        )}
        {item.state === "completed" && item.savePath && (
          <span className="download-card-path" title={item.savePath}>
            {item.savePath}
          </span>
        )}
      </div>
      <div className="download-card-actions">
        {item.state === "completed" && item.id && (
          <button
            className="button secondary small"
            onClick={() => void window.harborDesktop?.showDownload?.(item.id!)}
          >
            <FolderOpen size={14} />
            폴더에서 보기
          </button>
        )}
        {item.state === "failed" && item.retry && (
          <button
            className="button secondary small"
            onClick={() => {
              dismissDownload(item.key);
              item.retry!();
            }}
          >
            <RefreshCw size={14} />
            다시 받기
          </button>
        )}
        {running && item.id ? (
          <button
            className="button ghost small"
            onClick={() => void window.harborDesktop?.cancelDownload?.(item.id!)}
          >
            취소
          </button>
        ) : (
          <button
            className="download-card-close"
            aria-label={`${item.name} 알림 닫기`}
            title="닫기"
            onClick={() => dismissDownload(item.key)}
          >
            <X size={15} />
          </button>
        )}
      </div>
    </li>
  );
}

/** The desktop app's downloads, from the request until the file is saved
 * (or why it was not). Finished ones stay until closed. */
export function DownloadTray() {
  const items = useDownloads();
  const waiting = items.some((item) => item.state === "preparing");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);
  if (!tracksDownloads() || !items.length) return null;
  return (
    <section className="download-tray" aria-label="다운로드">
      <ul role="status" aria-live="polite">
        {items.map((item) => (
          <DownloadCard key={item.key} item={item} now={now} />
        ))}
      </ul>
    </section>
  );
}
