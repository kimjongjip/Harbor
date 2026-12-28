import type { MessageItem } from "../shared/types.js";
import { classifyUserMessage, questionReply, withoutPasteMarks } from "../shared/user-message-origin.js";
import { talkCall, talkReader, talkResult } from "../shared/peer-history.js";

/**
 * Newer Claude Code (2.1.325 and later) can ask for thinking shown as
 * "updates": short progress notes written for the person, which its own
 * terminal prints between tool calls. They are stored as thinking blocks on a
 * record marked thinkingDisplay "updates"; the reasoning itself stays empty
 * there. Those notes are shown like any mid-turn report. Thinking under any
 * other display stays private.
 */
export function claudeProgressUpdates(row: any): boolean {
  return row?.type === "assistant" && row.thinkingDisplay === "updates";
}

/**
 * What a person sends while Claude works is taken into the running turn. It is
 * then stored as an attachment, not as a user record like any other message.
 * Here it becomes the user record it stands for. Notices of background tasks
 * and other AIs' messages that arrive the same way are left as they are.
 */
export function claudeUserRow(row: any): any {
  const queued = row?.type === "attachment" ? row.attachment : undefined;
  if (queued?.type !== "queued_command") return row;
  // Copies for a subagent name an origin but no mode.
  if ((queued.commandMode ?? (queued.origin ? "" : "prompt")) !== "prompt") return row;
  return {
    ...row,
    type: "user",
    message: { role: "user", content: queued.prompt },
    origin: queued.origin,
    isMeta: queued.isMeta || row.isMeta,
    midTurn: true,
    // Stopped at that moment, Claude keeps the message and stores it once more
    // under this id, as the message that begins the next turn.
    ...(typeof queued.source_uuid === "string" ? { queuedId: queued.source_uuid } : {}),
  };
}

/**
 * What a person sent and Claude has not read yet, oldest first. Claude only
 * notes what enters and leaves its queue. `rows` are those notes and the
 * prompts that began a turn, in the order of the record.
 */
export function claudeWaiting(rows: any[]): string[] {
  let waiting: string[] = [];
  for (const row of rows) {
    const text = typeof row.content === "string" ? row.content.trim() : "";
    // A new turn takes all that was held back.
    if (row.type !== "queue-operation" || row.operation === "popAll") waiting = [];
    else if (row.operation === "enqueue") {
      // Notices, other AIs' messages and commands wait there too.
      if (text && !/^(?:\/|<(?!pasted_content))/.test(text) && !classifyUserMessage(text).origin) waiting.push(text);
    }
    else if (text) waiting = waiting.filter((one, i) => one !== text || i !== waiting.indexOf(text));
    else if (row.operation === "popOne") waiting.pop();
    // Without its text: what a person wrote is taken before any notice.
    else waiting.shift();
  }
  return waiting.map(withoutPasteMarks);
}

/** Projection of one native record; never retain image bytes or private thinking. */
export interface ClaudeHistoryRecord {
  id: string;
  parentId?: string;
  userId?: string;
  prompt: boolean;
  items: MessageItem[];
  outcome?: MessageItem["turnStatus"];
  activityOmitted?: boolean;
}

export function belongsToClaudeSession(row: any, sessionId: string): boolean {
  return !!row && typeof row === "object" && !Array.isArray(row) &&
    (!row.sessionId || row.sessionId === sessionId) &&
    (!row.session_id || row.session_id === sessionId) &&
    !row.isSidechain && !row.parent_tool_use_id && !row.agent_id;
}

const bounded = (value: unknown, length = 4000): string =>
  typeof value === "string" ? value.slice(0, length) : "";

function toolDescription(part: any): string {
  const input = part.input;
  if (!input || typeof input !== "object") return "";
  // Display only public work arguments, not arbitrary tool payloads or images.
  return ["command", "file_path", "path", "pattern", "query", "description", "target", "recipient", "message", "question", "prompt"]
    .flatMap(key => typeof input[key] === "string" ? [`${key}: ${input[key]}`] : [])
    .join("\n");
}

function toolResult(part: any): string {
  if (typeof part.content === "string") return part.content;
  if (!Array.isArray(part.content)) return "";
  let text = "";
  for (const block of part.content) {
    if (block?.type === "text" && typeof block.text === "string")
      text += (text ? "\n" : "") + block.text;
  }
  return text;
}

/**
 * What a person answers to Claude's own questions, or says while refusing a
 * tool, is stored only as the result of that tool.
 */
