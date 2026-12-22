import { useEffect, useState } from "react";
import { AppWindow, Globe } from "lucide-react";
import type { DayView } from "../shared/day";
import { Act } from "./Act";
import { api, setToken } from "./api";
import { DayPage, useDay } from "./DayView";
import { DownloadTray } from "./DownloadTray";
import { JournalPage, useJournal } from "./Journal";
import { journalActions, journalLoad } from "./journal-client";
import { NightSettings } from "./Notes";
import { focusTerminalWindow } from "./terminalWindows";

export type DayWindowPage = "today" | "journal";
export const dayWindowPage = (value: string | null): DayWindowPage | undefined =>
  value === "today" || value === "journal" ? value : undefined;
/** How soon a window of its own sees something new: it has no live state. */
const EVERY = 10_000;

/** The buttons that take 오늘 out of Harbor. */
export function DayTools({ here, onError }: { here?: boolean; onError(message: string): void }) {
  const { openBrowser } = journalActions;
  return (
    <>
      {!here && (
        <Act
          icon={<AppWindow size={15} />}
          label="새 창"
          act={() => void window.open("/?preview=1&page=today", "_blank")}
          onError={onError}
        />
      )}
      {openBrowser && (
        <Act
          icon={<Globe size={15} />}
          label="브라우저"
          title="Chrome 같은 브라우저에서 같은 화면을 엽니다."
          act={() => openBrowser("today")}
          onError={onError}
        />
      )}
    </>
  );
}

/** 오늘 and 일지 as a small site of their own, to keep open beside the work. */
export default function DayWindow({ first }: { first: DayWindowPage }) {
  const [page, setPage] = useState(first);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(false);
  const [turn, setTurn] = useState(0);
  const [date, setDate] = useState("");
  const [told, setTold] = useState("");
  useEffect(() => {
    let gone = false;
    void fetch("/api/bootstrap")
      .then((response) => {
        if (!response.ok) throw new Error("Harbor에 연결하지 못했습니다.");
        return response.json();
      })
      .then((data) => {
        if (gone) return;
        setToken(data.token);
        setReady(true);
      })
      .catch((e: Error) => !gone && setError(e.message));
    const timer = setInterval(() => !document.hidden && setTurn((n) => n + 1), EVERY);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    document.title = `${page === "today" ? "오늘" : "일지"} · Harbor`;
    const address = new URL(location.href);
    address.searchParams.set("page", page);
    history.replaceState(null, "", address);
  }, [page]);
  const day = useDay(
    (wanted) => api<DayView>(`/day${wanted ? `?date=${wanted}` : ""}`, undefined, "GET"),
    date,
    turn,
    ready && page === "today",
  );
  const journal = useJournal(journalLoad, undefined, ready && page === "journal");
  if (error) return <p role="alert">{error}</p>;
  const { openWindow: _here, write, openBrowser, ...actions } = journalActions;
  return (
    <div className="day-window">
      <nav aria-label="Harbor 기록">
        <span>
          <img src="/harbor.svg" alt="" width={24} height={24} /> Harbor
        </span>
        {(
          [
            ["today", "오늘"],
            ["journal", "일지"],
          ] as const
        ).map(([id, name]) => (
          <button key={id} aria-current={page === id ? "page" : undefined} onClick={() => setPage(id)}>
            {name}
          </button>
        ))}
      </nav>
      <div className="day-scroll">
        {page === "today" ? (
          <DayPage
            day={day.day}
            error={told || day.error}
            now={day.now}
            onDate={setDate}
            answer={(question, answer) => api(`/requests/${question.requestId}/respond`, answer)}
            open={(id) => {
              // Harbor's own window comes to the front; a browser opens one.
              if (window.harborDesktop)
                void focusTerminalWindow(id)
                  .then((found) => setTold(found ? "" : "이 터미널이 있는 창을 찾지 못했습니다."))
                  .catch((e: Error) => setTold(e.message));
              else window.open(`/?focus=${encodeURIComponent(id)}`, "_blank");
            }}
            {...(window.harborDesktop ? { tools: <DayTools here onError={setTold} /> } : {})}
          />
        ) : (
          <JournalPage
            journal={journal}
            image={journalLoad.image}
            actions={{
              ...actions,
              ...(window.harborDesktop && openBrowser ? { openBrowser } : {}),
              write: async (key) => {
                await write(key);
                journal.again();
              },
              settings: () => setSettings(true),
            }}
          />
        )}
      </div>
      {settings && journal.index && (
        <NightSettings
          value={journal.index.settings}
          onSaved={journal.again}
          onClose={() => setSettings(false)}
        />
      )}
      <DownloadTray />
    </div>
  );
}
