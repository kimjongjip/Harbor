import assert from "node:assert/strict";
import test from "node:test";
import {
  draftBlocks,
  draftPlaces,
  LiveDrafts,
  markdownBlocks,
  type DraftOrigin,
} from "./live-drafts.js";

const piece = (answer: string, from: number, text: string, more: object = {}) => ({
  sessionId: "session",
  answer,
  from,
  text,
  ...more,
});

test("pieces make one text, a repeated part counts once, and a gap waits for the whole text", () => {
  const drafts = new LiveDrafts();
  let told = 0;
  const stop = drafts.subscribe(() => told++);
  drafts.apply(piece("a", 0, "첫째 "), 1);
  drafts.apply(piece("a", 3, "문장"), 2);
  drafts.apply(piece("a", 3, "문장입니다"), 3);
  assert.deepEqual(drafts.list(), [{ id: "a", text: "첫째 문장입니다", done: false, at: 3 }]);
  const before = drafts.list();
  drafts.apply(piece("a", 40, "모르는 끝"), 4);
  assert.equal(drafts.list(), before, "a piece behind a gap changes nothing");
  drafts.apply(piece("a", 0, "첫째 문장입니다. 끝", { done: true }), 5);
  assert.equal(drafts.list()[0].text, "첫째 문장입니다. 끝");
  assert.equal(drafts.list()[0].done, true);
  assert.equal(told, 4);
  stop();
  drafts.apply(piece("b", 0, "둘째"));
  assert.equal(told, 4);
  assert.deepEqual(
    drafts.list().map((draft) => draft.id),
    ["a", "b"],
  );
});

test("a retired text stays away, a withdrawn one leaves, and another session starts empty", () => {
  const drafts = new LiveDrafts();
  drafts.apply(piece("a", 0, "끝난 글", { done: true }));
  drafts.retire(["a"]);
  drafts.apply(piece("a", 0, "끝난 글", { done: true }));
  assert.deepEqual(drafts.list(), []);
  drafts.apply(piece("b", 0, "끊긴 글"));
  drafts.apply(piece("b", 0, "", { gone: true }));
  assert.deepEqual(drafts.list(), []);
  drafts.apply(piece("c", 0, "남은 글"));
  assert.equal(drafts.list("session").length, 1);
  assert.equal(drafts.list("other").length, 0);
  drafts.apply({ ...piece("a", 0, "새 대화의 글"), sessionId: "other" });
  assert.deepEqual(
    drafts.list().map((draft) => draft.text),
    ["새 대화의 글"],
  );
});

test("a text is cut at empty lines, never within code, a list, a formula or HTML", () => {
  assert.deepEqual(markdownBlocks("# 제목\n\n첫째\n이어서\n\n\n둘째"), [
    "# 제목",
    "첫째\n이어서",
    "둘째",
  ]);
  const code = "```ts\nconst a = 1;\n\nconst b = 2;\n```";
  assert.deepEqual(markdownBlocks(`앞\n\n${code}\n\n뒤`), ["앞", code, "뒤"]);
  const list = "1. 하나\n\n   설명\n\n   ```sh\n   ls\n\n   pwd\n   ```\n\n2. 둘";
  assert.deepEqual(markdownBlocks(`${list}\n\n다음 문단`), [list, "다음 문단"]);
  const formula = "$$\na = b\n\n+ c\n$$";
  assert.deepEqual(markdownBlocks(`식\n\n${formula}\n\n끝`), ["식", formula, "끝"]);
  assert.deepEqual(markdownBlocks("셸의 `$$`는 번호입니다\n\n다음"), [
    "셸의 `$$`는 번호입니다",
    "다음",
  ]);
  assert.deepEqual(markdownBlocks("값은 $$입니다\n\n다음"), ["값은 $$입니다", "다음"]);
  const linked = "[문서][1]를 봅니다\n\n다음\n\n[1]: https://example.com";
  assert.deepEqual(markdownBlocks(linked), [linked], "a definition belongs to the whole text");
});