function dialogReply(row: any, content: any[]): string {
  const result = row.toolUseResult;
  if (result?.answers && typeof result.answers === "object") {
    // Nobody was there: the dialog went on by itself.
    if (result.afkTimeoutMs) return "";
    const replies = Object.entries(result.answers).flatMap(([question, answer]) => {
      const { notes, unanswered } = result.annotations?.[question] ?? {};
      const said = [answer, notes].flatMap(part => typeof part === "string" && part.trim() ? [part.trim()] : []);
      return said.length && !unanswered ? [questionReply(question, said.join("\n"))] : [];
    });
    const instead = typeof result.response === "string" ? result.response.trim() : "";
    return [...replies, ...(instead && !replies.some(reply => reply.includes(instead)) ? [instead] : [])].join("\n\n");
  }
  const refused = content.find((part: any) => part?.type === "tool_result" && part.is_error);
  return /^The user doesn't want to [^\n]* the user said:\n([\s\S]+)$/.exec(refused ? toolResult(refused) : "")?.[1].trim() ?? "";
}

/** Claude's own record of an edit: the exact hunks its TUI renders, with line numbers. */
function editResult(value: any): Pick<MessageItem, "text" | "detail" | "format"> | undefined {
  if (!value || typeof value !== "object") return;
  const hunks = Array.isArray(value.structuredPatch) ? value.structuredPatch : [];
  const lines: string[] = [];
  let added = 0, removed = 0;
  for (const hunk of hunks) {
    if (!hunk || !Array.isArray(hunk.lines) || ![hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines].every(Number.isSafeInteger)) return;
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      if (typeof line !== "string") return;
      if (line.startsWith("+")) added++;
      else if (line.startsWith("-")) removed++;
      lines.push(line);
    }
  }
  if (lines.length)
    return { format: "diff", detail: lines.join("\n"), text: `${added}줄 추가 · ${removed}줄 삭제` };
  if (value.type === "create" && typeof value.content === "string") {
    const count = value.content ? value.content.split("\n").length : 0;
    return { format: "file", detail: value.content, text: `${count}줄 작성` };
  }
}

export function projectClaudeRecord(
  row: any,
  id: string,
  text: string,
  input: { requestId: string; text: string } | undefined,
  includeActivity: boolean,
): ClaudeHistoryRecord | undefined {
  if (row.isMeta && !input) return;
  const content = Array.isArray(row.message?.content) ? row.message.content : [];
  const images = content.filter((part: any) => part?.type === "image").length;
  const hasToolResult = content.some((part: any) => part?.type === "tool_result");
  // Slash commands, their output, background notices and channel deliveries
  // are stored as user records but were not typed by the person.
  const generated = row.type !== "user" || input || !text ? undefined
    : row.isCompactSummary
      ? { origin: "system" as const, text: "이전 대화를 요약해 이어서 진행했습니다.", detail: text, startsTurn: false }
      : classifyUserMessage(text, row.origin?.kind);
  if (row.midTurn && generated?.origin) return;
  const shown = generated && !generated.hidden ? generated.text : generated ? "" : text;
  const visible = ["user", "assistant"].includes(row.type) && (!!shown || (row.type === "user" && images > 0));
  const actualPrompt = row.type === "user" && visible && !row.midTurn && !row.isCompactSummary && !hasToolResult &&
    (generated ? generated.startsTurn : true);
  const record: ClaudeHistoryRecord = {
    id,
    parentId: typeof row.parentUuid === "string" ? row.parentUuid : undefined,
    userId: typeof row.user_message_uuid === "string" ? row.user_message_uuid : undefined,
    prompt: actualPrompt,
    items: [],
  };
  const tools = content.some((part: any) => part?.type === "tool_use");
  // A progress note is never the answer, even in the message that ends the turn.
  const note = claudeProgressUpdates(row) && content.length > 0 &&
    content.every((part: any) => part?.type === "thinking");
  const completed = row.type === "assistant" && row.message?.stop_reason === "end_turn" &&
    !row.aborted && !row.isApiErrorMessage && !row.error && !tools && !note;
  if (row.type === "assistant") {
    if (row.aborted) record.outcome = "interrupted";
    else if (row.isApiErrorMessage || row.error) record.outcome = "failed";
    else if (completed) record.outcome = "completed";
    else if (!note) record.outcome = "unknown";
  } else if (row.type === "result" && record.userId) {
    // SDK result records are explicit. A duration/idle event is not completion.
    if (row.subtype === "success" && row.is_error === false && row.stop_reason === "end_turn") record.outcome = "completed";
    else if (row.is_error === true) record.outcome = "failed";
  }
  // Words given along with a permission are stored beside the result of the
  // tool they allowed, and belong below it.
  const beside = row.type === "user" && hasToolResult;
  const message: MessageItem | undefined = visible ? {
    // Both copies of one that is stored twice have the same id: two pages, or a
    // view that had read the first copy, then keep only one.
    id: input ? `harbor-ide-user:${input.requestId}` : (row.midTurn && row.queuedId) || id,
    kind: row.type,
    text: input?.text || shown,
    imageCount: images,
    ...(row.midTurn || beside ? { midTurn: true } : {}),
    ...(generated?.origin ? { origin: generated.origin, ...(generated.detail ? { detail: generated.detail } : {}), ...(generated.head ? { head: generated.head } : {}) } : {}),
    ...(row.type === "assistant" ? {
      phase: completed ? "final_answer" : tools || note || row.message?.stop_reason === "tool_use" ? "commentary" : undefined,
      turnStatus: record.outcome || "unknown",
    } : {}),
  } : undefined;
  if (message && !beside) record.items.push(message);
  // Only conversation records carry work. Newer CLIs also store copies of API
  // requests (e.g. "api-request-blob") whose tool results duplicate the real ones.
  // What two sessions say to each other is conversation, not work.
  if (row.type === "user" || row.type === "assistant") for (const [index, part] of content.entries()) {
    if (record.items.length >= 2048) { record.activityOmitted = true; break; }
    const talk = part?.type === "tool_use" ? talkCall(part.name, part.input) : undefined;
    if (talk) record.items.push({
      id: `${id}:tool:${index}`, ...talk, status: "started",
      ...(typeof part.id === "string" ? { toolUseId: part.id.slice(0, 200) } : {}),
    });
    else if (!includeActivity && !(part?.type === "tool_result" && talkResult(toolResult(part)))) continue;
    else if (part?.type === "tool_use") record.items.push({
      id: `${id}:tool:${index}`, kind: part.name === "Bash" || part.name === "PowerShell" ? "command" : "tool",
      text: bounded(part.name, 200) || "도구 실행", detail: toolDescription(part), status: "started",
      ...(typeof part.id === "string" ? { toolUseId: part.id.slice(0, 200) } : {}),
    });
    else if (part?.type === "tool_result") record.items.push({
      id: `${id}:result:${index}`, kind: "tool", text: "도구 결과",
      detail: toolResult(part), status: part.is_error ? "failed" : "completed",
      ...(typeof part.tool_use_id === "string" ? { toolUseId: part.tool_use_id.slice(0, 200) } : {}),
      // toolUseResult belongs to the whole record; use it only when unambiguous.
      ...(!part.is_error && content.filter((entry: any) => entry?.type === "tool_result").length === 1
        ? editResult(row.toolUseResult) : {}),
    });
  }
  if (beside) {
    if (message) record.items.push(message);
    const said = dialogReply(row, content);
    if (said) record.items.push({ id: `${id}:said`, kind: "user", text: said, imageCount: 0, midTurn: true, dialog: true });
  }
  return record.items.length || record.outcome ? record : undefined;
}

