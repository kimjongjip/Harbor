import test from "node:test";
import assert from "node:assert/strict";
import headless from "@xterm/headless";
import type { Terminal } from "@xterm/xterm";
import type { MobileConversationPage } from "../shared/mobile";
import { LiveDrafts } from "./live-drafts";
import {
  questionShown,
  savedChat,
  takenPlaces,
  unsavedWriting,
  WritingScreen,
  type ScreenText,
} from "./mobile/live-writing";

type Item = MobileConversationPage["items"][number];
const key = (item: Item) => `${item.kind}:${item.id}`;
const said = (id: string, text: string, more: Partial<Item> = {}): Item => ({
  id,
  kind: "assistant",
  text,
  turnId: "t",
  turnStatus: "completed",
  phase: "final_answer",
  ...more,
});
const asked = (id: string, text: string, more: Partial<Item> = {}): Item => ({
  id,
  kind: "user",
  text,
  turnId: "t",
  ...more,
});
const drawn = (id: number, text: string, known: Item[], whole = true): ScreenText => ({
  id,
  blocks: [text],
  whole,
  since: 0,
  known: new Set(known.map(key)),
});
const long =
  "이 답은 휴대폰에서도 쓰이는 대로 보여야 합니다. 그리고 저장된 기록이 오면 그 자리에 남습니다.";

test("a text of Claude is shown until the saved conversation has it", () => {
  const drafts = new LiveDrafts(),
    origins = new Map(),
    before = [asked("q1", "앞 질문"), said("a1", long)];
  const now = (items: Item[], screen: ScreenText[] = []) =>
    unsavedWriting(drafts.list("s"), origins, screen, items, key, true);
  drafts.apply({ sessionId: "s", answer: "x", from: 0, text: long.slice(0, 20) });
  // The turn before said the same: that record is not this text's.
  assert.deepEqual(now(before).writing, [{ id: "draft:x", blocks: [long.slice(0, 20)] }]);
  drafts.apply({ sessionId: "s", answer: "x", from: 20, text: long.slice(20), done: true });
  // The end of it is on the CLI's screen too: it stands there once.
  const part = drawn(1, long.slice(24), before, false);
  assert.deepEqual(now(before, [part]).writing, [{ id: "draft:x", blocks: [long] }]);
  assert.deepEqual(now(before, [part, { ...part, id: -1, blocks: [long], whole: true }]).writing, [
    { id: "draft:x", blocks: [long] },
  ]);
  const saved = now([...before, said("a2", long)], [part]);
  assert.deepEqual(saved, { writing: [], gone: ["x"] });
});

test("a text of the screen leaves in the same render in which its record comes", () => {
  const before = [asked("q1", "질문")],
    text = drawn(1, long, before);
  const writing = (items: Item[]) =>
    unsavedWriting([], new Map(), [text], items, key, true).writing.length;
  assert.equal(writing(before), 1);
  assert.equal(writing([...before, said("a1", long + " 끝.")]), 0);
  // One that begins like it and was there already is another.
  assert.equal(
    unsavedWriting(
      [],
      new Map(),
      [drawn(1, long, [...before, said("a1", long)])],
      [...before, said("a1", long)],
      key,
      true,
    ).writing.length,
    1,
  );
  // The reader's place goes over to the record.
  assert.deepEqual(
    [...takenPlaces([{ id: "drawn:1", blocks: [long] }], [{ key: "assistant:a1", text: long }])],
    [["assistant:a1", "drawn:1"]],
  );
});

test("a question from elsewhere is shown until the chat has it", () => {
  const question = { text: "짧게 설명해 줘", known: new Set([key(asked("q1", "짧게 설명해 줘"))]) };
  assert.equal(questionShown(question, [asked("q1", "짧게 설명해 줘")], key, []), false);
  assert.equal(
    questionShown(
      question,
      [asked("q1", "짧게 설명해 줘"), asked("q2", "짧게 설명해 줘")],
      key,
      [],
    ),
    true,
  );
  assert.equal(questionShown(question, [], key, [{ text: "짧게  설명해 줘" }]), true);
});

test("the phone reads a growing text, its question and the work around them from Codex's screen", async () => {
  const term = new headless.Terminal({
      cols: 60,
      rows: 20,
      allowProposedApi: true,
    }) as unknown as Terminal,
    screen = new WritingScreen(term),
    chat = savedChat(
      [asked("q1", "앞 질문"), said("a1", "앞선 질문의 답변은 여기까지입니다.")],
      key,
    );
  const show = async (now: number, ...rows: string[]) => {
    await new Promise<void>((done) =>
      term.write(
        `\x1b[2J\x1b[H• 앞선 질문의 답변은 여기까지입니다.\r\n\r\n${rows.join("\r\n")}\r\n\r\n• Working (3s • esc to interrupt)\r\n\r\n\x1b[48;5;236m› Ask Codex\x1b[K\x1b[0m\r\n\r\n  gpt-6 high · /fixture`,
        done,
      ),
    );
    return screen.read(chat, [], "codex", now);
  };
  const question = "\x1b[48;5;236m› 새 질문입니다\x1b[K\x1b[0m";
  const first = await show(1000, question, "", "• 글이 쓰이는 중");
  assert.deepEqual(
    first.texts.map(({ blocks }) => blocks),
    [["글이 쓰이는 중"]],
  );
  assert.equal(first.question?.text, "새 질문입니다");
  assert.deepEqual(first.work.filter((row) => row.trim()).slice(0, 1), [
    "• Working (3s • esc to interrupt)",
  ]);
  const second = await show(
    1300,
    question,
    "",
    "• 글이 쓰이는 중에 더 길어졌습니다.",
    "",
    "\x1b[1m• Ran\x1b[0m npm test",
    "  └ ok",
  );
  assert.deepEqual(
    second.texts.map(({ id, blocks }) => [id, blocks]),
    [[first.texts[0].id, ["글이 쓰이는 중에 더 길어졌습니다."]]],
  );
  assert.deepEqual(second.work.filter((row) => row.trim()).slice(0, 2), [
    "• Ran npm test",
    "  └ ok",
  ]);
  // A slow phone can stay on a frame that lacks the end of a text.
  const cut = await show(
    1800,
    question,
    "",
    "• 글이 쓰이는 중에",
    "",
    "\x1b[1m• Ran\x1b[0m npm test",
    "  └ ok",
  );
  assert.deepEqual(
    cut.texts.map(({ blocks }) => blocks),
    [["글이 쓰이는 중에 더 길어졌습니다."]],
  );
  assert.ok(cut.again && cut.again <= 100);
  // Output pushes both off the screen before they are saved.
  const third = await show(
    2000,
    "\x1b[1m• Ran\x1b[0m npm test",
    "  └ ok",
    "",
    "\x1b[1m• Ran\x1b[0m npm run build",
    "  └ ok",
  );
  assert.deepEqual(
    third.texts.map(({ blocks }) => blocks),
    [["글이 쓰이는 중에 더 길어졌습니다."]],
  );
  assert.equal(third.question?.text, "새 질문입니다");
  // Nothing of it was saved: it does not stay for ever.
  const later = await show(9000, "\x1b[1m• Ran\x1b[0m npm run build", "  └ ok");
  assert.deepEqual(later.texts, []);
  assert.equal(later.question, undefined);
  // At rest, and for AgY, the screen says nothing new.
  assert.deepEqual(screen.read(undefined, [], "codex").texts, []);
  screen.dispose();
});
