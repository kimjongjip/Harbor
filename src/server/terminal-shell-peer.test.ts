import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  bashInitialization,
  powershellInitialization,
  powershellStartup,
} from "./terminal-shell.js";
import {
  annotationHookConfig,
  annotationHookTrustConfig,
  powershellHookVariable,
  powershellStopHook,
} from "./annotation-hook.js";
import {
  agyApprovalScript,
  agyBashFunction,
  agyNotesHooks,
  agyNotesScript,
  agyTurnHooks,
} from "./antigravity-approval.js";
import { shellQuote } from "./ssh.js";
import { Terminals } from "./terminals.js";
import type { HostConfig, TerminalInfo } from "../shared/types.js";

const bash =
  process.platform === "win32"
    ? "C:/Program Files/Git/bin/bash.exe"
    : "/bin/bash";
const unix = (value: string) =>
  value
    .replaceAll("\\", "/")
    .replace(/^([A-Za-z]):/, (_, letter: string) => `/${letter.toLowerCase()}`);
const fixtureBridge = {
  token: "synthetic-session-token",
  url: "http://127.0.0.1:1/bridge/mcp",
  hook: {
    token: "synthetic-hook-token",
    url: "http://127.0.0.1:1/bridge/permission",
  },
};

test(
  "managed Bash requests the chosen Claude channel for an idle-capable resume only",
  { skip: !existsSync(bash) },
  () => {
    const parent = resolve(".cache/terminal-shell-peer-tests");
    mkdirSync(parent, { recursive: true });
    const dir = mkdtempSync(join(parent, "channel-"));
    try {
      writeFileSync(
        join(dir, "claude"),
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.325 (Claude Code)"; exit; fi\nprintf "%s %s\\n" "$HARBOR_CLAUDE_CHANNEL_ENABLED" "$*" >> "$PEER_FIXTURE_CALLS"\n',
        { mode: 0o755 },
      );
      for (const name of ["python3", "curl"])
        writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const init = bashInitialization(
        { codexPath: "codex" } as HostConfig,
        "~",
        "shell",
        fixtureBridge,
        undefined,
        undefined,
        undefined,
        true,
      );
      const at = init.lastIndexOf("stty echo icanon;");
      assert.ok(at > 0);
      const result = spawnSync(bash, ["--noprofile", "--norc"], {
        input:
          init.slice(0, at) + "\nclaude --resume example\nclaude -p example\n",
        cwd: dir,
        env: {
          ...process.env,
          HOME: unix(dir),
          PATH: unix(dir) + ":/usr/bin:/bin",
          PEER_FIXTURE_CALLS: unix(join(dir, "calls")),
          HARBOR_CODEX_MANAGED_PARENT: "",
        },
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr);
      const [resume, print] = readFileSync(join(dir, "calls"), "utf8")
        .trim()
        .split(/\r?\n/);
      assert.match(
        resume,
        /^1 .*--dangerously-load-development-channels server:harbor .*--resume example$/,
      );
      assert.match(print, /^0 .* -p example$/);
      assert.doesNotMatch(print, /--dangerously-load-development-channels/);
    } finally {
      if (resolve(dir).startsWith(parent + sep))
        rmSync(dir, { recursive: true, force: true });
    }
  },
);

// Without a project no process runs before every model call.
for (const notes of [false, true])
  test(
    `managed Bash runs agy with a private, removed approval-hook folder${notes ? " that also reads the notes before a model call" : ""} and leaves other agy commands alone`,
    { skip: !existsSync(bash) },
    () => {
      const parent = resolve(".cache/terminal-shell-peer-tests");
      mkdirSync(parent, { recursive: true });
      const dir = mkdtempSync(join(parent, "agy-"));
      const bin = join(dir, "bin"),
        out = join(dir, "out"),
        tmp = join(dir, "tmp");
      for (const path of [bin, out, tmp]) mkdirSync(path);
      try {
        writeFileSync(
          join(bin, "agy"),
          '#!/usr/bin/env bash\nprintf "%s\\0" agy "$@" >> "$AGY_FIXTURE/calls"\nif [ "$1" = --add-dir ]; then cp -r "$2/.agents" "$AGY_FIXTURE/agents"; printf %s "$2" > "$AGY_FIXTURE/dir"; fi\nexit 5\n',
          { mode: 0o755 },
        );
        writeFileSync(join(bin, "python3"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        const init = bashInitialization(
          { codexPath: "codex" } as HostConfig,
          "~",
          "shell",
          fixtureBridge,
          undefined,
          undefined,
          undefined,
          false,
          notes,
        );
        const at = init.lastIndexOf("stty echo icanon;");
        assert.ok(at > 0);
        const result = spawnSync(bash, ["--noprofile", "--norc"], {
          input:
            init.slice(0, at) +
            '\nagy --conversation "fixture id"\nprintf "exit %s\\n" "$?"\n' +
            '[ -e "$(cat "$AGY_FIXTURE/dir")" ] && echo kept || echo removed\n' +
            "agy models\n(HARBOR_CODEX_MANAGED_PARENT=1; agy -c)\ntrue\n",
          cwd: dir,
          env: {
            ...process.env,
            HOME: unix(dir),
            TMPDIR: unix(tmp),
            PATH: `${unix(bin)}:/usr/bin:/bin`,
            AGY_FIXTURE: unix(out),
            HARBOR_CODEX_MANAGED_PARENT: "",
          },
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.stdout.replaceAll("\r", "").trim().split("\n"), [
          "exit 5",
          "removed",
        ]);
        const calls = readFileSync(join(out, "calls"), "utf8")
          .split("\0")
          .filter(Boolean);
        const folder = readFileSync(join(out, "dir"), "utf8");
        assert.match(folder, /\/harbor-agy-hooks-[A-Za-z0-9]{8}$/);
        assert.deepEqual(calls, [
          "agy", "--add-dir", folder, "--conversation", "fixture id",
          "agy", "models",
          "agy", "-c",
        ]);
        const agents = join(out, "agents");
        assert.deepEqual(
          Object.fromEntries(readdirSync(agents).map((name) => [name, readFileSync(join(agents, name), "utf8")])),
          {
            "hooks.json": notes ? agyNotesHooks : agyTurnHooks,
            "harbor-approval.py": agyApprovalScript,
            "harbor-notes.py": agyNotesScript,
            "mcp_config.json": JSON.stringify({
              mcpServers: {
                harbor: {
                  serverUrl: `${fixtureBridge.url}?wait=170`,
                  headers: { Authorization: `Bearer ${fixtureBridge.token}` },
                },
              },
            }),
          },
        );
        assert.equal(agyTurnHooks.includes("PreInvocation"), false);
        assert.deepEqual(readdirSync(tmp), [], "the temporary hook folder is removed");
      } finally {
        if (resolve(dir).startsWith(parent + sep))
          rmSync(dir, { recursive: true, force: true });
      }
    },
  );

test(
  "the complete managed SSH Bash bootstrap with both native peer adapters is valid Bash",
  { skip: !existsSync(bash) },
  () => {
    const initialization = bashInitialization(
      { codexPath: "codex" } as HostConfig,
      "~",
      "shell",
      fixtureBridge,
    );
    assert.ok(initialization.includes("HARBOR_CODEX_MANAGED_PARENT"));
    assert.ok(
      initialization.includes("--dangerously-load-development-channels"),
    );
    const checked = spawnSync(bash, ["--noprofile", "--norc", "-n"], {
      input: initialization,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    assert.equal(checked.error, undefined);
    assert.equal(checked.status, 0, checked.stderr);
  },
);

test(
  "inherited managed Bash children call the native CLIs with exact arguments and no new Harbor bootstrap",
  { skip: !existsSync(bash) },
  () => {
    const parent = resolve(".cache/terminal-shell-peer-tests");
    mkdirSync(parent, { recursive: true });
    const directory = mkdtempSync(join(parent, "run-"));
    const bin = join(directory, "bin"),
      calls = join(directory, "calls.bin"),
      unexpected = join(directory, "unexpected.log");
    mkdirSync(bin);
    writeFileSync(calls, "");
    writeFileSync(unexpected, "");
    writeFileSync(
      join(directory, ".bashrc"),
      'printf "unexpected-bashrc\\n" >> "$HARBOR_FIXTURE_UNEXPECTED"\n',
    );
    const executable = (name: string, contents: string) =>
      writeFileSync(join(bin, name), "#!/usr/bin/env bash\n" + contents, {
        mode: 0o755,
      });
    executable(
      "codex",
      'printf "%s\\0" "codex" "$@" >> "$HARBOR_FIXTURE_CALLS"\nexit 17\n',
    );
    executable(
      "claude",
      'printf "%s\\0" "claude" "$@" >> "$HARBOR_FIXTURE_CALLS"\nexit 23\n',
    );
    for (const command of ["curl", "python3"])
      executable(
        command,
        `printf "%s\\n" ${shellQuote(command)} >> "$HARBOR_FIXTURE_UNEXPECTED"\nexit 99\n`,
      );
    try {
      const initialization = bashInitialization(
        { codexPath: unix(join(bin, "codex")) } as HostConfig,
        "~",
        "shell",
        fixtureBridge,
      );
      const launch = initialization.lastIndexOf("stty echo icanon;");
      assert.ok(launch >= 0);
      const definitions = initialization.slice(0, launch);
      const codexArgs = [
        "exec",
        "-c",
        'fixture.option="value with spaces"',
        "--",
        "--harbor-peers",
        "literal $(not executed) 한국어",
      ];
      const claudeArgs = [
        "-p",
        "why use the queue? 한국어",
        "--",
        "--harbor-peers",
        'quote " stays literal',
      ];
      const script =
        definitions +
        "\n" +
        `codex ${codexArgs.map(shellQuote).join(" ")}\nprintf '%s\\n' "$?"\n` +
        `claude ${claudeArgs.map(shellQuote).join(" ")}\nprintf '%s\\n' "$?"\n`;
      const run = spawnSync(bash, ["--noprofile", "--norc"], {
        input: script,
        cwd: directory,
        env: {
          ...process.env,
          HOME: unix(directory),
          PATH: `${unix(bin)}:/usr/bin:/bin`,
          HARBOR_CODEX_MANAGED_PARENT: "1",
          HARBOR_FIXTURE_CALLS: unix(calls),
          HARBOR_FIXTURE_UNEXPECTED: unix(unexpected),
        },
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
      });
      assert.equal(run.error, undefined);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr, "");
      assert.equal(
        run.stdout.replaceAll("\r", ""),
        "17\n23\n",
        "No cwd notification or peer bootstrap is emitted by child invocations.",
      );
      assert.deepEqual(
        readFileSync(calls, "utf8").split("\0").filter(Boolean),
        ["codex", ...codexArgs, "claude", ...claudeArgs],
      );
      assert.equal(
        readFileSync(unexpected, "utf8"),
        "",
        "Nested calls neither initialize another MCP/channel helper nor call shell-state HTTP hooks.",
      );
    } finally {
      assert.ok(resolve(directory).startsWith(parent + sep));
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

const none = undefined;
const powershell = (host = { codexPath: "codex" } as HostConfig, url = fixtureBridge.url) =>
  powershellInitialization(host, "codex", url, none, true);
/** Harbor's own arguments, as PowerShell hands them to Codex on Windows. */
const windowsCodexArgs = (script: string) => {
  const [, list] = /-ConfigArgs \(@\((.*?)\) \+ @\(\$harborConfig\)\)/s.exec(script)!;
  return [...list.matchAll(/'((?:[^']|'')*)'/g)].map(([, value]) => value.replaceAll("''", "'"));
};

test("Harbor leaves the user room on Codex's Windows command line", () => {
  // npm's codex.cmd runs in cmd.exe, which takes 8191 characters: this much of
  // it stays for its own paths and what the user types.
  const room = 1500;
  for (const cliApprovalMode of ["default", "full-access"] as const) {
    const length = windowsCodexArgs(powershell({ codexPath: "codex", cliApprovalMode } as HostConfig))
      .map((value) => (/\s/.test(value) ? `"${value}"` : value))
      .join(" ").length;
    assert.ok(length < 8191 - room, `${cliApprovalMode}: ${length}`);
  }
});

test("Codex trusts exactly the hooks it is given", () => {
  const args = windowsCodexArgs(powershell()).map((value) => value.replaceAll('\\"', '"'));
  const expected = [
    ["SessionStart", "session_start"],
    ["UserPromptSubmit", "user_prompt_submit"],
    ["Stop", "stop"],
  ].map(([event, name]) => {
    const config = args.find((value) => value.startsWith(`hooks.${event}=`))!;
    const [, command, timeout, limit] = /,command='([^']*)',timeout=(\d+)(?:,additionalContextLimit=(\d+))?\}/.exec(config)!;
    const identity = JSON.stringify({
      event_name: name,
      hooks: [
        { ...(limit ? { additionalContextLimit: +limit } : {}), async: false, command, timeout: +timeout, type: "command" },
      ],
    });
    return [name, createHash("sha256").update(identity).digest("hex")];
  });
  const trust = args.find((value) => value.startsWith("hooks.state="))!;
  assert.deepEqual(
    [...trust.matchAll(/:([a-z_]+):0:0"=\{trusted_hash="sha256:([a-f0-9]{64})"\}/g)].map(([, name, hash]) => [name, hash]),
    expected,
  );
});

test(
  "npm's codex.cmd starts with an ordinary prompt and its hooks reach Harbor",
  { skip: process.platform !== "win32", timeout: 60000 },
  async (t) => {
    const parent = resolve(".cache/terminal-shell-peer-tests");
    mkdirSync(parent, { recursive: true });
    const dir = mkdtempSync(join(parent, "npm-"));
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const data of req) body += data;
      const { hook_event_name: heard } = JSON.parse(body);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ heard, path: req.url, token: req.headers.authorization }));
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
      assert.ok(resolve(dir).startsWith(parent + sep));
      rmSync(dir, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    writeFileSync(join(dir, "codex.cmd"), `@"${process.execPath}" "%~dp0codex.cjs" %*\r\n`);
    // Codex gives a hook's command to cmd.exe /C, with its own environment.
    writeFileSync(
      join(dir, "codex.cjs"),
      `const args = process.argv.slice(2), answers = {};
for (const event of ["SessionStart", "Stop"]) {
  const config = args.find((x) => x.startsWith("hooks." + event + "="));
  if (config) answers[event] = require("node:child_process").spawnSync(
    process.env.ComSpec, ["/C", /,command='([^']*)'/.exec(config)[1]],
    { input: JSON.stringify({ hook_event_name: event }), encoding: "utf8" },
  ).stdout;
}
require("node:fs").writeFileSync(process.env.FIXTURE_OUT, JSON.stringify({ args, answers }));`,
    );
    const prompt = "p".repeat(1000);
    const out = join(dir, "out.json");
    const host = { codexPath: join(dir, "codex.cmd") } as HostConfig;
    const script = powershellInitialization(host, "shell", `${base}/bridge/mcp`, none, true);
    const startup = powershellStartup(`${script}; codex exec '${prompt}'`);
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", ...startup.args.filter((value) => !["-NoLogo", "-NoExit"].includes(value))],
      {
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          ...startup.env,
          FIXTURE_OUT: out,
          HARBOR_SESSION_TOKEN: "synthetic-session-token",
          HARBOR_HOOK_TOKEN: fixtureBridge.hook.token,
          HARBOR_HOOK_URL: `${base}/bridge/permission`,
          [powershellHookVariable]: "",
        },
      },
    );
    let errors = "";
    child.stderr.on("data", (data) => (errors += data));
    await once(child, "close");
    assert.ok(existsSync(out), `Codex did not start ${errors.slice(0, 300)}`);
    const { args, answers } = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual(args.slice(-2), ["exec", prompt]);
    assert.ok(args.includes(annotationHookTrustConfig("windows")));
    const answer = (heard: string) =>
      JSON.stringify({ heard, path: "/bridge/annotation", token: `Bearer ${fixtureBridge.hook.token}` });
    assert.deepEqual(answers, {
      SessionStart: answer("SessionStart"),
      Stop: answer("Stop"),
    });
  },
);

test("AgY gets the notes' hook before a model call only while a project exists", (t) => {
  const host = { codexPath: "codex" } as HostConfig;
  const posix = (notes: boolean) =>
    bashInitialization(host, "~", "codex", fixtureBridge, none, none, none, false, notes);
  for (const shell of [powershell(), posix(false), posix(true)]) {
    assert.ok(shell.includes("hooks.Stop="));
    assert.ok(shell.includes(":stop:0:0"));
  }
  assert.ok(powershell().includes(powershellHookVariable));
  assert.ok(powershell().includes(powershellStopHook.replaceAll("'", "''").replaceAll('"', '\\"')));
  assert.equal(posix(true).replace(agyBashFunction(true), () => agyBashFunction()), posix(false));

  // A terminal asks when it is made, not when Harbor starts.
  const terminals = new Terminals();
  t.after(() => terminals.shutdown());
  let projects = false;
  terminals.configureNotes(() => projects);
  const { token, url, hook } = fixtureBridge;
  const secrets = { token, path: new URL(url).pathname, hookToken: hook.token, hookPath: new URL(hook.url).pathname };
  const made = () =>
    terminals["durableInitialization"](host, { cwd: "~", program: "codex" } as TerminalInfo, 1, secrets);
  assert.equal(made(), posix(false));
  projects = true;
  assert.equal(made(), posix(true));
});

test("a shell can begin with a CLI, as if the user had typed it", () => {
  const host = { codexPath: "codex" } as HostConfig;
  for (const run of ["codex", "claude", "agy"] as const) {
    const make = (cli?: typeof run) => bashInitialization(host, "~", "shell", fixtureBridge, none, none, none, false, false, cli);
    assert.notEqual(make(run), make());
    assert.match(make(run), new RegExp(`\\b${run}\\b`));
  }
  assert.notEqual(
    powershellInitialization(host, "shell", fixtureBridge.url, none, true, none, none, false, "claude"),
    powershellInitialization(host, "shell", fixtureBridge.url, none, true),
  );
});
