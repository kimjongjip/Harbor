import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve, join, sep } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  codexPeerPowerShellLauncher,
  codexPeerPosixLauncher,
} from "./codex-peer-runtime.js";
import { powershellStartup } from "./terminal-shell.js";
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
function run(script: string, env: NodeJS.ProcessEnv) {
  const startup = powershellStartup(script);
  return new Promise<{ code: number | null; error: string }>(
    (resolve, reject) => {
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          ...startup.args.filter(
            (arg) => arg !== "-NoLogo" && arg !== "-NoExit",
          ),
        ],
        {
          env: { ...process.env, ...env, ...startup.env },
          windowsHide: true,
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      let error = "";
      child.stderr.on("data", (chunk) => (error += chunk.toString()));
      child.on("error", reject);
      child.on("exit", (code) => resolve({ code, error }));
    },
  );
}
test(
  "shared-daemon Codex resume preserves native routing instead of starting a second writer",
  { skip: process.platform !== "win32", timeout: 30000 },
  async () => {
    const root = resolve(".cache/native-resume-tests");
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, "run-")),
      executable = join(directory, "codex.exe"),
      capture = join(directory, "argv.jsonl");
    const reports: any[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        reports.push(JSON.parse(body));
        res.end("{}");
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const source = `using System; using System.IO; using System.Web.Script.Serialization; public class Capture { public static void Main(string[] args) { File.AppendAllText(Environment.GetEnvironmentVariable("HARBOR_CAPTURE"),new JavaScriptSerializer().Serialize(args)+"\\n"); if(args.Length==1 && args[0]=="--help") Console.WriteLine("--no-daemon --remote-auth-token-env"); if(args.Length==1 && args[0]=="--version") Console.WriteLine("codex-cli 0.163.0"); } }`;
    try {
      const compiled = await run(
        `Add-Type -TypeDefinition ${quote(source)} -ReferencedAssemblies System.Web.Extensions -OutputAssembly ${quote(executable)} -OutputType ConsoleApplication`,
        {},
      );
      assert.equal(compiled.code, 0, compiled.error);
      const result = await run(
        `${codexPeerPowerShellLauncher()}\n__HarborRunCodexPeers -Executable ${quote(executable)} -BridgeUrl 'http://127.0.0.1:${(server.address() as any).port}/bridge/mcp' -ConfigArgs @('-c','notice=true') -UserArgs @('resume','synthetic-shared-thread','--all')`,
        {
          HARBOR_CAPTURE: capture,
          HARBOR_SESSION_TOKEN: "synthetic-test-token",
        },
      );
      assert.equal(result.code, 0, result.error);
      const calls = readFileSync(capture, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(calls.at(-1), [
        "-c",
        "notice=true",
        "resume",
        "synthetic-shared-thread",
        "--all",
      ]);
      assert.equal(
        calls.some(
          (args) => args.includes("app-server") || args.includes("--remote"),
        ),
        false,
      );
      assert.equal(reports.at(-1).delivery, "shared");
      assert.equal(
        reports.at(-1).sessionId,
        undefined,
        "a name is not a verified thread ID",
      );
      const id = "11111111-2222-4333-8444-555555555555";
      for (const [args, expected] of [
        [["-c", "notice=true", "resume", "--model", "fixture-model", id], id],
        [["resume", "--last", id], undefined],
        [["resume", "named-thread", id], undefined],
        [["resume", "--no-daemon", id], id],
      ] as const) {
        const result = await run(
          `${codexPeerPowerShellLauncher()}\n__HarborRunCodexPeers -Executable ${quote(executable)} -BridgeUrl 'http://127.0.0.1:${(server.address() as any).port}/bridge/mcp' -ConfigArgs @() -UserArgs @(${args.map(quote).join(",")})`,
          {
            HARBOR_CAPTURE: capture,
            HARBOR_SESSION_TOKEN: "synthetic-test-token",
          },
        );
        assert.equal(result.code, 0, result.error);
        assert.equal(reports.at(-1).sessionId, expected);
        assert.equal(
          reports.at(-1).delivery,
          (args as readonly string[]).includes("--no-daemon")
            ? "poll"
            : "shared",
        );
        const recorded = readFileSync(capture, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.deepEqual(recorded.at(-1), args);
        assert.equal(
          recorded.some(
            (args) => args.includes("app-server") || args.includes("--remote"),
          ),
          false,
        );
      }
      // A TUI attached with --remote runs its hooks and MCP servers inside that
      // app-server, so the launcher's report is its only launch signal. It must
      // still run exactly what the user typed, once, without a second server.
      const lines = () => readFileSync(capture, "utf8").trim().split("\n");
      for (const [args, delivery, expected] of [
        [["--remote", "unix://", "resume", id], "shared", id],
        [["--remote=unix://", "resume", "--last", id], "shared", undefined],
        [["--remote", "ws://127.0.0.1:9", "resume", id], "unavailable", id],
        [["--remote", "unix:///tmp/other.sock"], "unavailable", undefined],
        [["--remote", "unix://", "--version"], undefined, undefined],
      ] as const) {
        const calls = lines().length,
          sent = reports.length;
        const result = await run(
          `${codexPeerPowerShellLauncher()}\n__HarborRunCodexPeers -Executable ${quote(executable)} -BridgeUrl 'http://127.0.0.1:${(server.address() as any).port}/bridge/mcp' -ConfigArgs @() -UserArgs @(${args.map(quote).join(",")})`,
          {
            HARBOR_CAPTURE: capture,
            HARBOR_SESSION_TOKEN: "synthetic-test-token",
          },
        );
        assert.equal(result.code, 0, result.error);
        assert.deepEqual(lines().slice(calls).map((line) => JSON.parse(line)), [args]);
        if (!delivery) {
          assert.equal(reports.length, sent, "--version never reports a launch");
          continue;
        }
        assert.equal(reports.length, sent + 1);
        assert.equal(reports.at(-1).kind, "codex");
        assert.equal(reports.at(-1).delivery, delivery);
        assert.equal(reports.at(-1).sessionId, expected);
      }
      assert.match(
        codexPeerPosixLauncher(),
        /if resume and '--no-daemon' in help_text/,
      );
      assert.match(
        codexPeerPosixLauncher(),
        /if remote=='unix:\/\/': fallback\('Codex 공유 대기열',delivery='shared'\)/,
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      assert.ok(resolve(directory).startsWith(root + sep));
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
