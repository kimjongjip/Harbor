import test from "node:test";
import assert from "node:assert/strict";
import { onPhone, type PhoneFixture } from "../test/on-phone";

const windows = { skip: process.platform !== "win32", timeout: 90000 };
const paragraph = (n: number) =>
  `${n}번째 문단입니다. **굵은 글**과 \`code\`가 있고, 휴대폰의 폭에서 여러 줄이 되도록 조금 길게 씁니다.`;
const answer = [
  "## 지어낸 보고서",
  paragraph(1),
  "- 첫 항목\n- 둘째 항목",
  "| 값 | 뜻 |\n| --- | --- |\n| 12 | 시험 |",
  "```js\nconst value = 1;\n\nconst other = 2;\n```",
  ...Array.from({ length: 8 }, (_, i) => paragraph(i + 2)),
  "마지막 문장입니다.",
].join("\n\n");
const saved = (f: PhoneFixture, ...more: object[]) => {
  const read = f.operations.conversation!;
  f.operations.conversation = async (...args) => {
    const page = await read(...args);
    return args[2] ? page : { ...page, items: [...page.items, ...more] as typeof page.items };
  };
};
/** Every frame: how often the last words and the first ones of the answer are there. */
const watch = `
  window.seen = { twice: 0, gone: 0, was: 0 };
  window.watching = true;
  (function look() {
    const text = document.querySelector(".chat-content").textContent;
    const count = text.split("1번째 문단입니다").length - 1;
    if (count > 1) seen.twice++;
    if (!count && seen.was) seen.gone++;
    seen.was = count;
    if (window.watching) requestAnimationFrame(look);
  })();
  0;
`;

test(
  "what Claude writes is in the phone's chat as it comes, once, and its record takes its place",
  windows,
  () =>
    onPhone(
      (f) => {
        f.state.terminals[0].agentKind = "claude";
        f.state.terminals[0].agentState = "working";
      },
      async (page, f) => {
        const chat = page.locator(".chat-scroll"),
          writing = chat.locator(".message-writing");
        await chat
          .locator(".message-user")
          .getByText(/질문 10:/)
          .waitFor();
        saved(f, {
          id: "q-11",
          turnId: "11",
          kind: "user",
          text: "보고서를 써 줘",
          turnStatus: "unknown",
        });
        const piece = (from: number, to: number, done = false) =>
          f.gateway.writing(f.id, "native-fixture", {
            answer: "a:0:0:0",
            from,
            text: answer.slice(from, to),
            ...(done ? { done } : {}),
          });
        const first = answer.indexOf("- 첫 항목");
        piece(0, first);
        await writing.getByRole("heading", { name: "지어낸 보고서" }).waitFor({ timeout: 1500 });
        await writing.locator("strong").getByText("굵은 글").waitFor();
        await page.evaluate(watch);
        // It comes in pieces that end anywhere, also within a mark.
        for (let at = first; at < answer.length; at += 37) {
          piece(at, Math.min(at + 37, answer.length), at + 37 >= answer.length);
          await page.waitForTimeout(15);
        }
        await writing.getByText("마지막 문장입니다.").waitFor({ timeout: 1500 });
        assert.equal(await writing.locator("table td").count(), 2);
        assert.equal(await writing.locator("pre").count(), 1);
        assert.equal(await writing.count(), 1);
        const height = (await writing.boundingBox())!.height;
        // A reader who has scrolled up keeps their place when the record comes
        // and the card below leaves.
        await chat.evaluate((el) => el.scrollBy(0, -260));
        await page.waitForTimeout(400);
        const spot = () =>
          chat.evaluate((el) =>
            Math.round([...el.querySelectorAll("strong")].at(-1)!.getBoundingClientRect().top),
          );
        const place = await spot();
        saved(f, {
          id: "a-11",
          turnId: "11",
          kind: "assistant",
          text: answer,
          phase: "final_answer",
          turnStatus: "completed",
        });
        f.state.terminals[0].agentState = "idle";
        f.gateway.changed();
        await writing.waitFor({ state: "detached" });
        await page.locator(".chat-live").waitFor({ state: "detached" });
        await page.waitForTimeout(300);
        assert.ok(
          Math.abs((await spot()) - place) <= 2,
          `the text moved from ${place} to ${await spot()}`,
        );
        const message = chat.locator(".message-assistant").last();
        const own = (await message.boundingBox())!.height;
        assert.ok(Math.abs(own - height) <= 1, `written ${height} px high, saved ${own}`);
        await page.waitForTimeout(1500);
        assert.deepEqual(await page.evaluate("(window.watching = false, seen)"), {
          twice: 0,
          gone: 0,
          was: 1,
        });
        assert.deepEqual(f.writes, []);
      },
    ),
);

