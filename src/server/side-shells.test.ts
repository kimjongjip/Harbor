import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import ssh2, { type Client, type Connection, type ServerChannel } from "ssh2";
import { Terminals } from "./terminals.js";
import { SideShells } from "./side-shells.js";
import { remoteStartFolder, remoteTerminalCommand } from "./terminal-shell.js";
import type { HostConfig, TerminalInfo } from "../shared/types.js";

const host: HostConfig = {
  id: "side-shell-fixture",
  name: "Side shell fixture",
  kind: "ssh",
  address: "fixture.invalid",
  username: "fixture",
  port: 22,
  identityFile: "",
  codexPath: "codex",
  defaultCwd: "/unused",
  mode: "auto",
  color: "#123456",
  createdAt: 0,
  // An AI approval setting must not stop a plain shell from opening.
  cliApprovalMode: "full-access",
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await pause(30);
  }
  throw Error("side shell fixture condition timed out");
}
async function fixture() {
  const privateKey = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  }).privateKey.export({ type: "pkcs1", format: "pem" });
  const peers = new Set<Connection>();
  const commands: string[] = [],
    inputs: string[] = [];
  const shells: ServerChannel[] = [];
  const server = new ssh2.Server({ hostKeys: [privateKey] }, (peer) => {
    peers.add(peer);
    peer.on("error", () => undefined);
    peer.on("close", () => peers.delete(peer));
    peer.on("authentication", (context) => context.accept());
    peer.on("request", (accept) => accept?.());
    peer.on("session", (accept) => {
      const session = accept();
      session.on("pty", (accept) => accept?.());
      session.on("window-change", (accept) => accept?.());
      session.on("exec", (accept, _reject, { command }) => {
        commands.push(command);
        const shell = accept();
        shells.push(shell);
        shell.on("error", () => undefined);
        shell.on("data", (data: Buffer) => inputs.push(data.toString()));
        shell.write("SIDE_SHELL_READY\r\n");
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const connect = async () =>
    new Promise<Client>((resolve, reject) => {
      const client = new ssh2.Client();
      client.on("error", reject);
      client.once("ready", () => resolve(client));
      client.connect({
        host: "127.0.0.1",
        port,
        username: "fixture",
        password: "synthetic-fixture",
        hostVerifier: () => true,
      });
    });
  return {
    connect,
    commands,
    inputs,
    exit(index: number, code: number) {
      shells[index].exit(code);
      shells[index].end();
    },
    async cleanup() {
      for (const peer of peers) peer.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
const parentTerminal = (cwd = "/srv/project one"): TerminalInfo => ({
  id: "4a0b6f1e-0000-4000-8000-000000000001",
  hostId: host.id,
  cwd,
  title: "Research",
  exited: false,
  program: "codex",
  agentKind: "codex",
});

test("a side shell opens on its AI terminal's server in that folder, unlisted, and closes with it", async () => {
  const ssh = await fixture();
  const listed = new Terminals({ connect: ssh.connect });
  const parent = parentTerminal();
  const parents = [parent];
  const shells = new SideShells({
    parent: (id) => parents.find((t) => t.id === id),
    host: () => host,
    password: async () => undefined,
    terminals: new Terminals({ connect: ssh.connect }),
  });
  try {
    // Two views asking at once share one shell.
    const [first, second] = await Promise.all([
      shells.open(parent.id),
      shells.open(parent.id),
    ]);
    assert.equal(first.id, second.id);
    assert.equal(ssh.commands.length, 1);
    assert.equal(
      ssh.commands[0],
      `cd '/srv/project one' 2>/dev/null || { printf '%s\\n' 'Harbor: folder not found; starting in the home folder.' >&2; cd; }; exec "\${SHELL:-/bin/sh}" -l`,
    );
    assert.equal(first.program, "shell");
    assert.equal(first.cwd, "/srv/project one");
    assert.equal(first.cliApprovalMode, "native");
    assert.equal(first.title, "Research · 셸");
    assert.equal(first.integration, "unavailable", "no Harbor bridge or token");
    assert.equal(shells.parentOf(first.id), parent.id);
    assert.equal(shells.parentOf(parent.id), undefined);
    assert.equal(shells.get(parent.id)?.id, first.id);
    // It is never one of the workspace's terminals.
    assert.equal(listed.list().length, 0);
    await until(() =>
      shells.terminals.buffer(first.id).includes("SIDE_SHELL_READY"),
    );
    shells.terminals.write(first.id, "git pull\r");
    await until(() => ssh.inputs.join("").includes("git pull"));

    // `exit` in the shell: the next open starts a fresh one.
    ssh.exit(0, 0);
    await until(() => shells.get(parent.id)?.exited === true);
    const again = await shells.open(parent.id);
    assert.notEqual(again.id, first.id);
    assert.deepEqual(
      shells.terminals.list().map((t) => t.id),
      [again.id],
    );
    assert.equal(shells.parentOf(first.id), undefined);

    // The AI terminal ends: its shell goes with it.
    parent.exited = true;
    shells.retain(parents);
    await until(() => shells.terminals.list().length === 0);
    assert.equal(shells.get(parent.id), undefined);
    await assert.rejects(shells.open(parent.id), /종료되어 셸을 열 수 없습니다/);
  } finally {
    await shells.shutdown();
    await listed.shutdown();
    await ssh.cleanup();
  }
});

test("a shell still starting when its AI terminal closes is closed, not kept", async () => {
  const ssh = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const parents = [parentTerminal()];
  const shells = new SideShells({
    parent: (id) => parents.find((t) => t.id === id),
    host: () => host,
    password: async () => undefined,
    terminals: new Terminals({
      connect: async () => {
        await gate;
        return ssh.connect();
      },
    }),
  });
  try {
    const opening = shells.open(parents[0].id);
    parents.length = 0;
    shells.retain(parents);
    release();
    await assert.rejects(opening, /닫혀 셸을 닫았습니다/);
    await until(() => shells.terminals.list().length === 0);
    assert.equal(shells.get(parentTerminal().id), undefined);
    await assert.rejects(
      shells.open("4a0b6f1e-0000-4000-8000-000000000009"),
      (error: Error & { status?: number }) => error.status === 409,
    );
  } finally {
    await shells.shutdown();
    await ssh.cleanup();
  }
});

test("a side shell's folder must be one Harbor can quote, else it starts at home", () => {
  assert.equal(remoteStartFolder("/srv/a b"), true);
  assert.equal(remoteStartFolder("~/work"), true);
  assert.equal(remoteStartFolder("~"), true);
  assert.equal(remoteStartFolder("relative/path"), false);
  assert.equal(remoteStartFolder("/srv/a\nrm -rf /"), false);
  assert.equal(remoteStartFolder(""), false);
  assert.equal(remoteStartFolder(undefined), false);
  const plain = { ...host, cliApprovalMode: "native" as const };
  // Home stays an ordinary start; quoting covers spaces and quotes.
  assert.equal(
    remoteTerminalCommand(plain, "~", "shell"),
    `cd "$HOME" && exec "\${SHELL:-/bin/sh}" -l`,
  );
  assert.match(
    remoteTerminalCommand(plain, "~/it's here", "shell"),
    /^cd "\$HOME"\/'it'\\''s here' 2>\/dev\/null \|\| \{/,
  );
});
