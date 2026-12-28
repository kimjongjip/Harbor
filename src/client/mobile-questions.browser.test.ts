import test from "node:test";
import assert from "node:assert/strict";
import type { MobileConversationPage } from "../shared/mobile";
import type { HarborRequest } from "../shared/requests";
import { onPhone, type PhoneFixture } from "../test/on-phone";

type Item = MobileConversationPage["items"][number];
const windows = { skip: process.platform !== "win32", timeout: 90000 };
const rule = "─".repeat(60);
const turn = { turnId: "t11", turnStatus: "inProgress" as const };
const asked: Item[] = [
  { id: "q-11", kind: "user", text: "표를 만들어 줘", ...turn },
  {
    id: "call_1",
    kind: "assistant",
    text: "표의 색은 무엇으로 할까요?\n- 빨강\n- 파랑\n\n파일 이름은요?",
    phase: "final_answer",
    questions: [
      {
        title: "표의 색은 무엇으로 할까요?",
        options: ["빨강 (권장): 눈에 잘 띄고 인쇄해도 구분됩니다", "파랑"],
      },
      { title: "파일 이름은요?" },
    ],
    ...turn,
  },
];
/** Codex at work, with these rows between its status and its input. */
function codex(f: PhoneFixture, list: string[]) {
  const data = `\x1b[?2004h\x1b[?2026h\x1b[2J\x1b[H• Working (3s • esc to interrupt)\r\n\r\n${list.join("\r\n")}\r\n\r\n${rule}\r\n› \x1b[2mAsk Codex to do anything\x1b[0m\r\n${rule}\r\n  gpt-6 high · /fixture\x1b[?2026l`;
  f.screen.append(data);
  f.gateway.output(f.id, data);
}
function saved(f: PhoneFixture, more: Item[]) {
  const read = f.operations.conversation!;
  f.operations.conversation = async (...args) => {
    const page = await read(...args);
    return args[2] ? page : { ...page, items: [...page.items, ...more] };
  };
}

test("what Codex asks while it works is found, answered in one message, and gone", windows, () =>
  onPhone(
    (f) => {
      Object.assign(f.state.terminals[0], { agentState: "working", questions: 2 });
      saved(f, asked);
      codex(f, ["• Queued follow-up inputs", "  ? 2 questions", "    ctrl+↑ to answer"]);
    },
    async (page, f) => {
      const place = page.getByRole("region", { name: "AI가 물어본 것" }),
        row = place.locator(".ai-questions-row");
      await row.getByText("AI가 물어본 것 2개").waitFor();
      // Codex's own list is not work, and says keys that a phone does not have.
      await page.locator(".chat-live-line").first().waitFor();
      assert.equal(await page.locator(".chat-content").getByText("Queued follow-up").count(), 0);
      assert.deepEqual(await page.locator(".chat-live-line").allInnerTexts(), [
        "• Working (3s • esc to interrupt)",
      ]);
      await page.getByRole("button", { name: "세션 목록" }).click();
      await page.locator(".session-asks").getByText("답할 것 2").waitFor();
      await page.getByRole("button", { name: /테스트 Codex/ }).click();
      await row.click();
      const send = place.locator("footer button");
      assert.equal(await send.isDisabled(), true);
      const red = place.getByRole("button", { name: /빨강/ }),
        blue = place.getByRole("button", { name: "파랑", exact: true });
      await red.click();
      await blue.click();
      assert.deepEqual(
        [await red.getAttribute("aria-pressed"), await blue.getAttribute("aria-pressed")],
        ["false", "true"],
      );
      const field = place.getByLabel("직접 답하기: 파일 이름은요?");
      await field.fill("하나\n둘\n셋");
      assert.ok((await field.boundingBox())!.height > 70, "the field grows with its text");
      await field.fill("표.md");
      assert.equal((await field.boundingBox())!.height, 46);
      // A draft of a message is not touched by it.
      await page.getByLabel("터미널에 보낼 입력").fill("쓰던 글");
      // It fits, and the input below stays in reach.
      const box = (await place.boundingBox())!,
        input = (await page.getByLabel("터미널에 보낼 입력").boundingBox())!;
      assert.ok(box.x >= 0 && box.x + box.width <= 390);
      assert.ok(input.y > box.y + box.height && input.y + input.height < 844);
      assert.equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
      await place.getByRole("button", { name: "답 2개 보내기" }).click();
      const text = "Re: 표의 색은 무엇으로 할까요?\n\n파랑\n\nRe: 파일 이름은요?\n\n표.md";
      await place.waitFor({ state: "detached" });
      assert.deepEqual(f.writes, [`\x1b[200~${text}\x1b[201~`, "\r"]);
      assert.equal(await page.getByLabel("터미널에 보낼 입력").inputValue(), "쓰던 글");
      await page.locator(".message-user").getByText("Re: 파일 이름은요?").waitFor();
    },
  ),
);

