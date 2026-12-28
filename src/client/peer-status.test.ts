import { test } from "node:test";
import assert from "node:assert/strict";
import { connectionLabel } from "./ConnectionOverview.js";
import { messageDelivery, peerHint } from "./peer-status.js";
import type { TerminalInfo } from "../shared/types.js";
import type { MailboxMessage } from "../shared/mailbox.js";

const terminal: TerminalInfo = {
  id: "b",
  hostId: "fixture",
  cwd: "/work",
  title: "Review",
  exited: false,
  agentConnected: true,
  agentKind: "claude",
  agentSessionId: "native-b",
  peerDelivery: "automatic",
};
const message: MailboxMessage = {
  id: "q",
  threadId: "thread",
  sender: { kind: "terminal", title: "Implement", terminalId: "a" },
  recipient: {
    kind: "terminal",
    title: "Review",
    terminalId: "b",
    sessionId: "native-b",
  },
  author: "agent",
  text: "Why?",
  status: "queued",
  createdAt: 1,
};

test("offering a native notification never presents it as model receipt", () => {
  assert.equal(
    messageDelivery({ ...message, offeredAt: 2 }, [terminal]),
    "읽지 않음",
  );
  assert.equal(
    messageDelivery({ ...message, offeredAt: 2, status: "consumed" }, [
      terminal,
    ]),
    "읽음",
  );
  assert.equal(
    messageDelivery({ ...message, repliedAt: 3 }, [terminal]),
    "답장 도착",
  );
});
test("a message that nobody will read says why", () => {
  assert.equal(
    messageDelivery({ ...message, offeredAt: 2 }, [
      { ...terminal, agentSessionId: "other" },
    ]),
    "대화가 바뀜",
  );
  assert.equal(
    messageDelivery(message, [{ ...terminal, exited: true }]),
    "세션 종료",
  );
  // The server forgets the conversation together with the AI that ended.
  const ended = { ...terminal, agentConnected: false, agentSessionId: undefined };
  assert.equal(messageDelivery(message, [ended]), "AI가 꺼져 있음");
  assert.equal(
    messageDelivery(
      { ...message, recipient: { kind: "user", title: "나" } },
      [ended],
    ),
    "",
  );
});
test("the sender is told only when the other AI does not read by itself", () => {
  for (const peerDelivery of ["automatic", "shared", "hook"] as const)
    assert.equal(peerHint({ ...terminal, peerDelivery }), "");
  assert.match(peerHint({ ...terminal, peerDelivery: "poll" }), /요청해야 읽습니다/);
  // AgY on a server never says that it is connected, but takes messages.
  assert.equal(
    peerHint({ ...terminal, agentConnected: false, agentKind: "antigravity" }),
    "",
  );
  assert.match(
    peerHint({ ...terminal, agentConnected: false }),
    /먼저 실행하세요/,
  );
});

test("the list names the AI of a terminal, also one only seen on the screen", () => {
  assert.equal(connectionLabel(terminal), "Claude");
  const shell = { ...terminal, agentConnected: false, agentKind: undefined };
  assert.equal(connectionLabel(shell), "");
  assert.equal(connectionLabel({ ...shell, screenAgent: "codex" }), "Codex");
});
