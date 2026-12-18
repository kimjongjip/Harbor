import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  classifyLink,
  normalizeMath,
  plainFilePattern,
  plainFileMatches,
  fileParentDirectory,
} from "../shared/links.js";

test("relative Korean paths and source line suffixes are clickable without changing directory roots", () => {
  for (const value of [
    "README.md:12",
    "docs/설명.md:12:3",
    "../docs/설명.md#L12",
    "./설명.md:12",
    "보고서.html:12",
    "report.HTM:12",
  ]) {
    const target = classifyLink(value);
    assert.equal(target.kind, "file");
    if (target.kind === "file") assert.equal(target.line, 12);
    assert.equal(
      [...value.matchAll(new RegExp(plainFilePattern))][0]?.[0],
      value,
    );
  }
  assert.equal(fileParentDirectory("/README.md"), "/");
  assert.equal(fileParentDirectory("C:\\README.md"), "C:\\");
  assert.equal(fileParentDirectory("C:/docs/README.md"), "C:/docs");
  assert.equal(
    fileParentDirectory("/home/user/docs/README.md"),
    "/home/user/docs",
  );
  assert.equal(classifyLink("javascript:12").kind, "blocked");
  assert.deepEqual(classifyLink("docs/hello%20world.md"), {
    kind: "file",
    path: "docs/hello world.md",
  });
});

test("resource links preserve Windows, Linux, relative paths and line references while rejecting executable URIs", () => {
  assert.deepEqual(classifyLink("https://example.com/chart.png?q=1"), {
    kind: "web",
    url: "https://example.com/chart.png?q=1",
    image: true,
  });
  assert.deepEqual(classifyLink("/home/user/chart.png"), {
    kind: "file",
    path: "/home/user/chart.png",
  });
  assert.deepEqual(classifyLink("src/App.tsx:42:7"), {
    kind: "file",
    path: "src/App.tsx",
    line: 42,
  });
  assert.deepEqual(classifyLink("C:/Users/user/plot.png#L8"), {
    kind: "file",
    path: "C:/Users/user/plot.png",
    line: 8,
  });
  assert.deepEqual(classifyLink("file:///C:/project/hello%20world.txt"), {
    kind: "file",
    path: "C:/project/hello world.txt",
  });
  for (const uri of [
    "javascript:alert(1)",
    "data:text/html,test",
    "javascript%3Aalert(1)",
    "command:delete",
    "//evil.example",
    "\n",
  ])
    assert.equal(classifyLink(uri).kind, "blocked");
});
test("math delimiters normalize without changing fenced or inline code", () => {
  const input =
    "inline \\(x^2\\), block \\[\\frac{1}{2}\\]. `$x$` and ```tex\n\\(unchanged\\)\n```";
  const result = normalizeMath(input);
  assert.match(result, /inline \$x\^2\$/);
  assert.ok(result.includes("$$\n\\frac{1}{2}\n$$"));
  assert.ok(result.includes("`$x$`"));
  assert.ok(result.includes("```tex\n\\(unchanged\\)\n```"));
});

test("pasted document paths with spaces are one link, ordinary paths stay apart", () => {
  const values = (text: string) => plainFileMatches(text).map((m) => m.value);
  assert.deepEqual(
    values("❯ /home/user/decks/Quarterly Review – Team + AI Plan (1).pptx"),
    ["/home/user/decks/Quarterly Review – Team + AI Plan (1).pptx"],
  );
  assert.deepEqual(values("열기: '/home/user/My Deck.pptx' 완료"), [
    "/home/user/My Deck.pptx",
  ]);
  assert.deepEqual(values("C:/Users/user/My Deck.pptx."), [
    "C:/Users/user/My Deck.pptx",
  ]);
  assert.deepEqual(values("path:/home/user/a b.pdf"), ["/home/user/a b.pdf"]);
  // Prose after a complete name, a folder before Korean text and URLs stay apart.
  assert.deepEqual(values("/tmp/a.txt and b c.pdf"), ["/tmp/a.txt", "c.pdf"]);
  assert.deepEqual(values("/home/user/decks 폴더의 Draft.pptx를 열어"), [
    "/home/user/decks",
    "Draft.pptx",
  ]);
  assert.ok(
    !values("see https://example.com/a b.pdf").some((v) => v.includes(" ")),
  );
  assert.deepEqual(values("발표자료.pptx 참고"), ["발표자료.pptx"]);
  assert.equal(classifyLink("발표자료.pptx").kind, "file");
  // Excel and Word names alone are links too, and so are names with spaces.
  assert.deepEqual(values("결과.xlsx와 보고서.docx를 만들었습니다"), ["결과.xlsx", "보고서.docx"]);
  assert.deepEqual(values("저장: /home/user/out/Budget 2026 (final).xlsm"), [
    "/home/user/out/Budget 2026 (final).xlsm",
  ]);
  assert.equal(classifyLink("summary.xlsx").kind, "file");
});