export function assembleClaudeHistory(records: ClaudeHistoryRecord[], includeActivity: boolean): {
  items: MessageItem[]; timeline?: MessageItem[]; activityOmitted: boolean;
} {
  const timeline: MessageItem[] = [], items: MessageItem[] = [];
  const byRecord = new Map<string, string>(), outcomes = new Map<string, MessageItem["turnStatus"]>();
  let currentTurn: string | undefined, activityOmitted = false;
  const read = talkReader(), shown = records.map(record => record.items.flatMap(read));
  for (const [index, record] of records.entries()) {
    activityOmitted ||= !!record.activityOmitted;
    const explicitTurn = record.userId ? `claude-user:${record.userId}` : undefined;
    if (record.prompt) currentTurn = `claude-user:${record.id}`;
    else if (explicitTurn) currentTurn = explicitTurn;
    // A prompt always opens its own turn even when its parent is the previous
    // answer; other records follow their parent (tool results, branches).
    const turnId = explicitTurn || (!record.prompt && record.parentId && byRecord.get(record.parentId)) || currentTurn;
    if (turnId) {
      byRecord.set(record.id, turnId);
      if (record.outcome) outcomes.set(turnId, record.outcome);
    }
    for (const source of shown[index]) {
      const item = { ...source, ...(turnId ? { turnId } : {}) };
      if (item.kind === "user" || item.kind === "assistant" || item.kind === "talk") items.push(item);
      if (includeActivity) timeline.push(item);
    }
  }
  // Only a native completion record can make an entire known turn collapsible.
  for (const item of includeActivity ? timeline : items) {
    if (item.turnId) item.turnStatus = outcomes.get(item.turnId) || "unknown";
    if (item.kind === "assistant" && item.turnStatus === "completed" && !item.phase)
      item.phase = "commentary";
  }
  // A result can prove completion of a text block whose streamed stop_reason was null.
  for (const [turnId, outcome] of outcomes) {
    if (outcome !== "completed") continue;
    const last = [...items].reverse().find(item => item.turnId === turnId && item.kind === "assistant");
    if (last && last.phase !== "final_answer") last.phase = "final_answer";
  }
  return { items, ...(includeActivity ? { timeline } : {}), activityOmitted };
}
