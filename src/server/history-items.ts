import type { MessageItem } from "../shared/types.js";
import { openQuestionId, talkCall, talkReader, talkResult } from "../shared/peer-history.js";
import { normalizeItem } from "./session.js";
import { classifyUserMessage, codexQuestionReply } from "../shared/user-message-origin.js";

const text = (value: unknown): string => typeof value === "string" ? value : "";
/** Only explicit public text blocks, never hidden reasoning/image/binary fields. */
const textBlocks = (value: unknown): string => typeof value === "string" ? value :
  Array.isArray(value) ? value.flatMap(block => block &&
    ["text", "inputText", "outputText"].includes(block.type) && typeof block.text === "string" ? [block.text] : []).join("\n") : "";
const publicArguments = (value: unknown): string => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const input = value as Record<string, unknown>;
  return ["command", "file_path", "path", "pattern", "query", "description", "target", "recipient", "message", "question", "prompt"]
    .flatMap(key => typeof input[key] === "string" ? [`${key}: ${input[key]}`] : []).join("\n");
};

/** One saved item, or what this AI and another session said with it. */
export function historyItems(raw: any, turnId?: string): MessageItem[] {
  const said = raw?.type === "mcpToolCall" && raw.server === "harbor" ? talkCall(raw.tool, raw.arguments) : undefined;
  const item = historyItem(raw, turnId);
  if (!item) return [];
  if (!said) return [item];
  const read = talkReader(), status = raw.status === "inProgress" ? "started" : raw.status;
  const asked = raw.tool === "harbor_ask" && talkResult(textBlocks(raw.result?.content))?.id;
  return [
    { id: asked ? openQuestionId(asked) : item.id, ...(turnId ? { turnId } : {}), ...said, status, toolUseId: item.id },
    ...(status === "started" ? [] : [{ ...item, id: `${item.id}:said`, kind: "tool" as const, toolUseId: item.id, text: "도구 결과",
      detail: textBlocks(raw.result?.content) || text(raw.error?.message) }]),
  ].flatMap(read);
}

/** History keeps exact saved public text; display-size limits belong to lazy previews. */
export function historyItem(raw: any, turnId?: string): MessageItem | null {
  const item = normalizeItem(raw, turnId);
  if (!item) return null;
  switch (raw.type) {
    case "userMessage": {
      item.text = textBlocks(raw.content);
      item.text = codexQuestionReply(item.text) ?? item.text;
      // Harbor's own peer/research deliveries are queued as user input.
      const generated = classifyUserMessage(item.text);
      if (generated.hidden) return null;
      if (generated.origin) {
        item.origin = generated.origin;
        item.text = generated.text;
        if (generated.detail) item.detail = generated.detail;
        if (generated.head) item.head = generated.head;
      }
      break;
    }
    case "agentMessage": case "plan": item.text = text(raw.text); break;
    case "commandExecution": item.text = text(raw.command); item.detail = text(raw.aggregatedOutput); break;
    case "fileChange":
      item.text = (raw.changes || []).map((change: any) => text(change.path)).join("\n");
      item.detail = (raw.changes || []).map((change: any) => `--- ${text(change.path)}\n${text(change.diff)}`).join("\n");
      break;
    case "mcpToolCall":
      item.text = [text(raw.server), text(raw.tool)].filter(Boolean).join(" / ") || "도구 실행";
      item.detail = [publicArguments(raw.arguments), textBlocks(raw.result?.content), text(raw.error?.message)].filter(Boolean).join("\n");
      break;
    case "dynamicToolCall":
      item.text = text(raw.tool) || "도구 실행";
      item.detail = [publicArguments(raw.arguments), textBlocks(raw.contentItems), textBlocks(raw.result?.content), text(raw.error?.message)].filter(Boolean).join("\n");
      break;
    case "collabAgentToolCall": {
      const tool = text(raw.tool) || "상호작용";
      const peers = Array.isArray(raw.receiverThreadIds) ? raw.receiverThreadIds.filter((id: unknown) => typeof id === "string") : [];
      item.text = `Interacted · ${tool}${peers.length ? ` · ${peers.join(", ")}` : ""}`;
      const states = raw.agentsStates && typeof raw.agentsStates === "object" ?
        Object.entries(raw.agentsStates).flatMap(([id, state]: [string, any]) => {
          const message = text(state?.message);
          return message ? [`${id}: ${message}`] : [];
        }) : [];
      item.detail = [text(raw.prompt), ...states].filter(Boolean).join("\n");
      break;
    }
    case "webSearch": item.detail = text(raw.query) || text(raw.action?.query); break;
    case "exitedReviewMode": item.text = text(raw.review); break;
  }
  return item;
}
