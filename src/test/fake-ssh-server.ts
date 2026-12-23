import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const windows = process.platform === "win32";
// Git's bin/bash.exe only starts this one, which takes as long again.
export const serverShell = windows ? "C:/Program Files/Git/usr/bin/bash.exe" : "/bin/bash";
export const hasServerShell = existsSync(serverShell);

/** A path of this computer as the fake server writes it: C:\a -> /c/a. */
export const serverPath = (path: string) =>
  windows
    ? path.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
    : path;

/**
 * Stands in for `Files.remoteExchange`: runs a command in a POSIX shell on
 * this computer, with `home` as the home folder. Its `sh` is dash where there
 * is one, as on Debian and Ubuntu, so a Bash habit in a script shows.
 */
export function fakeServer(home: string) {
  const dash = "C:/Program Files/Git/usr/bin/dash.exe";
  const bin = join(home, ".fake-bin");
  if (windows && existsSync(dash)) {
    mkdirSync(bin, { recursive: true });
    if (!existsSync(join(bin, "sh.exe"))) copyFileSync(dash, join(bin, "sh.exe"));
  }
  const path = [serverPath(bin), ...(windows ? ["/mingw64/bin", "/usr/bin"] : [])].join(":");
  const running = new Set<ChildProcess>();
  const server = {
    /** Set to true, every call fails and the running ones break off. */
    offline: false,
    calls: 0,
    /** Looks at a command before it runs. */
    before: undefined as ((command: string, input: string) => void) | undefined,
    unplug() {
      server.offline = true;
      for (const child of running) child.stdout!.destroy(new Error("연결 끊김"));
    },
    remote(
      _hostId: string,
      command: string,
      input: string,
      { timeoutMs = 20000, limit = 4 * 1024 * 1024 }: { timeoutMs?: number; limit?: number } = {},
    ): Promise<string> {
      server.calls++;
      if (server.offline) return Promise.reject(new Error("SSH 연결이 종료되었습니다."));
      server.before?.(command, input);
      return new Promise((resolve, reject) => {
        const child = spawn(serverShell, ["--noprofile", "--norc", "-c", `PATH="${path}:$PATH"\n${command}`], {
          windowsHide: true,
          cwd: home,
          env: { ...process.env, HOME: serverPath(home), SHELL: "/bin/bash" },
        });
        running.add(child);
        let out = "",
          err = "";
        const fail = (error: Error) => {
          running.delete(child);
          clearTimeout(timer);
          child.stdout.destroy();
          reject(error);
        };
        const timer = setTimeout(() => fail(new Error("서버가 제때 답하지 않았습니다.")), timeoutMs);
        child.stdout.setEncoding("utf8").on("data", (text: string) => {
          out += text;
          if (out.length > limit) fail(new Error("서버의 응답이 너무 큽니다."));
        });
        child.stdout.on("error", fail);
        child.stderr.setEncoding("utf8").on("data", (text: string) => (err = (err + text).slice(-2000)));
        child.on("error", fail);
        child.on("close", (code) => {
          running.delete(child);
          clearTimeout(timer);
          // Git for Windows answers with Windows paths; a server does not.
          if (code === 0) resolve(windows ? out.replace(/\b([A-Z]):\//g, (_, d: string) => `/${d.toLowerCase()}/`) : out);
          else reject(Object.assign(new Error(err.trim() || "서버 명령이 실패했습니다."), { exitCode: code }));
        });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
      });
    },
  };
  return server;
}