test("a question outlives another message, and one that is closed stays closed", windows, () =>
  onPhone(
    (f) => {
      f.state.terminals[0].agentState = "working";
      saved(f, [...asked, { id: "u-12", kind: "user", text: "그리고 합계도 넣어 줘", ...turn }]);
      codex(f, []);
    },
    async (page, f) => {
      const place = page.getByRole("region", { name: "AI가 물어본 것" });
      await place.locator(".ai-questions-row").click();
      await place.getByRole("button", { name: "답하지 않기" }).first().click();
      await place.getByText("AI가 물어본 것 1개").waitFor();
      await page.reload();
      await place.getByText("AI가 물어본 것 1개").click();
      assert.equal(await place.getByRole("heading").innerText(), "파일 이름은요?");
      // In the raw view the row leads back to the chat, which has the question.
      await place.locator(".ai-questions-row").click();
      await page.getByRole("button", { name: "터미널", exact: true }).first().click();
      await place.waitFor({ state: "detached" });
      f.state.terminals[0].questions = 1;
      f.gateway.changed();
      await place.locator(".ai-questions-row").click();
      await page.locator(".chat-scroll").waitFor();
      await place.getByRole("heading", { name: "파일 이름은요?" }).waitFor();
      assert.deepEqual(f.writes, []);
    },
  ),
);

test(
  "messages that Codex has not read are in the chat, wherever they were sent from",
  windows,
  () =>
    onPhone(
      (f) => {
        f.state.terminals[0].agentState = "working";
        codex(f, [
          "• Messages to be submitted after next tool call (press esc to interrupt and send)",
          "  ↳ PC에서 보낸 말",
        ]);
      },
      async (page, f) => {
        const waiting = page.locator(".message-waiting");
        await waiting.getByText("PC에서 보낸 말").waitFor();
        assert.equal(await waiting.count(), 1);
        // It is taken, and its record comes later: it does not go in between.
        saved(f, [{ id: "u-20", kind: "user", text: "PC에서 보낸 말", ...turn }]);
        codex(f, []);
        await waiting.waitFor({ state: "detached" });
        assert.equal(await page.locator(".message-user").getByText("PC에서 보낸 말").count(), 1);
      },
    ),
);

test(
  "what holds Claude up is answered in the same place, and is told there only",
  windows,
  () => {
    const request = (f: PhoneFixture): HarborRequest => ({
      id: f.state.requests[0].id,
      kind: "question",
      terminal: {
        kind: "terminal",
        terminalId: f.id,
        title: "테스트",
        hostId: "local",
        hostName: "이 컴퓨터",
        cwd: "/fixture",
      },
      title: "색",
      question: "무슨 색으로 할까요?",
      options: [{ id: "1", label: "초록" }],
      native: true,
      status: "pending",
      createdAt: Date.now(),
    });
    return onPhone(
      (f) => {
        Object.assign(f.state.terminals[0], { agentKind: "claude", agentState: "waiting" });
        f.state.requests = [request(f)];
      },
      async (page, f) => {
        const place = page.getByRole("region", { name: "AI가 물어본 것" });
        await page.locator(".chat-content .conversation-message").first().waitFor();
        await place.locator(".ai-questions-row").click();
        await place.getByText("무슨 색으로 할까요?").waitFor();
        assert.equal(await page.locator(".chat-attention").count(), 0);
        await place.getByRole("button", { name: "초록" }).click();
        await place.waitFor({ state: "detached" });
        assert.equal(f.state.requests[0].answer?.optionId, "1");
      },
    );
  },
);
