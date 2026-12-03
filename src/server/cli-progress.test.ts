import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CliStream, acpProgress, outputTail, type CliProgress } from "./cli-progress.js";
import { cardDelivery, cliTextReply } from "./side-question.js";
import { remoteCodexCommand } from "./ssh.js";
import { antigravityLimit, permissionGrant } from "./side-antigravity.js";
import type { HostConfig } from "../shared/types.js";

const lines = (...events: unknown[]) => events.map((e) => JSON.stringify(e));

test("Claude's streamed events report what it is doing and keep only the result", () => {
  const stream = new CliStream("claude");
  const seen = lines(
    { type: "system", subtype: "init", model: "fixture" },
    { type: "stream_event", event: { type: "content_block_start", content_block: { type: "thinking" } } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta" } } },
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "C:\\work\\src\\notes.md" } }] },
    },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Grep", input: { pattern: "needle" } }] } },
    { type: "user", message: { content: [{ type: "tool_result" }] } },
    { type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, error_status: 529, error: "overloaded_error" },
    { type: "assistant", message: { content: [{ type: "text", text: "draft" }] } },
    { type: "result", subtype: "success", is_error: false, result: "final answer" },
  ).map((line) => stream.line(line));
  assert.deepEqual(seen, [
    { activity: "시작함" },
    { activity: "생각하는 중" },
    {},
    { activity: "파일 읽는 중 · notes.md" },
    { activity: "내용 검색 중 · needle" },
    { activity: "도구 결과 확인 중" },
    { warning: "API 재시도 중 (2/10) · 529 overloaded_error" },
    { activity: "답 작성 중" },
    {},
  ]);
  assert.equal(stream.answer(), "final answer");
  const tool = (name: string, input: unknown) =>
    new CliStream("claude").line(
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } }),
    );
  // The full command also comes along, for the debate's GPU watch only.
  assert.deepEqual(tool("Bash", { command: "npm   test" }), {
    activity: "명령 실행 중 · npm test",
    command: "npm   test",
  });
  assert.deepEqual(tool("Write", { file_path: "/w/debates/record.md" }), { activity: "파일 쓰는 중 · record.md" });
  assert.deepEqual(tool("Edit", { file_path: "C:\\w\\a.ts" }), { activity: "파일 수정 중 · a.ts" });

  // An error result names its reason; the single-object format still works.
  const failed = new CliStream("claude");
  failed.line(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "API Error: 401 login" }));
  assert.throws(() => failed.answer(), /최종 답변을 받지 못했습니다\. API Error: 401 login/);
  assert.equal(failed.reason(), "API Error: 401 login");
});

test("a note Claude adds after its background task ends does not replace the answer", () => {
  // The order the real CLI prints when a background task outlives the answer.
  const run = (results: string[]) => {
    const stream = new CliStream("claude");
    const events: unknown[] = [
      { type: "system", subtype: "init" },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "sleep 8", run_in_background: true } }] } },
      { type: "system", subtype: "task_started" },
      { type: "user", message: { content: [{ type: "tool_result", content: "Command running in background" }] } },
    ];
    results.forEach((result, i) => {
      if (i) events.push({ type: "system", subtype: "task_notification" }, { type: "system", subtype: "init" });
      events.push(
        { type: "assistant", message: { content: [{ type: "text", text: result }] } },
        { type: "result", subtype: "success", is_error: false, result },
      );
    });
    for (const line of lines(...events)) stream.line(line);
    return stream;
  };
  const answer = "Opening answer with the numbers and the proposal. ".repeat(6) + "\n[입장: 이견]";
  const note = "The monitor timed out; the results are already in the answer above.";
  assert.equal(run([answer, note]).answer(), answer);
  assert.equal(
    run([answer, note]).answer((t) => /\[입장:/.test(t)),
    answer,
    "the debate keeps the answer with its position line",
  );
  // A short "waiting for the job" first, the real answer once it ends.
  const waiting = "Started the simulation; I will report when it ends.";
  const full = "The simulation finished: 3.1x faster. Here is what it means for the design. ".repeat(4) + "\n[입장: 합의]";
  assert.equal(run([waiting, full]).answer(), full);
  assert.equal(run([waiting, full]).answer((t) => /\[입장:/.test(t)), full);
  // A later turn that failed does not discard a good answer.
  const failedLater = new CliStream("claude");
  for (const line of lines(
    { type: "result", subtype: "success", is_error: false, result: answer },
    { type: "result", subtype: "error_during_execution", is_error: true, result: "" },
  ))
    failedLater.line(line);
  assert.equal(failedLater.answer(), answer);
});

