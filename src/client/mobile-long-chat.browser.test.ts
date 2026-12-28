import test from "node:test";
import assert from "node:assert/strict";
import type { MobileConversationPage } from "../shared/mobile";
import { onPhone } from "../test/on-phone";

const windows = { skip: process.platform !== "win32", timeout: 120000 };
const turns = (from: number, to: number): MobileConversationPage["items"] =>
  Array.from({ length: to - from }, (_, i) => from + i).flatMap((n) => [
    { id: `ask-${n}`, turnId: `turn-${n}`, kind: "user" as const, text: `물음 ${n}`, turnStatus: "completed" as const },
    {
      id: `say-${n}`,
      turnId: `turn-${n}`,
      kind: "assistant" as const,
      text: `대답 ${n}입니다.\n\n- 하나\n- 둘\n\n| 이름 | 값 |\n|---|---|\n| 가 | ${n} |`,
      phase: "final_answer" as const,
      turnStatus: "completed" as const,
    },
  ]);

test("a long conversation is drawn from its end, and what is older does not move it", windows, () => {
  const cursors: (string | undefined)[] = [];
  return onPhone(
    (f) => {
      const read = f.operations.conversation!;
      f.operations.conversation = async (...args) => {
        cursors.push(args[2]);
        return {
          ...(await read(args[0], args[1])),
          items: args[2] ? turns(0, 40) : turns(40, 80),
          nextCursor: args[2] ? null : "older",
        };
      };
    },
    async (page) => {
      const messages = page.locator(".chat-scroll .conversation-message");
      await messages.getByText("대답 79입니다.").waitFor();
      await page.waitForFunction(
        () => document.querySelectorAll(".chat-scroll .conversation-message").length === 80,
      );
      // Nobody went up, so nothing older was read.
      assert.deepEqual(new Set(cursors), new Set([undefined]));
      const watch = () =>
        page.evaluate(`(() => {
          const chat = document.querySelector(".chat-content"), seen = (window.seen = []);
          window.watcher?.disconnect();
          const look = () => {
            const all = chat.querySelectorAll(".conversation-message");
            if (all.length) seen.push([all.length, Math.round(all[all.length - 1].getBoundingClientRect().bottom)]);
          };
          window.watcher = new MutationObserver(look);
          window.watcher.observe(chat, { childList: true, subtree: true });
        })()`);
      const seen = () => page.evaluate("window.seen") as Promise<[number, number][]>;
      // Back from another page: the newest are there first, and stay in place.
      await watch();
      await page.getByRole("button", { name: "설정", exact: true }).click();
      await messages.first().waitFor({ state: "detached" });
      await page.getByRole("button", { name: "터미널", exact: true }).last().click();
      await page.waitForFunction(
        () => document.querySelectorAll(".chat-scroll .conversation-message").length === 80,
      );
      const back = await seen();
      assert.equal(back[0][0], 12);
      assert.ok(back.length > 4, `drawn in ${back.length} steps`);
      assert.equal(new Set(back.map(([, bottom]) => bottom)).size, 1, JSON.stringify(back));
      // A page of older messages comes the same way, above the reader.
      const chat = page.locator(".chat-scroll");
      await chat.evaluate((el) => el.scrollTo(0, -el.scrollHeight));
      const first = messages.filter({ hasText: "물음 40" });
      await first.waitFor();
      const top = async () => Math.round((await first.boundingBox())!.y);
      const place = await top();
      await page.waitForFunction(
        () => document.querySelectorAll(".chat-scroll .conversation-message").length === 160,
      );
      assert.ok(Math.abs((await top()) - place) <= 1, `${place} became ${await top()}`);
      assert.equal(cursors.filter((cursor) => cursor === "older").length, 1);
      // A reader who is that far up is there again after another page.
      await page.getByRole("button", { name: "설정", exact: true }).click();
      await messages.first().waitFor({ state: "detached" });
      await page.getByRole("button", { name: "터미널", exact: true }).last().click();
      await first.waitFor();
      await page.waitForTimeout(300);
      assert.ok(Math.abs((await top()) - place) <= 1, `${place} became ${await top()} after another page`);
    },
  );
});
