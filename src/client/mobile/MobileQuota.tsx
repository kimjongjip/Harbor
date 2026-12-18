import { memo, useEffect, useRef, useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import type { AccountQuota, QuotaWindow } from "../../shared/host-insights";

type Provider = AccountQuota["provider"];
type Kind = "accounts" | "antigravity";
const providers: Provider[] = ["codex", "claude", "antigravity"];
const names: Record<Provider, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
};
/** Narrow phones show the CLI's command name instead. */
const shortNames: Partial<Record<Provider, string>> = { antigravity: "agy" };

async function readQuota(kind: Kind, refresh: boolean, signal: AbortSignal) {
  const res = await fetch(
    `/mobile-api/quota/${kind}${refresh ? "?refresh=1" : ""}`,
    {
      credentials: "same-origin",
      headers: { "X-Harbor-Mobile": "1" },
      signal,
    },
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return Array.isArray(data.accounts) ? (data.accounts as AccountQuota[]) : [];
}

/** Reads only while the session list is on screen and the phone is awake.
 * The Antigravity limit comes from driving the CLI's /usage screen, which
 * can take close to 20 seconds, so it has its own slower poll. */
function useQuota(kind: Kind, interval: number, active: boolean) {
  const [accounts, setAccounts] = useState<AccountQuota[]>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [manual, setManual] = useState(0);
  const last = useRef(0);
  const forced = useRef(false);
  useEffect(() => {
    if (!active) return;
    let disposed = false,
      busy = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      controller: AbortController | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (!disposed)
        timer = setTimeout(
          read,
          Math.max(5000, last.current + interval - Date.now()),
        );
    };
    async function read() {
      if (disposed || busy) return;
      const force = forced.current;
      if (
        document.visibilityState === "hidden" ||
        (!force && Date.now() - last.current < interval)
      )
        return schedule();
      forced.current = false;
      busy = true;
      setLoading(true);
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 45000);
      try {
        const value = await readQuota(kind, force, controller.signal);
        last.current = Date.now();
        if (!disposed) {
          setAccounts(value);
          setFailed(false);
        }
      } catch {
        // Try again in half a minute rather than a full interval.
        last.current = Date.now() - interval + 30000;
        if (!disposed) setFailed(true);
      } finally {
        clearTimeout(timeout);
        busy = false;
        if (!disposed) setLoading(false);
      }
      schedule();
    }
    const visible = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", visible);
    void read();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [kind, interval, active, manual]);
  return {
    accounts,
    failed,
    loading,
    refresh: () => {
      forced.current = true;
      setManual((n) => n + 1);
    },
  };
}

const shortLabel = (label: string) =>
  label
    .replace(/^codex\s+/i, "")
    .replace(/ 한도$/, "")
    .replace("7일 Fable", "Fable 7일")
    .replace("Claude · GPT", "Claude·GPT")
    .replace(/ · (\d+(?:시간|일))$/, " $1");