test("Codex keeps going after a reconnect notice but fails at once on a failed turn", () => {
  const stream = new CliStream("codex");
  const seen = lines(
    { type: "thread.started" },
    { type: "turn.started" },
    { type: "item.started", item: { type: "command_execution", command: "rg needle   src" } },
    { type: "error", message: "Reconnecting... 1/5" },
    { type: "item.completed", item: { type: "reasoning", text: "private" } },
    { type: "item.completed", item: { type: "agent_message", text: "answer" } },
    { type: "turn.completed" },
  ).map((line) => stream.line(line));
  assert.deepEqual(seen.slice(0, 5), [
    { activity: "시작함" },
    { activity: "생각하는 중" },
    { activity: "명령 실행 중 · rg needle src", command: "rg needle   src" },
    { warning: "Reconnecting... 1/5" },
    { activity: "생각하는 중" },
  ]);
  // A command is reported once, when it starts; a Codex that only reports
  // the end of an item still reports it then.
  const once = new CliStream("codex");
  const item = { id: "c1", type: "command_execution", command: "ssh orion nvidia-smi" };
  assert.equal(once.line(JSON.stringify({ type: "item.started", item }))?.command, item.command);
  assert.equal(once.line(JSON.stringify({ type: "item.completed", item }))?.command, undefined);
  assert.equal(
    once.line(JSON.stringify({ type: "item.completed", item: { ...item, id: "c2" } }))?.command,
    item.command,
  );
  assert.equal(stream.answer(), "answer");
  // The shell Codex wraps a command in is left out.
  const command = (value: string) =>
    new CliStream("codex").line(
      JSON.stringify({ type: "item.started", item: { type: "command_execution", command: value } }),
    )?.activity;
  assert.deepEqual(
    command('"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content package.json"'),
    "명령 실행 중 · Get-Content package.json",
  );
  assert.equal(command("/bin/bash -lc 'rg -n needle src'"), "명령 실행 중 · rg -n needle src");
  assert.equal(command("git status --short"), "명령 실행 중 · git status --short");

  const failing = new CliStream("codex");
  failing.line(JSON.stringify({ type: "error", message: "stream dropped" }));
  assert.throws(
    () => failing.line(JSON.stringify({ type: "turn.failed", error: { message: "usage limit reached" } })),
    /Codex 오류: usage limit reached/,
  );
  // A plain line is not an event, but it is the reason when no answer comes.
  const plain = new CliStream("codex");
  assert.equal(plain.line("\x1b[31mError:\x1b[0m not logged in"), undefined);
  assert.throws(() => plain.answer(), /Error: not logged in/);
});

test("a multi-line role card reaches each CLI without a line break on a remote command line", () => {
  const card = "# Role card: debater\n- 첫 줄\n- \"따옴표\"와 '작은따옴표'";
  // Locally Claude takes the card as its own system prompt option.
  assert.deepEqual(cardDelivery("claude", "local", card, "질문"), {
    args: ["--append-system-prompt", card],
    prompt: "질문",
  });
  // Over SSH the command line is quoted again for the login shell and
  // refuses line breaks, so Claude reads the card at the top of the message.
  const claude = cardDelivery("claude", "ssh", card, "질문");
  assert.deepEqual(claude.args, []);
  assert.equal(claude.prompt, card + "\n\n---\n\n질문");
  assert.doesNotThrow(() =>
    remoteCodexCommand({ codexPath: "claude" }, ["--print", "--output-format", "stream-json", ...claude.args], "~/work"),
  );
  assert.throws(
    () => remoteCodexCommand({ codexPath: "claude" }, ["--append-system-prompt", card]),
    /줄바꿈/,
    "the reason Claude's option is not used over SSH",
  );
  // Codex's developer instructions are one JSON line, so they cross SSH.
  for (const kind of ["local", "ssh"] as const) {
    const codex = cardDelivery("codex", kind, card, "질문");
    assert.equal(codex.prompt, "질문");
    assert.doesNotMatch(codex.args.join(" "), /\n/);
    assert.equal(JSON.parse(codex.args[1].slice("developer_instructions=".length)), card);
    assert.doesNotThrow(() => remoteCodexCommand({ codexPath: "codex" }, ["exec", ...codex.args, "-"], "~/work"));
  }
  // AgY has no such option; without a card nothing changes.
  assert.equal(cardDelivery("antigravity", "local", card, "질문").prompt, card + "\n\n---\n\n질문");
  assert.deepEqual(cardDelivery("claude", "ssh", undefined, "질문"), { args: [], prompt: "질문" });
});

