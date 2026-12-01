import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { TerminalInfo } from "../shared/types.js";
import type { TerminalProgram } from "./terminal-shell.js";

const id = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
const record = z.object({
  id,
  hostId: z.string().min(1).max(200),
  title: z.string().max(200),
  cwd: z.string().max(4096),
  program: z.enum(["shell", "claude-resume", "resume", "antigravity", "antigravity-cli"]),
  resumeThreadId: z.string().min(1).max(256).optional(),
  claudePeerChannel: z.boolean().optional(),
});
export type LocalSessionRecord = z.infer<typeof record>;

/** How a local terminal comes back after Harbor restarts: the AI conversation
 * it showed is resumed in the same folder, otherwise a shell opens there. */
export function localSessionRecord(info: TerminalInfo): LocalSessionRecord | undefined {
  // Research lab terminals are recreated by their lab with its own settings;
  // an untouched startup terminal is recreated by the app when nothing else is open.
  if (info.exited || info.researchSettings || info.startupPlaceholder) return;
  const session = info.agentSessionId || info.resumeThreadId;
  let program: TerminalProgram = "shell";
  if (session && info.agentKind === "claude") program = "claude-resume";
  else if (session && info.agentKind === "codex") program = "resume";
  else if (session && info.agentKind === "antigravity")
    program = info.program === "antigravity" ? "antigravity" : "antigravity-cli";
  return {
    id: info.id,
    hostId: info.hostId,
    title: info.title.slice(0, 200),
    cwd: info.cwd,
    program,
    ...(program !== "shell" && session ? { resumeThreadId: session } : {}),
    ...(info.claudePeerChannel ? { claudePeerChannel: true } : {}),
  };
}

/** The open local terminals, kept on disk so a restart (an update, a crash)
 * reopens them. Only a user close removes one; a shutdown keeps the list. */
export class LocalSessions {
  private readonly file: string;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = "";
  constructor(directory: string) {
    this.file = join(directory, "local-terminals.json");
  }
  load(): LocalSessionRecord[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed = z
        .object({ version: z.literal(1), terminals: z.array(z.unknown()).max(32) })
        .parse(JSON.parse(readFileSync(this.file, "utf8")));
      return parsed.terminals.flatMap((item) => {
        const result = record.safeParse(item);
        return result.success ? [result.data] : [];
      });
    } catch {
      return [];
    }
  }
  /** Remember the current local terminals; called after every change. */
  schedule(terminals: () => readonly TerminalInfo[], isLocal: (hostId: string) => boolean) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.stopped) return;
      this.write(
        terminals().flatMap((info) => {
          if (!isLocal(info.hostId)) return [];
          const saved = localSessionRecord(info);
          return saved ? [saved] : [];
        }),
      );
    }, 400);
    this.timer.unref?.();
  }
  /** Freeze the list: terminals ending with the backend are not user closes. */
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  private write(terminals: LocalSessionRecord[]) {
    const text = JSON.stringify({ version: 1, terminals }, null, 2);
    if (text === this.last) return;
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, text, { mode: 0o600 });
    renameSync(temporary, this.file);
    this.last = text;
  }
}
