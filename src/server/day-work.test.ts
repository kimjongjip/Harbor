import assert from "node:assert/strict";
import test from "node:test";
import type { MessageItem } from "../shared/types.js";
import { addChecks, addFiles, checksIn, shownPath, turnWork } from "./day-work.js";
import { agyTimelineStep } from "./native-agy-transcript.js";

test("a test, build or linter is found in a shell command, and nothing else is", () => {
  for (const [command, text] of [
    ["npm test", "npm test"],
    ["cd app && npm run build", "npm run build"],
    ["CI=1 npx vitest run src/a.test.ts 2>&1", "npx vitest run src/a.test.ts"],
    ["python3 -m pytest tests/test_a.py -q", "python3 -m pytest tests/test_a.py -q"],
    [".venv/bin/pytest -x", ".venv/bin/pytest -x"],
    ["node ../node_modules/typescript/bin/tsc --noEmit -p .", "node ../node_modules/typescript/bin/tsc --noEmit -p ."],
    ["node --import tsx --test src/a.test.ts", "node --import tsx --test src/a.test.ts"],
    ["timeout 60 cargo test --release", "timeout 60 cargo test --release"],
    ["make -j8", "make -j8"],
    ["cmake --build build", "cmake --build build"],
    ["npm run test:e2e", "npm run test:e2e"],
    // The way Codex writes them down, on Linux and on Windows.
    ["bash -lc 'npm test'", "npm test"],
    ['/bin/bash -lc "cd app && npm run build"', "npm run build"],
    [`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npx tsc --noEmit *> .cache/a.log'`, "npx tsc --noEmit"],
    ["powershell.exe -NoProfile -ExecutionPolicy Bypass -Command npm test", "npm test"],
    ["node node_modules\\typescript\\bin\\tsc --noEmit", "node node_modules\\typescript\\bin\\tsc --noEmit"],
  ])
    assert.deepEqual(checksIn(command, true), [{ text, ok: true }], command);
  for (const command of [
    "git status",
    "echo 'npm test'",
    "cat makefile",
    "npm install",
    "npm run dev",
    "python train.py --test-set a",
    'git commit -m "make it build && npm test"',
    "ls tests",
    "make-something",
    "bash -lc 'git status'",
    `powershell.exe -Command 'echo "npm test"'`,
    "bash scripts/make.sh -c test",
  ])
    assert.deepEqual(checksIn(command, true), [], command);
});

test("a check passes or fails only when the command's end says so", () => {
  assert.deepEqual(checksIn("npm test", false), [{ text: "npm test", ok: false }]);
  assert.deepEqual(checksIn("npm test"), [{ text: "npm test" }]);
  // A pipe or a later command has its own exit status.
  assert.deepEqual(checksIn("npm test | tail -5", true), [{ text: "npm test" }]);
  assert.deepEqual(checksIn("npm test; echo done", true), [{ text: "npm test" }]);
  assert.deepEqual(checksIn("npm test || true", true), [{ text: "npm test" }]);
  // All of a chain passed; one of a failed chain did not.
  assert.deepEqual(checksIn("npm test && npm run build", true), [
    { text: "npm test", ok: true },
    { text: "npm run build", ok: true },
  ]);
  assert.deepEqual(checksIn("npm test && npm run build", false), [
    { text: "npm test" },
    { text: "npm run build" },
  ]);
  assert.deepEqual(
    addChecks([{ text: "npm test", ok: false }, { text: "make" }], [{ text: "npm test", ok: true }]),
    [{ text: "npm test", ok: true }, { text: "make" }],
  );
});

test("files are shown inside the conversation's folder", () => {
  assert.equal(shownPath("C:\\work\\app\\src\\a.ts", "c:\\work\\app"), "src/a.ts");
  assert.equal(shownPath("/srv/app/src/a.ts", "/srv/app/"), "src/a.ts");
  assert.equal(shownPath("/srv/apple/a.ts", "/srv/app"), "/srv/apple/a.ts");
  assert.equal(shownPath("./a.ts", "/srv/app"), "a.ts");
  assert.deepEqual(addFiles(["a.ts"], ["/srv/app/a.ts", "/srv/app/b.ts"], "/srv/app"), ["a.ts", "b.ts"]);
});

const item = (value: Partial<MessageItem> & Pick<MessageItem, "kind" | "text">): MessageItem => ({
  id: Math.random().toString(36),
  ...value,
});

