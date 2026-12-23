import type { DayView } from "../shared/day";
import type { JournalIndex, JournalPlaceView, JournalWeekView } from "../shared/journal";
import { api, getToken } from "./api";
import { trackDownload } from "./downloads";
import type { JournalActions, JournalLoad } from "./Journal";

/** The journal as the PC's page reads and uses it. */
export const journalLoad: JournalLoad = {
  index: () => api<JournalIndex>("/journal", undefined, "GET"),
  week: (monday) => api<JournalWeekView>(`/journal/weeks/${monday}`, undefined, "GET"),
  place: (name) =>
    api<JournalPlaceView>(`/journal/places?name=${encodeURIComponent(name)}`, undefined, "GET"),
  day: (date) => api<DayView>(`/day${date ? `?date=${date}` : ""}`, undefined, "GET"),
  image: (file) => `/api/journal-files/images/${file}`,
};

function download(id: string, name: string, again: () => void) {
  const href = new URL(
    `/api/journal-files/documents/${id}?${new URLSearchParams({ token: getToken() })}`,
    window.location.href,
  ).href;
  trackDownload(href, name, false, again);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.rel = "noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}
export const journalActions: Omit<JournalActions, "settings"> = {
  write: (key) =>
    api(key.startsWith("week:") ? `/journal/weeks/${key.slice(5)}` : `/journal/days/${key}`, {}),
  save: async (wanted, drawings) => {
    const save = async () => {
      const { id, name } = await api<{ id: string; name: string }>("/journal/document", {
        ...wanted,
        drawings,
      });
      download(id, name, () => void save());
    };
    await save();
  },
  openFolder: () => api("/journal/open", {}),
  openBrowser: () => api("/journal/browser", {}),
  // The desktop app opens it as a document window, without terminals. On
  // another PC Harbor is at an address of its own.
  openWindow: () => void window.open(`${location.pathname}?preview=1&page=journal`, "_blank"),
};
