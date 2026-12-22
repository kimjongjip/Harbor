import { createHash } from "node:crypto";
import type { TerminalInfo } from "../shared/types.js";
import { HARBOR_VERSION } from "../shared/version.js";
import { noteArchive, noteDocument } from "./note-render.js";
import { noteCut, noteExchange, noteReplyMarker, noteScript } from "./note-script.js";
import { wellFormed } from "./note-store.js";
import { noteHostKey, type Notes } from "./notes.js";
import { shellQuote } from "./ssh.js";

/** How often a server is asked for lines its AIs wrote there. */
const PULL_MS = 60_000;
const RETRY_MS = 30_000;
const RETRY_LIMIT_MS = 10 * 60_000;
const FILE_LIMIT = 1_000_000;
/** What one exchange carries, so a slow connection still finishes it. */
const SEND_LIMIT = 1_500_000;
const ROUND_LIMIT = 12;
const LOG_MS = 60_000;

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 24);
/** Shortens the longest sections only, so that many facts never push the
 * trials and the board out of a copy. Their oldest lines go. */
function cap(text: string) {
  // Half an emoji is not written as it is, and the file would never match.
  const parts = wellFormed(text).split(/\n(?=## )/);
  let room = FILE_LIMIT,
    limit = 0;
  parts
    .map((part) => part.length)
    .sort((a, b) => a - b)
    .forEach((length, i) => {
      // What a short section leaves goes to the longer ones.
      limit = Math.floor(room / (parts.length - i));
      room -= Math.min(length, limit);
    });
  return parts
    .map((part) =>
      part.length > limit
        ? `${part.slice(0, part.lastIndexOf("\n", limit))}\n${noteCut}\n`
        : part,
    )
    .join("\n");
}

const lineId = /^[a-z0-9-]{8,64}$/;
const indexFile = (hostId: string) => `notes/index-${noteHostKey(hostId)}.json`;

interface Reply {
  /** Lines waiting on the server; a damaged one has `broken`. */
  inbox: { id: string }[];
  /** Expected files that are not there or hold something else. */
  missing: string[];
  /** Files that were there and were removed. */
  removed: string[];
  /** Further lines did not fit into this reply. */
  more: boolean;
  /** The keys of all servers whose index lies in this home folder. */
  indexes: string[];
  /** Set when this exchange was taken for a late one and did nothing: the
   * number of the last one. */
  last?: number;
}
function parseReply(output: string): Reply {
  const text = "\n" + output;
  const at = text.lastIndexOf(noteReplyMarker);
  let reply: Partial<Reply> | null = null;
  if (at >= 0)
    try {
      reply = JSON.parse(text.slice(at + noteReplyMarker.length).split("\n", 1)[0]);
    } catch {
      /* cut off */
    }
  if (!reply || !Array.isArray(reply.inbox))
    throw new Error(
      "서버가 노트 요청에 제대로 답하지 않았습니다. 서버의 로그인 스크립트가 도중에 끝나는지 확인하세요.",
    );
  return {
    // The ids are kept, so a server cannot make them as long as it likes.
    inbox: reply.inbox.filter(
      (item) => typeof item?.id === "string" && lineId.test(item.id),
    ),
    missing: reply.missing || [],
    removed: reply.removed || [],
    more: !!reply.more,
    indexes: reply.indexes || [],
    last: Number(reply.last) || undefined,
  };
}

export const noteExchangeCommand = `python3 -c ${shellQuote(
  `import base64;exec(base64.b64decode(${JSON.stringify(Buffer.from(noteExchange).toString("base64"))}))`,
)}`;

export interface NotesSyncDependencies {
  notes: Notes;
  terminals(): TerminalInfo[];
  /** sha256 of a terminal's own token, as its processes can compute it. */
  scope(terminalId: string): string | undefined;
  exchange(hostId: string, command: string, input: string): Promise<string>;
  clock?(): number;
}

interface CopyHost {
  busy?: Promise<void>;
  version?: number;
  pulledAt: number;
  retryAt: number;
  failures: number;
  /** The last exchange's; each has a higher one than those before. */
  number: number;
  /** Files of a failed exchange: they may be on the server all the same. */
  unsure: Set<string>;
}

/** Keeps a copy of the notes on each server where they are used and brings
 * back what was written there. Only servers with a connected terminal are
 * contacted, over the connection Harbor already has for files. */
export class NotesSync {
  private readonly clock: () => number;
  private readonly hosts = new Map<string, CopyHost>();
  private timer?: ReturnType<typeof setInterval>;
  private loggedAt = -LOG_MS;

  constructor(private readonly deps: NotesSyncDependencies) {
    this.clock = deps.clock || Date.now;
  }
  start(intervalMs = 3000) {
    this.timer ??= setInterval(() => this.tick(), intervalMs);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** What a server's copy should hold, by path under ~/.harbor. */
  files(hostId: string): Record<string, string> {
    const { notes } = this.deps;
    const books = notes.copyBooks(hostId);
    const terminals: Record<string, { project?: string | null }> = {};
    for (const terminal of notes.copyTerminals(hostId)) {
      const scope = this.deps.scope(terminal.id);
      if (scope)
        terminals[scope] =
          terminal.chosen === undefined ? {} : { project: terminal.chosen };
    }
    const files: Record<string, string> = { "notes.py": noteScript };
    for (const notebook of books) {
      files[`notes/${notebook.id}/NOTES.md`] = cap(noteDocument(notebook));
      files[`notes/${notebook.id}/ARCHIVE.md`] = cap(noteArchive(notebook));
    }
    // Last, so it never names a project whose files are still to come.
    files[indexFile(hostId)] = JSON.stringify({
      host: noteHostKey(hostId),
      folders: books.flatMap((n) =>
        n.folders
          .filter((f) => f.hostId === hostId)
          .map((f) => ({
            path: f.path,
            id: n.id,
            ...(f.exact ? { exact: true } : {}),
          })),
      ),
      server: books.find((n) => n.kind === "host")?.id,
      common: books.find((n) => n.kind === "common")?.id,
      terminals,
    });
    return files;
  }

  private tick() {
    try {
      this.deps.notes.sweep();
      const connected = new Set(
        this.deps
          .terminals()
          .filter(
            (t) =>
              !t.exited &&
              (!t.connectionState || t.connectionState === "connected"),
          )
          .map((t) => t.hostId),
      );
      // A failed exchange may have left files on a server that has no project
      // any more.
      const unsure = [...this.hosts]
        .filter(([, host]) => host.unsure.size)
        .map(([hostId]) => hostId);
      for (const hostId of new Set([...this.deps.notes.copyHosts(), ...unsure])) {
        if (!connected.has(hostId)) continue;
        const host = this.host(hostId);
        if (host.busy || this.clock() < host.retryAt) continue;
        const due =
          host.version !== this.deps.notes.version ||
          this.clock() - host.pulledAt >= PULL_MS;
        if (due) this.sync(hostId).catch((error) => this.log(error));
      }
    } catch (error) {
      this.log(error);
    }
  }
  private log(error: unknown) {
    if (this.clock() - this.loggedAt < LOG_MS) return;
    this.loggedAt = this.clock();
    console.warn("The servers' copies of the notes could not be checked:", error);
  }
  private host(hostId: string) {
    let host = this.hosts.get(hostId);
    if (!host)
      this.hosts.set(
        hostId,
        (host = { pulledAt: 0, retryAt: 0, failures: 0, number: 0, unsure: new Set() }),
      );
    return host;
  }

  /** One exchange with a server, and more while there is something left to
   * send, collect or confirm. */
  sync(hostId: string): Promise<void> {
    const host = this.host(hostId);
    host.busy ??= this.run(hostId, host)
      .then(() => {
        host.failures = 0;
        host.retryAt = 0;
      })
      .catch((error: Error & { exitCode?: number }) => {
        host.failures++;
        // Without Python nothing was written, and a server that has no project
        // any more is not asked for ever.
        if (error.exitCode === 127 || (host.failures > 2 && !this.wanted(hostId)))
          host.unsure.clear();
        host.retryAt =
          this.clock() +
          Math.min(RETRY_LIMIT_MS, RETRY_MS * 2 ** (host.failures - 1));
        this.deps.notes.copyFailed(
          hostId,
          error.exitCode === 127
            ? "서버에서 python3를 찾지 못해 노트 사본을 만들지 못했습니다."
            : `노트 사본을 맞추지 못했습니다: ${error.message}`,
        );
      })
      .finally(() => {
        host.busy = undefined;
      });
    return host.busy;
  }

  /** Whether the notes are used there. Else a failed exchange may only have
   * left files behind. */
  private wanted(hostId: string) {
    return this.deps.notes.copyHosts().includes(hostId);
  }

  private async run(hostId: string, host: CopyHost) {
    const { notes } = this.deps;
    let done: string[] = [],
      pull = this.clock() - host.pulledAt >= PULL_MS;
    /** Every line this run was given: none is taken twice. */
    const taken = new Set<string>();
    const lost = new Set<string>();
    // Merging a line changes the notes, so the copy is refreshed at once.
    for (let round = 0; round < ROUND_LIMIT; round++) {
      const version = notes.version;
      const held = notes.held();
      const known = notes.copied(hostId);
      const files = this.wanted(hostId) ? this.files(hostId) : {};
      // A notebook Harbor cannot read right now keeps its copy. So do the
      // index that leads to it and whatever else the index names.
      const hold = held.filter((id) =>
        Object.keys(known).some((name) => name.startsWith(`notes/${id}/`)),
      );
      const index = indexFile(hostId);
      const kept = hold.length
        ? Object.keys(known).filter((name) => name === index || !(name in files))
        : [];
      for (const name of kept) delete files[name];
      const hashes = Object.fromEntries(kept.map((name) => [name, known[name]]));
      const send: Record<string, string> = {};
      let size = 0,
        rest = false;
      for (const [name, text] of Object.entries(files)) {
        const hash = digest(text);
        if (known[name] !== hash) {
          size += Buffer.byteLength(text);
          if (rest || (size > SEND_LIMIT && Object.keys(send).length)) {
            rest = true;
            if (known[name]) hashes[name] = known[name];
            continue;
          }
          send[name] = text;
        }
        hashes[name] = hash;
      }
      const remove = [...new Set([...Object.keys(known), ...host.unsure])].filter(
        (name) => name !== "notes.py" && !(name in files) && !(name in hashes),
      );
      if (!Object.keys(send).length && !remove.length && !done.length && !pull) {
        host.version = version;
        return;
      }
      // This server may also have been registered before and deleted since:
      // that entry's lines are taken over and its files go.
      const leftovers = notes.leftovers(hostId);
      const old = held.length
        ? []
        : leftovers.flatMap((l) => l.names).filter((name) => !(name in files));
      host.number = Math.max(host.number + 1, this.clock());
      for (const name of Object.keys(send)) host.unsure.add(name);
      const reply = parseReply(
        await this.deps.exchange(
          hostId,
          noteExchangeCommand,
          JSON.stringify({
            number: host.number,
            version: HARBOR_VERSION.split(".").map(Number),
            files: send,
            remove: [...new Set([...remove, ...old])],
            done,
            expect: Object.fromEntries(
              Object.entries(hashes).filter(([name]) => name in files),
            ),
            mine: [hostId, ...leftovers.map((l) => l.hostId)].map(noteHostKey),
            hold,
            skip: [...taken],
          }),
        ),
      );
      if (reply.last) {
        // This PC's clock was set back: the numbers go on from there.
        host.number = reply.last;
        continue;
      }
      notes.indexed(hostId, reply.indexes);
      // A copy someone deleted or changed is written again on the next round.
      for (const name of reply.missing) delete hashes[name];
      const items = reply.inbox.filter((item) => !taken.has(item.id));
      const terminals = this.deps.terminals();
      const received = items.length
        ? await notes.receive(hostId, items, (hash) =>
            terminals.find((t) => this.deps.scope(t.id) === hash),
          )
        : { done: [], left: [] };
      notes.copyDone(hostId, hashes, {
        received: items.length > 0,
        // The server gives an old entry's index up after its last line.
        cleaned: leftovers
          .map((l) => l.hostId)
          .filter((id) => reply.removed.includes(indexFile(id))),
      });
      host.unsure.clear();
      host.pulledAt = this.clock();
      for (const { id } of items) taken.add(id);
      done = received.done;
      const again = reply.missing.find((name) => lost.has(name));
      if (again)
        throw new Error(`서버에 쓴 노트 파일이 바로 없어지거나 바뀝니다: ~/.harbor/${again}`);
      for (const name of reply.missing) lost.add(name);
      pull = reply.more;
      if (!done.length && !reply.missing.length && !rest && !pull) {
        if (notes.version === version) host.version = version;
        return;
      }
    }
    // The next look goes on from here.
    host.version = undefined;
  }
}
