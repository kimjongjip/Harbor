import assert from "node:assert/strict";
import test from "node:test";
import {
  attributeGpu,
  gpuByIndex,
  gpuProbeScript,
  hostsInCommand,
  parseGpuProbe,
  sshTargets,
  type GpuTurn,
} from "./gpu-usage.js";

test("ssh destinations are read from the commands a CLI runs", () => {
  // Codex wraps commands in a shell; sshpass and timeout come first.
  assert.deepEqual(
    sshTargets(
      `/bin/bash -lc "sshpass -e ssh -o StrictHostKeyChecking=no -p 2222 me@192.0.2.9 'cd x; CUDA_VISIBLE_DEVICES=0 python a.py'"`,
    ),
    [{ user: "me", host: "192.0.2.9", port: 2222 }],
  );
  assert.deepEqual(sshTargets("ssh gpu1 nvidia-smi && ssh-keygen -l"), [{ host: "gpu1" }]);
  assert.deepEqual(sshTargets("timeout 60 ssh -i ~/.ssh/k -l bob box.lan 'x'"), [
    { user: "bob", host: "box.lan" },
  ]);
  assert.deepEqual(sshTargets("ssh ssh://u@h:2222 ls"), [{ user: "u", host: "h", port: 2222 }]);
  // ssh as rsync's transport has no destination of its own; sshpass alone is not ssh.
  assert.deepEqual(sshTargets('rsync -e "ssh -p 22" a b:/x'), []);
  assert.deepEqual(sshTargets("sshpass -V; echo ssh"), []);
});

test("a command's ssh destination maps to the Harbor servers it names", () => {
  const hosts = [
    { id: "gpu1", kind: "ssh" as const, name: "Gpu1", address: "192.0.2.9", port: 2222, username: "me" },
    { id: "web", kind: "ssh" as const, name: "Web", address: "192.0.2.9", port: 22, username: "me" },
    { id: "local", kind: "local" as const, name: "이 컴퓨터", address: "", port: 22, username: "" },
  ];
  assert.deepEqual(hostsInCommand("ssh -p 2222 me@192.0.2.9 nvidia-smi", hosts), ["gpu1"]);
  // By the server's name, as an ssh alias usually is.
  assert.deepEqual(hostsInCommand("ssh gpu1 'python a.py'", hosts), ["gpu1"]);
  // Without a port both servers on that address may be meant.
  assert.deepEqual(hostsInCommand("ssh 192.0.2.9 ls", hosts), ["gpu1", "web"]);
  assert.deepEqual(hostsInCommand("ssh -p 2222 other@192.0.2.9 ls", hosts), []);
  assert.deepEqual(hostsInCommand("python a.py", hosts), []);
});

test("GPU processes go to the turn that started them, across clocks and parallel turns", () => {
  const local = 1_000_000_000_000;
  const turns: GpuTurn[] = [
    { key: "a", started: local - 60_000, touches: new Map([["gpu1", local - 50_000]]) },
    { key: "b", started: local - 60_000, touches: new Map([["gpu1", local - 20_000]]) },
    { key: "c", started: local - 60_000, touches: new Map([["other", local - 20_000]]) },
  ];
  // The server's clock is ten minutes behind Harbor's.
  const now = (local - 600_000) / 1000;
  const at = (msAgo: number) => now - msAgo / 1000;
  const owners = attributeGpu(
    "gpu1",
    {
      now,
      jobs: [
        { pid: 1, gpu: 0, memoryMiB: 100, startedAt: at(45_000) }, // after a connected, before b
        { pid: 2, gpu: 1, memoryMiB: 200, startedAt: at(10_000) }, // after b connected
        { pid: 3, gpu: 2, memoryMiB: 300, startedAt: at(3_600_000) }, // before any turn
      ],
    },
    turns,
    local,
  );
  assert.deepEqual(owners.get("a")?.map((j) => j.pid), [1]);
  assert.deepEqual(owners.get("b")?.map((j) => j.pid), [2]);
  assert.equal(owners.get("c"), undefined, "a turn that never reached the server gets nothing");
  assert.equal([...owners.values()].flat().some((j) => j.pid === 3), false);
});

test("a server's answer is checked, and one GPU's processes are added up", () => {
  assert.equal(parseGpuProbe("not json"), undefined);
  assert.equal(parseGpuProbe('{"jobs":[]}'), undefined);
  const probe = parseGpuProbe(
    'warning\n{"now":10,"jobs":[{"pid":1,"gpu":3,"memoryMiB":512.4,"task":"python a.py","startedAt":5},{"pid":"x","gpu":1,"startedAt":1},{"pid":2,"gpu":3,"memoryMiB":100,"task":"python b.py","startedAt":6}]}',
  )!;
  assert.equal(probe.jobs.length, 2);
  assert.deepEqual(gpuByIndex("gpu1", "Gpu1", probe.jobs), [
    { hostId: "gpu1", host: "Gpu1", gpu: 3, memoryMiB: 612, task: "python a.py, python b.py" },
  ]);
  // The script runs as python3 -c through a quoted, single-line exec.
  assert.doesNotMatch(gpuProbeScript, /[^\x00-\x7f]/);
  assert.match(gpuProbeScript, /st_uid!=uid/, "only the user's own processes");
  assert.doesNotMatch(gpuProbeScript, /'args':|' '\.join\(args\)/, "never the arguments");
});
