import { useEffect, useState } from "react";
import { api, setToken } from "./api";
import { DownloadTray } from "./DownloadTray";
import { remoteDesktop } from "./desktop-session";
import { JournalList, JournalPage, useJournal } from "./Journal";
import { journalActions, journalLoad } from "./journal-client";
import { NightSettings } from "./Notes";
import { focusTerminalWindow } from "./terminalWindows";

/** Both names lead to the same page; "today" is the older one. */
export const isJournalWindow = (page: string | null) => page === "today" || page === "journal";
/** How soon it sees something new: it has no live state. */
const EVERY = 10_000;

/** The journal alone, to keep open beside the work or in a browser. */
export default function JournalWindow() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(false);
  const [turn, setTurn] = useState(0);
  const [told, setTold] = useState("");
  useEffect(() => {
    document.title = "일지 · Harbor";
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
  const journal = useJournal(journalLoad, { day: turn }, ready);
  if (error) return <p role="alert">{error}</p>;
  const { openWindow: _here, openBrowser, ...actions } = journalActions;
  return (
    <div className="journal-window">
      <aside>
        <b>
          <img src="/harbor.svg" alt="" width={22} height={22} /> Harbor
        </b>
        <JournalList journal={journal} />
      </aside>
      <div className="journal-scroll">
        <JournalPage
          journal={journal}
          image={journalLoad.image}
          trouble={told}
          answer={(question, answer) => api(`/requests/${question.requestId}/respond`, answer)}
          open={(id) => {
            // Harbor's own window comes to the front; a browser opens one.
            if (window.harborDesktop)
              void focusTerminalWindow(id)
                .then((found) => setTold(found ? "" : "이 터미널이 있는 창을 찾지 못했습니다."))
                .catch((e: Error) => setTold(e.message));
            else window.open(`${location.pathname}?focus=${encodeURIComponent(id)}`, "_blank");
          }}
          actions={{
            ...actions,
            ...(window.harborDesktop && openBrowser ? { openBrowser } : {}),
            // The folder is on the PC that runs Harbor.
            ...(remoteDesktop ? { openFolder: undefined } : {}),
            settings: () => setSettings(true),
          }}
        />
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