const growing = (text: string) => draftBlocks({ text, done: false });
test("what is still open is closed or left out until it can be typeset", () => {
  assert.deepEqual(growing("이것은 **굵은"), ["이것은 **굵은**"]);
  assert.deepEqual(growing("이것은 `code"), ["이것은 `code`"]);
  assert.deepEqual(growing("앞\n\n```ts"), ["앞"]);
  assert.deepEqual(growing("앞\n\n```ts\nconst a"), ["앞", "```ts\nconst a"]);
  assert.deepEqual(growing("앞\n\n```ts\nconst a\n``"), ["앞", "```ts\nconst a"]);
  assert.deepEqual(growing("| 이름 | 값 |"), []);
  assert.deepEqual(growing("| 이름 | 값 |\n| --- |"), []);
  assert.deepEqual(growing("표\n\n| 이름 | 값 |\n| --- | --- |\n| 가"), [
    "표",
    "| 이름 | 값 |\n| --- | --- |",
  ]);
  assert.deepEqual(growing("문단\n--"), ["문단"], "a list mark or a rule, not a heading");
  assert.deepEqual(growing("- 하나\n- "), ["- 하나"]);
  assert.deepEqual(growing("- [x] 하나\n- [ "), ["- [x] 하나"]);
  assert.deepEqual(growing("식\n\n$$\na = "), ["식"]);
  assert.deepEqual(growing("식\n\n\\[\na = "), ["식"]);
  assert.deepEqual(growing("문서는 [여기](https://exam"), ["문서는 여기"]);
  assert.deepEqual(growing("  \n"), []);
  assert.deepEqual(draftBlocks({ text: "문단\n--", done: true }), ["문단\n--"]);
});

test("every step of a long text keeps the blocks before the last one", () => {
  const text = [
    "## 보고",
    "첫 문단은 **굵고** `code`가 있습니다.",
    "- 하나\n- 둘\n\n  이어서\n- 셋",
    "```js\nlet a = 1;\n\nlet b = 2;\n```",
    "| 가 | 나 |\n| - | - |\n| 1 | 2 |",
    "$$\nx^2\n$$",
    "끝입니다.",
  ].join("\n\n");
  const whole = markdownBlocks(text);
  assert.equal(whole.join("\n\n"), text);
  for (let length = 1; length <= text.length; length++) {
    const blocks = growing(text.slice(0, length));
    for (let index = 0; index < blocks.length - 1; index++)
      assert.equal(blocks[index], whole[index], `block ${index} at ${length}`);
  }
});

const long = "첫째 시험을 돌리고 결과를 읽어 표로 정리한 다음 둘째 시험으로 넘어가겠습니다.";
const draft = (id: string, text: string, done = false) => ({ id, text, done, at: 0 });
const drawn = (id: number, text: string, more: object = {}) => ({
  id,
  blocks: [text],
  whole: true,
  since: 100,
  ...more,
});
const since = (id: string, ...saved: string[]) =>
  new Map<string, DraftOrigin>([[id, { since: 100, saved: new Set(saved) }]]);

test("a draft stands at the end until the screen or the transcript has the text", () => {
  const at = (text: string, done: boolean, saved = "", screen = "", rows = "", whole = true) =>
    draftPlaces(
      [draft("a", text, done)],
      since("a"),
      saved ? [{ id: "s", text: saved }] : [],
      screen ? [drawn(7, screen, { whole })] : [],
      rows,
    ).get("a");
  assert.equal(at(long.slice(0, 20), false), "end");
  assert.equal(at(long, true, "", long), 7);
  assert.equal(at(long, false, "", long.slice(0, 9)), 7, "a CLI that draws line by line is behind");
  assert.equal(at(long, true, "", long.slice(20), "", false), 7, "its beginning has scrolled away");
  assert.equal(at(long, true, "", "다른 글입니다. 아직 끝나지 않았습니다."), "end");
  assert.equal(at(long, true, long, long), "saved");
  assert.equal(
    at("다시 짧게", false, "다시 짧게 답합니다."),
    "saved",
    "its last piece is still on the way",
  );
  assert.equal(
    at("다시 짧게", true, "다시 짧게 답합니다."),
    "end",
    "another text that begins alike",
  );
  assert.equal(at(long, true, "첫째 시험"), "end");
  assert.equal(
    at(`${long}\n\n\`\`\`ts\nlet a\n\`\`\``, true, "", `${long}\n\n\`\`\`\nlet a\n\`\`\``),
    7,
  );
  assert.equal(at("[문서](https://example.com/a)를 봅니다", true, "", "문서를 봅니다"), 7);
  assert.equal(at(long, true, "", "", "앞줄" + long.replace(/[^\p{L}\p{N}]/gu, "")), "rows");
  assert.equal(at("…", false), undefined, "nothing to compare it with later");
});

test("the same words written twice are two texts", () => {
  const saved = [{ id: "one", text: "확인했습니다." }];
  assert.equal(
    draftPlaces([draft("b", "확인했습니다.")], since("b", "one"), saved, [], "").get("b"),
    "end",
  );
  const both = [draft("a", "확인했습니다.", true), draft("b", "확인했습니다. 다음으로")];
  const places = draftPlaces(both, new Map([...since("a"), ...since("b")]), saved, [], "");
  assert.deepEqual(
    [...places],
    [
      ["a", "saved"],
      ["b", "end"],
    ],
  );
  const screen = draftPlaces(
    both,
    new Map(),
    [],
    [drawn(1, "확인했습니다."), drawn(2, "확인했습니다. 다")],
    "",
  );
  assert.deepEqual([screen.get("a"), screen.get("b")], [1, 2]);
});
