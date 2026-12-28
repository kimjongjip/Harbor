import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mobileFixture } from "../test/mobile-fixture";
import { endsInCompletion, submitMessage } from "./submit-message";
import { TerminalScreen } from "./terminal-screen";

const rule = "─".repeat(60);
type Enter = "send" | "newline" | "pick" | "ignore" | "dialog";
/** A CLI with an input box between two rules, drawn on a real screen. */
function cli(enters: Enter[], options: { bracketed?: boolean; lag?: number; typed?: string; band?: boolean } = {}) {
  const screen = new TerminalScreen();
  screen.resize(60, 12);
  const sent: string[] = [], writes: string[] = [];
  let box = options.typed ?? "", dialog = false;
  const draw = () => {
    // Codex where it knows the terminal's colours: a band instead of rules.
    const band = (line: string) => `\x1b[48;5;236m${line}\x1b[K\x1b[49m`;
    if (options.band) {
      const lines = dialog
        ? ["", "› 1. Yes, proceed (y)", "  2. No", ""]
        : ["", ...(box ? box.split("\n").map((line, i) => (i ? "  " : "› ") + line) : ["› \x1b[2mAsk Codex to do anything\x1b[22m"]), ""];
      const said = [band(""), band("› 앞에서 한 말"), band(""), "", "• 답"];
      screen.append(`\x1b[?25l\x1b[2J\x1b[H${[...said, ...lines.map(band), "  status"].join("\r\n")}` + (dialog ? "" : `\x1b[${said.length + lines.length - 1};3H\x1b[?25h`));
      return;
    }
    const body = dialog
      ? ["Allow this command?", "  1. Yes", "  2. No"]
      : [rule, ...(box ? box.split("\n").map((line, i) => (i ? "  " : "› ") + line) : ["› \x1b[2mAsk anything\x1b[0m"]), rule, "  status"];
    screen.append(`\x1b[2J\x1b[H${body.join("\r\n")}`);
  };
  if (options.bracketed !== false) screen.append("\x1b[?2004h");
  draw();
  const write = (data: string) => {
    writes.push(data);
    const act = () => {
      const paste = /^(?:\x1b\[200~)?([^\r]*?)(?:\x1b\[201~)?$/s.exec(data);
      if (paste) box += paste[1];
      else if (dialog) sent.push("ANSWERED THE DIALOG");
      else {
        const enter = enters.shift() ?? "send";
        if (enter === "newline") box += "\n";
        if (enter === "pick") box = box.replace(/:(\S*)$/, "$1 ");
        if (enter === "dialog") { box = ""; dialog = true; }
        if (enter === "send" && box) { sent.push(box.trim()); box = ""; }
      }
      draw();
    };
    if (options.lag) setTimeout(act, options.lag);
    else act();
  };
  const run = (text: string, more: Partial<Parameters<typeof submitMessage>[0]> = {}) =>
    submitMessage({ text, cli: true, bracketed: false, screen: () => screen.messageScreen(), write, check: () => {}, ...more });
  return { run, sent, write, writes, screen, enters: () => writes.filter((w) => w === "\r").length };
}

test("a message never becomes the answer in Codex's open question panel", async () => {
  const c = cli([]);
  const panel = (keys = "enter submit   ctrl+] skip   shift+→ main prompt") =>
    c.screen.append(`\x1b[2J\x1b[H• Queued follow-up inputs\r\n  색은요?\r\n  › 1. 빨강\r\n    2. Other\r\n\r\n  ${keys}`);
  panel();
  const write = (data: string) => {
    if (data === "\x1b[1;2C") c.write("");
    else c.write(data);
    c.writes[c.writes.length - 1] = data;
  };
  assert.equal(await c.run("다른 말", { write }), "sent");
  assert.deepEqual(c.writes, ["\x1b[1;2C", "\x1b[200~다른 말\x1b[201~", "\r"]);
  assert.deepEqual(c.sent, ["다른 말"]);
  // It does not close: nothing is written into it.
  panel();
  const writes: string[] = [];
  await assert.rejects(c.run("또 다른 말", { write: (data) => void writes.push(data) }), /질문 창/);
  assert.deepEqual(writes, ["\x1b[1;2C"]);
});

test("a message that leaves the input box gets exactly one Enter", async () => {
  const c = cli([]);
  assert.equal(await c.run("질문\n둘째 줄"), "sent");
  assert.deepEqual(c.sent, ["질문\n둘째 줄"]);
  assert.deepEqual(c.writes, ["\x1b[200~질문\n둘째 줄\x1b[201~", "\r"], "the screen knows bracketed paste even when the phone does not");
});

test("Codex's band of colour is its input box, and an approval drawn as one is not", async () => {
  const state = async (c: ReturnType<typeof cli>) => ({ ...(await c.screen.messageScreen())! });
  const c = cli(["newline"], { band: true });
  assert.equal((await state(c)).state, "empty");
  assert.equal(await c.screen.promptInput(), "empty");
  assert.equal(await c.run("질문\n둘째 줄"), "sent");
  assert.deepEqual(c.sent, ["질문\n둘째 줄"], "Enter is pressed again when the box still holds it");
  assert.equal(c.enters(), 2);
  c.write("적던 글");
  assert.deepEqual([(await state(c)).state, (await state(c)).text], ["draft", "적던 글"]);
  const asked = cli(["dialog"], { band: true, typed: "해 줘" });
  asked.write("\r");
  assert.equal(await asked.screen.promptInput(), "unknown");
});

for (const swallowed of ["newline", "pick", "ignore"] as const)
  test(`Enter is pressed again while the text stays in the box (${swallowed}); the text is written once`, async () => {
    const c = cli([swallowed]);
    assert.equal(await c.run("이 파일을 봐줘 :src"), "sent");
    assert.equal(c.sent.length, 1);
    assert.match(c.sent[0], /^이 파일을 봐줘/);
    assert.equal(c.enters(), 2);
    assert.equal(c.writes.length, 3);
  });

test("a text that never leaves the box is reported, after three Enters", async () => {
  const c = cli(["ignore", "ignore", "ignore", "ignore"]);
  assert.equal(await c.run("보내지지 않는 글"), "left");
  assert.equal(c.enters(), 3);
  assert.deepEqual(c.sent, []);
});

test("a dialog that opens after Enter is never answered by another Enter", async () => {
  const c = cli(["dialog"]);
  assert.equal(await c.run("/model"), "sent");
  assert.equal(c.enters(), 1);
  assert.deepEqual(c.sent, []);
});

test("a slow connection: Enter waits for the text and is not repeated early", async () => {
  const c = cli([], { lag: 500 });
  assert.equal(await c.run("느린 서버로 보내는 글"), "sent");
  assert.deepEqual(c.sent, ["느린 서버로 보내는 글"]);
  assert.equal(c.enters(), 1);
});

test("text already typed on the PC goes out together with the message", async () => {
  const c = cli(["newline"], { typed: "PC에서 쓰던 글 " });
  assert.equal(await c.run("휴대폰 글"), "sent");
  assert.deepEqual(c.sent, ["PC에서 쓰던 글 휴대폰 글"]);
});

test("losing control stops before the next Enter", async () => {
  const c = cli(["ignore"]);
  await assert.rejects(
    c.run("글", { check: () => { if (c.enters()) throw new Error("taken over"); } }),
    /taken over/,
  );
  assert.equal(c.enters(), 1);
});

test("a shell or a screen that cannot be read gets one Enter, as before", async () => {
  const shell = cli(["ignore"]);
  assert.equal(await shell.run("ls $HOME", { cli: false }), "sent");
  assert.deepEqual(shell.writes, ["\x1b[200~ls $HOME\x1b[201~", "\r"]);
  const blind = cli(["ignore"]);
  assert.equal(await blind.run("글", { screen: async () => undefined, bracketed: true }), "sent");
  assert.deepEqual(blind.writes, ["\x1b[200~글\x1b[201~", "\r"]);
});

test("several lines need a program that accepts a paste", async () => {
  const c = cli([], { bracketed: false });
  await assert.rejects(c.run("첫 줄\n둘째 줄"), /여러 줄/);
  assert.deepEqual(c.writes, []);
  assert.equal(await c.run("한 줄"), "sent");
  assert.deepEqual(c.writes, ["한 줄", "\r"]);
});

test("a final @file, $name or backslash is closed with a space", async () => {
  for (const text of ["봐줘 @src", "@", "변수 $s", "C:\\work\\", "(@src/a.ts"]) assert.ok(endsInCompletion(text), text);
  for (const text of ["봐줘 @src 폴더", "질문", "/status", "C:\\work", "a@b.com 으로"]) assert.ok(!endsInCompletion(text), text);
  const c = cli([]);
  await c.run("이 파일 봐줘 @src");
  assert.equal(c.writes[0], "\x1b[200~이 파일 봐줘 @src \x1b[201~");
  assert.deepEqual(c.sent, ["이 파일 봐줘 @src"]);
});

test("the gateway confirms on the backend's screen and tells the phone when the text stayed", async () => {
  const f = await mobileFixture();
  try {
    const cookie = await f.pair();
    for (const [enters, left, presses] of [[["ignore"], undefined, 2], [["ignore", "ignore", "ignore"], true, 3]] as const) {
      const c = cli([...enters]);
      const start = f.writes.length, write = f.operations.write;
      f.operations.write = (id, data) => { write(id, data); c.write(data); };
      f.operations.messageScreen = () => c.screen.messageScreen();
      const input = { requestId: randomUUID(), runtimeId: f.state.runtimeId, terminalId: f.id, sessionId: "native-fixture", text: "휴대폰 글", submit: true, bracketed: false };
      const response = await f.http("/mobile-api/input", input, { cookie });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).left, left);
      assert.deepEqual(f.writes.slice(start), ["\x1b[200~휴대폰 글\x1b[201~", ...Array(presses).fill("\r")]);
      const again = await (await f.http("/mobile-api/input", input, { cookie })).json();
      assert.deepEqual([again.duplicate, again.left], [true, left], "a repeated request gets the same answer and writes nothing");
      assert.equal(f.writes.length, start + 1 + presses);
      f.operations.write = write;
    }
  } finally { await f.close(); }
});
