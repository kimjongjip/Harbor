import { talkReader } from "../shared/peer-history.js";
import { agyId, agyTimelineStep } from "./native-agy-transcript.js";
import type { HistoryDetail } from "../shared/history.js";
import { createReadStream, createWriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { Transform, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Client, SFTPWrapper, Stats } from "ssh2";
import type { DirectoryView, HostConfig } from "../shared/types.js";
import { passwordConnection } from "./ssh-connect.js";
import { shellQuote } from "./ssh.js";
import { fileMediaKind } from "../shared/file-media.js";
import {
  uploadParts,
  validateUploadManifest,
  type UploadManifest,
  type UploadDestination,
} from "../shared/upload-tree.js";

/** The most one request of a chunked upload may carry. A file of any size
 * is sent as a run of these, so no single request outlives the HTTP
 * request timeouts (45 s through the remote gateway, 5 min locally). */
export const UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
/** An upload nobody has added to for this long is dropped with its
 * partial file. */
const UPLOAD_IDLE_MS = 6 * 60 * 60 * 1000;

interface UploadSession {
  id: string;
  /** Who may continue it: "app" (the desktop app and paired PCs) or
   * "mobile:<terminal id>". */
  owner: string;
  hostId: string;
  destination: string;
  temp: string;
  size: number;
  received: number;
  busy: boolean;
  touchedAt: number;
  /** A file the user placed, shown in the activity log (not attachments). */
  logged: boolean;
}
const uploadError = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });
export function safeFilename(name: string) {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.length > 255 ||
    /[\x00-\x1f/\\]/.test(name)
  )
    throw new Error("파일 이름에 경로 또는 제어 문자를 사용할 수 없습니다.");
  return name;
}
export function validateFilePath(
  host: Pick<HostConfig, "kind">,
  value: string,
) {
  if (
    !value ||
    /[\0\r\n]/.test(value) ||
    !(host.kind === "ssh"
      ? path.posix.isAbsolute(value)
      : path.isAbsolute(value))
  )
    throw new Error("파일의 절대 경로를 입력하세요.");
  return value;
}
const call = <T>(
  fn: (cb: (error: Error | undefined | null, result: T) => void) => void,
) =>
  new Promise<T>((resolve, reject) =>
    fn((e, result) => (e ? reject(e) : resolve(result))),
  );
