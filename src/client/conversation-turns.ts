import type { MessageItem } from "../shared/types";
import type { HistoryDetail } from "../shared/history";
import type { RichTerminalBlock } from "../shared/rich-terminal";

/** Older servers send a full timeline; compact responses carry each Q/A only once. */
export function expandTimeline(
  detail: Pick<
    HistoryDetail,
    "items" | "timeline" | "timelineIds" | "activity"
  >,
): MessageItem[] {
  if (detail.timeline) return detail.timeline;
  if (!detail.timelineIds) return detail.items;
  const byId = new Map(
    [...detail.items, ...(detail.activity || [])].map((item) => [
      `${item.kind}:${item.id}`,
      item,
    ]),
  );
  const seen = new Set<string>();
  const result: MessageItem[] = [];
  for (const id of detail.timelineIds) {
    const item = byId.get(id);
    if (item && !seen.has(id)) {
      result.push(item);
      seen.add(id);
    }
  }
  // Keep Q/A readable even if an older/proxy response lacks an order entry.
  for (const item of detail.items) {
    const id = `${item.kind}:${item.id}`;
    if (!seen.has(id)) {
      result.push(item);
      seen.add(id);
    }
  }
  return result;
}

export interface ConversationTurn {
  id: string;
  items: MessageItem[];
  complete: boolean;
  finalIds: Set<string>;
}

/** Native turn IDs are authoritative. Legacy messages only group at user boundaries. */
export function conversationTurns(
  items: MessageItem[],
  completedItemId?: string | ReadonlyMap<string, string>,
): ConversationTurn[] {
  const result: ConversationTurn[] = [];
  let current: ConversationTurn | undefined;
  for (const item of items) {
    if (
      !current ||
      (item.turnId && item.turnId !== current.id) ||
      (!item.turnId && item.kind === "user" && !item.midTurn)
    ) {
      current = {
        id: item.turnId || item.id,
        items: [],
        complete: false,
        finalIds: new Set(),
      };
      result.push(current);
    }
    current.items.push(item);
    if (
      item.kind === "assistant" &&
      ((item.phase === "final_answer" && item.turnStatus === "completed") ||
        (item.turnStatus !== "inProgress" &&
          item.turnStatus !== "failed" &&
          item.turnStatus !== "interrupted" &&
          (typeof completedItemId === "string"
            ? item.id === completedItemId
            : completedItemId?.get(item.id) === item.text)))
    ) {
      current.complete = true;
      current.finalIds.add(item.id);
    } else if (
      ["assistant", "command", "tool", "change", "plan"].includes(item.kind) ||
      ["inProgress", "failed", "interrupted"].includes(item.turnStatus || "")
    ) {
      current.complete = false;
      current.finalIds.clear();
    }
  }
  return result;
}

/** The turns as they were before, wherever nothing in them changed: a long
 * conversation draws only a turn with news again. */
export function keptTurns(
  before: ConversationTurn[],
  now: ConversationTurn[],
): ConversationTurn[] {
  const known = new Map(before.map((turn) => [turn.id, turn]));
  const next = now.map((turn) => {
    const old = known.get(turn.id);
    return old &&
      old.complete === turn.complete &&
      old.items.length === turn.items.length &&
      old.items.every((item, index) => item === turn.items[index]) &&
      old.finalIds.size === turn.finalIds.size &&
      [...old.finalIds].every((id) => turn.finalIds.has(id))
      ? old
      : turn;
  });
  return next.length === before.length &&
    next.every((turn, index) => turn === before[index])
    ? before
    : next;
}

/** The last text of a turn that is over, when its record has a time. The turns
 * before another one are over, whatever their record says. */
export function answerEnd(
  turn: { items: MessageItem[]; complete?: boolean },
  last: boolean,
): MessageItem | undefined {
  const status = turn.items.at(-1)?.turnStatus || "";
  if (last && !turn.complete && !/^(?:completed|failed|interrupted)$/.test(status)) return;
  const said = turn.items.filter((item) => item.kind === "assistant" && item.text.trim()).at(-1);
  return said?.at ? said : undefined;
}

const reports = new WeakMap<object, MessageItem>();
const report = (source: object, make: () => MessageItem) => {
  let item = reports.get(source);
  if (!item) reports.set(source, (item = make()));
  return item;
};

/** The user stopped this turn. What the CLI prints next answers something
 * else, which the transcript may not have yet. */
export function stoppedTurn(turn?: ConversationTurn) {
  const last = turn?.items.at(-1);
  return !turn?.complete && (last?.origin === "interrupt" || last?.turnStatus === "interrupted");
}

