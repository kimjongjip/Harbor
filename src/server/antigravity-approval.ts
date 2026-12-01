/**
 * AgY reads hooks from `.agents/hooks.json` in each workspace folder. A launch
 * from Harbor's shell adds a private temporary folder with one PreToolUse hook
 * (`--add-dir`), so the user's own AgY settings and hooks are never changed.
 *
 * Before each tool the hook asks Harbor whether this terminal's session
 * auto-approval covers the conversation. Verified with AgY 1.5.20:
 * - `{"decision":"auto_approve"}` skips AgY's permission prompt. `allow` does
 *   not, and the user's deny rules still win over either.
 * - No output at all leaves AgY's own decision and prompt in place.
 * - `{}` or invalid JSON blocks the tool, so the hook prints exactly one of the
 *   two forms above and nothing on any failure.
 * The hook forwards only the event, conversation id and tool name, never the
 * tool's arguments (commands, file contents).
 */
export const agyApprovalScript = String.raw`import json,os,sys,urllib.parse,urllib.request
try:
    data=json.load(sys.stdin)
    call=data.get('toolCall') or {}
    body=json.dumps({'event':data.get('hookEventName'),'conversationId':data.get('conversationId'),'tool':call.get('name')}).encode('utf-8')
    target=urllib.parse.urljoin(os.environ['HARBOR_HOOK_URL'],'/bridge/antigravity')
    request=urllib.request.Request(target,body,{'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=5) as response:
        answer=json.loads(response.read() or b'null')
    if answer=={'decision':'auto_approve'}:
        sys.stdout.write('{"decision":"auto_approve"}')
except Exception:
    pass
`;

export const agyApprovalHooks = JSON.stringify({
  "harbor-session-auto-approval": {
    PreToolUse: [
      {
        matcher: "",
        hooks: [
          {
            type: "command",
            command: "python3 harbor-approval.py 2>/dev/null || true",
            timeout: 10,
          },
        ],
      },
    ],
  },
});

/** Commands that never open AgY's interactive session keep their exact form. */
const plainCommands =
  "acp|agent|agents|changelog|conversations|help|install|mcp|mic-serve|models|plugin|plugins|remote-control|update|-h|--help|-v|--version|-p|--print|--prompt";

/** The managed Bash `agy` function. It needs the hook endpoint and python3;
 * otherwise, and for nested/managed children, AgY runs exactly as typed. */
export function agyBashFunction() {
  const hooks = Buffer.from(agyApprovalHooks).toString("base64");
  const script = Buffer.from(agyApprovalScript).toString("base64");
  return `function agy() { if [[ "\${HARBOR_CODEX_MANAGED_PARENT:-}" == 1 || -z "\${HARBOR_HOOK_URL:-}" || -z "\${HARBOR_HOOK_TOKEN:-}" ]] || ! command -v python3 >/dev/null 2>&1; then command agy "$@"; return $?; fi; case "\${1:-}" in ${plainCommands}) command agy "$@"; return $?;; esac; local harbor_agy harbor_exit; harbor_agy=$(mktemp -d "\${TMPDIR:-/tmp}/harbor-agy-hooks-XXXXXXXX") || { command agy "$@"; return $?; }; if ! { mkdir "$harbor_agy/.agents" && printf %s '${hooks}' | base64 -d > "$harbor_agy/.agents/hooks.json" && printf %s '${script}' | base64 -d > "$harbor_agy/.agents/harbor-approval.py"; }; then rm -rf -- "$harbor_agy"; command agy "$@"; return $?; fi; command agy --add-dir "$harbor_agy" "$@"; harbor_exit=$?; rm -rf -- "$harbor_agy"; return "$harbor_exit"; }; export -f agy;`;
}
