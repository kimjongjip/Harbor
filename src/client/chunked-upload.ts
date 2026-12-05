/**
 * Sends one file of any size as a run of chunks (server: files.ts
 * startUpload/writeUpload/finishUpload). Each chunk is a short request, so
 * no request outlives the server's request timeouts, and a chunk that fails
 * is sent again from the last offset the server confirmed.
 */

/** The server refuses a larger chunk (UPLOAD_CHUNK_BYTES). */
export const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
const MIN_CHUNK_BYTES = 256 * 1024;
const FIRST_CHUNK_BYTES = 4 * 1024 * 1024;
/** Aim for chunks of about this long, far below the 45 s the remote
 * gateway allows for one request. */
const CHUNK_SECONDS = 8;
/** Consecutive failed attempts on one chunk before giving up. */
const ATTEMPTS = 8;
/** A chunk that sends nothing for this long is retried. */
const STALL_MS = 90_000;

export interface ChunkedUploadProgress {
  loaded: number;
  total: number;
  percent: number;
}

export interface ChunkedUploadRoutes {
  /** Starts the upload: POST with `body`, answers { id, path }. */
  start: string;
  body: Record<string, unknown>;
  /** Where the upload continues, by its id (default /api/uploads/:id). */
  upload?: (id: string) => string;
}

export interface ChunkedUploadOptions {
  headers: () => Record<string, string> | Promise<Record<string, string>>;
  signal: AbortSignal;
  onProgress?: (value: ChunkedUploadProgress) => void;
  /** Largest chunk to send, for routes that accept less. */
  maxChunk?: number;
  /** Test seam: waits between retries. */
  wait?: (ms: number) => Promise<void>;
}

class UploadRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const aborted = () => new DOMException("업로드를 취소했습니다.", "AbortError");

/** Waits `ms`, or rejects when the upload is cancelled. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    };
    const stop = () => {
      done();
      reject(aborted());
    };
    const timer = setTimeout(() => {
      done();
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

async function json(
  url: string,
  method: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: unknown,
) {
  const response = await fetch(url, {
    method,
    headers: {
      ...headers,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new UploadRefused(
      value.error || `서버가 업로드를 거절했습니다(HTTP ${response.status}).`,
      response.status,
      value.code,
    );
  return value;
}

/** One chunk by XHR, which reports upload progress; fetch does not. */
function sendChunk(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  signal: AbortSignal,
  progress: (loaded: number) => void,
) {
  return new Promise<{ received: number }>((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const request = new XMLHttpRequest();
    let stalled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        request.abort();
      }, STALL_MS);
    };
    const abort = () => request.abort();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    signal.addEventListener("abort", abort, { once: true });
    request.open("PUT", url);
    for (const [name, value] of Object.entries(headers))
      request.setRequestHeader(name, value);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = (event) => {
      watch();
      progress(event.loaded);
    };
    request.onload = () => {
      finish();
      let value: { error?: string; code?: string; received?: number } = {};
      try {
        value = JSON.parse(request.responseText);
      } catch {}
      if (request.status >= 200 && request.status < 300)
        resolve({ received: Number(value.received) });
      else
        reject(
          new UploadRefused(
            value.error ||
              `서버가 업로드를 거절했습니다(HTTP ${request.status}).`,
            request.status,
            value.code,
          ),
        );
    };
    request.onerror = () => {
      finish();
      reject(new Error("연결이 끊겼습니다."));
    };
    request.onabort = () => {
      finish();
      reject(
        signal.aborted
          ? aborted()
          : new Error(
              stalled ? "전송이 멈췄습니다." : "업로드 요청이 중단됐습니다.",
            ),
      );
    };
    watch();
    request.send(body);
  });
}

/** Whether a failed request is worth sending again. */
const retriable = (error: unknown) =>
  !(error instanceof UploadRefused) ||
  error.status === 409 ||
  error.status === 408 ||
  error.status === 429 ||
  error.status >= 500;

