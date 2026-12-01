import test from "node:test";
import assert from "node:assert/strict";
import type { FileEntry } from "../shared/types";
import { completion, pathQuery, rankEntries } from "./path-suggest";

const entry = (
  name: string,
  kind: FileEntry["kind"] = "directory",
  dir = "/home/jongjip",
): FileEntry => ({
  name,
  path: `${dir}/${name}`,
  kind,
  size: 0,
  modifiedAt: 0,
  mode: 0,
});

test("a partial path lists its folder and matches the last part", () => {
  assert.deepEqual(pathQuery("/home/jongjip/lab"), { dir: "/home/jongjip", prefix: "lab" });
  assert.deepEqual(pathQuery("/home/jongjip/"), { dir: "/home/jongjip", prefix: "" });
  assert.deepEqual(pathQuery("/ho"), { dir: "/", prefix: "ho" });
  assert.deepEqual(pathQuery("~/la"), { dir: "~", prefix: "la" });
  // A bare name or relative path looks in the folder on screen.
  assert.deepEqual(pathQuery("notes", "/home/jongjip/LP6"), { dir: "/home/jongjip/LP6", prefix: "notes" });
  assert.deepEqual(pathQuery("docs/re", "/home/jongjip/LP6/"), { dir: "/home/jongjip/LP6/docs", prefix: "re" });
  assert.equal(pathQuery("notes"), null);
  assert.equal(pathQuery("   "), null);
  // Windows paths on this computer.
  assert.deepEqual(pathQuery("D:\\work\\pro"), { dir: "D:\\work", prefix: "pro" });
  assert.deepEqual(pathQuery("C:\\"), { dir: "C:\\", prefix: "" });
  assert.deepEqual(pathQuery("Doc", "D:\\work\\lab"), { dir: "D:\\work\\lab", prefix: "Doc" });
  assert.deepEqual(pathQuery("sub\\Doc", "D:\\work\\lab"), { dir: "D:\\work\\lab\\sub", prefix: "Doc" });
});

test("names starting with the text come first, then names containing it", () => {
  const entries = [
    entry("my-lab"),
    entry("Lab2"),
    entry("lab"),
    entry("lab-notes.md", "file"),
    entry(".lab-cache"),
    entry("other"),
  ];
  assert.deepEqual(
    rankEntries(entries, "lab").map((item) => item.name),
    ["lab", "Lab2", "lab-notes.md", "my-lab"],
  );
  assert.deepEqual(
    rankEntries(entries, "").map((item) => item.name),
    ["lab", "Lab2", "my-lab", "other", "lab-notes.md"],
    "an empty name lists the folder, hidden entries excluded",
  );
  assert.deepEqual(rankEntries(entries, ".l").map((item) => item.name), [".lab-cache"]);
  assert.equal(rankEntries(Array.from({ length: 80 }, (_, i) => entry(`lab${i}`)), "lab").length, 50);
});

test("completing a folder continues into it", () => {
  assert.equal(completion(entry("lab")), "/home/jongjip/lab/");
  assert.equal(completion(entry("notes.md", "file")), "/home/jongjip/notes.md");
  assert.equal(
    completion({ ...entry("Docs"), path: "D:\\work\\Docs" }),
    "D:\\work\\Docs\\",
  );
});
