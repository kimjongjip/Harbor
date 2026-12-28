import { test } from "node:test";
import assert from "node:assert/strict";
import type { HostConfig, MessageItem } from "../shared/types.js";
import { talkReader } from "../shared/peer-history.js";
import { peerMessagePrompt } from "../shared/peer-message.js";
import { parseClaudeHistory } from "./claude-history.js";
import { History } from "./history.js";
import { agyTimelineStep } from "./native-agy-transcript.js";

const answered = JSON.stringify({
  request: {
    requestId: "r",
    status: "answered",
    from: "검토",
    answer: "한 가지가 빠졌습니다.",
  },
});
const pending = JSON.stringify({
  request: { requestId: "r", status: "pending", from: "검토", reason: "Not yet." },
  incoming: [{ messageId: "m", from: "문서", kind: "note", text: "끝났습니다." }],
  note: "…",
});
const told = (items: MessageItem[]) =>
  items.map((item) =>
    item.kind === "talk"
      ? [item.way, item.detail, item.text, item.status]
      : [item.kind, item.text],
  );

test("Claude's record shows what two sessions say to each other as conversation", () => {
  const record = (uuid: string, parentUuid: string | undefined, type: string, content: unknown) => ({
    type,
    uuid,
    parentUuid,
    message: { role: type, content },
  });
  const call = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
  const result = (id: string, content: string) => [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: content }] }];
  const records = [
    record("u", undefined, "user", "코덱스랑 얘기하면서 고쳐 줘"),
    record("1", "u", "assistant", [
      { type: "text", text: "묻겠습니다." },
      call("one", "mcp__harbor__harbor_ask", { to: "검토", question: "맞나요?" }),
    ]),
    record("2", "1", "user", result("one", pending)),
    record("3", "2", "assistant", [call("two", "mcp__harbor__harbor_ask_result", { requestId: "r" })]),
    record("4", "3", "user", result("two", answered)),
    record("5", "4", "assistant", [call("three", "mcp__harbor__harbor_sessions", {})]),
    record("6", "5", "user", result("three", '{"sessions":[]}')),
    record("7", "6", "assistant", [{ type: "text", text: "끝났습니다." }]),
  ];
  const talk = [
    ["user", "코덱스랑 얘기하면서 고쳐 줘"],
    ["assistant", "묻겠습니다."],
    ["to", "검토", "맞나요?", "completed"],
    ["from", "문서", "끝났습니다.", undefined],
    ["to", "검토", "", "completed"],
    ["from", "검토", "한 가지가 빠졌습니다.", undefined],
    ["assistant", "끝났습니다."],
  ];
  const read = (rows: object[], activity: boolean) =>
    parseClaudeHistory("fixture", "native", rows.map((row) => JSON.stringify(row)).join("\n"), 42, { includeActivity: activity });
  const { items, timeline } = read(records, true);
  assert.deepEqual(told(items), talk);
  assert.deepEqual(told(timeline!.filter((item) => item.kind !== "tool")), talk);
  assert.deepEqual(
    timeline!.filter((item) => item.kind === "tool").map((item) => item.text)[0],
    "mcp__harbor__harbor_sessions",
  );
  assert.equal(new Set(items.map(({ id }) => id)).size, items.length);
  // While it waits, the question stands there without an answer.
  assert.deepEqual(told(read(records.slice(0, 2), false).items).at(-1), ["to", "검토", "맞나요?", "started"]);
});

test("a failed call shows its reason as any other tool", () => {
  const read = talkReader();
  const items = [
    { id: "a", kind: "talk", way: "to", detail: "검토", text: "맞나요?", status: "started", toolUseId: "t" },
    { id: "b", kind: "tool", toolUseId: "t", text: "도구 결과", detail: "이름이 여러 개입니다.", status: "failed" },
  ].flatMap((item) => read(item as MessageItem));
  assert.deepEqual(told(items), [
    ["to", "검토", "맞나요?", "failed"],
    ["tool", "도구 결과"],
  ]);
});

const host: HostConfig = { id: "local", name: "Fixture", kind: "local", address: "", codexPath: "codex" } as HostConfig;
const history = (turn: object) =>
  new History(async () => ({
    alive: true,
    stop() {},
    async call(method: string) {
      return method === "thread/read"
        ? { thread: { id: threadId, cwd: "/work", preview: "", turns: [turn] } }
        : { data: [turn], nextCursor: null };
    },
  }) as never);
