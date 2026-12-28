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
 * tool's arguments (commands, file contents). A tool of Harbor itself goes as
 * "harbor:<name>" with the session it is for: AgY calls every MCP tool through
 * one of its own.
 */
export const agyApprovalScript = String.raw`import json,os,sys,urllib.parse,urllib.request
try:
    data=json.load(sys.stdin)
    call=data.get('toolCall') or {}
    name=call.get('name')
    args=call.get('args') or {}
    if name=='call_mcp_tool' and args.get('ServerName')=='harbor':
        name='harbor:'+str(args.get('ToolName'))
        asked=args.get('Arguments') or {}
        to=asked.get('to') or asked.get('agent')
    else:
        to=None
    body=json.dumps({'event':data.get('hookEventName'),'conversationId':data.get('conversationId'),'tool':name,**({'to':to} if isinstance(to,str) else {})}).encode('utf-8')
    target=urllib.parse.urljoin(os.environ['HARBOR_HOOK_URL'],'/bridge/antigravity')
    request=urllib.request.Request(target,body,{'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=5) as response:
        answer=json.loads(response.read() or b'null')
    if answer=={'decision':'auto_approve'}:
        sys.stdout.write('{"decision":"auto_approve"}')
except Exception:
    pass
`;

/**
 * Turns of AgY on a server:
 * - PreInvocation adds the project's notes (`injectSteps`) when a turn starts
 *   and what changed later. Harbor answers with nothing when there is no news.
 * - Stop tells that the turn is over, which may answer another session, and
 *   continues once (`{"decision":"continue"}`) to save what is missing.
 * Unlike PreToolUse, `{}` means "no change" here. The user's message, the
 * model's text and the transcript are never sent, only whether Harbor itself
 * had entered the message.
 * It runs before every model call, so when Harbor does not answer within 3 s
 * the file harbor-notes.quiet beside it stops further tries for 2 minutes. The
 * next one then says `missed`: what Harbor told AgY did not arrive. The thread
 * is what ends the wait: urllib's timeout holds for each read, so an answer
 * that trickles in would take longer.
 */
export const agyNotesScript = String.raw`import json,os,re,sys,threading,time,urllib.parse,urllib.request
answer={}
try:
    quiet=os.path.join(os.path.dirname(os.path.abspath(__file__)),'harbor-notes.quiet')
    data=json.load(sys.stdin)
    event=data.get('hookEventName')
    body={'event':event,'conversationId':data.get('conversationId')}
    if event=='Stop':
        body['continued']=bool(data.get('continuationActive'))
        body['finished']=data.get('terminationReason')=='NO_TOOL_CALL'
    else:
        body['cwd']=data.get('cwd') or ''
        if data.get('invocationNum')==0:
            body['prompt']='peer' if re.match(r'\s*\[Harbor [0-9a-f]{8}\] ',str(data.get('lastUserInput') or '')) else 'user'
    try:
        resting=0<=time.time()-os.path.getmtime(quiet)<120
    except OSError:
        resting=False
    if not resting:
        if os.path.exists(quiet):
            body['missed']=True
        target=urllib.parse.urljoin(os.environ['HARBOR_HOOK_URL'],'/bridge/antigravity')
        request=urllib.request.Request(target,json.dumps(body).encode('utf-8'),{'Authorization':'Bearer '+os.environ['HARBOR_HOOK_TOKEN'],'Content-Type':'application/json'})
        texts=[]
        def ask():
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=3) as response:
                    texts.append(response.read())
            except Exception:
                pass
        call=threading.Thread(target=ask,daemon=True)
        call.start()
        call.join(3)
        if texts:
            if os.path.exists(quiet):
                os.unlink(quiet)
            reply=json.loads(texts[0] or b'null')
            if isinstance(reply,dict) and set(reply)<={'injectSteps','decision','reason'}:
                answer=reply
        else:
            open(quiet,'w').close()
except Exception:
    answer={}
sys.stdout.write(json.dumps(answer))
`;

const notesHook = {
  type: "command",
  command: "python3 harbor-notes.py 2>/dev/null || true",
  timeout: 10,
};
const approvalHook = {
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
};
export const agyTurnHooks = JSON.stringify({
  "harbor-notes": { Stop: [notesHook] },
  ...approvalHook,
});
export const agyNotesHooks = JSON.stringify({
  "harbor-notes": { PreInvocation: [notesHook], Stop: [notesHook] },
  ...approvalHook,
});

/** Commands that never open AgY's interactive session keep their exact form. */
const plainCommands =
  "acp|agent|agents|changelog|conversations|help|install|mcp|mic-serve|models|plugin|plugins|remote-control|update|-h|--help|-v|--version|-p|--print|--prompt";

/** The managed Bash `agy` function. It needs the hook endpoint and python3;
 * otherwise, and for nested/managed children, AgY runs exactly as typed. The
 * notes' hook before every model call costs a process, so it is there only
 * where the user has a project. AgY also reads Harbor's tools from the added
 * folder, which only this user can open and which goes when AgY ends. */
export function agyBashFunction(notesInUse = false) {
  const base64 = (text: string) => Buffer.from(text).toString("base64");
  const hooks = base64(notesInUse ? agyNotesHooks : agyTurnHooks);
  const script = base64(agyApprovalScript);
  const notes = ` && printf %s '${base64(agyNotesScript)}' | base64 -d > "$harbor_agy/.agents/harbor-notes.py"`;
  const tools = ` && if [[ -n "\${HARBOR_SESSION_TOKEN:-}" ]]; then printf '{"mcpServers":{"harbor":{"serverUrl":"%s/bridge/mcp?wait=170","headers":{"Authorization":"Bearer %s"}}}}' "\${HARBOR_HOOK_URL%%/bridge/*}" "$HARBOR_SESSION_TOKEN" > "$harbor_agy/.agents/mcp_config.json"; fi`;
  return `function agy() { if [[ "\${HARBOR_CODEX_MANAGED_PARENT:-}" == 1 || -z "\${HARBOR_HOOK_URL:-}" || -z "\${HARBOR_HOOK_TOKEN:-}" ]] || ! command -v python3 >/dev/null 2>&1; then command agy "$@"; return $?; fi; case "\${1:-}" in ${plainCommands}) command agy "$@"; return $?;; esac; local harbor_agy harbor_exit; harbor_agy=$(mktemp -d "\${TMPDIR:-/tmp}/harbor-agy-hooks-XXXXXXXX") || { command agy "$@"; return $?; }; if ! { mkdir "$harbor_agy/.agents" && printf %s '${hooks}' | base64 -d > "$harbor_agy/.agents/hooks.json" && printf %s '${script}' | base64 -d > "$harbor_agy/.agents/harbor-approval.py"${notes}${tools}; }; then rm -rf -- "$harbor_agy"; command agy "$@"; return $?; fi; command agy --add-dir "$harbor_agy" "$@"; harbor_exit=$?; rm -rf -- "$harbor_agy"; return "$harbor_exit"; }; export -f agy;`;
}
