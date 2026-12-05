import { useSyncExternalStore } from "react";

/** A download as the desktop shell reports it (desktop/downloads.cjs). */
export interface DesktopDownload {
  id: string;
  url: string;
  name: string;
  state: "choosing" | "progressing" | "completed" | "cancelled" | "failed";
  received: number;
  total: number;
  savePath?: string;
  error?: string;
  /** The connection dropped; this attempt to continue (1–5) is pending. */
  resuming?: number;
}

/** A download in the tray: "preparing" until the server starts sending
 * (a folder is archived first), then as the shell reports it. */
export interface DownloadView {
  key: string;
  id?: string;
  url: string;
  name: string;
  folder: boolean;
  state: "preparing" | DesktopDownload["state"];
  received: number;
  total: number;
  savePath?: string;
  error?: string;
  resuming?: number;
  requestedAt: number;
  retry?: () => void;
}

let items: DownloadView[] = [];
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
let seq = 0;
const CANCELLED_MS = 4000;

const emit = () => {
  for (const listener of listeners) listener();
};
const set = (next: DownloadView[]) => {
  items = next.slice(-8);
  emit();
};

/** The desktop app reports downloads; a browser shows its own. */
export const tracksDownloads = () =>
  typeof window !== "undefined" && !!window.harborDesktop?.onDownload;

function receive(download: DesktopDownload) {
  let index = items.findIndex((item) => item.id === download.id);
  // The newest request for the same address that the shell has not
  // reported yet.
  if (index < 0)
    for (let i = items.length - 1; i >= 0; i--)
      if (!items[i].id && items[i].url === download.url) {
        index = i;
        break;
      }
  const previous = index >= 0 ? items[index] : undefined;
  const view: DownloadView = {
    key: previous?.key || `d${++seq}`,
    folder: previous?.folder ?? false,
    requestedAt: previous?.requestedAt ?? Date.now(),
    retry: previous?.retry,
    ...download,
    // The shell only knows the server's name until a save path is chosen;
    // a refused download has no useful name at all.
    name: download.savePath
      ? download.name
      : previous?.name || download.name,
  };
  set(
    index >= 0
      ? items.map((item, i) => (i === index ? view : item))
      : [...items, view],
  );
  if (view.state === "cancelled")
    setTimeout(() => dismissDownload(view.key), CANCELLED_MS);
}

function listen() {
  if (unsubscribe || !tracksDownloads()) return;
  unsubscribe = window.harborDesktop!.onDownload!(receive);
}

/** Shows a download in the tray as soon as it is requested. */
export function trackDownload(
  url: string,
  name: string,
  folder: boolean,
  retry?: () => void,
) {
  if (!tracksDownloads()) return;
  listen();
  set([
    ...items,
    {
      key: `d${++seq}`,
      url,
      name,
      folder,
      state: "preparing",
      received: 0,
      total: 0,
      requestedAt: Date.now(),
      retry,
    },
  ]);
}

export function dismissDownload(key: string) {
  if (items.some((item) => item.key === key))
    set(items.filter((item) => item.key !== key));
}

export function useDownloads() {
  listen();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => items,
    () => items,
  );
}
