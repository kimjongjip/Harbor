import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { HostConfig } from "../shared/types.js";
import type { NoteFolderProbe } from "./notes.js";
import { shellQuote } from "./ssh.js";

type Remote = (host: HostConfig, command: string, input: string, options?: { timeoutMs?: number }) => Promise<string>;

const git = (cwd: string, args: string[]) =>
  new Promise<string>((resolve) =>
    execFile(
      "git",
      ["-C", cwd, ...args],
      {
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout) => resolve(error ? "" : stdout.trim()),
    ),
  );

/** Reads only: the folder's Git root, its remote's address and the home. */
export async function probeNoteFolder(
  host: HostConfig,
  cwd: string,
  remote: Remote,
): Promise<NoteFolderProbe> {
  if (host.kind === "local") {
    const [root, address] = await Promise.all([
      git(cwd, ["rev-parse", "--show-toplevel"]),
      git(cwd, ["config", "--get", "remote.origin.url"]),
    ]);
    return {
      home: homedir(),
      ...(root ? { root: path.normalize(root) } : {}),
      ...(address ? { remote: address } : {}),
    };
  }
  // A login script can print before our output, so ours starts with a NUL byte
  // and everything before it is thrown away.
  const [, home, root, address] = (
    await remote(
      host,
      "sh -s",
      `export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0
cd -- ${shellQuote(cwd)} 2>/dev/null || exit 3
printf '\\0%s\\0' "$HOME"
printf '%s\\0' "$(git rev-parse --show-toplevel 2>/dev/null)"
printf '%s\\0' "$(git config --get remote.origin.url 2>/dev/null)"
`,
      { timeoutMs: 10000 },
    )
  ).split("\0");
  return {
    ...(home?.startsWith("/") ? { home } : {}),
    ...(root?.startsWith("/") ? { root } : {}),
    ...(address ? { remote: address } : {}),
  };
}

/** Whether a line's file is there. Never opens it. */
export async function noteFileExists(
  host: HostConfig,
  file: string,
  cwd: string,
  remote: Remote,
): Promise<"found" | "missing" | undefined> {
  if (host.kind === "local") {
    const target = file.startsWith("~")
      ? path.join(homedir(), file.slice(1))
      : path.resolve(cwd, file);
    try {
      await fs.stat(target);
      return "found";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : undefined;
    }
  }
  const quoted = /^~\//.test(file)
    ? `"$HOME"/${shellQuote(file.slice(2))}`
    : shellQuote(file.startsWith("/") ? file : `./${file}`);
  const answer = await remote(
    host,
    "sh -s",
    `cd -- ${shellQuote(cwd)} 2>/dev/null || exit 3
if [ -e ${quoted} ]; then echo found; else echo missing; fi
`,
    { timeoutMs: 5000 },
  );
  // The last word: a login script can print before it.
  const last = answer.trim().split(/\s+/).at(-1);
  return last === "found" || last === "missing" ? last : undefined;
}
