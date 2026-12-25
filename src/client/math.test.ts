import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { normalizeMath } from "../shared/math";
import { katexOptions } from "./katex-options";

const render = (text: string) =>
  renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [[remarkGfm, { singleTilde: false }], remarkMath],
        rehypePlugins: [[rehypeKatex, katexOptions]],
      },
      normalizeMath(text),
    ),
  );
/** What KaTeX was given, `[…]` for a block, and how often it could not read it. */
function formulas(text: string) {
  const html = render(text);
  const found = [
    ...html.matchAll(
      /(<span class="katex-display">)?<span class="katex">.*?<annotation[^>]*>(.*?)<\/annotation>/gs,
    ),
  ];
  return {
    all: found.map(([, block, tex]) =>
      (block ? `[${tex.trim()}]` : tex).replaceAll("&amp;", "&").replaceAll("&lt;", "<"),
    ),
    errors: html.split("katex-error").length - 1,
    html,
  };
}

test("math delimiters normalize without changing fenced or inline code", () => {
  const input =
    "inline \\(x^2\\), block \\[\\frac{1}{2}\\]. `$x$` and ```tex\n\\(unchanged\\)\n```";
  const result = normalizeMath(input);
  assert.match(result, /inline \$x\^2\$/);
  assert.ok(result.includes("$$\n\\frac{1}{2}\n$$"));
  assert.ok(result.includes("`$x$`"));
  assert.ok(result.includes("```tex\n\\(unchanged\\)\n```"));
  // Also a block of code that is still being written, and an escaped backslash.
  for (const text of ["설명\n```tex\n\\(a\\)", "경로 C:\\\\(x)와 C:\\\\[y]", "보통 글 [x](y) (z)"])
    assert.equal(normalizeMath(text), text);
});

test("Codex's formulas are read in a sentence, on lines of their own, in lists and in quotes", () => {
  assert.deepEqual(formulas("손실은 \\(L(\\theta)\\)이고 \\(a\\)\\(b\\)입니다.").all, [
    "L(\\theta)",
    "a",
    "b",
  ]);
  const block = "\\[\n\\begin{aligned}\na &= b \\\\[4pt]\n&= c\n\\end{aligned}\n\\]";
  const own = formulas(`식:\n\n${block}\n\n끝 \\(x\\)`);
  assert.equal(own.errors, 0);
  assert.deepEqual(own.all, ["[\\begin{aligned}\na &= b \\\\[4pt]\n&= c\n\\end{aligned}]", "x"]);

  const list = formulas(
    "1. 첫째\n\n   \\[\n   x = 1\n   \\]\n\n2. 둘째\n   \\[ y = 2 \\]\n3. 셋째:\n   \\[\nz = 3\n\\]\n   이어짐\n- \\[ w \\]",
  );
  assert.deepEqual([list.all, list.errors], [["[x = 1]", "[y = 2]", "[z = 3]", "[w]"], 0]);
  // All of it stays within its item, so the numbers go on.
  assert.equal(list.html.split("<ol").length - 1, 1);
  assert.equal(list.html.split("<li").length - 1, 4);

  const quote = formulas("> 인용\n> \\[\n> E = mc^2\n> \\]\n> 다음");
  assert.deepEqual([quote.all, quote.html.split("<blockquote").length - 1], [["[E = mc^2]"], 1]);
  // The next line of a formula is no list and no quote.
  assert.deepEqual(formulas("값은 \\(a\n- b\n> c\\)입니다").all, ["a - b &gt; c"]);
  assert.deepEqual(formulas("\\[\nx\n> 0\n\\]").all, ["[x\n&gt; 0]"]);
  assert.deepEqual(formulas("> 값은 \\(a\n> + b\\)").all, ["a + b"]);
  assert.deepEqual(formulas("\\begin{align}\na &= b\n\\end{align}").errors, 0);
});

test("a bar within a formula ends no cell of a table", () => {
  const { all, html } = formulas(
    "| 기호 | 뜻 |\n| --- | --- |\n| \\(P(A|B)\\) | 조건부 |\n| $|x|$ | \\(\\|v\\|\\) |\n| \\[ a \\] | $5 |",
  );
  assert.deepEqual(all, [
    "P(A\\vert B)",
    "\\vert x\\vert ",
    "\\Vert v\\Vert ",
    "\\displaystyle  a",
  ]);
  assert.equal(html.split("<td").length - 1, 6);
});

test("dollars on one line or around several are a block, and take nothing else along", () => {
  assert.deepEqual(formulas("$$x^2$$").all, ["[x^2]"]);
  assert.deepEqual(formulas("앞 $$x^2$$ 뒤").all, ["x^2"]);
  const several = formulas(
    "$$\\begin{bmatrix} a & b \\\\\nc & d \\end{bmatrix}$$\n\n뒤에 오는 글 $y$",
  );
  assert.deepEqual(several.all, ["[\\begin{bmatrix} a & b \\\\\nc & d \\end{bmatrix}]", "y"]);
  assert.match(several.html, /뒤에 오는 글/);
  const same = "$$\nx\n$$";
  assert.equal(normalizeMath(same), same);
  const prose = "pid는 $$이고\n\n다른 문단의 $$입니다";
  assert.equal(normalizeMath(prose), prose);
});

test("prices are no formula", () => {
  for (const [text, all] of [
    ["$5에서 $10 사이", []],
    ["가격: $5\n합계: $10", []],
    ["$5에서 $10 사이이고 $x$는 변수", ["x"]],
    ["비용 $5, 변수 \\(x\\), 비용 $7", ["x"]],
    ["$2$와 $3x$ 두 개", ["2", "3x"]],
  ] as const) {
    const found = formulas(text);
    assert.deepEqual(found.all, all, text);
    assert.equal(found.html.replace(/<[^>]+>/g, "").includes("\\$"), false, text);
  }
});

test("a text full of openings without an end is read soon", () => {
  const started = performance.now();
  for (const part of ["\\(", "\\[x ", "$$ a\n\n", "$ a "]) normalizeMath(part.repeat(10_000));
  assert.ok(performance.now() - started < 3000);
});
