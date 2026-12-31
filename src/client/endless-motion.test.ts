import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/** Seen for a moment, while something loads. */
const short = ["spin", "ide-spin", "skill-spin", "quota-spin", "update-spin", "download-sweep"];

test("what moves as long as an AI works changes in a few steps, not with every frame", () => {
  // One smooth mark on the page has the whole window drawn sixty times a second.
  const smooth: string[] = [];
  for (const file of readdirSync("src/client", { recursive: true, encoding: "utf8" })) {
    if (/(?<!\.test)\.tsx?$/.test(file))
      for (const [line] of readFileSync(join("src/client", file), "utf8").matchAll(
        // One of SVG's own is drawn with every frame, whatever its steps are.
        /.*(?:animation.*\binfinite\b(?!.*steps\()|iterations:\s*Infinity|repeatCount=.?.?indefinite).*/g,
      ))
        smooth.push(`${file}: ${line.trim()}`);
    if (!file.endsWith(".css")) continue;
    for (const [rule, name] of readFileSync(join("src/client", file), "utf8").matchAll(
      /animation(?:-iteration-count)?:\s*([\w-]+)[^;]*infinite[^;]*;/g,
    ))
      if (!short.includes(name) && !rule.includes("steps(")) smooth.push(`${file}: ${rule}`);
  }
  assert.deepEqual(smooth, []);
});
