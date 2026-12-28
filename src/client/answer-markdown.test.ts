import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  answerMarkdown,
  plainLine,
  remarkAnswer,
  withoutAppMarks,
} from "../shared/answer-markdown";

const html = (text: string) =>
  renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [
          [remarkGfm, { singleTilde: false }],
          remarkMath,
          remarkAnswer,
        ],
      },
      answerMarkdown(text),
    ),
  );
const mark = (kind: string, ...data: string[]) =>
  `\uE200${[kind, ...data].join("\uE202")}\uE201`;

test("marks for the ChatGPT app are not shown, and what they say is", () => {
  const card = mark("genui", '{"display_automation":{"automation_id":"Automation_1"}}');
  assert.equal(html(`예약했어.\n\n${card}`), "<p>예약했어.</p>");
  assert.equal(html(`맞아.${mark("cite", "turn0search0", "turn1view2")} 그래.`), "<p>맞아. 그래.</p>");
  assert.equal(withoutAppMarks(`${mark("entity", '["city","서울","수도"]')}은`), "서울은");
  assert.equal(withoutAppMarks(mark("url", "문서", "https://example.com/a")), "[문서](https://example.com/a)");
  const formula = mark("genui", JSON.stringify({ math_block_widget: { content: "\\frac{1}{2}" } }));
  assert.match(html(`식:${formula}끝`), /math-display">\\frac\{1\}\{2\}<[^]*끝/);
  assert.equal(withoutAppMarks(mark("genui", "{broken")), "");
});

test("a mark that is still being written is not shown either", () => {
  const whole = `예약했어. ${mark("genui", '{"display_automation":{"id":"1"}}')}`;
  for (let end = whole.indexOf("\uE200") + 1; end <= whole.length; end++)
    assert.equal(withoutAppMarks(whole.slice(0, end)), "예약했어. ");
  // A letter of an icon font is no mark.
  assert.equal(withoutAppMarks("아이콘 \uE200 하나"), "아이콘 \uE200 하나");
});

test("bold reads next to Korean, whatever sign stands at its ends", () => {
  assert.equal(html("그 세션에 **“확인해줘”**라고 해."), "<p>그 세션에 <strong>“확인해줘”</strong>라고 해.</p>");
  assert.equal(html("이름은**(가)**이고 **`값`**은 1"), "<p>이름은<strong>(가)</strong>이고 <strong><code>값</code></strong>은 1</p>");
  assert.equal(html("**50%**까지, **굵게** 보통 **끝.**\n**다음:**글"), "<p><strong>50%</strong>까지, <strong>굵게</strong> 보통 <strong>끝.</strong>\n<strong>다음:</strong>글</p>");
});

test("a notice shows how an answer begins without its signs", () => {
  assert.equal(plainLine(`## 결과 **“좋아”**라고${mark("cite", "turn0search0")} 답한 \`main.ts\``), "결과 “좋아”라고 답한 main.ts");
  assert.equal(plainLine("예약했어. \uE200genui\uE202{\"display_auto…"), "예약했어.");
  assert.equal(plainLine("2**3 은 8, __init__.py"), "2**3 은 8, __init__.py");
});

test("code, formulas and lone asterisks stay as they are", () => {
  assert.equal(html("`a**“b”**c` 그리고 2**3"), "<p><code>a**“b”**c</code> 그리고 2**3</p>");
  assert.equal(html("```\n**“가”**는\n```"), "<pre><code>**“가”**는\n</code></pre>");
  assert.equal(html("\\**“가”**는 \\*\\*“나”\\*\\*는").includes("\uE2FF"), false);
  assert.equal(html("[**“가”**는](https://example.com/a**.b**c)").includes("\uE2FF"), false);
  assert.equal(answerMarkdown("보통 **굵은** 글"), "보통 **굵은** 글");
});