export class Files {
  private connections = new Map<
    string,
    { connection: Client; sftp: SFTPWrapper }
  >();
  private opening = new Map<string, Promise<SFTPWrapper>>();
  private generations = new Map<string, number>();
  private attachmentHomes = new Map<string, Promise<string>>();
  constructor(private password: (id: string) => string | undefined) {}
  /** Server-only editor transport; callers must enforce their terminal workspace scope. */
  async editorSftp(host: HostConfig) {
    if (host.kind !== "ssh") throw new Error("SSH 서버를 선택하세요.");
    return this.sftp(host);
  }
  /** Read only the login user's skill locations; never run an AI CLI or read auth files. */
  async skillLocations(
    host: HostConfig,
  ): Promise<{ home: string; claudeConfig: string }> {
    if (host.kind === "local")
      return {
        home: homedir(),
        claudeConfig: validateFilePath(
          host,
          process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude"),
        ),
      };
    await this.sftp(host);
    const connection = this.connections.get(host.id)!.connection;
    const command = `exec "\${SHELL:-/bin/sh}" -lc ${shellQuote('printf \'%s\\0%s\\0\' "$HOME" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" >&3')} 3>&1 >/dev/null`;
    return new Promise((resolve, reject) => {
      connection.exec(command, (error, channel) => {
        if (error) return reject(error);
        let output = "";
        const timer = setTimeout(() => {
          channel.close();
          reject(new Error("스킬 저장 경로 확인 시간이 초과됐습니다."));
        }, 10000);
        channel.setEncoding("utf8");
        channel.on("data", (chunk: string) => {
          output += chunk;
          if (output.length > 16000) {
            clearTimeout(timer);
            channel.close();
            reject(new Error("스킬 저장 경로가 너무 깁니다."));
          }
        });
        channel.stderr.resume();
        channel.on("error", (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
        channel.on("close", (code: number) => {
          clearTimeout(timer);
          try {
            const values = output.split("\0");
            if (code || values.length !== 3 || values[2] !== "")
              throw new Error("스킬 저장 경로를 확인하지 못했습니다.");
            resolve({
              home: validateFilePath(host, values[0]),
              claudeConfig: validateFilePath(host, values[1]),
            });
          } catch (err) {
            reject(err);
          }
        });
      });
    });
  }
  private async sftp(host: HostConfig) {
    const existing = this.connections.get(host.id);
    if (existing) return existing.sftp;
    const pending = this.opening.get(host.id);
    if (pending) return pending;
    const generation = this.generations.get(host.id) ?? 0;
    const promise = (async () => {
      const connection = await passwordConnection(host, this.password(host.id));
      try {
        if ((this.generations.get(host.id) ?? 0) !== generation)
          throw new Error("파일 연결이 취소됐습니다. 서버에 다시 연결하세요.");
        const sftp = await call<SFTPWrapper>((cb) => connection.sftp(cb));
        if ((this.generations.get(host.id) ?? 0) !== generation)
          throw new Error("파일 연결이 취소됐습니다. 서버에 다시 연결하세요.");
        this.connections.set(host.id, { connection, sftp });
        const closed = () => {
          const entry = this.connections.get(host.id);
          if (entry?.connection === connection) {
            this.connections.delete(host.id);
            this.attachmentHomes.delete(host.id);
          }
        };
        connection.on("close", closed);
        sftp.on("close", closed);
        sftp.on("error", () => {
          closed();
          connection.end();
        });
        return sftp;
      } catch (e) {
        connection.end();
        throw e;
      }
    })().finally(() => {
      if (this.opening.get(host.id) === promise) this.opening.delete(host.id);
    });
    this.opening.set(host.id, promise);
    return promise;
  }
  async list(host: HostConfig, directory: string): Promise<DirectoryView> {
    if (host.kind === "local") {
      const canonical = await fs.realpath(
        validateFilePath(host, directory || host.defaultCwd),
      );
      const names = await fs.readdir(canonical, { withFileTypes: true });
      const entries: DirectoryView["entries"] = [];
      // Bound filesystem concurrency for large directories.
      const visible = names.slice(0, 5000);
      for (let start = 0; start < visible.length; start += 30)
        await Promise.all(
          visible.slice(start, start + 30).map(async (entry) => {
            const full = path.join(canonical, entry.name);
            try {
              const stat = await fs.lstat(full);
              entries.push({
                name: entry.name,
                path: full,
                kind: stat.isDirectory()
                  ? "directory"
                  : stat.isSymbolicLink()
                    ? "symlink"
                    : stat.isFile()
                      ? "file"
                      : "other",
                size: stat.size,
                modifiedAt: stat.mtimeMs,
                mode: stat.mode,
              });
            } catch {
              /* File may disappear while listing. */
            }
          }),
        );
      return {
        path: canonical,
        parent: path.dirname(canonical),
        entries,
        truncated: names.length > 5000,
      };
    }
    const sftp = await this.sftp(host);
    const canonical = await call<string>((cb) =>
      sftp.realpath(
        directory ? validateFilePath(host, directory) : host.defaultCwd || ".",
        cb,
      ),
    );
    const entries = await call<any[]>((cb) => sftp.readdir(canonical, cb));
    return {
      path: canonical,
      parent: path.posix.dirname(canonical),
      entries: entries.slice(0, 5000).map((e) => ({
        name: e.filename,
        path: path.posix.join(canonical, e.filename),
        kind: e.attrs.isDirectory()
          ? "directory"
          : e.attrs.isSymbolicLink()
            ? "symlink"
            : e.attrs.isFile()
              ? "file"
              : "other",
        size: e.attrs.size,
        modifiedAt: e.attrs.mtime * 1000,
        mode: e.attrs.mode,
      })),
      truncated: entries.length > 5000,
    };
  }
  private async readableFile(host: HostConfig, filename: string) {
    validateFilePath(host, filename);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const stat = sftp
      ? await call<Stats>((cb) => sftp.stat(filename, cb))
      : await fs.stat(filename);
    if (!stat.isFile()) throw new Error("파일을 선택해 다운로드해 주세요.");
    return {
      size: stat.size,
      modifiedAt: sftp
        ? Number((stat as Stats).mtime) * 1000
        : Number((stat as import("node:fs").Stats).mtimeMs),
      name: (host.kind === "ssh" ? path.posix : path).basename(filename),
      read: (range?: { start: number; end: number }) =>
        sftp
          ? sftp.createReadStream(filename, range)
          : createReadStream(filename, range),
    };
  }
  /** A file to download; read() takes a byte range to continue one. */
  async download(host: HostConfig, filename: string) {
    return this.readableFile(host, filename);
  }
  /** Bounded read-only telemetry, using the existing file transport. */
  private agyPages = new Map<
    string,
    { stamp: string; at: number; page: HistoryDetail }
  >();
  async nativeAgyPage(
    host: HostConfig,
    id: string,
    cwd: string,
    cursor?: string,
  ): Promise<HistoryDetail> {
    if (!agyId.test(id) || (cursor !== undefined && !/^\d{1,16}$/.test(cursor)))
      throw Error("잘못된 Antigravity 대화 위치입니다.");
    const filename = await this.resolvePath(
      host,
      "~/.gemini/antigravity-cli/brain/" +
        id +
        "/.system_generated/logs/transcript_full.jsonl",
      "",
    );
    const file = await this.readableFile(host, filename);
    const end = cursor === undefined ? file.size : Number(cursor);
    if (!Number.isSafeInteger(end) || end < 0 || end > file.size)
      throw Error("Antigravity 기록 위치가 바뀌었습니다.");
    const key = JSON.stringify([
      host.id,
      host.kind,
      host.username,
      host.address,
      host.port,
      host.identityFile,
      id,
      cwd,
      cursor,
    ]);
    const stamp = file.size + ":" + file.modifiedAt,
      cached = this.agyPages.get(key);
    if (cached?.stamp === stamp && Date.now() - cached.at < 15000)
      return cached.page;
    const start = Math.max(0, end - 2 * 1024 * 1024),
      chunks: Buffer[] = [];
    if (end > start) {
      const stream = file.read({ start, end: end - 1 });
      const timer = setTimeout(
        () => stream.destroy(new Error("Antigravity 기록 조회 시간 초과")),
        10000,
      );
      try {
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      } finally {
        clearTimeout(timer);
        stream.destroy();
      }
    }
    const bytes = Buffer.concat(chunks);
    const firstBreak = bytes.indexOf(10);
    const offset =
      start === 0 ? 0 : firstBreak < 0 ? bytes.length : firstBreak + 1;
    let older =
      start && firstBreak >= 0 && firstBreak < bytes.length - 1
        ? start + offset
        : start;
    const items: HistoryDetail["items"] = [];
    let count = 0, speakers = 0;
    for (let right = bytes.length; right > offset;) {
      if (bytes[right - 1] === 10) right--;
      if (right <= offset) break;
      const left = Math.max(offset, bytes.lastIndexOf(10, right - 1) + 1);
      const step = agyTimelineStep(bytes.toString("utf8", left, right));
      if (step.length) {
        const length = step.reduce((sum,item)=>sum+item.text.length+(item.detail?.length ?? 0),0);
        if (
          items.length &&
          (speakers >= 60 || items.length >= 600 || count + length > 256000)
        ) {
          older = start + right;
          break;
        }
        speakers += step.filter(item => item.kind === "user" || item.kind === "assistant").length;
        items.push(...step.reverse());
        count += length;
      }
      right = left;
    }
    items.reverse();
    const shown = items.flatMap(talkReader());
    const page: HistoryDetail = {
      thread: {
        id,
        hostId: host.id,
        provider: "antigravity",
        title: "Antigravity",
        cwd,
        preview: "",
        updatedAt: file.modifiedAt,
        source: "cli",
        active: true,
      },
      items: shown.filter(item => ["assistant", "user", "talk"].includes(item.kind)),
      timeline: shown,
      nextCursor: older > 0 ? String(older) : null,
    };
    this.agyPages.set(key, { stamp, at: Date.now(), page });
    if (this.agyPages.size > 12)
      this.agyPages.delete(this.agyPages.keys().next().value!);
    return page;
  }
  async usageSnapshot(host: HostConfig, filename: string) {
    const resolved = await this.resolvePath(host, filename, "");
    const file = await this.readableFile(host, resolved);
    if (file.size > 16384) throw new Error("Usage snapshot is too large");
    const chunks: Buffer[] = [];
    const stream = file.read({ start: 0, end: 16383 });
    const timer = setTimeout(
      () => stream.destroy(new Error("Usage read timed out")),
      4000,
    );
    try {
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      clearTimeout(timer);
      stream.destroy();
    }
  }

  /** Bounded read-only telemetry, using the existing file transport. */
  async usageTail(host: HostConfig, filename: string) {
    const file = await this.readableFile(host, filename);
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      throw new Error("Invalid usage file size");
    const start = Math.max(0, file.size - 256 * 1024);
    if (!file.size) return "";
    const chunks: Buffer[] = [];
    const stream = file.read({ start, end: file.size - 1 });
    const timer = setTimeout(
      () => stream.destroy(new Error("Usage read timed out")),
      8000,
    );
    try {
      for await (const part of stream) chunks.push(Buffer.from(part));
      const text = Buffer.concat(chunks).toString("utf8");
      return start ? text.slice(text.indexOf("\n") + 1) : text;
    } finally {
      clearTimeout(timer);
      stream.destroy();
    }
  }
  async usageChunk(host: HostConfig, filename: string, start: number) {
    if (!Number.isSafeInteger(start) || start < 0)
      throw new Error("Invalid usage offset");
    const file = await this.readableFile(host, filename);
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      throw new Error("Invalid usage file size");
    const size = file.size;
    if (start >= size) return { size, data: Buffer.alloc(0) };
    const stream = file.read({
      start,
      end: Math.min(size, start + 256 * 1024) - 1,
    });
    const timer = setTimeout(
      () => stream.destroy(new Error("Usage read timed out")),
      8000,
    );
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      return { size, data: Buffer.concat(chunks) };
    } finally {
      clearTimeout(timer);
      stream.destroy();
    }
  }
  async resolvePath(host: HostConfig, filename: string, cwd: string) {
    if (!filename || /[\0\r\n]/.test(filename))
      throw new Error("파일 경로를 확인하세요.");
    const paths = host.kind === "ssh" ? path.posix : path;
    if (paths.isAbsolute(filename)) return validateFilePath(host, filename);
    const isHomePath = (value: string) =>
      value === "~" ||
      value.startsWith("~/") ||
      (host.kind === "local" && value.startsWith("~\\"));
    let home: string | undefined;
    const getHome = async () => {
      if (!home) {
        if (host.kind === "local") home = homedir();
        else {
          const sftp = await this.sftp(host);
          home = await call<string>((cb) => sftp.realpath(".", cb));
        }
        // Never allow path.posix.resolve to fall back to this machine's cwd.
        validateFilePath(host, home);
      }
      return home;
    };
    if (isHomePath(filename))
      return paths.resolve(await getHome(), filename.slice(2));
    let base = cwd || host.defaultCwd || "~";
    if (/[\0\r\n]/.test(base)) throw new Error("Invalid working directory");
    if (isHomePath(base)) base = paths.resolve(await getHome(), base.slice(2));
    else if (!paths.isAbsolute(base))
      base = paths.resolve(await getHome(), base);
    return paths.resolve(validateFilePath(host, base), filename);
  }
  async preview(host: HostConfig, filename: string, cwd: string) {
    let resolved = await this.resolvePath(host, filename, cwd);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const statPath = (value: string) =>
      sftp ? call<Stats>((cb) => sftp.stat(value, cb)) : fs.stat(value);
    const paths = host.kind === "ssh" ? path.posix : path;
    const missing = (error: unknown) =>
      ["ENOENT", "ENOTDIR", 2].includes(
        (error as NodeJS.ErrnoException)?.code as string | number,
      );
    let resolvedFrom: string | undefined;
    let stat;
    try {
      stat = await statPath(resolved);
    } catch (error) {
      // CLI answers often use repository-relative links from a nested cwd.
      // Honor the exact location first; explicit relative/absolute paths stay exact.
      if (
        !missing(error) ||
        paths.isAbsolute(filename) ||
        /^(?:~(?:[/\\]|$)|\.\.?[/\\])/.test(filename) ||
        filename
          .split(host.kind === "ssh" ? /\// : /[/\\]/)
          .some((part) => part === "." || part === "..")
      )
        throw error;
      let directory = await this.resolvePath(host, ".", cwd);
      const originalDirectory = directory;
      let repository: string | undefined;
      const attempted = [resolved];
      for (let depth = 0; depth < 16; depth++) {
        let marker;
        try {
          marker = await statPath(paths.join(directory, ".git"));
        } catch (failure) {
          if (!missing(failure)) throw failure;
        }
        if (marker?.isDirectory() || marker?.isFile()) {
          repository = directory;
          // Stop at the nearest repository/worktree; never search other projects.
          const candidate = paths.resolve(directory, filename);
          const inside = paths.relative(directory, candidate);
          if (
            candidate !== resolved &&
            inside !== ".." &&
            !inside.startsWith(`..${paths.sep}`) &&
            !paths.isAbsolute(inside)
          ) {
            attempted.push(candidate);
            try {
              stat = await statPath(candidate);
              resolved = candidate;
              resolvedFrom = directory;
            } catch (failure) {
              if (!missing(failure)) throw failure;
            }
          }
          break;
        }
        const parent = paths.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
      // A non-Git document folder may also be repeated in a CLI link:
      // /project/docs + docs/guide.md means /project/docs/guide.md.
      // Only remove this explicit one-folder overlap, never search siblings.
      const first = filename.split(host.kind === "ssh" ? /\// : /[/\\]/)[0];
      const folder = paths.basename(originalDirectory);
      const sameFolder =
        host.kind === "local" && process.platform === "win32"
          ? first.toLowerCase() === folder.toLowerCase()
          : first === folder;
      if (!stat && sameFolder && filename.length > first.length) {
        const base = paths.dirname(originalDirectory);
        const candidate = paths.resolve(base, filename);
        const inside = repository ? paths.relative(repository, candidate) : "";
        if (
          candidate !== resolved &&
          inside !== ".." &&
          !inside.startsWith(`..${paths.sep}`) &&
          !paths.isAbsolute(inside)
        ) {
          attempted.push(candidate);
          try {
            stat = await statPath(candidate);
            resolved = candidate;
            resolvedFrom = base;
          } catch (failure) {
            if (!missing(failure)) throw failure;
          }
        }
      }
      if (!stat)
        throw new Error(
          `파일을 찾을 수 없습니다. 확인한 경로: ${attempted.join(" · ")}`,
          { cause: error },
        );
    }
    const base = {
      name: (host.kind === "ssh" ? path.posix : path).basename(resolved),
      path: resolved,
      size: stat.size,
      ...(resolvedFrom ? { resolvedFrom } : {}),
    };
    if (stat.isDirectory()) return { ...base, kind: "directory" };
    if (!stat.isFile()) throw new Error("일반 파일만 미리볼 수 있습니다.");
    if (/\.html?$/i.test(resolved)) return { ...base, kind: "html" };
    // PowerPoint decks are drawn in the window from the downloaded file.
    if (/\.(?:pptx|ppsx|potx|pptm)$/i.test(resolved))
      return { ...base, kind: "slides" };
    // Excel workbooks and Word documents are read the same way.
    if (/\.(?:xlsx|xlsm|xltx|xltm)$/i.test(resolved))
      return { ...base, kind: "spreadsheet" };
    if (/\.(?:docx|docm|dotx|dotm)$/i.test(resolved))
      return { ...base, kind: "document" };
    const mediaKind = fileMediaKind(resolved);
    if (mediaKind) return { ...base, kind: mediaKind, streaming: true };
    const stream = sftp
      ? sftp.createReadStream(resolved, { start: 0, end: 256 * 1024 - 1 })
      : createReadStream(resolved, { start: 0, end: 256 * 1024 - 1 });
    const chunks = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (bytes.includes(0)) return { ...base, kind: "binary" };
    return {
      ...base,
      kind: "text",
      text: bytes.toString("utf8"),
      truncated: stat.size > bytes.length,
    };
  }
  async htmlResource(host: HostConfig, root: string, relative: string) {
    const parts = relative.split("/");
    if (
      !relative ||
      /[\\:\x00-\x1f]/.test(relative) ||
      parts.some((part) => !part || part.startsWith("."))
    )
      throw new Error("HTML 문서 폴더 안의 파일만 열 수 있습니다.");
    const paths = host.kind === "ssh" ? path.posix : path;
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const canonical = (value: string) =>
      sftp
        ? call<string>((cb) => sftp.realpath(value, cb))
        : fs.realpath(value);
    const base = await canonical(validateFilePath(host, root));
    const filename = await canonical(paths.join(base, ...parts));
    const child = paths.relative(base, filename);
    if (
      !child ||
      child === ".." ||
      child.startsWith(`..${paths.sep}`) ||
      paths.isAbsolute(child)
    )
      throw new Error("HTML 문서 폴더 밖의 파일은 읽을 수 없습니다.");
    const stat = sftp
      ? await call<Stats>((cb) => sftp.stat(filename, cb))
      : await fs.stat(filename);
    if (!stat.isFile())
      throw new Error("일반 HTML 파일과 리소스만 열 수 있습니다.");
    // Opening a preview is metadata-only. Read only when the browser requests
    // content; never buffer the entire HTML/JSON in the backend (or read it twice).
    return {
      root: base,
      size: stat.size,
      openRead: (range = { start: 0, end: stat.size - 1 }): Readable => {
        if (!stat.size) return Readable.from([]);
        const options = { ...range, highWaterMark: 64 * 1024 };
        return sftp
          ? sftp.createReadStream(filename, options)
          : createReadStream(filename, options);
      },
    };
  }
  async researchDirectory(host: HostConfig, directory: string) {
    const resolved = await this.resolvePath(host, directory, "~");
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const canonical = sftp
      ? await call<string>((cb) => sftp.realpath(resolved, cb))
      : await fs.realpath(resolved);
    validateFilePath(host, canonical);
    const details = sftp
      ? await call<Stats>((cb) => sftp.stat(canonical, cb))
      : await fs.stat(canonical);
    if (!details.isDirectory())
      throw new Error("연구할 프로젝트 폴더를 확인하세요.");
    return canonical;
  }
  async researchArtifact(
    host: HostConfig,
    root: string,
    cwd: string,
    filename: string,
  ) {
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const canonical = async (value: string) =>
      sftp
        ? call<string>((cb) => sftp.realpath(value, cb))
        : fs.realpath(value);
    const paths = host.kind === "ssh" ? path.posix : path;
    const base = await canonical(validateFilePath(host, root));
    const file = await canonical(await this.resolvePath(host, filename, cwd));
    const child = paths.relative(base, file);
    if (
      !child ||
      child === ".." ||
      child.startsWith(`..${paths.sep}`) ||
      paths.isAbsolute(child)
    )
      throw new Error(
        "참여자의 작업 폴더 안에 있는 산출물만 읽을 수 있습니다.",
      );
    const details = sftp
      ? await call<Stats>((cb) => sftp.stat(file, cb))
      : await fs.stat(file);
    const limit = 512 * 1024;
    if (!details.isFile() || details.size > limit)
      throw new Error("512 KB 이하의 텍스트 산출물만 읽을 수 있습니다.");
    const stream = sftp
      ? sftp.createReadStream(file, { start: 0, end: limit })
      : createReadStream(file, { start: 0, end: limit });
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of stream) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > limit || bytes.includes(0))
          throw new Error("512 KB 이하의 텍스트 산출물만 읽을 수 있습니다.");
        chunks.push(bytes);
      }
    } finally {
      stream.destroy();
    }
    return { path: file, bytes: Buffer.concat(chunks) };
  }
  async antigravityQuotaConsole(
    host: HostConfig,
    cols: number,
    rows: number,
  ): Promise<import("./antigravity-quota.js").QuotaConsole> {
    const verify = [
      "umask 077",
      'cd "$HOME" || exit 1',
      "home=$(pwd -P)",
      'd="$home/.cache/harbor/agy-quota-view"',
      'for p in "$home/.cache" "$home/.cache/harbor" "$d"; do [ ! -L "$p" ] && { [ -d "$p" ] || mkdir -m 700 "$p"; } && [ -O "$p" ] || exit 1; done',
      'cd "$d" && [ "$(pwd -P)" = "$d" ] && [ -z "$(ls -A)" ] || exit 1',
    ].join("; ");
    const ownedPath = () =>
      this.researchCommand(host, verify + '; printf "%s" "$d"');
    const cwd = (await ownedPath()).trim();
    if (
      !path.posix.isAbsolute(cwd) ||
      !cwd.endsWith("/.cache/harbor/agy-quota-view") ||
      /[\r\n\0]/.test(cwd)
    )
      throw Error("한도 조회용 폴더를 확인하세요.");
    const connection = this.connections.get(host.id)?.connection;
    if (!connection) throw Error("SSH 연결이 종료되었습니다.");
    const launch =
      verify +
      '; export PATH="$HOME/.local/bin:$HOME/.agy/bin:$PATH"; exec agy --sandbox';
    return new Promise((resolve, reject) => {
      connection.exec(
        "exec bash -lc " + shellQuote(launch),
        { pty: { term: "xterm-256color", cols, rows, width: 0, height: 0 } },
        (error, channel) => {
          if (error) {
            reject(error);
            return;
          }
          channel.setEncoding("utf8");
          const cleanup = () => {
            channel.close();
          };
          channel.on("error", () => {});
          resolve({
            cwd,
            ownedEmpty: async () => (await ownedPath()).trim() === cwd,
            write: (s) => channel.write(s),
            close: cleanup,
            onData: (f) => {
              channel.on("data", f);
            },
            onExit: (f) => {
              channel.once("close", f);
              channel.once("error", f);
            },
          });
        },
      );
    });
  }
  /** Runs one command on a server with `input` on its stdin, over the shared
   * connection. The failure carries the exit code. */
  async remoteExchange(
    host: HostConfig,
    command: string,
    input: string,
    { timeoutMs = 20000, limit = 4 * 1024 * 1024 } = {},
  ): Promise<string> {
    if (host.kind !== "ssh") throw new Error("SSH 서버를 선택하세요.");
    await this.sftp(host);
    const connection = this.connections.get(host.id)?.connection;
    if (!connection) throw new Error("SSH 연결이 종료되었습니다.");
    return new Promise((resolve, reject) => {
      connection.exec(command, (error, channel) => {
        if (error) return reject(error);
        let stdout = "",
          stderr = "",
          code: number | undefined;
        const timer = setTimeout(() => {
          channel.destroy();
          reject(new Error("서버가 제때 답하지 않았습니다."));
        }, timeoutMs);
        channel.setEncoding("utf8");
        channel.stderr.setEncoding("utf8");
        channel.on("data", (value: string) => {
          stdout += value;
          if (stdout.length > limit) {
            clearTimeout(timer);
            channel.destroy();
            reject(new Error("서버의 응답이 너무 큽니다."));
          }
        });
        channel.stderr.on("data", (value: string) => {
          stderr = (stderr + value).slice(-2000);
        });
        channel.on("exit", (value: number) => {
          code = value;
        });
        channel.on("error", (failure: Error) => {
          clearTimeout(timer);
          reject(failure);
        });
        channel.on("close", () => {
          clearTimeout(timer);
          if (code === 0) resolve(stdout);
          else
            reject(
              Object.assign(new Error(stderr.trim() || "서버 명령이 실패했습니다."), {
                exitCode: code,
              }),
            );
        });
        channel.end(input);
      });
    });
  }
  async researchCommand(host: HostConfig, command: string): Promise<string> {
    if (host.kind !== "ssh") throw new Error("SSH 서버를 선택하세요.");
    await this.sftp(host);
    const connection = this.connections.get(host.id)?.connection;
    if (!connection) throw new Error("연구 서버 연결이 종료되었습니다.");
    return new Promise((resolve, reject) => {
      connection.exec(command, (error, channel) => {
        if (error) {
          reject(error);
          return;
        }
        let stdout = "",
          stderr = "",
          exitCode: number | undefined;
        const timer = setTimeout(() => {
          channel.destroy();
          reject(new Error("연구 작업 폴더 준비 시간이 초과됐습니다."));
        }, 30000);
        channel.setEncoding("utf8");
        channel.stderr.setEncoding("utf8");
        channel.on("data", (value: string) => {
          stdout += value;
          if (Buffer.byteLength(stdout) > 1024 * 1024) {
            channel.destroy();
            reject(new Error("연구 서버의 응답이 너무 큽니다."));
          }
        });
        channel.stderr.on("data", (value: string) => {
          stderr = (stderr + value).slice(-4000);
        });
        channel.on("exit", (code: number) => {
          exitCode = code;
        });
        channel.on("error", (error: Error) => {
          clearTimeout(timer);
          reject(error);
        });
        channel.once("close", () => {
          clearTimeout(timer);
          if (exitCode === 0) resolve(stdout);
          else
            reject(
              new Error(
                stderr.trim() || "연구 서버의 작업 폴더 준비에 실패했습니다.",
              ),
            );
        });
      });
    });
  }
  async image(host: HostConfig, filename: string) {
    const file = await this.readableFile(host, filename);
    // Sniff a bounded header; the original file is streamed only on demand.
    const header = file.read({ start: 0, end: 64 * 1024 - 1 });
    const chunks = [];
    try {
      for await (const chunk of header) chunks.push(Buffer.from(chunk));
    } finally {
      header.destroy();
    }
    const bytes = Buffer.concat(chunks);
    const mime = bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        ? "image/jpeg"
        : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
          ? "image/gif"
          : bytes.subarray(0, 4).toString() === "RIFF" &&
              bytes.subarray(8, 12).toString() === "WEBP"
            ? "image/webp"
            : bytes.subarray(0, 2).toString() === "BM"
              ? "image/bmp"
              : bytes.subarray(4, 8).toString() === "ftyp" &&
                  /avif|avis/.test(bytes.subarray(8, 80).toString("ascii"))
                ? "image/avif"
                : bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))
                  ? "image/x-icon"
                  : /\.svg$/i.test(filename) &&
                      /^\s*(?:<\?xml[^>]*>\s*)?(?:(?:<!--[\s\S]*?-->|<!DOCTYPE\s+svg[^>]*>)\s*)*<svg(?:\s|>)/i.test(
                        bytes.toString("utf8"),
                      )
                    ? "image/svg+xml"
                    : undefined;
    if (!mime) throw new Error("미리보기를 지원하는 이미지 형식이 아닙니다.");
    return { ...file, mime };
  }
  async pdf(host: HostConfig, filename: string) {
    if (fileMediaKind(filename) !== "pdf")
      throw new Error("PDF 파일을 선택하세요.");
    const file = await this.readableFile(host, filename);
    return { ...file, mime: "application/pdf" };
  }
  async prepareUpload(
    host: HostConfig,
    directory: string,
    manifest: UploadManifest,
    signal?: AbortSignal,
  ) {
    validateUploadManifest(manifest);
    validateFilePath(host, directory);
    const paths = host.kind === "ssh" ? path.posix : path;
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const target = sftp
      ? await call<string>((cb) => sftp.realpath(directory, cb))
      : await fs.realpath(directory);
    validateFilePath(host, target);
    const stat = sftp
      ? await call<Stats>((cb) => sftp.stat(target, cb))
      : await fs.stat(target);
    if (!stat.isDirectory())
      throw new Error("업로드할 대상 폴더를 선택하세요.");
    const names = [
      ...manifest.directories,
      ...manifest.files.map((f) => f.relativePath),
    ];
    const seen = new Set<string>();
    for (const name of names) {
      for (const part of uploadParts(name)) {
        safeFilename(part);
        if (
          host.kind === "local" &&
          process.platform === "win32" &&
          /[<>:"|?*]|[. ]$/.test(part)
        )
          throw new Error("Windows에서 사용할 수 없는 파일 이름입니다.");
      }
      const key =
        host.kind === "local" && process.platform === "win32"
          ? name.toLowerCase()
          : name;
      if (seen.has(key)) throw new Error("같은 업로드 경로가 중복되었습니다.");
      seen.add(key);
    }
    // Reserve new top-level folders, rather than merging into existing contents.
    // Preflight every root before creating anything; wx protects file writes too.
    const roots = [...new Set(names.map((name) => uploadParts(name)[0]))];
    for (const name of roots) {
      signal?.throwIfAborted();
      let exists = false;
      try {
        const destination = paths.join(target, name);
        if (sftp) await call<Stats>((cb) => sftp.lstat(destination, cb));
        else await fs.lstat(destination);
        exists = true;
      } catch (error) {
        if (!["ENOENT", 2].includes((error as any).code)) throw error;
      }
      if (exists)
        throw new Error(
          `대상에 같은 이름의 파일이나 폴더가 있습니다: ${name}. 이름을 바꾸거나 다른 폴더에 올려주세요. 기존 항목은 덮어쓰지 않습니다.`,
        );
    }
    const created: string[] = [];
    try {
      for (const relative of [...manifest.directories].sort(
        (a, b) => uploadParts(a).length - uploadParts(b).length,
      )) {
        signal?.throwIfAborted();
        const destination = paths.join(target, ...uploadParts(relative));
        if (sftp)
          await call<void>((cb) =>
            sftp.mkdir(destination, { mode: 0o755 }, cb),
          );
        else await fs.mkdir(destination, { mode: 0o755 });
        created.push(destination);
      }
      signal?.throwIfAborted();
      const files: UploadDestination[] = manifest.files.map((file) => {
        const parts = uploadParts(file.relativePath),
          name = parts.pop()!;
        return {
          relativePath: file.relativePath,
          directory: paths.join(target, ...parts),
          name,
        };
      });
      return { path: target, directoryCount: created.length, files };
    } catch (error) {
      // Only empty directories successfully created by this request are removed.
      for (const destination of created.reverse()) {
        if (sftp)
          await call<void>((cb) => sftp.rmdir(destination, cb)).catch(() => {});
        else await fs.rmdir(destination).catch(() => {});
      }
      throw error;
    }
  }
  /** Where an upload named `name` goes in `directory`, after the same
   * checks for every way of uploading. */
  private uploadDestination(host: HostConfig, directory: string, name: string) {
    validateFilePath(host, directory);
    safeFilename(name);
    if (
      host.kind === "local" &&
      process.platform === "win32" &&
      /[<>:"|?*]|[. ]$/.test(name)
    )
      throw new Error("Windows에서 사용할 수 없는 파일 이름입니다.");
    return (host.kind === "ssh" ? path.posix : path).join(directory, name);
  }
  /** One request with the whole file. Kept for the phone's small
   * attachments and older pages; the app sends files in chunks. */
  async upload(
    host: HostConfig,
    directory: string,
    name: string,
    input: Readable,
    mode = 0o644,
  ) {
    const destination = this.uploadDestination(host, directory, name);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    let opened = false;
    let bytes = 0;
    // Exclusive creation is mandatory: an existing file is never overwritten, including symlinks.
    const output = sftp
      ? sftp.createWriteStream(destination, { flags: "wx", mode })
      : createWriteStream(destination, { flags: "wx", mode });
    const limit = new Transform({
      transform(chunk, _encoding, cb) {
        bytes += chunk.length;
        cb(null, chunk);
      },
    });
    try {
      // Detect collisions before piping the HTTP request; pipeline would otherwise destroy its socket.
      await new Promise<void>((resolve, reject) => {
        output.once("open", () => {
          opened = true;
          resolve();
        });
        output.once("error", reject);
      });
      await pipeline(input, limit, output);
      return { path: destination, size: bytes };
    } catch (error) {
      if (opened) {
        // Only the exact file exclusively created by this request may be removed on failure.
        if (sftp)
          await call<void>((cb) => sftp.unlink(destination, cb as any)).catch(
            () => {},
          );
        else await fs.unlink(destination).catch(() => {});
      }
      if ((error as any).code === "EEXIST" || (!opened && host.kind === "ssh"))
        throw new Error(
          "업로드할 수 없습니다. 같은 이름의 파일이 있거나 폴더에 쓰기 권한이 없는지 확인하세요. 기존 파일은 덮어쓰지 않습니다.",
        );
      throw error;
    }
  }

  /*
   * Chunked uploads. A file of any size arrives as a run of requests of at
   * most UPLOAD_CHUNK_BYTES, each written at its offset into a hidden
   * partial file next to the destination. A request that fails is sent
   * again from the last offset the server confirmed, so a dropped
   * connection costs one chunk, not the whole file. The finished file is
   * moved to its name without overwriting anything; a cancelled or
   * abandoned upload removes only its own partial file.
   */
  private uploadSessions = new Map<string, UploadSession>();
  private uploadSweep?: ReturnType<typeof setInterval>;

  private exists(host: HostConfig, file: string, sftp?: SFTPWrapper) {
    return (
      sftp
        ? call<Stats>((cb) => sftp.lstat(file, cb))
        : fs.lstat(file)
    ).then(
      () => true,
      (error) => {
        if (error?.code === "ENOENT" || error?.code === 2) return false;
        throw error;
      },
    );
  }

  private async dropUpload(host: HostConfig | undefined, session: UploadSession) {
    this.uploadSessions.delete(session.id);
    if (!host) return;
    const sftp = host.kind === "ssh" ? await this.sftp(host).catch(() => undefined) : undefined;
    if (host.kind === "ssh" && !sftp) return;
    await (sftp
      ? call<void>((cb) => sftp.unlink(session.temp, cb as any))
      : fs.unlink(session.temp)
    ).catch(() => {});
  }

  /** Drops uploads nobody has continued for UPLOAD_IDLE_MS. */
  sweepUploads(host: (id: string) => HostConfig | undefined, now = Date.now()) {
    for (const session of [...this.uploadSessions.values()])
      if (!session.busy && now - session.touchedAt > UPLOAD_IDLE_MS)
        void this.dropUpload(host(session.hostId), session);
  }

  private uploadOf(host: HostConfig, id: string, owner: string) {
    const session = this.uploadSessions.get(id);
    if (!session || session.hostId !== host.id || session.owner !== owner)
      throw uploadError(
        "이어 올릴 업로드가 없습니다. 오래 멈춰 있었거나 Harbor가 다시 시작됐습니다. 처음부터 다시 올리세요.",
        404,
      );
    return session;
  }

  /** Starts a chunked upload of `size` bytes to `directory/name`. */
  async startUpload(
    host: HostConfig,
    directory: string,
    name: string,
    size: number,
    options: {
      owner: string;
      mode?: number;
      logged?: boolean;
      hosts?: (id: string) => HostConfig | undefined;
    },
  ) {
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error("업로드할 파일 크기를 확인하세요.");
    const destination = this.uploadDestination(host, directory, name);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    if (await this.exists(host, destination, sftp))
      throw new Error(
        "같은 이름의 파일이나 폴더가 있습니다. 기존 파일은 덮어쓰지 않으니 이름을 바꾸거나 다른 폴더를 고르세요.",
      );
    const id = randomUUID();
    const temp = (host.kind === "ssh" ? path.posix : path).join(
      directory,
      `.harbor-upload-${id}.part`,
    );
    const mode = options.mode ?? 0o644;
    // The partial file is created exclusively, like every upload.
    if (sftp) {
      const handle = await call<Buffer>((cb) =>
        sftp.open(temp, "wx", { mode }, cb),
      ).catch(() => {
        throw new Error(
          "업로드할 수 없습니다. 폴더에 쓰기 권한이 있는지 확인하세요.",
        );
      });
      await call<void>((cb) => sftp.close(handle, cb));
    } else await (await fs.open(temp, "wx", mode)).close();
    this.uploadSessions.set(id, {
      id,
      owner: options.owner,
      hostId: host.id,
      destination,
      temp,
      size,
      received: 0,
      busy: false,
      touchedAt: Date.now(),
      logged: options.logged ?? false,
    });
    if (!this.uploadSweep && options.hosts) {
      const hosts = options.hosts;
      this.uploadSweep = setInterval(() => this.sweepUploads(hosts), 10 * 60 * 1000);
      this.uploadSweep.unref?.();
    }
    return { id, path: destination, size, received: 0 };
  }

  uploadStatus(host: HostConfig, id: string, owner: string) {
    const session = this.uploadOf(host, id, owner);
    session.touchedAt = Date.now();
    return { id, path: session.destination, size: session.size, received: session.received };
  }

  /** Writes one chunk, which must start where the last confirmed one
   * ended. A failed chunk leaves the confirmed offset where it was. */
  async writeUpload(
    host: HostConfig,
    id: string,
    owner: string,
    offset: number,
    input: Readable,
  ) {
    const session = this.uploadOf(host, id, owner);
    if (session.busy)
      throw uploadError("이 파일의 이전 조각을 아직 받는 중입니다.", 409);
    if (offset !== session.received)
      throw uploadError(
        `서버는 ${session.received}바이트까지 받았습니다. 그 위치부터 이어서 보내세요.`,
        409,
      );
    const room = Math.min(UPLOAD_CHUNK_BYTES, session.size - offset);
    session.busy = true;
    session.touchedAt = Date.now();
    try {
      const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
      const output = sftp
        ? sftp.createWriteStream(session.temp, { flags: "r+", start: offset })
        : createWriteStream(session.temp, { flags: "r+", start: offset });
      await new Promise<void>((resolve, reject) => {
        output.once("open", () => resolve());
        output.once("error", reject);
      });
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _encoding, cb) {
          bytes += chunk.length;
          cb(
            bytes > room
              ? uploadError("보낸 조각이 남은 파일 크기나 조각 한도보다 큽니다.", 413)
              : null,
            chunk,
          );
        },
      });
      await pipeline(input, limit, output);
      session.received = offset + bytes;
      return { id, size: session.size, received: session.received };
    } catch (error: any) {
      // A dropped SSH channel or a busy disk may pass: the client sends the
      // chunk again. Refusals and SSH sign-in problems are final.
      if (error && !error.status && error.level !== "client-authentication")
        error.status = 503;
      throw error;
    } finally {
      session.busy = false;
      session.touchedAt = Date.now();
    }
  }

  /** Moves a complete upload to its name, never over an existing file. */
  async finishUpload(host: HostConfig, id: string, owner: string) {
    const session = this.uploadOf(host, id, owner);
    if (session.busy)
      throw uploadError("이 파일의 마지막 조각을 아직 받는 중입니다.", 409);
    if (session.received !== session.size)
      throw uploadError(
        `아직 ${session.size - session.received}바이트가 남았습니다.`,
        409,
      );
    session.busy = true;
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const taken = () =>
      new Error(
        "올리는 동안 같은 이름의 파일이 생겼습니다. 기존 파일은 덮어쓰지 않으니 다른 이름으로 다시 올리세요.",
      );
    try {
      if (sftp) {
        if (await this.exists(host, session.destination, sftp)) throw taken();
        // SFTP rename does not replace an existing file.
        await call<void>((cb) =>
          sftp.rename(session.temp, session.destination, cb),
        );
      } else {
        let linked = false;
        try {
          // A hard link cannot replace an existing file either.
          await fs.link(session.temp, session.destination);
          linked = true;
        } catch (error: any) {
          if (error?.code === "EEXIST") throw taken();
          // Filesystems without hard links (FAT, exFAT).
          if (await this.exists(host, session.destination)) throw taken();
          await fs.rename(session.temp, session.destination);
        }
        if (linked) await fs.unlink(session.temp).catch(() => {});
      }
    } catch (error) {
      await this.dropUpload(host, session);
      throw error;
    }
    this.uploadSessions.delete(id);
    return { path: session.destination, size: session.size };
  }

  /** Stops an upload and removes its partial file. */
  async cancelUpload(host: HostConfig, id: string, owner: string) {
    const session = this.uploadSessions.get(id);
    if (!session || session.hostId !== host.id || session.owner !== owner) return;
    await this.dropUpload(host, session);
  }

  /** The host of an upload, for routes that only know its id. */
  uploadHost(id: string) {
    return this.uploadSessions.get(id)?.hostId;
  }
  uploadLogged(id: string) {
    return this.uploadSessions.get(id)?.logged ?? false;
  }

  private async attachmentHome(host: HostConfig) {
    if (host.kind === "local")
      return validateFilePath(
        host,
        process.env.CODEX_HOME || path.join(homedir(), ".codex"),
      );
    const existing = this.attachmentHomes.get(host.id);
    if (existing) return existing;
    const pending = (async () => {
      await this.sftp(host);
      const connection = this.connections.get(host.id)!.connection;
      // Login initialization matches native Codex's host environment. Its stdout
      // is hidden; only the selected path is emitted through the preserved fd.
      const command = `exec "\${SHELL:-/bin/sh}" -lc ${shellQuote("printf '%s\\0' \"${CODEX_HOME:-$HOME/.codex}\" >&3")} 3>&1 >/dev/null`;
      return new Promise<string>((resolve, reject) => {
        connection.exec(command, (error, channel) => {
          if (error) {
            reject(error);
            return;
          }
          let output = "";
          const timer = setTimeout(() => {
            channel.close();
            reject(
              new Error("Codex 첨부 저장 폴더를 확인하는 시간이 초과됐습니다."),
            );
          }, 10000);
          channel.setEncoding("utf8");
          channel.on("data", (chunk: string) => {
            output += chunk;
            if (output.length > 16000) {
              channel.close();
              reject(new Error("Codex 저장 경로가 너무 깁니다."));
            }
          });
          channel.stderr.resume();
          channel.on("error", (error: Error) => {
            clearTimeout(timer);
            reject(error);
          });
          channel.on("close", (code: number) => {
            clearTimeout(timer);
            try {
              if (code || !output.endsWith("\0"))
                throw new Error("Codex 첨부 저장 폴더를 확인하지 못했습니다.");
              resolve(validateFilePath(host, output.slice(0, -1)));
            } catch (error) {
              reject(error);
            }
          });
        });
      });
    })();
    this.attachmentHomes.set(host.id, pending);
    pending.catch(() => {
      if (this.attachmentHomes.get(host.id) === pending)
        this.attachmentHomes.delete(host.id);
    });
    return pending;
  }
  async prepareAttachments(host: HostConfig, terminalId: string) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(terminalId))
      throw new Error("첨부파일을 저장할 터미널 ID를 확인하세요.");
    const paths = host.kind === "ssh" ? path.posix : path;
    let directory = await this.attachmentHome(host);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    // CODEX_HOME may itself be an intentional user symlink. Canonicalize it,
    // then reject symlinks in Harbor-owned descendants rather than following them.
    if (sftp) {
      await call<void>((cb) =>
        sftp.mkdir(directory, { mode: 0o700 }, cb),
      ).catch(async (error) => {
        const existing = await call<Stats>((cb) => sftp.stat(directory, cb));
        if (!existing.isDirectory()) throw error;
      });
      directory = await call<string>((cb) => sftp.realpath(directory, cb));
    } else {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      directory = await fs.realpath(directory);
    }
    for (const name of ["harbor", "attachments", terminalId]) {
      directory = paths.join(directory, name);
      if (sftp) {
        await call<void>((cb) =>
          sftp.mkdir(directory, { mode: 0o700 }, cb),
        ).catch(() => {});
        const stat = await call<Stats>((cb) => sftp.lstat(directory, cb));
        if (!stat.isDirectory() || stat.isSymbolicLink())
          throw new Error("첨부 저장 폴더에 일반 폴더가 아닌 항목이 있습니다.");
      } else {
        await fs.mkdir(directory, { mode: 0o700 }).catch((error) => {
          if (error.code !== "EEXIST") throw error;
        });
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink())
          throw new Error("첨부 저장 폴더에 일반 폴더가 아닌 항목이 있습니다.");
      }
    }
    return directory;
  }
  async mkdir(host: HostConfig, directory: string, name: string) {
    validateFilePath(host, directory);
    safeFilename(name);
    if (
      host.kind === "local" &&
      process.platform === "win32" &&
      /[<>:"|?*]|[. ]$/.test(name)
    )
      throw new Error("Windows에서 사용할 수 없는 폴더 이름입니다.");
    const destination = (host.kind === "ssh" ? path.posix : path).join(
      directory,
      name,
    );
    if (host.kind === "local") await fs.mkdir(destination);
    else {
      const sftp = await this.sftp(host);
      await call<void>((cb) => sftp.mkdir(destination, { mode: 0o755 }, cb));
    }
    return { path: destination };
  }
  /** An absolute path in the host's own form, refusing a filesystem root and
   * the login home itself; those are never deleted or archived as a whole. */
  private async ownedPath(host: HostConfig, target: string) {
    validateFilePath(host, target);
    const sftp = host.kind === "ssh" ? await this.sftp(host) : undefined;
    const value = sftp
      ? path.posix.normalize(target).replace(/(.)\/+$/, "$1")
      : path.resolve(target);
    const parent = (sftp ? path.posix : path).dirname(value);
    if (parent === value)
      throw new Error("최상위 폴더는 삭제하거나 내려받을 수 없습니다.");
    const home = sftp
      ? await call<string>((cb) => sftp.realpath(".", cb))
      : path.resolve(homedir());
    const same =
      !sftp && process.platform === "win32"
        ? value.toLowerCase() === home.toLowerCase()
        : value === home;
    if (same) throw new Error("홈 폴더 자체는 삭제하거나 내려받을 수 없습니다.");
    return { value, parent, name: (sftp ? path.posix : path).basename(value), sftp };
  }
  /** Run one remote command to completion; reject with its stderr tail. */
  private async remoteCommand(host: HostConfig, command: string, failure: string) {
    await this.sftp(host);
    const connection = this.connections.get(host.id)!.connection;
    await new Promise<void>((resolve, reject) =>
      connection.exec(command, (error, channel) => {
        if (error) return reject(error);
        let stderr = "";
        channel.resume();
        channel.stderr.setEncoding("utf8");
        channel.stderr.on("data", (chunk: string) => {
          stderr = (stderr + chunk).slice(-400);
        });
        channel.on("error", reject);
        channel.on("close", (code: number | null) =>
          code === 0
            ? resolve()
            : reject(new Error(`${failure}${stderr.trim() ? ` ${stderr.trim()}` : ""}`)),
        );
      }),
    );
  }
  /** Delete a file, link or folder with everything inside it. Links are
   * removed themselves and never followed. */
  async remove(host: HostConfig, target: string) {
    const { value, sftp } = await this.ownedPath(host, target);
    if (!sftp) {
      const stat = await fs.lstat(value);
      if (stat.isDirectory()) await fs.rm(value, { recursive: true, maxRetries: 2 });
      else await fs.unlink(value);
      return { path: value };
    }
    const stat = await call<Stats>((cb) => sftp.lstat(value, cb));
    if (stat.isDirectory())
      await this.remoteCommand(
        host,
        `rm -rf -- ${shellQuote(value)}`,
        "폴더를 삭제하지 못했습니다.",
      );
    else await call<void>((cb) => sftp.unlink(value, cb));
    return { path: value };
  }
  /** Stream a folder as an archive made where it lives: `.tar.gz` from the
   * server's tar, or `.zip` from Windows' own tar.exe for this computer. The
   * first chunk is awaited so a missing tool fails as an error, not an empty file. */
  async downloadFolder(host: HostConfig, directory: string) {
    const { value, parent, name, sftp } = await this.ownedPath(host, directory);
    const stat = sftp
      ? await call<Stats>((cb) => sftp.lstat(value, cb))
      : await fs.lstat(value);
    if (!stat.isDirectory()) throw new Error("폴더를 선택해 내려받으세요.");
    const zip = !sftp && process.platform === "win32";
    let stream: Readable, stop: () => void, errors: () => string;
    if (sftp) {
      await this.sftp(host);
      const connection = this.connections.get(host.id)!.connection;
      const channel = await new Promise<import("ssh2").ClientChannel>((resolve, reject) =>
        connection.exec(
          `tar -czf - -C ${shellQuote(parent)} -- ${shellQuote(name)}`,
          (error, result) => (error ? reject(error) : resolve(result)),
        ),
      );
      let stderr = "";
      channel.stderr.setEncoding("utf8");
      channel.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-400);
      });
      stream = channel;
      stop = () => channel.close();
      errors = () => stderr.trim();
    } else {
      const { spawn } = await import("node:child_process");
      const tar = zip
        ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe")
        : "tar";
      const child = spawn(
        tar,
        zip
          ? ["--format", "zip", "-cf", "-", "-C", parent, "--", name]
          : ["-czf", "-", "-C", parent, "--", name],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-400);
      });
      stream = child.stdout;
      stop = () => child.kill();
      errors = () => stderr.trim();
    }
    const first = await new Promise<Buffer>((resolve, reject) => {
      const done = (error?: Error) => {
        stream.off("data", data);
        stream.off("end", ended);
        stream.off("error", done);
        if (error) reject(error);
      };
      const data = (chunk: Buffer) => {
        stream.pause();
        done();
        resolve(chunk);
      };
      const ended = () =>
        done(new Error(`폴더를 압축하지 못했습니다.${errors() ? ` ${errors()}` : ""}`));
      stream.on("data", data);
      stream.once("end", ended);
      stream.once("error", done);
    }).catch((error) => {
      stop();
      throw error;
    });
    stream.unshift(first);
    return {
      name: name + (zip ? ".zip" : ".tar.gz"),
      type: zip ? "application/zip" : "application/gzip",
      stream,
      stop,
    };
  }
  close(id: string) {
    this.attachmentHomes.delete(id);
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
    this.opening.delete(id);
    const entry = this.connections.get(id);
    if (entry) {
      this.connections.delete(id);
      entry.connection.end();
    }
  }
  shutdown() {
    for (const id of new Set([
      ...this.connections.keys(),
      ...this.opening.keys(),
    ]))
      this.close(id);
  }
}
