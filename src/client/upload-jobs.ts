import { useEffect, useSyncExternalStore } from "react";
import { getToken } from "./api";
import { uploadInChunks } from "./chunked-upload";
import { needsFileAuthentication } from "./file-errors";
import { prepareUploadSelection } from "./upload-plan";
import type { UploadSelection } from "./upload-selection";

/**
 * Uploads belong to the page, not to the view that started them: leaving
 * the files page or switching the sidebar must not cancel a transfer. A
 * view shows the newest upload it started; while no such view is on
 * screen, the upload tray shows it instead.
 */

/** Where an upload was started, and where its progress is shown. */
export type UploadOrigin = "files" | "explorer";

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  percent: number;
  status: "queued" | "uploading" | "done" | "error" | "cancelled";
  error?: string;
}

export interface UploadJob {
  id: string;
  origin: UploadOrigin;
  hostId: string;
  hostName: string;
  /** The folder the files go into. */
  target: string;
  /** The folder the view had open; it is read again when files land there. */
  rootPath?: string;
  items: UploadItem[];
  state: "preparing" | "uploading" | "done" | "partial" | "failed" | "cancelled";
  directoryCount: number;
  completed: number;
  /** Folders were made or files written on the server. */
  changed: boolean;
  /** Why preparing the upload failed. */
  error?: string;
}

export const uploadRunning = (job: UploadJob) =>
  job.state === "preparing" || job.state === "uploading";

type Snapshot = {
  jobs: UploadJob[];
  /** How many views of each origin are on screen. */
  viewing: Record<UploadOrigin, number>;
};

let snapshot: Snapshot = { jobs: [], viewing: { files: 0, explorer: 0 } };
const listeners = new Set<() => void>();
/** Running uploads, changed in place and copied out to the snapshot. */
const live = new Map<string, { job: UploadJob; controller: AbortController }>();
const finished = new Set<(job: UploadJob) => void>();
const problems = new Set<(job: UploadJob, error: unknown) => void>();

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  guardUnload();
  for (const listener of listeners) listener();
}

// Progress from thousands of files is shown about ten times a second; the
// running copy changes in place, so a step costs nothing until then.
let timer: ReturnType<typeof setTimeout> | undefined;
function flush() {
  clearTimeout(timer);
  timer = undefined;
  publish({
    jobs: snapshot.jobs.map((job) => {
      const running = live.get(job.id)?.job;
      return running ? { ...running, items: running.items.slice() } : job;
    }),
  });
}
const later = () => {
  timer ??= setTimeout(flush, 100);
};