const threadId = "019d0000-0000-7000-8000-000000000001";

test("Codex's record shows the talk, and its open question before the answer is there", async (t) => {
  const started = 1_700_000_000;
  const items = [
    { type: "userMessage", id: "u", content: [{ type: "text", text: "클로드랑 얘기하면서 고쳐 줘" }] },
    {
      type: "mcpToolCall",
      id: "c",
      server: "harbor",
      tool: "harbor_ask",
      status: "completed",
      arguments: { to: "검토", question: "맞나요?" },
      result: { content: [{ type: "text", text: answered }] },
    },
  ];
  const running = history({ id: "turn", status: "interrupted", startedAt: started, items });
  t.after(() => running.shutdown());
  running.asked = (id, since) => {
    assert.equal(id, threadId);
    assert.equal(since, started * 1000);
    return [
      { id: "r", to: "검토", text: "맞나요?" },
      { id: "m2", to: "검토", text: "고쳤습니다. 더 있나요?" },
    ];
  };
  const page = await running.read(host, undefined, threadId, undefined, { includeActivity: true });
  const expected = [
    ["user", "클로드랑 얘기하면서 고쳐 줘"],
    ["to", "검토", "맞나요?", "completed"],
    ["from", "검토", "한 가지가 빠졌습니다.", undefined],
    ["to", "검토", "고쳤습니다. 더 있나요?", "started"],
  ];
  assert.deepEqual(told(page.items), expected);
  assert.deepEqual(told(page.timeline!), expected);
  // One id before the answer is recorded and after it: a page that is read
  // again replaces the question and does not add it once more.
  const waiting = history({ id: "turn", status: "inProgress", startedAt: started, items: items.slice(0, 1) });
  t.after(() => waiting.shutdown());
  waiting.asked = () => [{ id: "r", to: "검토", text: "맞나요?" }];
  const before = await waiting.read(host, undefined, threadId, undefined, {});
  assert.deepEqual(told(before.items).at(-1), ["to", "검토", "맞나요?", "started"]);
  assert.equal(before.items.at(-1)!.id, page.items[1].id);
  // A turn that is over has everything in its own record.
  const over = history({ id: "turn", status: "completed", startedAt: started, items });
  t.after(() => over.shutdown());
  over.asked = () => assert.fail("nothing is open in a finished turn");
  assert.equal((await over.read(host, undefined, threadId, undefined, {})).items.length, 3);
});

test("a prompt of another session keeps its name and its line on the screen", async (t) => {
  const prompt = peerMessagePrompt({
    id: "1a2b3c4d-0000-4000-8000-000000000000",
    text: "맞나요?",
    purpose: "question",
    sender: { kind: "terminal", title: "로그인", agentKind: "claude" },
  });
  const reader = history({ id: "turn", status: "completed", items: [{ type: "userMessage", id: "u", content: [{ type: "text", text: prompt }] }] });
  t.after(() => reader.shutdown());
  const [item] = (await reader.read(host, undefined, threadId, undefined, {})).items;
  assert.equal(item.origin, "channel");
  assert.equal(item.detail, "로그인");
  assert.equal(item.text, "맞나요?");
  assert.equal(`${item.head}\n\n${item.text}`, prompt);
});

test("agy's record shows the talk below its own lines about the call", () => {
  const step = (step_index: number, type: string, fields: object) =>
    agyTimelineStep(JSON.stringify({ step_index, type, source: "MODEL", status: "DONE", ...fields }));
  const items = [
    ...step(3, "PLANNER_RESPONSE", {
      content: "묻겠습니다.",
      tool_calls: [
        {
          name: "call_mcp_tool",
          args: { ServerName: "harbor", ToolName: "harbor_ask", Arguments: { to: "검토", question: "맞나요?" } },
        },
      ],
    }),
    ...step(4, "GENERIC", { content: `Created At: 1\nCompleted At: 2\n${answered}` }),
  ].flatMap(talkReader());
  assert.deepEqual(told(items), [
    ["assistant", "묻겠습니다."],
    ["to", "검토", "맞나요?", "completed"],
    ["from", "검토", "한 가지가 빠졌습니다.", undefined],
  ]);
});
