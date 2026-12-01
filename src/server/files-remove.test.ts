import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import type { HostConfig } from "../shared/types.js";
import { Files } from "./files.js";

// Synthetic folders under the repository cache only; never the user's files.
async function fixture(t: any) {
  const root = resolve(".cache/files-remove-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "run-"));
  t.after(async () => {
    assert.ok(resolve(dir).startsWith(root + sep));
    await rm(dir, { recursive: true, force: true });
  });
  const host = { id: "local", name: "Local", kind: "local", defaultCwd: dir } as HostConfig;
  return { dir, host, files: new Files(() => undefined) };
}

test("delete removes a file, and a folder with its contents, without following links", async (t) => {
  const { dir, host, files } = await fixture(t);
  await writeFile(join(dir, "single.txt"), "x");
  await files.remove(host, join(dir, "single.txt"));
  assert.equal(existsSync(join(dir, "single.txt")), false);
  // A link inside the deleted folder must not take its target with it.
  const outside = join(dir, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep.txt"), "keep");
  const folder = join(dir, "lab", "nested folder");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "한글.txt"), "y");
  await symlink(outside, join(dir, "lab", "link-to-outside"), "junction");
  await files.remove(host, join(dir, "lab"));
  assert.equal(existsSync(join(dir, "lab")), false);
  assert.equal(await readFile(join(outside, "keep.txt"), "utf8"), "keep");
  // Deleting a link removes the link only.
  await symlink(outside, join(dir, "link"), "junction");
  await files.remove(host, join(dir, "link"));
  assert.equal(existsSync(join(dir, "link")), false);
  assert.equal(existsSync(join(outside, "keep.txt")), true);
});

test("a filesystem root and the home folder are never deleted or archived", async (t) => {
  const { host, files } = await fixture(t);
  for (const target of [parse(process.cwd()).root, homedir(), homedir() + sep]) {
    await assert.rejects(files.remove(host, target), /삭제하거나 내려받을 수 없습니다/);
    await assert.rejects(files.downloadFolder(host, target), /삭제하거나 내려받을 수 없습니다/);
  }
  await assert.rejects(files.remove(host, "relative/path"), /절대 경로/);
});

test("a folder downloads as one archive and a file is refused", async (t) => {
  const { dir, host, files } = await fixture(t);
  await mkdir(join(dir, "lab", "sub folder"), { recursive: true });
  await writeFile(join(dir, "lab", "a.txt"), "hello");
  await writeFile(join(dir, "lab", "sub folder", "b.txt"), "world");
  const archive = await files.downloadFolder(host, join(dir, "lab"));
  const chunks: Buffer[] = [];
  for await (const chunk of archive.stream) chunks.push(Buffer.from(chunk));
  const data = Buffer.concat(chunks);
  if (process.platform === "win32") {
    assert.equal(archive.name, "lab.zip");
    assert.equal(data.subarray(0, 4).toString("binary"), "PK\x03\x04");
    for (const name of ["lab/a.txt", "lab/sub folder/b.txt"])
      assert.ok(data.includes(Buffer.from(name)), name);
  } else {
    assert.equal(archive.name, "lab.tar.gz");
    assert.equal(data[0], 0x1f);
  }
  await assert.rejects(
    files.downloadFolder(host, join(dir, "lab", "a.txt")),
    /폴더를 선택해/,
  );
});
