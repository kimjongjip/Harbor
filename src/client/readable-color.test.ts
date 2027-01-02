import assert from "node:assert/strict";
import { test } from "node:test";
import headless from "@xterm/headless";
import { nativeRow, terminalContentEnd } from "./mobile/terminal-flow.js";
import { readableColor } from "./readable-color.js";

const channels = (color: string) =>
  color.startsWith("#")
    ? [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))
    : color.match(/\d+/g)!.map(Number);
function contrast(a: string, b: string) {
  const [high, low] = [a, b]
    .map((color) =>
      channels(color)
        .map((c) => c / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0),
    )
    .sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test("pale letters for a dark screen can be read on a light one, and the other way round", () => {
  for (const [paper, letters] of [
    ["#fffdf7", ["#ffffaf", "#d7ff87", "#ffd7af", "rgb(255,255,255)"]],
    ["#ffffff", ["#e5e510", "rgb(215,175,95)"]],
    ["#1b1d22", ["#20242c", "#0000ee", "rgb(8,8,8)"]],
    ["#777777", ["#888888", "#666666"]],
  ] as const)
    for (const letter of letters) {
      const shown = readableColor(letter, paper);
      assert.ok(contrast(letter, paper) < 4.5, `${letter} was the trouble`);
      assert.ok(
        contrast(shown, paper) >= (paper === "#777777" ? 4 : 4.5),
        `${letter} on ${paper} is ${shown}`,
      );
    }
  // Yellow stays yellow.
  const [red, green, blue] = channels(readableColor("#ffffaf", "#fffdf7"));
  assert.ok(red === green && green > blue);
});

test("a colour that can be read, or is no colour, stays as it is", () => {
  assert.equal(readableColor("#267348", "#fffdf7"), "#267348");
  assert.equal(readableColor("rgb(95,0,0)", "#ffffff"), "rgb(95,0,0)");
  assert.equal(readableColor("currentColor", "#ffffff"), "currentColor");
});

test("a CLI's status line made for a dark screen is drawn for the theme in use", async () => {
  const term = new headless.Terminal({ cols: 60, rows: 4, allowProposedApi: true });
  try {
    await new Promise<void>((done) =>
      term.write(
        "\x1b[38;2;255;255;175mmodel\x1b[0m \x1b[38;5;229m───\x1b[0m\r\n\x1b[48;2;40;40;40mprompt\x1b[0m",
        done,
      ),
    );
    const theme = { foreground: "#20242c", background: "#fffdf7" };
    const row = (at: number) => nativeRow(term.buffer.active.getLine(at) as never, 60, 0, theme);
    const word = (at: number, text: string) => row(at).find((run) => run.text.includes(text))!.style;
    assert.ok(contrast(String(word(0, "model").color), "#fffdf7") >= 4.5);
    assert.equal(word(0, "─").color, "rgb(255,255,175)", "a line is a drawing and keeps its colour");
    const prompt = word(1, "prompt");
    assert.equal(prompt.backgroundColor, "#282828");
    assert.ok(contrast(String(prompt.color), "#282828") >= 4.5);
  } finally {
    term.dispose();
  }
});

test("Codex's input is shown as the whole block that it paints, in one colour", async () => {
  const band = "\x1b[48;2;238;238;238m",
    hint = `${band}\x1b[K\r\n${band}› \x1b[2mAsk Codex to do anything\x1b[22m\x1b[K\r\n${band}\x1b[K\x1b[0m`,
    theme = { foreground: "#20242c", background: "#fffdf7" };
  const open = async (text: string) => {
    const term = new headless.Terminal({ cols: 60, rows: 12, allowProposedApi: true });
    await new Promise<void>((done) => term.write(text, done));
    return term;
  };
  // Nothing below it, as where Codex shows no status line: its foot is there.
  const bare = await open(`● An answer\r\n\r\n${hint}\x1b[4;3H`),
    status = await open(`● An answer\r\n\r\n${hint}\r\n  gpt-6 · /fixture\x1b[4;3H`),
    plain = await open("● An answer\r\n\r\n› \r\n\r\n\x1b[3;3H");
  try {
    assert.equal(terminalContentEnd(bare.buffer.active as never), 5);
    assert.equal(terminalContentEnd(status.buffer.active as never), 6);
    assert.equal(terminalContentEnd(plain.buffer.active as never), 3);
    const runs = nativeRow(bare.buffer.active.getLine(3) as never, 60, 0, theme),
      faint = runs.find((run) => run.text.includes("Ask"))!.style;
    assert.deepEqual([...new Set(runs.map((run) => run.style.backgroundColor))], ["#eeeeee"]);
    // Opacity would let the page through.
    assert.ok(runs.every((run) => run.style.opacity === undefined));
    assert.ok(contrast(String(faint.color), "#eeeeee") < contrast("#20242c", "#eeeeee"));
    const beside = await open("\x1b[2mfaint\x1b[0m");
    assert.equal(nativeRow(beside.buffer.active.getLine(0) as never, 60, 0, theme)[0].style.opacity, 0.65);
    beside.dispose();
  } finally {
    for (const term of [bare, status, plain]) term.dispose();
  }
});
