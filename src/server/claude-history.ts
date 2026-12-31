import * as fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import type { SFTPWrapper, Client } from 'ssh2';
import type { HostConfig } from '../shared/types.js';
import type { HistoryThread, HistoryPage, HistoryDetail, HistoryReadOptions } from '../shared/history.js';
import { passwordConnection } from './ssh-connect.js';
import { PAGE_BYTES, claudeHistoryFingerprint, decodeClaudePageCursor, encodeClaudePageCursor, readClaudeRecordsBackwards, readClaudeTail, walkClaudeLines } from './claude-history-pages.js';
import { assembleClaudeHistory, belongsToClaudeSession, claudeProgressUpdates, claudeUserRow, claudeWaiting, projectClaudeRecord, type ClaudeHistoryRecord } from './claude-history-items.js';
import { historyActivities } from './history-activity.js';
import { readSftpRange } from './sftp-range.js';
import { claudeUsageTail } from './terminal-usage.js';
import { classifyUserMessage, withoutPasteMarks } from '../shared/user-message-origin.js';

const SAMPLE = 64 * 1024;
const validId = (id: string) => /^[a-zA-Z0-9_-]{1,150}$/.test(id);
const sessionKey = (hostId: string, id: string) => `${hostId}\0${id}`;
const call = <T>(fn: (cb: (e: Error | null | undefined, value: T) => void) => void) => new Promise<T>((resolve, reject) => fn((e, v) => e ? reject(e) : resolve(v)));
export interface ClaudeHistoryReader {
  root: string;
  join(...parts: string[]): string;
  entries(directory: string): Promise<{ name: string; directory: boolean; size: number; modified: number }[]>;
  stat?(file: string): Promise<{ directory: boolean; size: number; modified: number }>;
  read(file: string, start: number, length: number): Promise<string | Buffer>;
  close(): void;
}
async function connect(host: HostConfig, password?: string): Promise<ClaudeHistoryReader> {
  if (host.kind === 'local') return {
    root: path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), 'projects'),
    join: path.join,
    async entries(dir) { return Promise.all((await fs.readdir(dir, { withFileTypes: true })).map(async d => { const s = await fs.stat(path.join(dir, d.name)); return { name: d.name, directory: d.isDirectory(), size: s.size, modified: s.mtimeMs }; })); },
    async stat(file) { const s = await fs.stat(file); return { directory: !s.isFile(), size: s.size, modified: s.mtimeMs }; },
    async read(file, start, length) { const handle = await fs.open(file, 'r'); try { const b = Buffer.alloc(length); const { bytesRead } = await handle.read(b, 0, length, start); return b.subarray(0, bytesRead); } finally { await handle.close(); } },
    close() {},
  };
  const connection = await passwordConnection(host, password);
  try {
    const root = await remoteRoot(connection);
    const sftp = await call<SFTPWrapper>(cb => connection.sftp(cb));
    return {
      root: path.posix.join(root, 'projects'), join: path.posix.join,
      async entries(dir) { return (await call<any[]>(cb => sftp.readdir(dir, cb))).map(d => ({ name: d.filename, directory: d.attrs.isDirectory(), size: d.attrs.size, modified: d.attrs.mtime * 1000 })); },
      async stat(file) { const s = await call<import('ssh2').Stats>(cb => sftp.stat(file, cb)); return { directory: !s.isFile(), size: s.size, modified: s.mtime * 1000 }; },
      async read(file, start, length) { const h = await call<Buffer>(cb => sftp.open(file, 'r', cb)); try { return await readSftpRange((buffer, offset, size, position) => call<number>(cb => sftp.read(h, buffer, offset, size, position, (e, bytes) => cb(e, bytes))), start, length); } finally { await call<void>(cb => sftp.close(h, cb)); } },
      close() { connection.end(); },
    };
  } catch (e) { connection.end(); throw e; }
}
function remoteRoot(connection: Client): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { connection.end(); reject(new Error('Claude 설정 경로 조회 시간이 초과되었습니다.')); }, 10000);
    connection.exec('printf "\\nHARBOR_CLAUDE_ROOT=%s\\n" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"', (error, stream) => {
      if (error) { clearTimeout(timer); reject(error); return; }
      let output = '';
      stream.on('data', (b: Buffer) => { output += b.toString(); if (output.length > 16384) stream.close(); });
      stream.on('error', (e: Error) => { clearTimeout(timer); reject(e); });
      stream.on('close', () => { clearTimeout(timer); const root = output.match(/(?:^|\n)HARBOR_CLAUDE_ROOT=([^\r\n]+)/)?.[1]; root?.startsWith('/') ? resolve(root) : reject(new Error('Claude 설정 폴더의 절대경로를 확인할 수 없습니다.')); });
    });
  });
}
function records(text: string): any[] { return text.split('\n').flatMap(line => { try { const row = JSON.parse(line); return row && typeof row === 'object' && !Array.isArray(row) ? [row] : []; } catch { return []; } }); }
function messageText(row: any): string {
  const content = row.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const updates = claudeProgressUpdates(row);
  return content.flatMap(p =>
    p?.type === 'text' && typeof p.text === 'string' ? [p.text]
      : updates && p?.type === 'thinking' && typeof p.thinking === 'string' && p.thinking.trim() ? [p.thinking.trim()]
        : []).join('\n');
}
function ideUserInput(row: any): { requestId: string; text: string } | undefined {
  if (row.type !== 'user') return;
  const text = messageText(row).trim();
  const channel = text.match(/^<channel(?:\s[^>]*)?>([\s\S]*)<\/channel>$/);
  try {
    const value = JSON.parse(channel ? channel[1] : text);
    if (value?.userInput?.version === 1 && value?.sender?.kind === 'user' &&
      typeof value.userInput.requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.userInput.requestId) &&
      typeof value.text === 'string' && value.text.trim() && value.text.length <= 16000)
      return { requestId: value.userInput.requestId, text: value.text };
  } catch { /* Ordinary transcript content is not a channel envelope. */ }
}
function titlePrompt(row: any): { text: string; command: boolean } {
  const text = (ideUserInput(row)?.text || messageText(row)).trim();
  if (row.isCompactSummary || /^<local-command-(?:caveat|stdout|stderr)>/.test(text)) return { text: '', command: false };
  const command = text.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1]?.trim();
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]?.trim();
    return { text: [command, args].filter(Boolean).join(' '), command: true };
  }
  return { text: withoutPasteMarks(text), command: false };
}
export function parseClaudeHistory(hostId: string, id: string, text: string, modified: number, options: HistoryReadOptions = {}): HistoryDetail {
  const rows = records(text).filter(r => belongsToClaudeSession(r, id)).map(claudeUserRow);
  const deduplicated = new Map<string, any>();
  const asked = new Set(rows.flatMap(r => r.type === 'user' && !r.midTurn && r.uuid ? [r.uuid] : []));
  let anonymous = 0;
  for (const row of rows) {
    if (row.midTurn && asked.has(row.queuedId)) continue;
    const key = row.queuedId || (typeof row.uuid === 'string' ? row.uuid : `anonymous-${anonymous++}`);
    deduplicated.delete(key); deduplicated.set(key, row);
  }
  const visible = [...deduplicated.values()].filter(r => !r.isSidechain && (!r.isMeta || ideUserInput(r)) && ['user', 'assistant'].includes(r.type) && messageText(r));
  const metadata = (type: string, field: string) => {
    const value = rows.filter(r => !r.isSidechain && r.type === type && typeof r[field] === 'string').at(-1)?.[field];
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  };
  const prompts = visible.filter(r => r.type === 'user' && !(r.midTurn && classifyUserMessage(messageText(r), r.origin?.kind).origin)).map(titlePrompt);
  const preview = (prompts.find(p => p.text && !p.command)?.text || prompts.find(p => p.text)?.text || '').slice(0, 300);
  // Claude 2.1.258's resume picker prefers agent name, custom name, AI title, summary, then a prompt.
  const title = metadata('agent-name', 'agentName') || metadata('custom-title', 'customTitle') || metadata('ai-title', 'aiTitle') || metadata('summary', 'summary') || preview || 'Claude 대화';
  const projected = [...deduplicated.values()].flatMap((row, index) => {
    const record = projectClaudeRecord(row, typeof row.uuid === 'string' ? row.uuid : `${id}-${index}`, messageText(row), ideUserInput(row), !!options.includeActivity);
    return record ? [record] : [];
  });
  const { activityOmitted, ...messages } = assembleClaudeHistory(projected, !!options.includeActivity);
  return {
    thread: { id, hostId, provider: 'claude', title: title.slice(0, 180), cwd: rows.find(r => typeof r.cwd === 'string')?.cwd || '', preview, updatedAt: modified, source: 'claude', active: false },
    ...messages, nextCursor: null,
    ...(activityOmitted ? { notice: '작업 항목이 많아 일부를 표시하지 않았습니다.' } : {}),
  };
}
const titleFields = { 'agent-name': 'agentName', 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' } as const;
type Titles = Partial<Record<keyof typeof titleFields, string>>;
function titleValues(text: string, id: string): Titles {
  const titles: Titles = {};
  for (const row of records(text)) {
    if (!belongsToClaudeSession(row, id)) continue;
    const field = titleFields[row.type as keyof Titles];
    if (field && typeof row[field] === 'string') titles[row.type as keyof Titles] = row[field].replace(/\s+/g, ' ').trim().slice(0, 180);
  }
  return titles;
}
type Entry = { file: string; size: number; thread: HistoryThread; titles: Titles };
/** What a page takes from one line of the file. The row itself is let go: it
 * can hold a whole file or a picture, and both twice. */
interface Line {
  start: number;
  title?: [keyof Titles, string];
  cwd?: string;
  uuid?: string;
  queuedId?: string;
  /** A note of Claude's queue, or a prompt, which empties it (claudeWaiting). */
  queue?: { type: string; operation?: unknown; content?: string };
  record?: ClaudeHistoryRecord;
}
function readLine(bytes: Buffer, start: number, id: string, options: HistoryReadOptions): Line {
  const line: Line = { start };
  let row: any; try { row = JSON.parse(bytes.toString('utf8')); } catch { return line; }
  if (!belongsToClaudeSession(row, id)) return line;
  const field = titleFields[row.type as keyof Titles];
  if (field && typeof row[field] === 'string') line.title = [row.type, row[field].replace(/\s+/g, ' ').trim().slice(0, 180)];
  if (typeof row.cwd === 'string') line.cwd = row.cwd;
  if (row.type === 'queue-operation') {
    line.queue = { type: row.type, operation: row.operation, ...(typeof row.content === 'string' ? { content: row.content } : {}) };
    return line;
  }
  if (typeof row.uuid === 'string') line.uuid = row.uuid;
  row = claudeUserRow(row);
  if (row.midTurn && row.queuedId) line.queuedId = row.queuedId;
  line.record = projectClaudeRecord(row, line.uuid ?? `${id}-byte-${start}`, messageText(row), ideUserInput(row), !!options.includeActivity);
  if (!line.record) return line;
  if (line.record.prompt && !line.record.items[0]?.origin) line.queue = { type: row.type };
  const at = options.times ? Date.parse(row.timestamp) : NaN;
  if (at) for (const item of line.record.items) item.at = at;
  return line;
}
/** The lines of the newest page as it was read last. `complete` is the end of
 * the last whole line, `before` what stood in front of it: Claude only appends,
 * so a file without it there was replaced. */
interface Recent { size: number; modified: number; fingerprint: string; lines: Line[]; complete: number; before: Buffer; timer?: NodeJS.Timeout }
const missing = (error: any) => error?.code === 'ENOENT' || error?.code === 2;
/** Only a session's own transcript below the history root may be read. */
function permitted(reader: ClaudeHistoryReader, host: HostConfig, id: string, file: string) {
  const windows = host.kind === 'local' && process.platform === 'win32';
  const normalize = (value: string) => { const text = reader.join(value).replaceAll('\\', '/'); return windows ? text.toLowerCase() : text; };
  const candidate = normalize(file);
  return candidate.startsWith(normalize(reader.root).replace(/\/$/, '') + '/') && !candidate.split('/').includes('..') &&
    candidate.endsWith(`/${windows ? id.toLowerCase() : id}.jsonl`);
}
const emptyThread = (hostId: string, id: string): HistoryThread =>
  ({ id, hostId, provider: 'claude', title: 'Claude 대화', cwd: '', preview: '', updatedAt: Date.now(), source: 'claude', active: false });
interface Lease { key: string; generation: number; reader: Promise<ClaudeHistoryReader>; busy: number; timer?: NodeJS.Timeout }
export class ClaudeHistory {
  private active = new Map<ClaudeHistoryReader, string>();
  private stopped = false;
  private generations = new Map<string, number>();
  private cache = new Map<string, { time: number; entries: Entry[] }>();
  // A running session is re-read every few seconds. Keep its file and the SSH
  // connection instead of rescanning every project or reconnecting each time.
  private sessions = new Map<string, Entry>();
  private previousModelReading = new Map<string,{file:string;size:number;modified:number;checkedAt:number;value:ReturnType<typeof claudeUsageTail>}>();
  private usageFiles = new Map<string, string>();
  private leases = new Map<string, Lease>();
  // A page can take 8 MB of the file, and a window asks for the newest one
  // every two seconds while Claude writes. Only what is new is read then.
  private recent = new Map<string, Recent>();
  constructor(private readonly create = connect, private readonly idleMs = 60_000) {}
  private release(hostId: string, lease: Lease) {
    if (this.leases.get(hostId) === lease) this.leases.delete(hostId);
    clearTimeout(lease.timer);
    void lease.reader.then(reader => { this.active.delete(reader); reader.close(); }).catch(() => {});
  }
  private async using<T>(host: HostConfig, password: string | undefined, fn: (reader: ClaudeHistoryReader) => Promise<T>): Promise<T> {
    if (this.stopped) throw new Error('Claude history connection is closed.');
    const generation = this.generations.get(host.id) || 0;
    if (host.kind !== 'ssh') {
      const r = await this.create(host, password);
      if (this.stopped || generation !== (this.generations.get(host.id) || 0)) { r.close(); throw new Error('Claude history connection is closed.'); }
      this.active.set(r, host.id);
      let timer: NodeJS.Timeout | undefined;
      try { return await Promise.race([fn(r), new Promise<never>((_, reject) => { timer = setTimeout(() => { r.close(); reject(new Error('Claude history lookup timed out.')); }, 60000); })]); }
      finally { clearTimeout(timer); this.active.delete(r); r.close(); }
    }
    const key = JSON.stringify([host.address, host.username, host.port, host.identityFile]);
    let lease = this.leases.get(host.id);
    if (lease && (lease.key !== key || lease.generation !== generation)) { this.release(host.id, lease); lease = undefined; }
    if (!lease) {
      const created: Lease = { key, generation, busy: 0, reader: this.create(host, password) };
      created.reader.then(reader => {
        if (this.leases.get(host.id) === created) this.active.set(reader, host.id);
        else reader.close();
      }, () => this.release(host.id, created));
      this.leases.set(host.id, lease = created);
    }
    const current = lease;
    clearTimeout(current.timer);
    current.busy++;
    let timer: NodeJS.Timeout | undefined;
    try {
      const r = await current.reader;
      if (this.stopped || generation !== (this.generations.get(host.id) || 0) || this.leases.get(host.id) !== current || !this.active.has(r))
        throw new Error('Claude history connection is closed.');
      return await Promise.race([fn(r), new Promise<never>((_, reject) => { timer = setTimeout(() => { this.release(host.id, current); reject(new Error('Claude history lookup timed out.')); }, 60000); })]);
    } catch (error) {
      // A failed read may leave the SSH channel unusable; never reuse it.
      this.release(host.id, current);
      throw error;
    } finally {
      clearTimeout(timer);
      current.busy--;
      if (!current.busy && this.leases.get(host.id) === current) {
        current.timer = setTimeout(() => this.release(host.id, current), this.idleMs);
        current.timer.unref?.();
      }
    }
  }
  private async locate(reader: ClaudeHistoryReader, hostId: string, id: string, fresh = false): Promise<Entry> {
    const key = sessionKey(hostId, id);
    const known = fresh ? undefined : this.sessions.get(key);
    if (known) return known;
    if (fresh) this.cache.delete(hostId);
    const entry = (await this.catalog(reader, hostId)).find(e => e.thread.id === id);
    if (!entry) throw new Error('Claude 대화 기록을 찾을 수 없습니다.');
    this.remember(key, entry);
    return entry;
  }
  private remember(key: string, entry: Entry) {
    this.sessions.delete(key);
    this.sessions.set(key, entry);
    if (this.sessions.size > 256) this.sessions.delete(this.sessions.keys().next().value!);
  }
  private keep(key: string, recent: Recent | undefined) {
    clearTimeout(this.recent.get(key)?.timer);
    this.recent.delete(key);
    if (!recent || this.stopped) return;
    this.recent.set(key, recent);
    recent.timer = setTimeout(() => this.recent.delete(key), this.idleMs);
    recent.timer.unref?.();
    if (this.recent.size > 8) this.keep(this.recent.keys().next().value!, undefined);
  }
  /** The lines of the last page and those written since. Undefined when they
   * cannot be told from the last reading alone. */
  private async grown(recent: Recent, read: (start: number, length: number) => Promise<string | Buffer>, now: Pick<Recent, 'size' | 'modified' | 'fingerprint'>, id: string, options: HistoryReadOptions): Promise<Pick<Recent, 'lines' | 'complete' | 'before'> | undefined> {
    if (now.size === recent.size && now.modified === recent.modified && now.fingerprint === recent.fingerprint) return recent;
    const start = recent.complete - recent.before.length;
    if (now.size <= recent.size || now.size - start > PAGE_BYTES) return;
    const bytes = await readClaudeTail(read, start, now.size);
    let from = recent.before.length + 1;
    if (bytes.length !== now.size - start || bytes[from - 1] !== 10 || !recent.before.equals(bytes.subarray(0, from - 1))) return;
    const lines = recent.lines.filter(line => line.start < recent.complete);
    for (let to = bytes.indexOf(10, from); to >= 0; from = to + 1, to = bytes.indexOf(10, from))
      if (to > from) lines.push(readLine(bytes.subarray(from, to), start + from, id, options));
    if (from < bytes.length) lines.push(readLine(bytes.subarray(from), start + from, id, options));
    return { lines, complete: start + from - 1, before: Buffer.from(bytes.subarray(Math.max(0, from - 257), from - 1)) };
  }
  private async catalog(reader: ClaudeHistoryReader, hostId: string): Promise<Entry[]> {
    const cached = this.cache.get(hostId);
    if (cached && Date.now() - cached.time < 10000) return cached.entries;
    let dirs; try { dirs = await reader.entries(reader.root); } catch (e: any) { if (e.code === 'ENOENT' || e.code === 2) return []; throw e; }
    const result: Entry[] = [];
    if (dirs.filter(d => d.directory).length > 2000) throw new Error('Claude history exceeds the 2,000 project limit.');
    for (const dir of dirs.filter(d => d.directory)) {
      const base = reader.join(reader.root, dir.name);
      const files = await reader.entries(base);
      const visible = files.filter(f => !f.directory && f.name.endsWith('.jsonl') && validId(f.name.slice(0, -6)));
      if (result.length + visible.length > 5000) throw new Error('Claude history exceeds the 5,000 session limit.');
      for (let offset = 0; offset < visible.length; offset += 8) {
        const batch = await Promise.all(visible.slice(offset, offset + 8).map(async file => {
          if (!this.active.has(reader)) throw new Error('Claude history connection is closed.');
          const full = reader.join(base, file.name);
          const head = await reader.read(full, 0, Math.min(SAMPLE, file.size));
          if (records(head.toString()).some(r => r.isSidechain)) return null;
          const tail = file.size > SAMPLE ? await reader.read(full, Math.max(SAMPLE, file.size - SAMPLE), Math.min(SAMPLE, file.size - SAMPLE)) : '';
          const sample = head + '\n' + tail, id = file.name.slice(0, -6);
          return { file: full, size: file.size, thread: parseClaudeHistory(hostId, id, sample, file.modified).thread, titles: titleValues(sample, id) };
        }));
        for (const entry of batch) if (entry) result.push(entry);
      }
    }
    result.sort((a, b) => b.thread.updatedAt - a.thread.updatedAt || a.thread.id.localeCompare(b.thread.id));
    if (this.active.has(reader)) this.cache.set(hostId, { time: Date.now(), entries: result });
    return result;
  }
  async list(host: HostConfig, password?: string, options: { cursor?: string; search?: string; archived?: boolean; includeAutomation?: boolean } = {}): Promise<HistoryPage> {
    if (options.archived) throw new Error('Claude 대화 기록은 보관함을 지원하지 않습니다.');
    return this.using(host, password, async r => { const search = options.search?.toLocaleLowerCase(); const all = (await this.catalog(r, host.id)).filter(e => !search || [e.thread.title, e.thread.cwd, e.thread.preview].some(t => t.toLocaleLowerCase().includes(search))); const offset = this.offset(options.cursor); return { data: all.slice(offset, offset + 50).map(e => e.thread), nextCursor: offset + 50 < all.length ? String(offset + 50) : null }; });
  }
  private offset(cursor?: string) { if (cursor && !/^\d{1,8}$/.test(cursor)) throw new Error('잘못된 Claude 기록 페이지입니다.'); return Number(cursor || 0); }
  noteTranscript(hostId: string, id: string, file: string) {
    if (!validId(id) || !file || file.length > 4096 || /[\0\r\n]/.test(file)) return;
    const key = sessionKey(hostId, id);
    this.usageFiles.delete(key);
    this.usageFiles.set(key, file);
    if (this.usageFiles.size > 256) this.usageFiles.delete(this.usageFiles.keys().next().value!);
  }
  async usage(host: HostConfig, password: string | undefined, id: string, cwd?: string) {
    if (!validId(id)) throw new Error('Invalid Claude session');
    const key = sessionKey(host.id, id);
    const entry = this.sessions.get(key) || this.cache.get(host.id)?.entries.find(e => e.thread.id === id);
    const hint = this.usageFiles.get(key);
    // The first usage read must work without a history preview/catalog. Native
    // hook paths take precedence; older sessions can try their one known cwd.
    // Neither path performs an all-project scan on a status tick.
    if (!entry && !hint && !cwd) return null;
    return this.using(host, password, async r => {
      const project = cwd && cwd.length <= 4096 && !/[\0\r\n]/.test(cwd) ? cwd.replace(/[^a-zA-Z0-9]/g, '-') : undefined;
      const files = [hint, entry?.file, project && r.join(r.root, project, `${id}.jsonl`)]
        .filter((file): file is string => !!file && permitted(r, host, id, file));
      if (!files.length || (!r.stat && !entry)) return null;
      let stat, file = files[0];
      if (!r.stat) stat = { directory: false, size: entry!.size, modified: entry!.thread.updatedAt };
      else for (file of new Set(files)) {
        try { stat = await r.stat(file); break; }
        catch (error: any) { if (!missing(error)) throw error; }
      }
      // A conversation has no file before its first message.
      if (!stat) return null;
      if (stat.directory || !Number.isSafeInteger(stat.size) || stat.size < 0) return null;
      this.noteTranscript(host.id, id, file);
      const start = Math.max(0, stat.size - 256 * 1024);
      const text = (await r.read(file, start, stat.size - start)).toString();
      const current = claudeUsageTail(id,start ? text.slice(text.indexOf('\n')+1) : text,stat.modified);
      if(current || !start)return current;
      // A large tool result can occupy the entire tail. Recover only the last
      // measured model/effort; older token totals do not describe this turn.
      const cached=this.previousModelReading.get(key);
      if(cached?.file===file && ((cached.size===stat.size && cached.modified===stat.modified) || (stat.size>=cached.size && Date.now()-cached.checkedAt<30000)))return cached.value;
      const begin=Math.max(0,stat.size-2*1024*1024);
      const prefix=(await r.read(file,begin,start-begin)).toString();
      const saved=claudeUsageTail(id,(begin?prefix.slice(prefix.indexOf('\n')+1):prefix)+text,stat.modified);
      const value=saved?.model ? {...saved,usedTokens:null,contextWindow:null,usedPercent:null,costUsd:null} : null;
      this.previousModelReading.set(key,{file,size:stat.size,modified:stat.modified,checkedAt:Date.now(),value});
      if(this.previousModelReading.size>64)this.previousModelReading.delete(this.previousModelReading.keys().next().value!);
      return value;
    });
  }
  async read(host: HostConfig, password: string | undefined, id: string, cursor?: string, options: HistoryReadOptions = {}): Promise<HistoryDetail> {
    if (!validId(id)) throw new Error('잘못된 Claude 세션 ID입니다.');
    const page = decodeClaudePageCursor(cursor);
    return this.using(host, password, async r => {
      const key = sessionKey(host.id, id), hint = this.usageFiles.get(key);
      const noted = hint && r.stat && permitted(r, host, id, hint) ? hint : undefined;
      const known = this.sessions.get(key) || this.cache.get(host.id)?.entries.find(e => e.thread.id === id);
      // The list of all sessions can be older than a conversation that has just
      // begun. The CLI itself names that one's file, so there is no need to wait
      // for the next scan. Its size is read below like that of any grown file.
      let entry: Entry = known || (noted ? { file: noted, size: -1, thread: emptyThread(host.id, id), titles: {} } : await this.locate(r, host.id, id));
      // The catalog may be cached, but an attached CLI appends to its transcript
      // continuously. Stat only this file so refresh sees new messages without
      // scanning every project again. Also honor truncation/replacement.
      const stat = async () => r.stat ? await r.stat(entry.file) : { directory: false, size: entry.size, modified: entry.thread.updatedAt };
      let current;
      try { current = await stat(); } catch (error: any) {
        if (!missing(error)) throw error;
        // Claude creates the file with the first message. One that was resumed
        // from another folder has its file there instead.
        const listed = !known && noted ? (await this.catalog(r, host.id)).find(e => e.thread.id === id) : undefined;
        if (!known && noted && !listed) return { thread: entry.thread, items: [], ...(options.includeActivity ? { timeline: [] } : {}), nextCursor: null };
        // A remembered transcript can move or disappear; look it up once more.
        this.sessions.delete(key);
        entry = listed || await this.locate(r, host.id, id, true);
        current = await stat();
      }
      if (current.directory || !Number.isSafeInteger(current.size) || current.size < 0) throw new Error('Claude 대화 기록 파일을 읽을 수 없습니다.');
      const alive = () => { if (!this.active.has(r)) throw new Error('Claude history connection is closed.'); };
      const read = async (start: number, length: number) => { alive(); const bytes = await r.read(entry.file, start, length); alive(); return bytes; };
      const snapshot = typeof page === 'number' ? { at: current.size, size: current.size, modified: current.modified, skip: false, remaining: page } : page;
      const changed = () => new Error('Claude 기록 파일이 변경됐습니다. 새로고침해 주세요.');
      if (current.size < snapshot.size || (current.size === snapshot.size && current.modified !== snapshot.modified)) throw changed();
      const fingerprint = await claudeHistoryFingerprint(read, snapshot.size, `${host.id}\0${id}\0${entry.file}`);
      if (typeof page !== 'number' && fingerprint !== page.fingerprint) throw changed();

      // The catalog stays cached, but titles/cwd may have changed in an active
      // transcript. Refresh just its bounded head/tail sample, never the file.
      let thread = entry.thread, titles = entry.titles;
      if (current.size !== entry.size || current.modified !== entry.thread.updatedAt) {
        const head = await read(0, Math.min(SAMPLE, current.size));
        const tail = current.size > SAMPLE ? await read(Math.max(SAMPLE, current.size - SAMPLE), Math.min(SAMPLE, current.size - SAMPLE)) : '';
        const sample = head + '\n' + tail;
        thread = parseClaudeHistory(host.id, id, sample, current.modified).thread;
        titles = titleValues(sample, id);
        this.remember(sessionKey(host.id, id), { file: entry.file, size: current.size, thread, titles });
      }
      let projected: ClaudeHistoryRecord[] = [], seen = new Set<string>(), latestTitles: Titles = {}, queue: NonNullable<Line['queue']>[] = [];
      let remaining = snapshot.remaining, fallbackCwd = '', visibleCount = 0, activityCount = 0;
      const take = (line: Line) => {
        if (line.title && latestTitles[line.title[0]] === undefined) latestTitles[line.title[0]] = line.title[1];
        if (line.cwd !== undefined) fallbackCwd = line.cwd;
        if (line.queue?.type === 'queue-operation') { queue.unshift(line.queue); return false; }
        if (line.uuid !== undefined) { if (seen.has(line.uuid)) return false; seen.add(line.uuid); }
        // Read backwards: a message stored again later has been seen by now.
        if (line.queuedId) {
          if (seen.has(line.queuedId)) return false;
          seen.add(line.queuedId);
        }
        const { record } = line;
        if (!record) return false;
        if (line.queue) queue.unshift(line.queue);
        const visible = record.items.some(item => item.kind === 'user' || item.kind === 'assistant');
        if (remaining > 0) { if (visible) remaining--; return false; }
        projected.push(record);
        if (visible) visibleCount++;
        activityCount += record.items.filter(item => item.kind !== 'user' && item.kind !== 'assistant').length;
        return visibleCount >= 50 || (options.includeActivity === true && activityCount >= 250);
      };
      const recentKey = page === 0 ? `${key}\0${entry.file}\0${!!options.includeActivity}\0${!!options.times}` : undefined;
      const last = recentKey ? this.recent.get(recentKey) : undefined;
      let recent = last && await this.grown(last, read, { size: snapshot.size, modified: snapshot.modified, fingerprint }, id, options);
      let scanned = recent && walkClaudeLines(recent.lines, snapshot.at, take);
      if (!scanned) {
        projected = []; seen = new Set(); latestTitles = {}; queue = []; recent = undefined;
        remaining = snapshot.remaining; fallbackCwd = ''; visibleCount = activityCount = 0;
        const lines: Line[] = [];
        scanned = await readClaudeRecordsBackwards(read, snapshot.at, snapshot.skip, alive, (bytes, start) => {
          const end = start + bytes.length, line = readLine(bytes, start, id, options);
          if (recentKey) lines.push(line);
          if (!recent && end < snapshot.at) recent = { lines, complete: end, before: Buffer.from(bytes.subarray(-256)) };
          return take(line);
        });
        lines.reverse();
      }
      const after = r.stat ? await r.stat(entry.file) : current;
      if (after.directory || after.size < snapshot.size || (after.size === snapshot.size && after.modified !== snapshot.modified) || await claudeHistoryFingerprint(read, snapshot.size, `${host.id}\0${id}\0${entry.file}`) !== fingerprint) throw changed();
      if (recentKey) {
        const { at } = scanned;
        this.keep(recentKey, recent && { ...recent, size: snapshot.size, modified: snapshot.modified, fingerprint, lines: recent.lines.filter(line => line.start >= at) });
      }
      const combined = snapshot.at === snapshot.size ? { ...titles, ...latestTitles } : { ...latestTitles, ...titles };
      const { activityOmitted, ...messages } = assembleClaudeHistory(projected.reverse(), !!options.includeActivity);
      if (messages.timeline) {
        // The newest work (often a running turn) gets the preview budget first.
        messages.timeline = historyActivities.previewAll(host, 'claude', id, messages.timeline, item => item.kind !== 'user' && item.kind !== 'assistant' && item.kind !== 'talk');
      }
      const waiting = cursor ? [] : claudeWaiting(queue);
      const notice = [
        scanned.oversized ? '8 MB를 넘는 항목은 표시하지 않았습니다.' : '',
        activityOmitted ? '작업 항목이 많아 일부를 표시하지 않았습니다.' : '',
      ].filter(Boolean).join(' ');
      return {
        thread: { ...thread, updatedAt: current.modified, cwd: thread.cwd || fallbackCwd, title: Object.keys(titleFields).map(type => combined[type as keyof Titles]).find(Boolean) || thread.title },
        ...messages,
        ...(waiting.length ? { waiting } : {}),
        nextCursor: scanned.at > 0 ? encodeClaudePageCursor({ at: scanned.at, size: snapshot.size, modified: snapshot.modified, fingerprint, skip: scanned.skip, remaining }) : null,
        ...(notice ? { notice } : {}),
      };
    });
  }
  async summary(host: HostConfig, password: string | undefined, id: string): Promise<HistoryThread> { if (!validId(id)) throw new Error('Invalid Claude session ID.'); return this.using(host, password, async r => { const entry = (await this.catalog(r, host.id)).find(e => e.thread.id === id); if (!entry) throw new Error('Claude 대화 기록을 찾을 수 없습니다.'); return entry.thread; }); }
  close(hostId: string) {
    this.generations.set(hostId, (this.generations.get(hostId) || 0) + 1);
    this.cache.delete(hostId);
    for (const key of this.recent.keys()) if (key.startsWith(sessionKey(hostId, ''))) this.keep(key, undefined);
    const lease = this.leases.get(hostId);
    if (lease) this.release(hostId, lease);
    for (const key of this.sessions.keys()) if (key.startsWith(sessionKey(hostId, ''))) this.sessions.delete(key);
    for (const key of this.previousModelReading.keys()) if (key.startsWith(sessionKey(hostId, ''))) this.previousModelReading.delete(key);
    for (const key of this.usageFiles.keys()) if (key.startsWith(sessionKey(hostId, ''))) this.usageFiles.delete(key);
    for (const [reader, id] of this.active) if (id === hostId) { this.active.delete(reader); reader.close(); }
  }
  shutdown() { this.stopped = true; for (const [hostId, lease] of this.leases) this.release(hostId, lease); for (const reader of this.active.keys()) reader.close(); this.active.clear(); this.cache.clear(); this.sessions.clear(); this.usageFiles.clear(); for (const key of this.recent.keys()) this.keep(key, undefined); }
}