/**
 * The turns as they read while the last one runs: each of its texts is a
 * report until the turn ends. An answer Harbor received from the CLI before
 * the transcript was read again takes its place at once. The saved record has
 * the same id and text, so replacing it later changes nothing on display.
 */
export function runningTurns(
  turns: ConversationTurn[],
  received: readonly RichTerminalBlock[] = [],
): ConversationTurn[] {
  const last = turns.at(-1);
  if (!last || last.complete) return turns;
  const items = last.items.map((item) =>
    item.kind === "assistant" && !item.phase
      ? report(item, () => ({ ...item, phase: "commentary" }))
      : item,
  );
  for (const block of stoppedTurn(last) ? [] : received)
    items.push(
      report(block, () => ({
        id: block.requestId,
        kind: "assistant",
        text: block.text,
        phase: "commentary",
        turnStatus: "inProgress",
        ...(last.items[0].turnId ? { turnId: last.id } : {}),
      })),
    );
  if (
    items.length === last.items.length &&
    items.every((item, index) => item === last.items[index])
  )
    return turns;
  return [...turns.slice(0, -1), { ...last, items }];
}

/** The turn of a question the CLI has taken but not saved yet. */
export function askedTurn(text: string): ConversationTurn {
  return {
    id: "asked",
    items: [{ id: "asked", kind: "user", text, turnStatus: "inProgress" }],
    complete: false,
    finalIds: new Set(),
  };
}

/** Once a message had several parts, such as a picture and words, Claude's
 * screen counts the parts in the last group of all later ids. */
export const answerKey = (id: string) => id.replace(/-[0-9a-f]{12}$/i, "");

/** Received answers that follow everything saved. When none of the saved ones
 * was received, their place in the conversation is unknown. A repainted or
 * resized terminal asks for its answers once more, so only the order in which
 * they came first (`arrived`) tells which of them is new. */
export function unsavedAnswers(
  turns: ConversationTurn[],
  blocks: readonly RichTerminalBlock[],
  sessionId: string | undefined,
  arrived: Iterable<string> = blocks.map((block) => block.requestId),
): RichTerminalBlock[] {
  const saved = new Set(
    turns.flatMap((turn) =>
      turn.items.flatMap((item) => (item.kind === "assistant" ? answerKey(item.id) : [])),
    ),
  );
  const order = [...new Set(arrived)];
  let newest = order.length - 1;
  while (newest >= 0 && !saved.has(answerKey(order[newest]))) newest--;
  if (newest < 0 && saved.size) return [];
  const answers = new Map<string, RichTerminalBlock>();
  for (const block of blocks)
    if (block.sessionId === sessionId && block.text.trim())
      answers.set(block.requestId, block);
  return order.slice(newest + 1).flatMap((id) => answers.get(id) ?? []);
}

/** Older pages cannot replace a newer answer or move it earlier in the transcript. */
export function mergeTimeline(
  current: MessageItem[],
  incoming: MessageItem[],
  older: boolean,
) {
  const key = (item: MessageItem) => `${item.kind}:${item.id}`;
  const byId = new Map(incoming.map((item) => [key(item), item]));
  if (older) {
    const present = new Set(current.map(key));
    return [...byId.values()]
      .filter((item) => !present.has(key(item)))
      .concat(current);
  }
  const equal = (a: MessageItem, b: MessageItem) =>
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (name) => a[name as keyof MessageItem] === b[name as keyof MessageItem],
    );
  // Stopped while Claude took it in, a message is asked again below the stop:
  // its place there counts.
  const moved = (item: MessageItem) => {
    const next = item.midTurn && byId.get(key(item));
    return !!next && !next.midTurn;
  };
  if (current.some(moved)) current = current.filter((item) => !moved(item));
  if (!current.length) return [...byId.values()];
  const known = new Set(current.map(key));
  const before = new Map<string, MessageItem[]>();
  let additions: MessageItem[] = [];
  let lastAnchor: string | undefined;
  for (const [id, item] of byId) {
    if (!known.has(id)) {
      additions.push(item);
      continue;
    }
    if (additions.length) before.set(id, additions);
    additions = [];
    lastAnchor = id;
  }
  const result: MessageItem[] = [];
  let changed = before.size > 0 || additions.length > 0;
  for (const item of current) {
    const id = key(item);
    const group = before.get(id);
    if (group) for (const entry of group) result.push(entry);
    const update = byId.get(id);
    if (update && !equal(item, update)) {
      result.push(update);
      changed = true;
    } else result.push(item);
    if (id === lastAnchor) for (const entry of additions) result.push(entry);
  }
  if (!lastAnchor) for (const entry of additions) result.push(entry);
  return changed ? result : current;
}
