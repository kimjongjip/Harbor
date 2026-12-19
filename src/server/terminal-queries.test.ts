import test from "node:test";
import assert from "node:assert/strict";
import { ConsoleQueryResponder } from "./terminal-queries.js";

test("ConPTY's identity query and Codex's paste-mode queries are answered in order and removed", () => {
  const responder = new ConsoleQueryResponder();
  // ConPTY's startup bytes, then Codex enabling bracketed paste and asking.
  const startup = responder.consume("\x1b[1t\x1b[c\x1b[?1004h\x1b[?9001h");
  assert.equal(startup.output, "\x1b[1t\x1b[?1004h\x1b[?9001h");
  assert.deepEqual(startup.replies, ["\x1b[?1;2c"]);
  const probe = responder.consume("\x1b[?2004h\x1b[?2004$p\x1b[?9001$p\x1b[?2026h");
  assert.equal(probe.output, "\x1b[?2004h\x1b[?2026h");
  assert.deepEqual(probe.replies, ["\x1b[?2004;1$y", "\x1b[?9001;2$y"]);
});

test("bracketed paste is reported from the switches the program sent, including combined ones", () => {
  const responder = new ConsoleQueryResponder();
  assert.deepEqual(responder.consume("\x1b[?2004$p").replies, ["\x1b[?2004;2$y"]);
  responder.consume("\x1b[?1000;2004h");
  assert.deepEqual(responder.consume("\x1b[?2004$p").replies, ["\x1b[?2004;1$y"]);
  responder.consume("\x1b[?2004l");
  assert.deepEqual(responder.consume("\x1b[0c\x1b[?2004$p").replies, ["\x1b[?1;2c", "\x1b[?2004;2$y"]);
});

test("a query split across output chunks is still answered once", () => {
  const responder = new ConsoleQueryResponder();
  const parts = ["text\x1b", "[?90", "01", "$p after"];
  const results = parts.map((part) => responder.consume(part));
  assert.equal(results.map((r) => r.output).join(""), "text after");
  assert.deepEqual(results.flatMap((r) => r.replies), ["\x1b[?9001;2$y"]);
});

test("other sequences, other queries and string payloads pass through byte for byte", () => {
  const responder = new ConsoleQueryResponder();
  const passthrough = [
    "plain 한글 text\r\n",
    "\x1b[31mred\x1b[0m\x1b[2J\x1b[10;20H",
    "\x1b[>c\x1b[=c\x1b[?u\x1b[?2026$p\x1b[6n", // other identity and mode queries stay for the viewer
    "\x1b]0;title with \x1b[c inside\x07",
    "\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\",
    "\x1bPq#0;2;0;0;0\x1b[c-sixel-ish\x1b\\", // DCS payload containing ESC [ c
    "\x1b_apc \x1b[?9001$p payload\x1b\\",
    "\x1b\x1b[c",
  ];
  const result = responder.consume(passthrough.slice(0, -1).join(""));
  assert.equal(result.output, passthrough.slice(0, -1).join(""));
  assert.deepEqual(result.replies, []);
  // ESC ESC: the lone first ESC passes, the query after it is answered.
  const doubled = responder.consume(passthrough.at(-1)!);
  assert.equal(doubled.output, "\x1b");
  assert.deepEqual(doubled.replies, ["\x1b[?1;2c"]);
});

test("a broken sequence is kept and the next query still works; flush returns what is held", () => {
  const responder = new ConsoleQueryResponder();
  const result = responder.consume("\x1b[12\x1b[c\x1b[?20");
  assert.equal(result.output, "\x1b[12");
  assert.deepEqual(result.replies, ["\x1b[?1;2c"]);
  assert.equal(responder.flush(), "\x1b[?20");
  assert.deepEqual(responder.consume("04$p").replies, []);
});