test("ACP updates and error output become short progress lines", () => {
  assert.deepEqual(acpProgress({ sessionUpdate: "agent_thought_chunk" }), { activity: "생각하는 중" });
  assert.deepEqual(acpProgress({ sessionUpdate: "tool_call", title: "Read file" }), {
    activity: "도구 사용 중 · Read file",
  });
  assert.deepEqual(acpProgress({ sessionUpdate: "tool_call_update" }), {});
  // A used-up AgY quota arrives as the answer; it is a failure.
  assert.equal(
    antigravityLimit("\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 126h27m27s.\n"),
    "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 126h27m27s.",
  );
  assert.equal(antigravityLimit("The quota reached its limit in the test, so we retried."), undefined);
  // With a workspace, AgY's permission requests are granted once.
  assert.equal(
    permissionGrant([
      { optionId: "always", kind: "allow_always" },
      { optionId: "once", kind: "allow_once" },
      { optionId: "no", kind: "reject_once" },
    ]),
    "once",
  );
  assert.equal(permissionGrant([{ optionId: "no", kind: "reject_once" }]), undefined);
  const tail = outputTail(60);
  tail.add("x".repeat(100) + "\n");
  tail.add("\x1b[33mwarn\x1b[0m: first\r\n\nlast line\n");
  assert.equal(tail.last(), "warn: first · last line");
});

async function fakeCodex(directory: string, name: string, body: string) {
  const path = join(directory, name + ".mjs");
  await writeFile(
    path,
    `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(path + ".pid")}, String(process.pid));
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
process.stdin.resume();
process.stdin.on("end", () => {
${body}
});`,
  );
  return path;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function run(path: string, progress?: (event: CliProgress) => void) {
  const host = { id: "local", name: "local", kind: "local", codexPath: path } as HostConfig;
  return cliTextReply(
    host,
    undefined,
    { provider: "codex", cwd: "" },
    {},
    "question",
    AbortSignal.timeout(30000),
    "none",
    progress,
  );
}

test("a CLI run reports progress live, fails as soon as the CLI reports an error, and stops it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harbor-cli-progress-"));
  try {
    // Fails fast: the turn fails while the process would linger for a minute.
    const failing = await fakeCodex(
      directory,
      "failing",
      `out({ type: "thread.started" });
out({ type: "item.started", item: { type: "command_execution", command: "rg needle src" } });
out({ type: "error", message: "Reconnecting... 1/5" });
setTimeout(() => out({ type: "turn.failed", error: { message: "usage limit reached" } }), 50);
setTimeout(() => {}, 60000);`,
    );
    const events: CliProgress[] = [];
    const started = Date.now();
    await assert.rejects(run(failing, (e) => events.push(e)), /Codex 오류: usage limit reached/);
    assert.ok(Date.now() - started < 15000, "the run ended without waiting for the process");
    assert.deepEqual(events.slice(0, 3), [
      { activity: "시작함" },
      { activity: "명령 실행 중 · rg needle src", command: "rg needle src" },
      { warning: "Reconnecting... 1/5" },
    ]);
    const pid = Number(await readFile(failing + ".pid", "utf8"));
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(pid), false, "the CLI process was stopped");

    // An exit with only error output names the exit code and the last lines.
    const exiting = await fakeCodex(
      directory,
      "exiting",
      `process.stderr.write("\\x1b[31mError:\\x1b[0m not logged in\\nRun codex login\\n");
process.exit(3);`,
    );
    await assert.rejects(run(exiting), /오류로 끝났습니다\(종료 코드 3\): Error: not logged in · Run codex login/);

    // A character split between writes and a last line without a newline.
    const answering = await fakeCodex(
      directory,
      "answering",
      `const line = Buffer.from(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "한국어 답" } }) + "\\n");
const cut = line.indexOf(Buffer.from("한")) + 1;
process.stdout.write(line.subarray(0, cut));
setTimeout(() => {
  process.stdout.write(line.subarray(cut));
  process.stdout.write(JSON.stringify({ type: "turn.completed" }));
}, 30);`,
    );
    const reply = await run(answering);
    assert.equal(reply.text, "한국어 답");

    // A role card reaches Codex intact as its developer instructions.
    const echoing = await fakeCodex(
      directory,
      "echoing",
      `out({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(process.argv.slice(2)) } });
out({ type: "turn.completed" });`,
    );
    const card = '# Role card: moderator\n- "따옴표"와 \\ 역슬래시\n- 둘째 줄';
    const echoed = await cliTextReply(
      { id: "local", name: "local", kind: "local", codexPath: echoing } as HostConfig,
      undefined,
      { provider: "codex", cwd: "" },
      { instructions: card },
      "question",
      AbortSignal.timeout(30000),
    );
    const argv: string[] = JSON.parse(echoed.text);
    const instructions = argv.find((a) => a.startsWith("developer_instructions="))!;
    assert.equal(JSON.parse(instructions.slice("developer_instructions=".length)), card);
    assert.equal(argv.at(-1), "-", "the message still comes on stdin");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