test("a phone that opens in the middle of a text has it from its beginning", windows, () => {
  const half = answer.slice(0, 400);
  return onPhone(
    (f) => {
      f.state.terminals[0].agentKind = "claude";
      f.state.terminals[0].agentState = "working";
      f.operations.writing = () => ({
        sessionId: "native-fixture",
        pieces: [{ answer: "a:0:0:0", from: 0, text: half }],
      });
    },
    async (page) => {
      const writing = page.locator(".chat-scroll .message-writing");
      await writing.getByRole("heading", { name: "지어낸 보고서" }).waitFor();
      // Another conversation's text is not this one's.
      assert.equal(await writing.count(), 1);
    },
  );
});

test(
  "what Codex types on its screen is in the phone's chat as it comes, with the question it answers",
  windows,
  () =>
    onPhone(
      (f) => {
        f.state.terminals[0].agentState = "working";
        const read = f.operations.conversation!;
        f.operations.conversation = async (...args) => {
          const page = await read(...args);
          return {
            ...page,
            items: page.items.map((item) => ({
              ...item,
              ...(item.id === "reply-10" ? { text: "앞선 질문의 답변은 여기까지입니다." } : {}),
              turnId: item.id.replace(/\D+/, "t"),
              turnStatus: "completed" as const,
              ...(item.kind === "assistant" ? { phase: "final_answer" as const } : {}),
            })),
          };
        };
      },
      async (page, f) => {
        const chat = page.locator(".chat-scroll"),
          writing = chat.locator(".message-writing");
        await chat
          .locator(".message-user")
          .getByText(/질문 10:/)
          .waitFor();
        const show = (...rows: string[]) => {
          const data = `\x1b[?2026h\x1b[2J\x1b[H• 앞선 질문의 답변은 여기까지입니다.\r\n\r\n\x1b[48;5;236m› 짧게 설명해 줘\x1b[K\x1b[0m\r\n\r\n${rows.join("\r\n")}\r\n\r\n• Working (3s • esc to interrupt)\r\n\r\n\x1b[48;5;236m› Ask Codex to do anything\x1b[K\x1b[0m\r\n\r\n  gpt-6 high · /fixture\x1b[?2026l`;
          f.screen.append(data);
          f.gateway.output(f.id, data);
        };
        show("• 이 글은 화면에");
        await writing.getByText("이 글은 화면에").waitFor({ timeout: 2000 });
        // Its question was asked elsewhere, and the record has neither yet.
        const question = chat.locator(".message-user").getByText("짧게 설명해 줘", { exact: true });
        await question.waitFor();
        show("• 이 글은 화면에 쓰이는 대로 보입니다.", "", "  둘째 문단도 이어서 나옵니다.");
        await writing.getByText("둘째 문단도 이어서 나옵니다.").waitFor({ timeout: 2000 });
        assert.equal(await writing.count(), 1);
        // The card does not repeat it.
        assert.deepEqual(await page.locator(".chat-live-line").allInnerTexts(), [
          "• Working (3s • esc to interrupt)",
        ]);
        saved(
          f,
          {
            id: "q-11",
            turnId: "t11",
            kind: "user",
            text: "짧게 설명해 줘",
            turnStatus: "completed",
          },
          {
            id: "a-11",
            turnId: "t11",
            kind: "assistant",
            text: "이 글은 화면에 쓰이는 대로 보입니다.\n\n둘째 문단도 이어서 나옵니다.",
            phase: "final_answer",
            turnStatus: "completed",
          },
        );
        f.state.terminals[0].agentState = "idle";
        f.gateway.changed();
        await writing.waitFor({ state: "detached" });
        assert.equal(await chat.getByText("둘째 문단도 이어서 나옵니다.").count(), 1);
        assert.equal(await question.count(), 1);
      },
    ),
);
