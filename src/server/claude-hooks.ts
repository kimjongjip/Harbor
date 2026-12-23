import { z } from "zod";
import { shellQuote } from "./ssh.js";
import { claudeStatuslineCommand } from "./claude-statusline.js";

/** How long an approval or question can wait for an answer from Harbor. */
export const CLAUDE_ANSWER_SECONDS = 12 * 3600;
export const claudeHookSchema = z.object({
  hook_event_name: z.enum([
    "SessionStart",
    "SessionEnd",
    "UserPromptSubmit",
    "Stop",
    "StopFailure",
    "Notification",
    "PermissionRequest",
    "CwdChanged",
    "PostToolUse",
    "PostToolUseFailure",
  ]),
  session_id: z.string().min(1).max(256),
  cwd: z.string().max(4096).optional(),
  // Optional display metadata must never reject a native lifecycle/approval hook.
  transcript_path: z.preprocess(value => typeof value === "string" && value.length <= 4096 ? value : undefined, z.string().optional()),
  notification_type: z.string().max(200).optional(),
  // SessionStart: startup, resume, clear or compact.
  source: z.preprocess(value => typeof value === "string" && value.length <= 40 ? value : undefined, z.string().optional()),
  message: z.string().max(8000).optional(),
  tool_name: z.string().max(200).optional(),
  // The user stopped the tool; it did not fail by itself.
  is_interrupt: z.boolean().optional().catch(undefined),
  // Set for a subagent's own tools; its context is not the conversation's.
  agent_id: z.preprocess(value => typeof value === "string" && value.length <= 200 ? value : undefined, z.string().optional()),
  // Which file a tool wrote, which command it ran, what it asks or how long it
  // waits. The rest of the input, such as a file's text, is not kept.
  tool_input: z.preprocess(value => {
    const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const short = (key: string, limit: number) => {
      const text = input[key];
      return typeof text === "string" && text && text.length <= limit ? { [key]: text } : {};
    };
    return {
      ...short("file_path", 4096), ...short("notebook_path", 4096), ...short("command", 20000),
      ...(input.run_in_background === true ? { run_in_background: true } : {}),
      ...(typeof input.delaySeconds === "number" ? { delaySeconds: input.delaySeconds } : {}),
      ...(Array.isArray(input.questions) ? { questions: input.questions } : {}),
    };
  }, z.object({
    file_path: z.string().optional(),
    notebook_path: z.string().optional(),
    command: z.string().optional(),
    run_in_background: z.boolean().optional(),
    delaySeconds: z.number().optional(),
    questions: z.array(z.object({
      question: z.string(),
      header: z.string().optional().catch(undefined),
      multiSelect: z.boolean().optional().catch(undefined),
      options: z.array(z.object({ label: z.string(), description: z.string().optional().catch(undefined) })).catch([]),
    })).min(1).max(8).optional().catch(undefined),
  })).optional(),
  prompt: z.string().max(128000).optional(),
  // The turn a hook belongs to.
  prompt_id: z.string().max(200).optional().catch(undefined),
  // Older CLIs omit this. Oversized text must not prevent the Stop status event.
  last_assistant_message: z.preprocess(
    value => typeof value === "string" && value.length > 128000 ? undefined : value,
    z.string().max(128000).optional(),
  ),
});
export type ClaudeHookEvent = z.infer<typeof claudeHookSchema>;

/** Claude does not run HTTP hooks for SessionStart, including resume and clear. */
export function claudeSessionStartCommand(
  url: string,
  platform: "windows" | "posix",
) {
  if (platform === "windows") {
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    const script = `$ProgressPreference='SilentlyContinue';$u=[Text.UTF8Encoding]::new($false);[Console]::InputEncoding=$u;[Console]::OutputEncoding=$u;$b=[Console]::In.ReadToEnd();try {Invoke-WebRequest -UseBasicParsing -Method POST -Uri ${quote(url)} -Headers @{Authorization=('Bearer '+$env:HARBOR_HOOK_TOKEN)} -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 3 | Out-Null} catch {[Console]::Error.WriteLine('Harbor session connection unavailable.')}[Console]::Out.Write('{}')`;
    return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;
  }
  const script = [
    "import os,sys,urllib.request",
    "b=sys.stdin.buffer.read()",
    "try:",
    ` r=urllib.request.Request(${JSON.stringify(url)},data=b,headers={'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})`,
    " with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r,timeout=3) as s: s.read(131072)",
    "except Exception: sys.stderr.write('Harbor session connection unavailable.\\n')",
    "sys.stdout.write('{}')",
  ].join("\n");
  return `python3 -X utf8 -c ${shellQuote(`exec(${JSON.stringify(script)})`)}`;
}

/** Session-only settings; secrets stay in inherited environment, never argv. */
export function claudeHookSettings(
  url: string,
  platform: "windows" | "posix" = process.platform === "win32"
    ? "windows"
    : "posix",
) {
  const events = claudeHookSchema.shape.hook_event_name.options;
  return JSON.stringify({
    statusLine: { type: "command", command: claudeStatuslineCommand(url, platform) },
    hooks: Object.fromEntries(
      events.map((event) => [
        event,
        [
          {
            hooks: [
              event === "SessionStart"
                ? {
                    type: "command",
                    command: claudeSessionStartCommand(url, platform),
                    timeout: 10,
                  }
                : {
                    type: "http",
                    url,
                    timeout: event === "PermissionRequest" ? CLAUDE_ANSWER_SECONDS : 3,
                    headers: { Authorization: "Bearer $HARBOR_HOOK_TOKEN" },
                    allowedEnvVars: ["HARBOR_HOOK_TOKEN"],
                  },
            ],
          },
        ],
      ]),
    ),
  });
}

export function claudeArguments(
  url?: string,
  sessionId?: string,
  resume = false,
  platform?: "windows" | "posix",
) {
  return [
    ...(url ? ["--settings", claudeHookSettings(url, platform)] : []),
    ...(resume ? ["--resume", ...(sessionId ? [sessionId] : [])] : []),
  ];
}
