import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HostConfig } from "../shared/types.js";
import { noteFileExists, probeNoteFolder } from "./note-probe.js";

const bash =
  process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
const unix = (value: string) =>
  value
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, (_, letter: string) => `/${letter.toLowerCase()}`);
const host = { id: "fixture", kind: "ssh" } as HostConfig;

test(
  "a server whose login script prints text is still read correctly",
  { skip: !existsSync(bash) },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "harbor-note-probe-"));
    try {
      const home = unix(directory);
      const remote = async (_host: HostConfig, _command: string, input: string) => {
        const run = spawnSync(bash, ["--noprofile", "--norc"], {
          input: `echo "Welcome /opt/banner"; echo missing\n${input}`,
          env: { ...process.env, HOME: home, GIT_CEILING_DIRECTORIES: home },
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
        });
        if (run.status) throw new Error(run.stderr);
        return run.stdout;
      };
      assert.deepEqual(await probeNoteFolder(host, home, remote), { home });
      await assert.rejects(probeNoteFolder(host, `${home}/gone`, remote));
      writeFileSync(join(directory, "result.json"), "{}");
      assert.equal(await noteFileExists(host, "result.json", home, remote), "found");
      assert.equal(await noteFileExists(host, "~/result.json", home, remote), "found");
      assert.equal(await noteFileExists(host, `${home}/none`, home, remote), "missing");
      assert.equal(
        await noteFileExists(host, "result.json", home, async () => "Welcome\n"),
        undefined,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
