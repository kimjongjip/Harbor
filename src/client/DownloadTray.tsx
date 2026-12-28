import { useEffect, useState } from "react";
import {
  CheckCircle2,
  CircleAlert,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import {
  dismissDownload,
  tracksDownloads,
  useDownloads,
  type DownloadView,
} from "./downloads";
import {
  cancelUpload,
  dismissUpload,
  uploadRunning,
  uploadSummary,
  useUploadJobs,
  type UploadJob,
} from "./upload-jobs";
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
        ? "서버가 아직 보내지 않았습니다."
        : item.folder
          ? "폴더 압축 중"
          : "준비 중";
    case "choosing":
      return "저장할 위치를 고르세요";
    case "progressing":
      return `${item.resuming ? "다시 연결 중 · " : ""}${size(item.received)}${item.total > 0 ? ` / ${size(item.total)}` : ""}`;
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

/** An upload whose page is not on screen: it keeps running, so it is
 * shown here until that page is open again or the card is closed. */
function UploadCard({ job }: { job: UploadJob }) {
  const running = uploadRunning(job);
  const state = running
    ? "progressing"
    : job.state === "done"
      ? "completed"
      : job.state === "cancelled"
        ? "cancelled"
        : "failed";
  const Icon =
    state === "completed"
      ? CheckCircle2
      : state === "failed"
        ? CircleAlert
        : running
          ? LoaderCircle
          : Upload;
  const name =
    job.items.length === 1
      ? job.items[0].name
      : job.items.length
        ? `${job.items.length}개 파일 올리기`
        : "폴더 올리기";
  let total = 0,
    loaded = 0;
  for (const item of job.items) {
    total += item.size;
    loaded += (item.size * item.percent) / 100;
  }
  const percent =
    job.state === "uploading" && total > 0
      ? Math.min(100, (loaded / total) * 100)
      : undefined;
  const status = uploadSummary(job);
  return (
    <li
      className={`download-card is-upload is-${state}`}
      data-state={state}
      aria-label={`${name} · ${status}`}
    >
      <Icon size={18} className={running ? "spin" : undefined} aria-hidden />
      <div className="download-card-body">
        <b title={`${name} · ${job.hostName} · ${job.target}`}>{name}</b>
        <span className="download-card-status">{status}</span>
        {running && (
          <div
            className={`download-card-bar ${percent === undefined ? "is-unknown" : ""}`}
            role="progressbar"
            aria-label={`${name} 업로드 진행`}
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
      </div>
      <div className="download-card-actions">
        {running ? (
          <button className="button ghost small" onClick={() => cancelUpload(job.id)}>
            취소
          </button>
        ) : (
          <button
            className="download-card-close"
            aria-label={`${name} 알림 닫기`}
            title="닫기"
            onClick={() => dismissUpload(job.id)}
          >
            <X size={15} />
          </button>
        )}
      </div>
    </li>
  );
}

/** The desktop app's downloads, from the request until the file is saved
 * (or why it was not), and uploads whose page is closed. Finished ones
 * stay until closed. */
export function DownloadTray() {
  const items = useDownloads();
  const { jobs, viewing } = useUploadJobs();
  const uploads = jobs.filter((job) => viewing[job.origin] === 0);
  const waiting = items.some((item) => item.state === "preparing");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);
  const downloads = tracksDownloads() ? items : [];
  if (!downloads.length && !uploads.length) return null;
  return (
    <section className="download-tray" aria-label="파일 전송">
      <ul role="status" aria-live="polite">
        {uploads.map((job) => (
          <UploadCard key={job.id} job={job} />
        ))}
        {downloads.map((item) => (
          <DownloadCard key={item.key} item={item} now={now} />
        ))}
      </ul>
    </section>
  );
}
