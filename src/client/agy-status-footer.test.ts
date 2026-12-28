import test from "node:test";
import assert from "node:assert/strict";
import {
  agyBusyHint,
  agyQueuedStart,
  agyStatusFooter,
} from "../shared/agy-status-footer";

const rule = "─".repeat(100);
// Rows as AgY 1.5.20 paints them after a prompt is sent while it is working.
const queuedScreen = [
  "> Use your tools to read each .txt file in this folder one at a time.",
  "",
  "● Ran (Get-ChildItem -Filter *.txt -Name | Sort-Object) (ctrl+o to expand)",
  "⣾  Running command... 3s",
  "└ Tip: Use /fork to branch the conversation from an earlier point.",
  "▸ After that, add one final line that says DONE. (alt+m to send immediately)",
  rule,
  ">",
  rule,
  "  Press up to edit queued messages                                       auto · Gemini 4 Neon · high",
];

test("the AgY footer keeps its settings whatever hint precedes them", () => {
  assert.deepEqual(agyStatusFooter(queuedScreen), {
    start: 9,
    hint: "Press up to edit queued messages",
    mode: "auto",
    model: "Gemini 4 Neon",
    effort: "high",
    extra: undefined,
  });
  for (const hint of ["esc to cancel", "? for shortcuts"])
    assert.equal(
      agyStatusFooter([rule, ">", rule, `${hint}          auto · Gemini 4 Neon · high`])?.hint,
      hint,
    );
  // A narrow terminal wraps the effort onto its own row.
  assert.equal(
    agyStatusFooter([rule, ">", rule, "esc to cancel    auto · Gemini 4 Carbon ·", "high"])?.effort,
    "high",
  );
  assert.equal(agyStatusFooter([rule, ">", rule, "auto · Gemini 4 · medium"])?.hint, undefined);
  assert.equal(agyStatusFooter([rule, ">", rule, "Press up to edit queued messages"]), undefined);
});

test("the ask-first mode's footer has no mode label and is still the footer", () => {
  // Seen on SSH tmux: the hint, a wide gap, then "model · effort".
  assert.deepEqual(
    agyStatusFooter([rule, ">", rule, "esc to cancel                                Gemini 4 Carbon · high"]),
    { start: 3, hint: "esc to cancel", mode: undefined, model: "Gemini 4 Carbon", effort: "high", extra: undefined },
  );
  // A narrower terminal wraps the effort onto its own row.
  assert.equal(
    agyStatusFooter([rule, ">", rule, "esc to cancel           Gemini 4 Carbon ·", "high"])?.model,
    "Gemini 4 Carbon",
  );
  assert.equal(agyStatusFooter([rule, ">", rule, "Gemini 4 Carbon · xhigh"])?.hint, undefined);
  // Ordinary rows with a middle dot are not settings.
  for (const row of ["esc to cancel        see notes · later", "Done · 3 files", "? for shortcuts"])
    assert.equal(agyStatusFooter([rule, ">", rule, row]), undefined, row);
});

test("queued prompts count as AgY still working", () => {
  assert.equal(agyBusyHint("esc to cancel"), true);
  assert.equal(agyBusyHint("Press up to edit queued messages"), true);
  assert.equal(agyBusyHint("? for shortcuts"), false);
  assert.equal(agyBusyHint(undefined), false);
});

test("the reader starts at AgY's queued prompts, not just its editor", () => {
  assert.equal(agyQueuedStart(queuedScreen, 6, 0), 5);
  // A long queued prompt wraps, and several prompts can wait in order.
  const wrapped = [
    "⣾  Reading file...",
    "▸ first queued prompt (alt+m to send immediately)",
    "▸ a second, longer queued prompt that wraps onto the next row (alt+m to send",
    "  immediately)",
    rule,
    ">",
  ];
  assert.equal(agyQueuedStart(wrapped, 4, 0), 1);
  // A folded thought or any row without the queue hint stays out of the input.
  const thought = ["▸ Thought for 8s, 474 tokens", "", "  DONE", "", rule, ">"];
  assert.equal(agyQueuedStart(thought, 4, 0), 4);
  assert.equal(agyQueuedStart(queuedScreen, 6, 6), 6, "the scan stops at the viewport floor");
});