// Closing or reloading the window would end every upload in it.
const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
let guarding = false;
function guardUnload() {
  const running = snapshot.jobs.some(uploadRunning);
  if (running === guarding || typeof window === "undefined") return;
  guarding = running;
  if (running) window.addEventListener("beforeunload", beforeUnload);
  else window.removeEventListener("beforeunload", beforeUnload);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const read = () => snapshot;

export function useUploadJobs() {
  return useSyncExternalStore(subscribe, read, read);
}

/** The upload started from `origin`, running or not yet dismissed. */
export function useUploadJob(origin: UploadOrigin) {
  return useUploadJobs().jobs.find((job) => job.origin === origin);
}

/** Marks a view of `origin` as on screen while it is mounted. */
export function useUploadView(origin: UploadOrigin) {
  useEffect(() => {
    const count = (change: number) =>
      publish({
        viewing: {
          ...snapshot.viewing,
          [origin]: Math.max(0, snapshot.viewing[origin] + change),
        },
      });
    count(1);
    return () => count(-1);
  }, [origin]);
}

/** Called once for every upload that ends, however it ends. */
export function onUploadFinished(listener: (job: UploadJob) => void) {
  finished.add(listener);
  return () => {
    finished.delete(listener);
  };
}

/** Called for an error a view should show: a failed preparation, or a file
 * refused because the host needs signing in again. */
export function onUploadProblem(
  listener: (job: UploadJob, error: unknown) => void,
) {
  problems.add(listener);
  return () => {
    problems.delete(listener);
  };
}

export function cancelUpload(id: string) {
  live.get(id)?.controller.abort();
}

/** Removes a finished upload from its view and the tray. */
export function dismissUpload(id: string) {
  if (live.has(id)) return;
  publish({ jobs: snapshot.jobs.filter((job) => job.id !== id) });
}

/**
 * Starts uploading `selection` into `target` on the host. One upload runs
 * per origin at a time; returns undefined when one is already running.
 */
export function startUpload(request: {
  origin: UploadOrigin;
  hostId: string;
  hostName: string;
  target: string;
  rootPath?: string;
  selection: UploadSelection;
}): string | undefined {
  const { origin, selection } = request;
  if (snapshot.jobs.some((job) => job.origin === origin && uploadRunning(job)))
    return undefined;
  if (!selection.files.length && !selection.directories.length) return undefined;
  const job: UploadJob = {
    id: crypto.randomUUID(),
    origin,
    hostId: request.hostId,
    hostName: request.hostName,
    target: request.target,
    rootPath: request.rootPath,
    items: selection.files.map(({ file, relativePath }) => ({
      id: crypto.randomUUID(),
      name: relativePath,
      size: file.size,
      percent: 0,
      status: "queued",
    })),
    state: "preparing",
    directoryCount: 0,
    completed: 0,
    changed: false,
  };
  const controller = new AbortController();
  live.set(job.id, { job, controller });
  publish({
    jobs: [
      // A view shows one upload: the new one replaces a finished one there.
      ...snapshot.jobs.filter((other) => other.origin !== origin),
      { ...job, items: job.items.slice() },
    ],
  });
  void run(job, selection, controller.signal);
  return job.id;
}

async function run(job: UploadJob, selection: UploadSelection, signal: AbortSignal) {
  const report = (error: unknown) => {
    for (const listener of problems) listener({ ...job }, error);
  };
  const setItem = (index: number, value: Partial<UploadItem>) => {
    job.items[index] = { ...job.items[index], ...value };
  };
  let failures = 0;
  try {
    const plan = await prepareUploadSelection(job.hostId, job.target, selection, signal);
    const destinations = new Map(
      plan.files.map((item) => [item.relativePath, item]),
    );
    job.state = "uploading";
    job.directoryCount = plan.directoryCount;
    job.changed = plan.directoryCount > 0;
    flush();
    for (const [index, { file, relativePath }] of selection.files.entries()) {
      if (signal.aborted) {
        setItem(index, { status: "cancelled" });
        continue;
      }
      setItem(index, { status: "uploading" });
      later();
      try {
        const destination = destinations.get(relativePath);
        if (!destination)
          throw new Error("업로드할 파일 목록을 확인하지 못했습니다.");
        let shown = -1;
        await uploadInChunks(
          file,
          {
            start: `/api/hosts/${encodeURIComponent(job.hostId)}/files/uploads`,
            body: {
              path: destination.directory,
              name: destination.name,
              size: file.size,
            },
          },
          {
            headers: () => ({ "X-Harbor-Token": getToken() }),
            signal,
            onProgress: ({ percent }) => {
              if (percent === shown) return;
              shown = percent;
              setItem(index, { percent });
              later();
            },
          },
        );
        setItem(index, { status: "done", percent: 100 });
        job.completed++;
        job.changed = true;
      } catch (error) {
        failures++;
        if (!signal.aborted && needsFileAuthentication(error)) report(error);
        setItem(index, {
          status: signal.aborted ? "cancelled" : "error",
          error: (error as Error).message,
        });
      }
      later();
    }
    job.state = signal.aborted ? "cancelled" : failures ? "partial" : "done";
  } catch (error) {
    const message = (error as Error).message;
    job.state = signal.aborted ? "cancelled" : "failed";
    if (!signal.aborted) job.error = message;
    job.items = job.items.map((item) => ({
      ...item,
      status: signal.aborted ? "cancelled" : "error",
      error: message,
    }));
    if (!signal.aborted) report(error);
  } finally {
    flush();
    live.delete(job.id);
    const done = snapshot.jobs.find((item) => item.id === job.id) || job;
    for (const listener of finished) listener(done);
  }
}

/** One line on where the upload stands, for the tray and the explorer. */
export function uploadSummary(job: UploadJob) {
  const total = job.items.length;
  const folders = job.directoryCount ? ` · ${job.directoryCount}개 폴더` : "";
  switch (job.state) {
    case "preparing":
      return "폴더와 파일 업로드 준비 중";
    case "uploading": {
      const index = job.items.findIndex((item) => item.status === "uploading");
      const current = job.items[index];
      return current
        ? `${index + 1}/${total} · ${current.name} ${current.percent}%`
        : `${job.completed}/${total} · 올리는 중`;
    }
    case "done":
      return `${job.completed}개 파일${folders} 업로드 완료`;
    case "partial": {
      const failed = job.items.find((item) => item.status === "error");
      return `일부 파일 업로드 실패 · ${job.completed}/${total}개 파일 완료${folders}${failed?.error ? ` · ${failed.name}: ${failed.error}` : ""}`;
    }
    case "failed":
      return `업로드 준비 실패 · ${job.error || ""}`.trim();
    case "cancelled":
      return `업로드 취소 · ${job.completed}/${total}개 파일 완료`;
  }
}