test("Codex: the newest turn's files, checks and end", () => {
  const work = turnWork([
    item({ kind: "user", text: "이전 일" }),
    item({ kind: "change", text: "/w/old.ts", status: "completed" }),
    item({ kind: "user", text: "버튼을 고쳐줘" }),
    item({ kind: "change", text: "/w/a.ts\n/w/b.ts", status: "completed", turnStatus: "completed" }),
    item({ kind: "change", text: "/w/refused.ts", status: "declined", turnStatus: "completed" }),
    item({ kind: "command", text: "npm test", status: "failed", turnStatus: "completed" }),
    item({ kind: "command", text: "npm test", status: "completed", turnStatus: "completed" }),
    item({ kind: "assistant", text: "고쳤습니다", turnStatus: "completed" }),
  ]);
  assert.deepEqual(work, {
    ask: "버튼을 고쳐줘",
    files: ["/w/a.ts", "/w/b.ts"],
    checks: [{ text: "npm test", ok: true }],
    tools: 4,
    status: "completed",
  });
});

test("Claude Code: a call counts with its result, also after messages added meanwhile", () => {
  const items = [
    item({ kind: "user", text: "표를 만들어줘" }),
    item({ kind: "tool", text: "Write", detail: "file_path: /w/table.md", status: "started", toolUseId: "1" }),
    item({ kind: "tool", text: "도구 결과", status: "completed", toolUseId: "1" }),
    item({ kind: "user", text: "색도 바꿔줘" }),
    item({ kind: "tool", text: "Edit", detail: "file_path: /w/no.css", status: "started", toolUseId: "2" }),
    item({ kind: "tool", text: "도구 결과", status: "failed", toolUseId: "2" }),
    item({ kind: "command", text: "Bash", detail: "command: npm run lint\ndescription: Lint", status: "started", toolUseId: "3" }),
    item({ kind: "tool", text: "도구 결과", status: "completed", toolUseId: "3", turnStatus: "interrupted" }),
  ];
  const work = turnWork(items, "표를  만들어줘");
  assert.deepEqual(work.files, ["/w/table.md"]);
  assert.deepEqual(work.checks, [{ text: "npm run lint", ok: true }]);
  assert.equal(work.tools, 3);
  assert.equal(work.status, "interrupted");
  assert.deepEqual(turnWork(items).files, []);
  assert.equal(turnWork([item({ kind: "user", text: "알림", origin: "notification" })]).generated, true);
});

test("what was said while the AI worked does not cut the turn in two", () => {
  const write = (id: string, path: string) => [
    item({ kind: "tool", text: "Write", detail: `file_path: ${path}`, status: "started", toolUseId: id }),
    item({ kind: "tool", text: "도구 결과", status: "completed", toolUseId: id }),
  ];
  const items = [
    item({ kind: "user", text: "표를 만들어줘" }),
    ...write("1", "/w/table.md"),
    item({ kind: "user", text: "다른 AI의 말", origin: "channel", midTurn: true }),
    item({ kind: "user", text: "그림도 넣어줘", midTurn: true }),
    ...write("2", "/w/figure.md"),
  ];
  const whole = turnWork(items);
  assert.equal(whole.ask, "표를 만들어줘");
  assert.deepEqual(whole.files, ["/w/table.md", "/w/figure.md"]);
  // The page can begin after the message that began the turn.
  const part = turnWork(items.slice(1));
  assert.equal(part.ask, "그림도 넣어줘");
  assert.equal(part.generated, undefined, "another AI's words did not begin it");
  assert.deepEqual(part.files, ["/w/table.md", "/w/figure.md"]);
});

test("AgY: its own record names the file it wrote", () => {
  const steps = [
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [
      { name: "write_to_file", args: { TargetFile: "/w/새 파일.md", CodeContent: "x" } },
      { name: "run_command", args: { CommandLine: "pytest -q", toolSummary: "tests" } },
    ] },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", content: "Created" },
    { step_index: 3, source: "MODEL", type: "GENERIC", status: "DONE", content: "Command exited with code 1." },
  ];
  const work = turnWork([
    item({ kind: "user", text: "정리해줘" }),
    ...steps.flatMap((step) => agyTimelineStep(JSON.stringify(step))),
  ]);
  assert.equal(work.ask, "정리해줘");
  assert.deepEqual(work.files, ["/w/새 파일.md"]);
  assert.deepEqual(work.checks, [{ text: "pytest -q", ok: false }]);
});