function level(remaining: number | null | undefined) {
  if (remaining == null) return "unknown";
  return remaining < 10 ? "critical" : remaining < 30 ? "low" : "ok";
}
/** "곧 초기화", "40분 뒤", "2시간 13분 뒤", "3일 5시간 뒤". */
function resetIn(at: number, now: number) {
  const minutes = Math.round((at - now) / 60000);
  if (minutes <= 1) return "곧 초기화";
  if (minutes < 60) return `${minutes}분 뒤`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return `${hours}시간${minutes % 60 && hours < 6 ? ` ${minutes % 60}분` : ""} 뒤`;
  const days = Math.floor(hours / 24);
  return `${days}일${hours % 24 ? ` ${hours % 24}시간` : ""} 뒤`;
}
const clock = (at: number) =>
  new Intl.DateTimeFormat("ko-KR", {
    month: "numeric",
    day: "numeric",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
function ago(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "방금 확인";
  if (minutes < 60) return `${minutes}분 전 확인`;
  return `${Math.floor(minutes / 60)}시간 전 확인`;
}
/** The window that runs out first is the one that limits the next request. */
function binding(windows: QuotaWindow[]) {
  return windows
    .filter((w) => Number.isFinite(w.remaining))
    .reduce<QuotaWindow | undefined>(
      (low, w) => (!low || w.remaining < low.remaining ? w : low),
      undefined,
    );
}

export const MobileQuota = memo(function MobileQuota({
  active,
}: {
  active: boolean;
}) {
  const main = useQuota("accounts", 120000, active);
  const agy = useQuota("antigravity", 600000, active);
  const [open, setOpen] = useState<Provider>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [active]);
  const quotas = [...(main.accounts || []), ...(agy.accounts || [])];
  const pendingFor = (p: Provider) =>
    p === "antigravity" ? !agy.accounts && !agy.failed : !main.accounts && !main.failed;
  const failedFor = (p: Provider) =>
    p === "antigravity" ? agy.failed : main.failed;
  const updated = quotas.length
    ? Math.max(...quotas.map((q) => q.updatedAt))
    : undefined;
  const loading = main.loading || agy.loading;
  const detail = open && quotas.find((q) => q.provider === open);
  return (
    <section className="quota-card" aria-label="AI 남은 한도">
      <header>
        <div>
          <h2>AI 남은 한도</h2>
          <small>
            이 PC 로그인 기준
            {updated ? ` · ${ago(updated, now)}` : ""}
          </small>
        </div>
        <button
          className="icon-button quota-refresh"
          aria-label="한도 새로고침"
          disabled={loading}
          data-loading={loading || undefined}
          onClick={() => {
            main.refresh();
            agy.refresh();
          }}
        >
          <RefreshCw size={17} />
        </button>
      </header>
      <div className="quota-tiles">
        {providers.map((p) => {
          const quota = quotas.find((q) => q.provider === p);
          const low = quota && binding(quota.windows);
          const state = level(low?.remaining);
          const caption = low
            ? shortLabel(low.label)
            : pendingFor(p)
              ? "확인 중"
              : "확인 불가";
          return (
            <button
              key={p}
              className="quota-tile"
              data-provider={p}
              data-level={state}
              aria-expanded={open === p}
              aria-controls="quota-detail"
              aria-label={`${names[p]} ${low ? `${shortLabel(low.label)} 기준 ${Math.round(low.remaining)}% 남음` : caption}`}
              onClick={() => setOpen(open === p ? undefined : p)}
            >
              <span className="quota-name">
                {shortNames[p] ? (
                  <>
                    <span className="quota-name-full">{names[p]}</span>
                    <span className="quota-name-short">{shortNames[p]}</span>
                  </>
                ) : (
                  names[p]
                )}
              </span>
              <b className="quota-percent">
                {low ? Math.round(low.remaining) : "—"}
                {low && <small>%</small>}
              </b>
              <span className="quota-meter" aria-hidden="true">
                <i style={{ width: `${low ? Math.max(2, low.remaining) : 0}%` }} />
              </span>
              <span className="quota-caption">{caption}</span>
              <span className="quota-reset">
                {low?.resetsAt ? (
                  <>
                    <RotateCcw size={10} aria-hidden="true" />
                    {resetIn(low.resetsAt, now)}
                  </>
                ) : quota?.stale || (failedFor(p) && quota) ? (
                  "이전 수치"
                ) : (
                  "\u00a0"
                )}
              </span>
            </button>
          );
        })}
      </div>
      {open && (
        <div className="quota-detail" id="quota-detail" role="region" aria-label={`${names[open]} 한도 자세히`}>
          {detail && detail.windows.length ? (
            detail.windows.map((w, i) => (
              <div className="quota-row" key={w.label + i} data-level={level(w.remaining)}>
                <div>
                  <span>{shortLabel(w.label)}</span>
                  <b>{Math.round(w.remaining)}%</b>
                </div>
                <span className="quota-meter" aria-hidden="true">
                  <i style={{ width: `${Math.max(2, w.remaining)}%` }} />
                </span>
                {w.resetsAt && (
                  <small>
                    {clock(w.resetsAt)} 초기화 · {resetIn(w.resetsAt, now)}
                  </small>
                )}
              </div>
            ))
          ) : (
            <p>
              {detail?.error ||
                (pendingFor(open)
                  ? "한도를 확인하고 있습니다."
                  : "이 PC에서 한도를 읽지 못했습니다. 로그인 상태를 확인하세요.")}
            </p>
          )}
          {detail && (detail.plan || detail.stale) && (
            <small className="quota-plan">
              {[detail.plan && `요금제 ${detail.plan}`, detail.stale && "연결 문제로 이전 수치를 보여 줍니다"]
                .filter(Boolean)
                .join(" · ")}
            </small>
          )}
          {detail && detail.windows.length > 0 && detail.error && (
            <small className="quota-plan">{detail.error}</small>
          )}
        </div>
      )}
    </section>
  );
});
