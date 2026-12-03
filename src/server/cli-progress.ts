/** What a running CLI last showed: what it is doing, or a problem it
 * reported while it kept going (an API retry, say). An empty object is
 * still a sign of life. */
export type CliProgress = {
  activity?: string;
  warning?: string;
  /** A shell command the CLI started, in full. Only read in memory (the
   * debate's GPU watch looks for ssh in it) and never stored: it may hold
   * secrets. */
  command?: string;
};
/** The full command of a Claude tool call that runs a shell. */
function claudeCommand(block: any): string | undefined {
  if (block?.type !== "tool_use") return;
  if (block.name !== "Bash" && block.name !== "PowerShell") return;
  const command = block.input?.command;
  return typeof command === "string" && command ? command.slice(0, 4000) : undefined;
}

export const shortText = (value: unknown, size = 80) => {
  const text =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > size ? text.slice(0, size - 1) + "…" : text;
};
const fileName = (value: unknown) =>
  shortText(String(value || "").split(/[\\/]/).pop(), 60);
const labelled = (label: string, detail: string) =>
  detail ? `${label} · ${detail}` : label;
const shells = /(?:^|[\\/])(?:powershell|pwsh|bash|zsh|sh|cmd)(?:\.exe)?$/i;
/** A command as the user would type it, without the shell Codex wraps it in. */
function commandText(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  const run = /^(?:"([^"]+)"|(\S+))\s+([\s\S]*)$/.exec(text);
  if (run && shells.test(run[1] || run[2])) {
    const inner = /(?:^|\s)(?:-Command|-lc|-c|\/c)\s+([\s\S]+)$/i.exec(run[3]);
    if (inner)
      return shortText(inner[1].trim().replace(/^(["'])([\s\S]*)\1$/, "$2"), 80);
  }
  return shortText(text, 80);
}

function claudeBlock(block: any): string | undefined {
  switch (block?.type) {
    case "thinking":
    case "redacted_thinking":
      return "생각하는 중";
    case "text":
      return "답 작성 중";
    case "tool_use": {
      const input = block.input || {};
      if (block.name === "Read")
        return labelled("파일 읽는 중", fileName(input.file_path));
      if (block.name === "Grep")
        return labelled("내용 검색 중", shortText(input.pattern, 60));
      if (block.name === "Glob")
        return labelled("파일 찾는 중", shortText(input.pattern, 60));
      if (block.name === "Bash" || block.name === "PowerShell")
        return labelled("명령 실행 중", commandText(input.command));
      if (block.name === "Write")
        return labelled("파일 쓰는 중", fileName(input.file_path));
      if (block.name === "Edit" || block.name === "MultiEdit")
        return labelled("파일 수정 중", fileName(input.file_path));
      return labelled("도구 사용 중", shortText(block.name, 40));
    }
  }
}

const RESULTS_KEPT = 8;

/** Reads a CLI's JSON lines as they arrive. Each line may report progress;
 * a fatal error the CLI reports throws at once, and only the final answer is
 * kept, so a long run never piles up its whole output. */
export class CliStream {
  /** Claude's successful results in order. A background task that ends
   * after the answer starts another turn with a result of its own, often
   * just "the task finished", so the last result is not always the answer. */
  private results: string[] = [];
  private final?: string;
  private completed = false;
  /** The last problem the CLI reported, for a run that ends without an answer. */
  private problem?: string;
  private plain?: string;
  constructor(private provider: "codex" | "claude") {}

  line(line: string): CliProgress | undefined {
    if (!line.trim()) return;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      // A CLI may print a plain error line before it exits.
      this.plain = shortText(line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ""), 300);
      return;
    }
    return this.provider === "claude" ? this.claude(r) : this.codex(r);
  }

  private claude(r: any): CliProgress {
    switch (r?.type) {
      case "result":
        if (r.is_error || r.subtype !== "success")
          this.problem = shortText(r.result, 300) || shortText(r.subtype, 80);
        else if (typeof r.result === "string" && r.result.trim()) {
          this.results.push(r.result);
          if (this.results.length > RESULTS_KEPT) this.results.shift();
        }
        return {};
      case "system":
        if (r.subtype === "init") return { activity: "시작함" };
        if (/retry/i.test(String(r.subtype))) {
          const attempt = r.attempt
            ? ` (${r.attempt}${r.max_retries ? "/" + r.max_retries : ""})`
            : "";
          const reason = shortText(
            [r.error_status, typeof r.error === "string" ? r.error : r.error?.message]
              .filter(Boolean)
              .join(" "),
            120,
          );
          return { warning: labelled("API 재시도 중" + attempt, reason) };
        }
        return {};
      case "stream_event": {
        const event = r.event;
        const activity =
          event?.type === "content_block_start"
            ? claudeBlock(event.content_block)
            : undefined;
        return activity ? { activity } : {};
      }
      case "assistant": {
        const blocks = r.message?.content;
        const activity = Array.isArray(blocks)
          ? claudeBlock(blocks.at(-1))
          : undefined;
        const command = Array.isArray(blocks)
          ? claudeCommand(blocks.at(-1))
          : undefined;
        if (r.error) this.problem = shortText(String(r.error), 200);
        return {
          ...(activity ? { activity } : {}),
          ...(command ? { command } : {}),
        };
      }
      case "user":
        return { activity: "도구 결과 확인 중" };
    }
    return {};
  }

  /** Codex commands already reported when they started. */
  private commands = new Set<string>();
  /** A command reported once: when it starts, or when it ends for a Codex
   * that only reports the end. */
  private newCommand(type: string, item: any) {
    if (typeof item.command !== "string" || !item.command) return false;
    const id = String(item.id || "");
    if (type === "item.started") {
      if (id) this.commands.add(id);
      if (this.commands.size > 200) this.commands.delete(this.commands.values().next().value!);
      return true;
    }
    return type === "item.completed" && !!id && !this.commands.has(id);
  }

  private codex(r: any): CliProgress {
    const type = String(r?.type || "");
    if (type === "turn.failed")
      throw Error(
        "Codex 오류: " +
          (shortText(r.error?.message, 300) ||
            this.problem ||
            "실행이 실패했습니다."),
      );
    if (type === "error") {
      // Codex reports dropped streams here too and then reconnects, so only
      // a failed turn or a missing answer ends the run.
      this.problem = shortText(r.message, 300) || "Codex가 오류를 알렸습니다.";
      return { warning: this.problem };
    }
    if (type === "turn.completed") {
      this.completed = true;
      return {};
    }
    if (type === "thread.started") return { activity: "시작함" };
    if (type === "turn.started") return { activity: "생각하는 중" };
    if (!type.startsWith("item.")) return {};
    const item = r.item || {};
    if (
      type === "item.completed" &&
      item.type === "agent_message" &&
      item.phase !== "commentary" &&
      typeof item.text === "string"
    )
      this.final = item.text;
    switch (item.type) {
      case "reasoning":
        return { activity: "생각하는 중" };
      case "agent_message":
        return { activity: "답 작성 중" };
      case "command_execution":
        return {
          activity: labelled("명령 실행 중", commandText(item.command)),
          ...(this.newCommand(type, item)
            ? { command: item.command.slice(0, 4000) }
            : {}),
        };
      case "web_search":
        return { activity: labelled("웹 검색 중", shortText(item.query, 60)) };
      case "mcp_tool_call":
        return {
          activity: labelled(
            "도구 사용 중",
            shortText([item.server, item.tool].filter(Boolean).join("."), 60),
          ),
        };
      case "todo_list":
        return { activity: "할 일 정리 중" };
      case "error":
        return { warning: shortText(item.message, 200) || "Codex가 경고를 알렸습니다." };
    }
    return {};
  }

  /** The most specific reason the CLI gave, for a failed run. */
  reason() {
    return this.problem || this.plain;
  }

  /** The answer to the prompt. With several Claude results, the last one
   * `prefer` accepts. Otherwise the first, unless a later one is at least
   * twice as long: a "task finished" note after the answer does not replace
   * it, and a short "waiting for the job" gives way to the answer that
   * followed. */
  answer(prefer?: (text: string) => boolean): string {
    if (this.provider === "claude") {
      const texts = this.results;
      if (texts.length)
        return (
          (prefer && [...texts].reverse().find(prefer)) ||
          texts.reduce((best, text) =>
            text.trim().length >= 2 * best.trim().length ? text : best,
          )
        );
    } else if (this.completed && this.final?.trim()) return this.final;
    const reason = this.reason();
    throw Error(
      "CLI의 최종 답변을 받지 못했습니다." + (reason ? " " + reason : ""),
    );
  }
}

/** Keeps the end of a CLI's error output, for a run that fails. */
export function outputTail(limit = 4000) {
  let text = "";
  return {
    add(chunk: Buffer | string) {
      text = (text + chunk.toString()).slice(-limit);
    },
    last() {
      const lines = text
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      return shortText(lines.slice(-2).join(" · "), 300);
    },
  };
}

/** An ACP `session/update`, as progress. */
export function acpProgress(update: any): CliProgress {
  switch (update?.sessionUpdate) {
    case "agent_thought_chunk":
      return { activity: "생각하는 중" };
    case "agent_message_chunk":
      return { activity: "답 작성 중" };
    case "tool_call":
      return { activity: labelled("도구 사용 중", shortText(update.title, 60)) };
    case "plan":
      return { activity: "할 일 정리 중" };
  }
  return {};
}
