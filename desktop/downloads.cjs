const path = require("node:path");

/** The app's own downloads: a server file, a folder archive, a PDF, a page
 * of the journal as a Word document. */
const DOWNLOAD_PATH =
  /^\/api\/(?:hosts\/[^/]+\/files\/(?:download|download-folder|pdf)|journal-files\/documents\/[^/]+)$/;
/** Chromium saves an error response like any file, so the server names the
 * reason in this header and the refusal is caught before it is saved. */
const ERROR_HEADER = "x-harbor-error";
const REFUSAL_TTL = 60_000;
const PROGRESS_INTERVAL = 200;
const KEEP = 100;
/** Attempts to continue a dropped download, waiting 1, 2, 4, 8, 16 s. */
const RESUME_ATTEMPTS = 5;
const RESUME_DELAY = 1000;

const header = (headers, name) => {
  const found = Object.entries(headers || {}).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
  return Array.isArray(found) ? found[0] : found;
};

/** The name of the requested file or folder: a refused request has no
 * file name of its own. */
const requestedName = (value) => {
  try {
    const target = new URL(value).searchParams.get("path") || "";
    return target.split(/[\\/]/).filter(Boolean).pop() || "";
  } catch {
    return "";
  }
};

/**
 * Follows each download the app starts and reports it to the page that
 * started it: still preparing, waiting for a save location, how much has
 * arrived, and at the end where it was saved, that it was cancelled, or why
 * it failed. Chromium only shows a taskbar bar, so without this a finished
 * download looked the same as one still running.
 */
class DesktopDownloads {
  constructor({
    origin,
    isAppPage,
    directory,
    progress,
    now = Date.now,
    later = (fn, ms) => setTimeout(fn, ms),
  }) {
    this.later = later;
    this.origin = origin;
    this.isAppPage = isAppPage;
    this.directory = directory;
    this.progress = progress;
    this.now = now;
    this.seq = 0;
    this.entries = new Map();
    this.refusals = new Map();
  }

  /** Whether a URL is one of the app's download routes. */
  isDownload(value) {
    try {
      const url = new URL(value);
      return url.origin === this.origin && DOWNLOAD_PATH.test(url.pathname);
    } catch {
      return false;
    }
  }

  /** Response headers of an app request (webRequest.onHeadersReceived):
   * remembers a refused download so it is not saved as a file. */
  headers(details) {
    if (details.statusCode < 400 || !this.isDownload(details.url)) return;
    let message = "";
    try {
      message = decodeURIComponent(
        header(details.responseHeaders, ERROR_HEADER) || "",
      );
    } catch {}
    const now = this.now();
    for (const [url, refusal] of this.refusals)
      if (now - refusal.at > REFUSAL_TTL) this.refusals.delete(url);
    this.refusals.set(details.url, {
      at: now,
      message: (
        message || `서버가 다운로드를 거절했습니다(HTTP ${details.statusCode}).`
      ).slice(0, 500),
    });
  }

