import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { staleForwardScript } from "./durable-ssh.js";

const shell =
  spawnSync("sh", ["-c", "echo ok"], { encoding: "utf8" }).stdout?.trim() ===
  "ok";
const socket = "harbor-0123456789abcdef0123456789abcdef";

test(
  "only this terminal's own earlier sshd connection is reported as holding its port",
  { skip: !shell },
  () => {
    const root = resolve(".cache/durable-session-tests");
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, "stale-forward-"));
    try {
      const proc = join(directory, "proc");
      const process = (
        pid: number,
        comm: string,
        ppid: number,
        args: string[],
      ) => {
        mkdirSync(join(proc, String(pid)), { recursive: true });
        writeFileSync(join(proc, String(pid), "comm"), comm + "\n");
        writeFileSync(
          join(proc, String(pid), "status"),
          `Name:\t${comm}\nState:\tS (sleeping)\nPPid:\t${ppid}\n`,
        );
        writeFileSync(
          join(proc, String(pid), "cmdline"),
          args.join("\0") + "\0",
        );
      };
      // Earlier connection, tmux client renamed itself (process title).
      process(100, "sshd", 99, ["sshd: fixture@notty"]);
      process(101, "tmux: client", 100, [
        `tmux: client (/tmp/tmux-1000/${socket})`,
      ]);
      // Earlier connection on newer OpenSSH, tmux client kept its arguments.
      process(400, "sshd-session", 99, ["sshd-session: fixture@notty"]);
      process(401, "tmux", 400, [
        "tmux",
        "-L",
        socket,
        "-f",
        "/dev/null",
        "attach-session",
        "-t",
        "=h-fixture:",
      ]);
      // Another terminal's connection: a different socket.
      process(200, "sshd", 99, ["sshd: fixture@notty"]);
      process(201, "tmux: client", 200, [
        "tmux: client (/tmp/tmux-1000/harbor-ffffffffffffffffffffffffffffffff)",
      ]);
      // Not sshd, even with a matching child.
      process(300, "python3", 1, ["python3", "-m", "http.server"]);
      process(301, "tmux", 300, ["tmux", "-L", socket, "attach-session"]);
      // A grandchild never counts; only direct children of the listener.
      process(500, "sshd", 99, ["sshd: fixture@notty"]);
      process(501, "bash", 500, ["bash"]);
      process(502, "tmux", 501, ["tmux", "-L", socket, "attach-session"]);

      const bin = join(directory, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "ss"),
        [
          "#!/bin/sh",
          `printf '%s\\n' "$*" >> '${join(directory, "ss-args").replaceAll("\\", "/")}'`,
          "echo 'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process'",
          ...[100, 400, 200, 300, 500].map(
            (pid) =>
              `echo 'LISTEN 0 128 127.0.0.1:43123 0.0.0.0:* users:(("x",pid=${pid},fd=9))'`,
          ),
        ].join("\n") + "\n",
      );
      chmodSync(join(bin, "ss"), 0o755);

      const result = spawnSync("sh", ["-s"], {
        input: staleForwardScript(
          { socket },
          43123,
          proc.replaceAll("\\", "/"),
        ),
        encoding: "utf8",
        env: {
          ...globalThis.process.env,
          PATH: `${bin}${globalThis.process.platform === "win32" ? ";" : ":"}${globalThis.process.env.PATH}`,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(
        result.stdout.trim().split("\n").sort(),
        ["stale 100", "stale 400"],
      );
      assert.match(
        spawnSync("sh", ["-c", `cat '${join(directory, "ss-args").replaceAll("\\", "/")}'`], {
          encoding: "utf8",
        }).stdout,
        /-ltnp sport = :43123/,
      );
    } finally {
      assert.ok(directory.startsWith(root + sep));
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("the script names nothing when ss is missing or nothing listens", { skip: !shell }, () => {
  const root = resolve(".cache/durable-session-tests");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "stale-forward-"));
  try {
    for (const body of ["exit 127", "echo 'State  Recv-Q Send-Q Local Address:Port'"]) {
      writeFileSync(join(directory, "ss"), `#!/bin/sh\n${body}\n`);
      chmodSync(join(directory, "ss"), 0o755);
      const result = spawnSync("sh", ["-s"], {
        input: staleForwardScript({ socket }, 43123, "/nonexistent-proc"),
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${directory}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "", body);
    }
  } finally {
    assert.ok(directory.startsWith(root + sep));
    rmSync(directory, { recursive: true, force: true });
  }
});
