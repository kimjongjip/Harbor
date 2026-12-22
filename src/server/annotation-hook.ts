import { createHash } from "node:crypto";
import { shellQuote } from "./ssh.js";

// The native hook receives only the submitted prompt. It never reads transcripts
// or changes the prompt; its additionalContext is separate from the TUI composer.
export const powershellAnnotationHook = `$ProgressPreference='SilentlyContinue';$u=[Text.UTF8Encoding]::new($false);[Console]::InputEncoding=$u;[Console]::OutputEncoding=$u;$b=[Console]::In.ReadToEnd();try {$p=$b|ConvertFrom-Json;$url=[Uri]::new([Uri]$env:HARBOR_HOOK_URL,'/bridge/annotation');$r=Invoke-WebRequest -UseBasicParsing -Method POST -Uri $url -Headers @{Authorization=('Bearer '+$env:HARBOR_HOOK_TOKEN)} -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 5;[Console]::Out.Write($r.Content)} catch {if($b -match '\\[#([0-9]+) annotation(?::[0-9]+)?\\]'){[Console]::Out.Write('{"decision":"block","reason":"Harbor annotation connection is unavailable. Reconnect Harbor and try again."}')}else{[Console]::Out.Write('{}')}}`;

export const pythonAnnotationHook = [
  "import json,os,re,sys,urllib.request,urllib.parse",
  "b=sys.stdin.buffer.read()",
  "try:",
  " p=json.loads(b)",
  " url=urllib.parse.urljoin(os.environ['HARBOR_HOOK_URL'],'/bridge/annotation')",
  " r=urllib.request.Request(url,data=b,headers={'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})",
  " with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r,timeout=5) as s: sys.stdout.buffer.write(s.read())",
  "except Exception:",
  " if re.search(rb'\\[#([0-9]+) annotation(?::[0-9]+)?\\]',b): sys.stdout.write(json.dumps({'decision':'block','reason':'Harbor annotation connection is unavailable. Reconnect Harbor and try again.'}))",
  " else: sys.stdout.write('{}')",
].join("\n");

// The end of a turn: Harbor may ask once for unsaved notes. Without Harbor the
// turn always ends, so any failure prints an empty decision.
export const powershellStopHook = `$ProgressPreference='SilentlyContinue';$u=[Text.UTF8Encoding]::new($false);[Console]::InputEncoding=$u;[Console]::OutputEncoding=$u;try {$b=[Console]::In.ReadToEnd();$r=Invoke-WebRequest -UseBasicParsing -Method POST -Uri ([Uri]::new([Uri]$env:HARBOR_HOOK_URL,'/bridge/annotation')) -Headers @{Authorization=('Bearer '+$env:HARBOR_HOOK_TOKEN)} -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($b)) -TimeoutSec 5;[Console]::Out.Write($r.Content)} catch {[Console]::Out.Write('{}')}`;

/**
 * npm's codex.cmd starts through cmd.exe, whose command line ends at 8191
 * characters, and the hooks from before the notes fill most of it. So the
 * terminal keeps the script above in this variable (powershellInitialization)
 * and the Stop command only runs it. With it SessionStart does the same, which
 * leaves the user's own arguments more room than without the notes.
 * UserPromptSubmit stays whole: it must stop an annotated prompt on any failure.
 */
export const powershellHookVariable = "HARBOR_HOOK_SCRIPT";
const powershellHookLoader = `if($env:${powershellHookVariable}){. ([ScriptBlock]::Create($env:${powershellHookVariable}))}else{'{}'}`;

export const pythonStopHook = [
  "import os,sys,urllib.request,urllib.parse",
  "try:",
  " b=sys.stdin.buffer.read()",
  " url=urllib.parse.urljoin(os.environ['HARBOR_HOOK_URL'],'/bridge/annotation')",
  " r=urllib.request.Request(url,data=b,headers={'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})",
  " with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r,timeout=5) as s: sys.stdout.buffer.write(s.read())",
  "except Exception: sys.stdout.write('{}')",
].join("\n");

type AnnotationHookEvent = "SessionStart" | "UserPromptSubmit" | "Stop";

function annotationHookCommand(
  platform: "windows" | "posix",
  event: AnnotationHookEvent,
  notes: boolean,
) {
  if (platform === "posix")
    return `python3 -c ${shellQuote(`exec(${JSON.stringify(event === "Stop" ? pythonStopHook : pythonAnnotationHook)})`)}`;
  const script =
    notes && event !== "UserPromptSubmit"
      ? powershellHookLoader
      : powershellAnnotationHook;
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;
}

/** Process-only hook settings. These do not modify the user's configuration.
 * With `notes` Codex also has the Stop hook, which exists only for them. */
export function annotationHookConfig(
  platform: "windows" | "posix",
  event: AnnotationHookEvent,
  notes = event === "Stop",
) {
  const command = annotationHookCommand(platform, event, notes);
  const toml = (value: string) =>
    platform === "windows" ? `'${value}'` : JSON.stringify(value);
  return `hooks.${event}=[{hooks=[{type=${toml("command")},command=${toml(command)},timeout=10${event === "Stop" ? "" : ",additionalContextLimit=131072"}}]}]`;
}

/**
 * Trust only these application-owned, process-only definitions. Codex0.160
 * derives their identity from SHA256 of recursively sorted normalized JSON.
 * User hook state remains in its own config layer and is merged by exact key.
 * Source: openai/codex rust-v0.160.0 config/fingerprint.rs and hooks/config_rules.rs.
 */
export function annotationHookTrustConfig(
  platform: "windows" | "posix",
  notes = false,
) {
  const source =
    platform === "windows"
      ? "C:\\<session-flags>\\config.toml"
      : "/<session-flags>/config.toml";
  const events = [
    ["session_start", "SessionStart"],
    ["user_prompt_submit", "UserPromptSubmit"],
    ...(notes ? ([["stop", "Stop"]] as const) : []),
  ] as const;
  const states = events.map(([event, name]) => {
    const command = annotationHookCommand(platform, name, notes);
    // Object insertion order below is lexicographic, matching canonical_json.
    const identity = JSON.stringify({
      event_name: event,
      hooks: [
        {
          // A Stop hook cannot add context, so Codex rejects the field there.
          ...(name === "Stop" ? {} : { additionalContextLimit: 131072 }),
          async: false,
          command,
          timeout: 10,
          type: "command",
        },
      ],
    });
    const hash = `sha256:${createHash("sha256").update(identity).digest("hex")}`;
    const key = `${source}:${event}:0:0`;
    return `${JSON.stringify(key)}={trusted_hash=${JSON.stringify(hash)}}`;
  });
  return `hooks.state={${states.join(",")}}`;
}