  /** session "will-download". Returns the new entry, if it is tracked. */
  start(event, item, contents) {
    const url = item.getURLChain?.()[0] || item.getURL();
    if (
      !contents ||
      contents.isDestroyed?.() ||
      !this.isAppPage(contents.getURL()) ||
      !this.isDownload(url)
    ) {
      event.preventDefault();
      return undefined;
    }
    const entry = {
      id: String(++this.seq),
      url,
      contents,
      item,
      name: item.getFilename(),
      state: "choosing",
      received: 0,
      total: item.getTotalBytes(),
      savePath: "",
      error: "",
      sentAt: 0,
      resumes: 0,
      resuming: 0,
      stoppedAt: 0,
    };
    this.keep(entry);
    const refusal = this.refusals.get(url);
    if (refusal) {
      this.refusals.delete(url);
      event.preventDefault();
      entry.state = "failed";
      entry.name = requestedName(url) || entry.name;
      entry.error = refusal.message;
      entry.item = undefined;
      this.send(entry);
      return entry;
    }
    item.setSaveDialogOptions({
      title: "내 컴퓨터로 다운로드",
      buttonLabel: "저장",
      defaultPath: path.join(this.directory(), path.basename(entry.name)),
    });
    item.on("updated", (_event, state) => {
      if (state === "interrupted") {
        // A file continues from where it stopped: the server answers Range
        // requests while the file is unchanged. Try again a few times, then
        // end it; an interrupted download never ends on its own. A folder
        // archive is made as it is sent and cannot continue.
        this.update(entry);
        if (item.canResume?.() && entry.resumes < RESUME_ATTEMPTS) {
          entry.resumes++;
          entry.stoppedAt = entry.received;
          entry.resuming = entry.resumes;
          this.send(entry);
          this.later(() => {
            if (entry.item === item && item.getState?.() === "interrupted")
              item.resume();
          }, RESUME_DELAY * 2 ** (entry.resumes - 1));
          return;
        }
        entry.error ||= "연결이 끊겨 다운로드가 중단됐습니다. 다시 받으세요.";
        item.cancel();
        return;
      }
      // Bytes arrive again: later drops get their own attempts.
      if (entry.resuming && item.getReceivedBytes() > entry.stoppedAt) {
        entry.resuming = 0;
        entry.resumes = 0;
      }
      this.update(entry);
      if (this.now() - entry.sentAt >= PROGRESS_INTERVAL) this.send(entry);
    });
    item.once("done", (_event, state) => {
      this.update(entry);
      entry.state =
        state === "completed"
          ? "completed"
          : entry.error || state === "interrupted"
            ? "failed"
            : "cancelled";
      if (entry.state === "failed")
        entry.error ||= "다운로드가 중단됐습니다. 다시 받으세요.";
      entry.item = undefined;
      this.send(entry);
    });
    this.send(entry);
    return entry;
  }

  update(entry) {
    const item = entry.item;
    if (!item) return;
    entry.received = item.getReceivedBytes();
    entry.total = item.getTotalBytes();
    entry.savePath = item.getSavePath() || "";
    if (entry.savePath) entry.name = path.basename(entry.savePath);
    entry.state = entry.savePath ? "progressing" : "choosing";
  }

  send(entry) {
    entry.sentAt = this.now();
    const contents = entry.contents;
    if (contents && !contents.isDestroyed()) {
      contents.send("harbor:download", this.view(entry));
      this.progress?.(contents, this.bar(contents.id));
    }
  }

  view(entry) {
    return {
      id: entry.id,
      url: entry.url,
      name: entry.name,
      state: entry.state,
      received: entry.received,
      total: entry.total,
      ...(entry.savePath ? { savePath: entry.savePath } : {}),
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.resuming ? { resuming: entry.resuming } : {}),
    };
  }

  /** The window's taskbar bar over its running downloads: a fraction, 2
   * (indeterminate) when a size is unknown, or -1 to hide it. */
  bar(contentsId) {
    const active = [...this.entries.values()].filter(
      (entry) =>
        entry.contents.id === contentsId &&
        (entry.state === "choosing" || entry.state === "progressing"),
    );
    if (!active.length) return -1;
    if (active.some((entry) => !(entry.total > 0))) return 2;
    const total = active.reduce((sum, entry) => sum + entry.total, 0);
    return active.reduce((sum, entry) => sum + entry.received, 0) / total;
  }

  keep(entry) {
    this.entries.set(entry.id, entry);
    for (const [id, old] of this.entries) {
      if (this.entries.size <= KEEP) break;
      if (!old.item) this.entries.delete(id);
    }
  }

  own(contentsId, id) {
    const entry = this.entries.get(String(id));
    return entry && entry.contents.id === contentsId ? entry : undefined;
  }

  /** The saved file of a finished download from this page, to show it in
   * its folder. */
  saved(contentsId, id) {
    const entry = this.own(contentsId, id);
    return entry?.state === "completed" && entry.savePath
      ? entry.savePath
      : undefined;
  }

  /** Cancels a running download from this page. */
  cancel(contentsId, id) {
    const entry = this.own(contentsId, id);
    if (!entry?.item) return false;
    entry.item.cancel();
    return true;
  }
}

module.exports = { DesktopDownloads, DOWNLOAD_PATH, ERROR_HEADER };