/**
 * Uploads `file`. Resolves with the server's { path, size } once the file
 * has its final name; rejects with an AbortError when cancelled. A failed or
 * cancelled upload leaves no partial file.
 */
export async function uploadInChunks(
  file: Blob,
  routes: ChunkedUploadRoutes,
  options: ChunkedUploadOptions,
): Promise<{ path: string; size: number }> {
  const { signal } = options;
  const wait = options.wait ?? ((ms: number) => pause(ms, signal));
  const total = file.size;
  const report = (loaded: number) =>
    options.onProgress?.({
      loaded,
      total,
      percent: total
        ? Math.min(100, Math.floor((loaded / total) * 100))
        : 100,
    });
  if (signal.aborted) throw aborted();
  const started = await json(
    routes.start,
    "POST",
    await options.headers(),
    signal,
    routes.body,
  );
  const id = String(started.id);
  const base = routes.upload?.(id) ?? `/api/uploads/${encodeURIComponent(id)}`;
  const cancel = async () => {
    try {
      await fetch(base, {
        method: "DELETE",
        headers: await options.headers(),
        keepalive: true,
      });
    } catch {}
  };
  try {
    const limit = Math.min(options.maxChunk ?? MAX_CHUNK_BYTES, MAX_CHUNK_BYTES);
    let size = Math.min(FIRST_CHUNK_BYTES, limit);
    let offset = 0;
    let failures = 0;
    report(0);
    while (offset < total) {
      const end = Math.min(total, offset + size);
      const began = performance.now();
      try {
        const result = await sendChunk(
          `${base}?offset=${offset}`,
          file.slice(offset, end),
          await options.headers(),
          signal,
          (loaded) => report(offset + loaded),
        );
        if (!Number.isSafeInteger(result.received) || result.received <= offset)
          throw new Error("서버의 업로드 응답을 읽지 못했습니다.");
        const seconds = Math.max(0.05, (performance.now() - began) / 1000);
        const rate = (result.received - offset) / seconds;
        offset = result.received;
        failures = 0;
        // Size the next chunk to take about CHUNK_SECONDS.
        size = Math.max(
          MIN_CHUNK_BYTES,
          Math.min(limit, size * 2, Math.round(rate * CHUNK_SECONDS)),
        );
        report(offset);
      } catch (error) {
        if (signal.aborted) throw aborted();
        if (!retriable(error) || ++failures >= ATTEMPTS) throw error;
        size = Math.max(MIN_CHUNK_BYTES, Math.floor(size / 2));
        await wait(Math.min(15_000, 500 * 2 ** failures));
        // The chunk may have arrived even if its answer did not: continue
        // from what the server has. If it cannot be asked either, send the
        // chunk again; a wrong offset is answered with 409 and asked again.
        let status: { received?: unknown };
        try {
          status = await json(base, "GET", await options.headers(), signal);
        } catch (error) {
          if (signal.aborted) throw aborted();
          if (!retriable(error)) throw error;
          continue;
        }
        const received = Number(status.received);
        if (!Number.isSafeInteger(received) || received < 0 || received > total)
          throw new Error("서버의 업로드 위치를 확인하지 못했습니다.");
        offset = received;
        report(offset);
      }
    }
    for (let attempt = 1; ; attempt++) {
      try {
        const done = await json(
          `${base}/complete`,
          "POST",
          await options.headers(),
          signal,
        );
        return { path: String(done.path), size: Number(done.size) };
      } catch (error) {
        if (signal.aborted) throw aborted();
        // A lost answer to a completed upload: the upload is gone because
        // it already has its name.
        if (
          attempt > 1 &&
          error instanceof UploadRefused &&
          error.status === 404
        )
          return { path: String(started.path), size: total };
        if (!retriable(error) || attempt >= 3) throw error;
        await wait(1000 * attempt);
      }
    }
  } catch (error) {
    await cancel();
    throw error;
  }
}

export { UploadRefused };
