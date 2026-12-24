import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import express from "express";
import { build } from "esbuild";
import { _electron, type Page } from "playwright";
import type { LiveAnswerPiece } from "../shared/live-answer";
import type { MessageItem } from "../shared/types";

/** One thing that reaches Harbor, `at` ms after the start. */
interface Step {
  at: number;
  /** The CLI paints its whole screen. */
  rows?: string[];
  /** Harbor typesets a text of the CLI, whose rows only reserve the space. */
  block?: { id: string; requestId: string; text: string };
  /** The model writes on, which the CLI has not drawn yet. */
  live?: LiveAnswerPiece;
  /** The conversation as it is saved from now on. */
  saved?: MessageItem[];
  /** What waits for the AI by the record from now on. */
  waiting?: string[];
  state?: "working" | "waiting" | "idle";
}
interface Script {
  provider: "claude" | "codex";
  name?: string;
  /** When the CLI draws each text. */
  drawn?: number[];
  question: string;
  /** Beginning of every text the turn writes. */
  texts: string[];
  commands: string[];
  steps: Step[];
}
interface Sample {
  t: number;
  /** How often each of them is on the page, typeset and as terminal rows. */
  question: [number, number];
  texts: [number, number][];
  commands: number[];
  height: number;
  hidden: boolean;
}

const width = 100,
  height = 24;
const dim = (text: string) => `\x1b[38;5;244m${text}\x1b[0m`;
const box = (text: string) => `\x1b[48;2;238;240;243m${text}\x1b[K\x1b[0m`;
const item = (
  id: string,
  kind: MessageItem["kind"],
  text: string,
  extra: Partial<MessageItem> = {},
): MessageItem => ({
  id,
  kind,
  text,
  turnId: "turn",
  turnStatus: "inProgress",
  ...extra,
});
const call = (n: number, command: string) =>
  item(`c${n}`, "command", "Bash", {
    status: "started",
    toolUseId: `t${n}`,
    detail: `command: ${command}`,
  });
const result = (n: number) =>
  item(`r${n}`, "tool", "도구 결과", {
    status: "completed",
    toolUseId: `t${n}`,
    detail: Array.from({ length: 9 }, (_, row) => `synthetic output ${n}.${row}`).join("\n"),
  });
/** A turn that has ended: only now its last text is known to be the answer. */
const ended = (items: MessageItem[]) =>
  items.map(
    (entry): MessageItem => ({
      ...entry,
      turnStatus: "completed",
      ...(entry.kind === "assistant" ? { phase: entry.id === "a3" ? "final_answer" : "commentary" } : {}),
    }),
  );
const question = "합성 시험 두 가지를 돌리고 결과를 정리해 줘";
const texts = [
  "먼저 첫째 시험을 돌리겠습니다. 이 문장은 저장되기 전에도 한 모습으로 보여야 합니다.",
  "첫째 시험이 끝났습니다. 이어서 둘째 시험을 돌려 두 결과를 견주어 보겠습니다.",
  "두 시험이 모두 끝났습니다. 둘째 시험이 4초 더 걸렸고 나머지는 같았습니다.",
];
const commands = ["npm run first-fixture", "npm run second-fixture"];
/** The CLI's own area stays at the bottom; older rows leave at the top. */
const screen = (rows: string[], below: string[]) => {
  const room = height - below.length;
  return [
    ...(rows.length > room
      ? rows.slice(rows.length - room)
      : [...rows, ...Array.from({ length: room - rows.length }, () => "")]),
    ...below,
  ];
};

/** Claude prints a text at once and Harbor typesets it a moment later. The
 * bullet of its running tool blinks, and what it saves is read seconds later.
 * `written`: Harbor's mod hands on what the model writes until then. */
function claude(written = false): Script {
  const id = (n: number) => String(n).repeat(20),
    rule = "─".repeat(width);
  const composer = [
    "",
    rule,
    "❯ ",
    rule,
    "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
  ];
  const steps: Step[] = [];
  const working = (at: number, rows: string[]) =>
    steps.push({ at, rows: screen(rows, [`✻ Working… (${Math.floor(at / 1000)}s · ↓ 47 tokens)`, ...composer]) });
  const typeset = (n: number) => [
    ...Array.from({ length: 3 }, (_, row) => `  ~HBR:${id(n)}:${row}~`),
    "",
  ];
  /** How long before its text is drawn a tool has ended. */
  const ahead = written ? 1250 : 0;
  const text = (at: number, before: string[], n: number) => {
    if (written) {
      const all = texts[n - 1],
        from = Math.max(150, at - 1200),
        size = 4;
      if (at > ahead) working(at - ahead, before);
      for (let start = 0; start < all.length; start += size)
        steps.push({
          at: from + ((at - 100 - from) * start) / all.length,
          live: { answer: `turn:${n}:0:0`, from: start, text: all.slice(start, start + size) },
        });
      steps.push({ at: at - 50, live: { answer: `turn:${n}:0:0`, from: all.length, text: "", done: true } });
    }
    working(at, [...before, `● ${texts[n - 1]}`, ""]);
    steps.push({ at: at + 60, block: { id: id(n), requestId: `a${n}`, text: texts[n - 1] } });
    working(at + 60, [...before, ...typeset(n)]);
  };
  const tool = (from: number, to: number, before: string[], n: number) => {
    for (let at = from, on = true; at < to - ahead; at += 300, on = !on)
      working(at, [
        ...before,
        `${on ? dim("●") : " "} \x1b[1mRunning 1 shell command…\x1b[0m`,
        dim(`  ⎿  $ ${commands[n - 1]}`),
        "",
      ]);
  };
  const asked = [box(`❯ ${question}`), ""],
    ran = [dim("  Ran 1 shell command"), ""];
  steps.push({ at: 0, state: "working" });
  working(100, asked);
  steps.push({ at: 350, saved: [item("q", "user", question)] });
  text(700, asked, 1);
  const first = [...asked, ...typeset(1)];
  tool(1000, 2700, first, 1);
  const one = [item("q", "user", question), item("a1", "assistant", texts[0]), call(1, commands[0])];
  steps.push({ at: 1900, saved: one });
  // The question and the beginning of the first text have left the screen.
  const later = [...typeset(1).slice(1), ...ran];
  text(2700, later, 2);
  const second = [...later, ...typeset(2)];
  tool(3000, 5500, second, 2);
  const two = [...one, result(1), item("a2", "assistant", texts[1]), call(2, commands[1])];
  steps.push({ at: 5100, saved: two });
  const last = [...typeset(2), ...ran];
  text(5500, last, 3);
  steps.push({
    at: 5700,
    state: "idle",
    rows: screen([...last, ...typeset(3)], ["✻ Churned for 5s · done", ...composer.slice(0, -1), "  ⏵⏵ auto mode on"]),
  });
  steps.push({ at: 6500, saved: ended([...two, result(2), item("a3", "assistant", texts[2])]) });
  // Two of them go on at the same time.
  steps.sort((a, b) => a.at - b.at);
  return {
    provider: "claude",
    ...(written ? { name: "claude, whose text is shown while it is written," } : {}),
    drawn: [700, 2700, 5500],
    question,
    texts,
    commands,
    steps,
  };
}

/** Codex types a text letter by letter and takes its status away meanwhile.
 * It saves a question seconds later and a command when it has ended. */
function codex(): Script {
  const steps: Step[] = [];
  const composer = [
    box(""),
    box("› Ask Codex to do anything"),
    box(""),
    "  gpt-5.4 default · /fixture",
    "  ? for shortcuts",
  ];
  const paint = (at: number, rows: string[]) => steps.push({ at, rows: screen(rows, ["", ...composer]) });
  const working = (at: number, rows: string[]) =>
    steps.push({
      at,
      rows: screen(rows, [
        `• Working (${Math.floor(at / 1000)}s • esc to interrupt)`,
        dim("  └ Tip: Press ctrl+r to search previously entered prompts."),
        "",
        ...composer,
      ]),
    });
  const type = (from: number, before: string[], n: number) => {
    const text = texts[n - 1];
    let at = from;
    for (let length = 3; length < text.length + 3; length += 3, at += 40)
      paint(at, [...before, `• ${text.slice(0, length).trimEnd()}`]);
    return at;
  };
  const asked = [box(""), box(`› ${question}`), box(""), ""],
    line = (n: number) => [`• ${texts[n - 1]}`],
    tool = (n: number, verb: string) => `    ▸ \x1b[1m${verb}\x1b[0m ${commands[n - 1]}`;
  steps.push({ at: 0, state: "working" });
  working(100, asked);
  let at = type(700, asked, 1);
  const first = [...asked, ...line(1)];
  working(at, [...first, ""]);
  const one = [item("q", "user", question), item("a1", "assistant", texts[0], { phase: "commentary" })];
  steps.push({ at: at + 100, saved: one });
  for (let step = 0; step < 4; step++) working(at + 200 + step * 300, [...first, tool(1, "Running"), ""]);
  at += 1500;
  const ran = [...first, tool(1, "Ran"), ""];
  working(at, ran);
  const command = (n: number) =>
    item(`c${n}`, "command", commands[n - 1], { status: "completed", detail: `synthetic output ${n}` });
  at = type(at + 400, ran, 2);
  const second = [...ran, ...line(2)];
  working(at, [...second, ""]);
  const two = [...one, command(1), item("a2", "assistant", texts[1], { phase: "commentary" })];
  steps.push({ at: at + 50, saved: two });
  for (let step = 0; step < 4; step++) working(at + 200 + step * 300, [...second, tool(2, "Running"), ""]);
  at += 1500;
  const done = [...second, tool(2, "Ran"), ""];
  working(at, done);
  at = type(at + 400, done, 3);
  steps.push({
    at,
    state: "idle",
    rows: screen(
      [...second, tool(2, "Ran"), "", dim("▸ Worked for 9s • 1:15 PM"), "", ...line(3)],
      ["", ...composer],
    ),
  });
  steps.push({ at: at + 900, saved: ended([...two, command(2), item("a3", "assistant", texts[2])]) });
  return { provider: "codex", question, texts, commands, steps };
}

const message = "색은 파란색으로 해 주고 이름도 함께 바꿔 줘";
/** The user says something while a command runs. It waits until the command has
 * ended, is in the turn from then on, and is read from the record much later. */
function meanwhile(provider: "claude" | "codex"): Script {
  const base = provider === "claude" ? claude() : codex();
  const steps: Step[] = [];
  const rows = (at: number, above: string[], status = true) =>
    steps.push({
      at,
      rows: screen(
        above,
        provider === "claude"
          ? [
              ...(status
                ? [`✻ Working… (${Math.floor(at / 1000)}s · ↓ 47 tokens)`, dim("  ⎿  Tip: Use /btw to ask a quick side question without interrupting the work")]
                : ["✻ Churned for 7s · done"]),
              "",
              "─".repeat(width),
              "❯ ",
              "─".repeat(width),
              "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt",
            ]
          : [
              ...(status ? [`• Working (${Math.floor(at / 1000)}s • esc to interrupt)`, ""] : [""]),
              box(""),
              box("› Ask Codex to do anything"),
              box(""),
              "  gpt-5.4 default · /fixture",
              "  ? for shortcuts",
            ],
      ),
    });
  const ask = (text: string) => (provider === "claude" ? [box(`❯ ${text}`), ""] : [box(""), box(`› ${text}`), box(""), ""]);
  const line = (n: number) => [`${provider === "claude" ? "●" : "•"} ${texts[n - 1]}`, ""];
  const tool = (n: number, on: boolean, offer = false) =>
    provider === "claude"
      ? on
        ? [
            `${dim("●")} \x1b[1mRunning 1 shell command…\x1b[0m`,
            dim(`  ⎿  $ ${commands[n - 1]}`),
            ...(offer ? [dim("     (ctrl+b to run in background)")] : []),
            "",
          ]
        : [dim("  Ran 1 shell command"), ""]
      : [`    ▸ \x1b[1m${on ? "Running" : "Ran"}\x1b[0m ${commands[n - 1]}`, ""];
  const begin = [...ask(question), ...line(1)],
    waits = provider === "claude" ? [...ask(message).slice(0, 1), dim("  ⎿  Queued · ctrl+x ctrl+s to send now"), ""] : [];
  const one = [item("q", "user", question), item("a1", "assistant", texts[0], { phase: "commentary" })];
  const first = provider === "claude" ? [call(1, commands[0])] : [];
  const ran = (n: number) =>
    provider === "claude"
      ? [call(n, commands[n - 1]), result(n)]
      : [item(`c${n}`, "command", commands[n - 1], { status: "completed", detail: `synthetic output ${n}` })];
  steps.push({ at: 0, state: "working", saved: one.slice(0, 1) });
  rows(100, ask(question));
  rows(500, [...begin, ...tool(1, true)]);
  steps.push({ at: 900, saved: [...one, ...first] });
  if (waits.length) {
    rows(3000, [...begin, ...tool(1, true), ...waits]);
    rows(3400, [...begin, ...tool(1, true, true), ...waits]);
  }
  const taken = [...begin, ...tool(1, false), ...ask(message)];
  // Claude takes it off its screen for a moment before it stands there again.
  if (waits.length) rows(4340, [...begin, ...tool(1, true, true)]);
  rows(4400, taken);
  rows(5200, [...taken, ...line(2)]);
  // Harbor typesets a text of Claude before the record of either is read.
  if (provider === "claude") {
    steps.push({ at: 5260, block: { id: "2".repeat(20), requestId: "a2", text: texts[1] } });
    rows(5300, [...taken, ...Array.from({ length: 3 }, (_, row) => `  ~HBR:${"2".repeat(20)}:${row}~`), ""]);
  }
  const all = [...one, ...ran(1), item("m", "user", message, { midTurn: true }), item("a2", "assistant", texts[1], { phase: "commentary" }), ...ran(2)];
  steps.push({ at: 7600, saved: all });
  rows(8200, [...ask(message), ...line(2), ...tool(2, false), ...line(3)], false);
  steps.push({ at: 8200, state: "idle" });
  steps.push({ at: 9000, saved: ended([...all, item("a3", "assistant", texts[2])]) });
  return { ...base, question: message, texts, commands: commands.slice(0, 1), steps };
}

const fixture = `
import React,{useEffect,useState}from'react';import{createRoot}from'react-dom/client';
import{Terminal}from'@xterm/xterm';import{TerminalReader}from'./src/client/TerminalReader';import{LiveDrafts}from'./src/client/live-drafts';
import'@xterm/xterm/css/xterm.css';import'./src/client/styles.css';import'./src/client/workspace.css';
import'./src/client/themes.css';import'./src/client/history.css';import'./src/client/terminal-layout.css';
import'./src/client/typography.css';
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'});
window.harborDesktop={workspaceTabs:()=>({})};
const provider=new URLSearchParams(location.search).get('provider');
const drafts=new LiveDrafts();
let saved=[],waiting=[];window.failing=location.search.includes('failing');window.requests=0;
window.fetch=async url=>{
  if(!String(url).includes('/history/'))return new Response('{"blocks":[]}',{headers:{'Content-Type':'application/json'}});
  window.requests++;await new Promise(resolve=>setTimeout(resolve,40));
  if(window.failing)return new Response('{"error":"The conversation cannot be read."}',{status:404,headers:{'Content-Type':'application/json'}});
  return new Response(JSON.stringify({thread:{id:'session',hostId:'local',title:'Synthetic',preview:'',cwd:'/fixture'},
    items:saved.filter(entry=>entry.kind==='user'||entry.kind==='assistant'),timeline:saved,...(waiting.length?{waiting}:{}),nextCursor:null}),{headers:{'Content-Type':'application/json'}});
};
const letters=text=>text.normalize('NFC').replace(/[^\\p{L}\\p{N}]+/gu,'');
const shown=node=>node.checkVisibility()&&node.getBoundingClientRect().height>0;
function Fixture(){
  const[term,setTerm]=useState(null),[blocks,setBlocks]=useState([]);
  const[info,setInfo]=useState({id:'terminal',hostId:'local',title:'Synthetic',cwd:'/fixture',program:provider,agentKind:provider,agentSessionId:'session',agentState:'idle',exited:false});
  useEffect(()=>{
    const native=new Terminal({cols:${width},rows:${height},fontSize:13,lineHeight:1.25,allowProposedApi:true});
    native.open(document.getElementById('native'));setTerm(native);window.native=native;
    const apply=step=>{
      if(step.saved)saved=step.saved;
      if(step.waiting)waiting=step.waiting;
      if(step.block)setBlocks(list=>[...list,{terminalId:'terminal',sessionId:'session',...step.block}]);
      if(step.live)drafts.apply({sessionId:'session',...step.live});
      if(step.rows)native.write('\\x1b[?2026h\\x1b[H\\x1b[2J'+step.rows.join('\\r\\n')+'\\x1b['+(step.rows.findLastIndex(row=>/[❯›] /.test(row))+1)+';3H\\x1b[?2026l');
      if(step.state)setInfo(value=>({...value,agentState:step.state}));
    };
    window.setState=agentState=>setInfo(value=>({...value,agentState}));window.apply=apply;
    /** Where the terminal rows with these words are: seen, out of the view or not there. */
    window.where=keys=>{const root=document.querySelector('.terminal-conversation'),view=root.querySelector('.terminal-conversation-body').getBoundingClientRect(),
      rows=[...root.querySelectorAll('[data-native-row]')].filter(shown);
      return keys.map(key=>{const found=rows.filter(row=>row.textContent.includes(key));if(found.length!==1)return String(found.length);
        const box=found[0].getBoundingClientRect();return box.top>=view.top-2&&box.bottom<=view.bottom+2?'seen':'outside';});};
    window.watch=(pick)=>{window.seen=[];const started=performance.now();let last='';const sample=()=>{const now=pick(),text=JSON.stringify(now);if(text===last)return;last=text;window.seen.push({t:Math.round(performance.now()-started),now});};
      const frame=()=>{sample();window.watching=requestAnimationFrame(frame);};frame();};
    window.play=({question,texts,commands,steps})=>{
      const keys=texts.map(text=>letters(text).slice(0,12)),asked=letters(question);
      const started=performance.now();window.samples=[];
      const sample=()=>{
        const root=document.querySelector('.terminal-conversation');if(!root)return;
        const read=selector=>[...root.querySelectorAll(selector)].filter(shown).map(node=>letters(node.textContent));
        const typeset=read('.transcript-message,.transcript-commentary:not(.terminal-native-answer-text),.terminal-native-answer'),
          raw=read('[data-native-row]').join(''),lines=read('.transcript-step');
        const count=key=>[typeset.filter(text=>text.includes(key)).length,raw.split(key).length-1];
        window.samples.push({t:Math.round(performance.now()-started),question:count(asked),texts:keys.map(count),
          commands:commands.map(command=>lines.filter(line=>line.includes(letters(command))).length+raw.split(letters(command)).length-1),
          height:root.querySelector('.terminal-conversation-body').scrollHeight,hidden:root.hidden});
      };
      new MutationObserver(sample).observe(document.getElementById('root'),{childList:true,subtree:true,characterData:true,attributes:true});
      const next=index=>{if(index===steps.length){setTimeout(()=>{sample();window.finished=true;},1500);return;}
        setTimeout(()=>{apply(steps[index]);next(index+1);},Math.max(0,steps[index].at-(performance.now()-started)));};
      next(0);
    };
    return()=>native.dispose();
  },[]);
  return <><div style={{position:'relative',width:900,height:300,overflow:'hidden'}}><div id="native" style={{height:'100%'}}/></div>
    {term&&<TerminalReader term={term} info={info} blocks={blocks} drafts={drafts} historySessionId="session" raw={false} active/>}</>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);`;

async function open(
  provider: string,
  query: string,
  run: (page: Page, directory: string, errors: string[]) => Promise<void>,
) {
  const root = resolve(".cache/live-answer-tests");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "run-"));
  await build({
    stdin: { contents: fixture, resolveDir: process.cwd(), sourcefile: "live-answer-fixture.tsx", loader: "tsx" },
    bundle: true,
    outfile: join(directory, "fixture.js"),
    format: "esm",
    logLevel: "silent",
    external: ["/fonts/*"],
    loader: { ".woff": "file", ".woff2": "file", ".ttf": "file" },
  });
  const app = express();
  app.use(express.static(directory));
  app.get("/", (_req, res) =>
    res
      .type("html")
      .send(
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
      ),
  );
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const main = join(directory, "electron.cjs");
  await writeFile(
    main,
    `const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory, "profile"))});app.commandLine.appendSwitch('disable-gpu');app.whenReady().then(()=>{new BrowserWindow({show:false,width:950,height:700,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}}).loadURL('http://127.0.0.1:${port}/?provider=${provider}&${query}');});app.on('window-all-closed',()=>app.quit());`,
  );
  let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    delete env.ELECTRON_RUN_AS_NODE;
    desktop = await _electron.launch({ args: [main], env });
    const page = await desktop.firstWindow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text());
    });
    await page.locator(".terminal-conversation").waitFor({ state: "attached", timeout: 15000 });
    await run(page, directory, errors);
  } finally {
    await desktop?.close();
    server.close();
    if (directory.startsWith(root + sep))
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

for (const script of [claude(), claude(true), codex()])
  test(
    `while ${script.name ?? script.provider} answers nothing on the page comes and goes or turns back into terminal rows`,
    { skip: process.platform !== "win32", timeout: 90000 },
    () =>
      open(script.provider, "", async (page, _directory, errors) => {
        await page.evaluate((value) => (window as any).play(value), script);
        await page.waitForFunction(() => (window as any).finished, null, { timeout: 45000 });
        const samples: Sample[] = await page.evaluate(() => (window as any).samples);
        const about = (sample: Sample) => `${sample.t} ms: ${JSON.stringify(sample)}`;
        assert.ok(samples.length > 20, String(samples.length));
        assert.equal(samples.some((sample) => sample.hidden), false);
        /** Typeset exactly once from its first appearance on, never as rows. */
        const steady = (name: string, read: (sample: Sample) => [number, number]) => {
          const from = samples.findIndex((sample) => read(sample).some(Boolean));
          assert.ok(from >= 0, `${name} never appeared`);
          for (const sample of samples.slice(from))
            assert.deepEqual(read(sample), [1, 0], `${name} at ${about(sample)}`);
        };
        steady("the question", (sample) => sample.question);
        script.texts.forEach((text, index) => steady(text, (sample) => sample.texts[index]));
        if (script.name)
          script.texts.forEach((text, index) => {
            const { t } = samples.find((sample) => sample.texts[index][0])!;
            assert.ok(t < script.drawn![index] - 250, `${text} waited for the CLI until ${t} ms`);
          });
        script.commands.forEach((command, index) => {
          let vanished = 0;
          samples.forEach((sample, at) => {
            const shown = sample.commands[index];
            assert.ok(shown <= 1, `${command} twice at ${about(sample)}`);
            if (at && samples[at - 1].commands[index] > shown) vanished++;
          });
          assert.ok(samples.some((sample) => sample.commands[index]), `${command} never appeared`);
          // Its group folds once, when the next text begins.
          assert.equal(vanished, 1, `${command} came and went ${vanished} times`);
        });
        // The page only grows. A row of the CLI's own area may go.
        let highest = 0;
        for (const sample of samples) {
          assert.ok(sample.height > highest - 45, `the page fell back at ${about(sample)}`);
          highest = Math.max(highest, sample.height);
        }
        assert.deepEqual(errors, []);
      }),
  );

for (const script of [meanwhile("claude"), meanwhile("codex")])
  test(
    `what the user says while ${script.provider} works stays a question of its own in its place`,
    { skip: process.platform !== "win32", timeout: 90000 },
    () =>
      open(script.provider, "", async (page, _directory, errors) => {
        await page.evaluate((value) => (window as any).play(value), script);
        // Codex lists what waits above its input. Claude's stands in its transcript.
        if (script.provider === "claude")
          await page
            .locator(".conversation-unsaved-question")
            .getByText("보냄, AI가 아직 읽지 않음 · 바로 보내기 ctrl+x ctrl+s", { exact: true })
            .waitFor({ timeout: 15000 });
        await page.waitForFunction(() => (window as any).finished, null, { timeout: 45000 });
        assert.equal(await page.locator(".conversation-unsaved-question").count(), 0);
        const samples: Sample[] = await page.evaluate(() => (window as any).samples);
        const from = samples.findIndex((sample) => sample.question.some(Boolean));
        assert.ok(from >= 0, "it never appeared");
        for (const sample of samples.slice(from))
          assert.deepEqual(sample.question, [1, 0], `${sample.t} ms: ${JSON.stringify(sample)}`);
        // The work above it folds when the AI is given the message, not only
        // when the next text begins.
        const folded = samples.findIndex((sample, at) => at > from && !sample.commands[0]),
          answered = samples.findIndex((sample) => sample.texts[1].some(Boolean));
        assert.ok(folded > 0 && folded < answered, `folded at ${folded}, answered at ${answered}`);
        assert.deepEqual(
          await page.evaluate(() =>
            [...document.querySelectorAll(".terminal-conversation :is(.transcript-message, .transcript-commentary, .conversation-work)")].map((node) =>
              node.matches(".conversation-work")
                ? `work ${(node as HTMLDetailsElement).open ? "open" : "folded"}`
                : node.matches(".user") ? "user" : "text",
            ),
          ),
          ["user", "text", "work folded", "user", "text", "work folded", "text"],
        );
        assert.deepEqual(errors, []);
      }),
  );

test(
  "a message that waits stays on display when a small window has no room for it",
  { skip: process.platform !== "win32", timeout: 60000 },
  () =>
    open("claude", "", async (page, _directory, errors) => {
      const messages = ["첫째로 색을 파란색으로 바꿔 줘", "둘째로 이름도 함께 바꿔 줘", "셋째로 시험을 하나 더해 줘"];
      const apply = (step: Omit<Step, "at">) => page.evaluate((value) => (window as any).apply(value), step);
      const footer = ["✻ Working… (3s · ↓ 47 tokens)", "", "─".repeat(width), "❯ ", "─".repeat(width), "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"];
      const work = [`● ${texts[0]}`, "", `${dim("●")} \x1b[1mRunning 1 shell command…\x1b[0m`, dim(`  ⎿  $ ${commands[0]}`), ""];
      const waits = (...list: string[]) => [...list.map((text) => box(`❯ ${text}`)), dim("  ⎿  Queued · ctrl+x ctrl+s to send now"), ""];
      const saved = [item("q", "user", question), item("a1", "assistant", texts[0], { phase: "commentary" }), call(1, commands[0])];
      const shown = page.locator(".conversation-unsaved-question");
      const said = (selector: string) => page.locator(selector).allTextContents().then((all) => all.map((text) => messages.findIndex((message) => text.includes(message))));
      await apply({ state: "working", saved, rows: screen([box(`❯ ${question}`), "", ...work, ...waits(...messages.slice(0, 2))], footer), waiting: messages.slice(0, 2) });
      await shown.nth(1).waitFor({ timeout: 15000 });
      // The third takes the first one's place in the window.
      await apply({ rows: screen([...work, ...waits(...messages.slice(1))], footer), waiting: messages });
      await shown.nth(2).waitFor({ timeout: 5000 });
      assert.deepEqual(await said(".conversation-unsaved-question"), [0, 1, 2]);
      // A dialog that takes the whole window stands below them. The hook of a
      // message sent just before it says that Claude works.
      const lines = Array.from({ length: height - 5 }, (_, n) => `  ${n + 20} synthetic row ${n + 20}`);
      await apply({ rows: [...lines, " Do you want to create fixture.txt?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend"] });
      await page.locator("[data-native-row]").getByText("Do you want to create fixture.txt?").waitFor({ timeout: 5000 });
      await page.waitForTimeout(700);
      assert.deepEqual(await said(".conversation-unsaved-question"), [0, 1, 2]);
      const [message, dialog] = await Promise.all([shown.last().boundingBox(), page.locator("[data-native-row]").filter({ hasText: "20 synthetic row 20" }).boundingBox()]);
      assert.ok(message!.y + message!.height <= dialog!.y + 1, `${message!.y} + ${message!.height}, ${dialog!.y}`);
      // Taken back into the input, none of them waits. The record tells later,
      // and the hook of a dialog that has its answer still says "waiting".
      const draft = [...footer.slice(0, 3), `❯ ${messages[0]}`, ...messages.slice(1).map((text) => `  ${text}`), ...footer.slice(4)];
      await apply({ state: "waiting", rows: screen(work, draft) });
      await shown.first().waitFor({ state: "detached", timeout: 5000 });
      await page.waitForTimeout(300);
      assert.deepEqual(await said(".conversation-unsaved-question"), []);
      // Sent once more they wait, with no room for any. The input tells.
      const offers = footer.map((row) => (row === "❯ " ? "❯ Press up to edit queued messages" : row));
      await apply({ state: "working", rows: screen(work, offers) });
      await shown.nth(2).waitFor({ timeout: 5000 });
      assert.deepEqual(await said(".conversation-unsaved-question"), [0, 1, 2]);
      // Read by the AI, each is a saved message and none of them waits.
      await apply({
        rows: screen([dim("  Ran 1 shell command"), "", ...messages.slice(1).flatMap((text) => [box(`❯ ${text}`), ""]), `● ${texts[1]}`, ""], footer),
        saved: [...saved, result(1), ...messages.map((text, n) => item(`m${n}`, "user", text, { midTurn: true })), item("a2", "assistant", texts[1], { phase: "commentary" })],
        waiting: [],
      });
      await shown.first().waitFor({ state: "detached", timeout: 10000 });
      assert.deepEqual(await said(".terminal-conversation .transcript-message.user"), [-1, 0, 1, 2]);
      assert.deepEqual(errors, []);
    }),
);

for (const provider of ["claude", "codex"] as const)
  test(
    `the first question to ${provider} is on display as soon as it is taken`,
    { skip: process.platform !== "win32", timeout: 60000 },
    () =>
      open(provider, "", async (page, _directory, errors) => {
        const banner = [
          "  Synthetic CLI v1.2.3",
          "  A model of the fixture · a plan of the fixture",
          "  /fixture/with/a/name/that/fills/the/row",
          "",
          "  Tip: these rows leave when the question takes their place.",
          "",
        ];
        const footer =
          provider === "claude"
            ? ["─".repeat(width), "❯ ", "─".repeat(width), "  ⏵⏵ auto mode on (shift+tab to cycle)"]
            : [box(""), box("› Ask Codex to do anything"), box(""), "  gpt-5.4 default · /fixture", "  ? for shortcuts"];
        const asked =
          provider === "claude"
            ? [box(`❯ ${question}`), "", "✻ Working… (0s)", ""]
            : [box(""), box(`› ${question}`), box(""), "", "• Working (0s • esc to interrupt)", ""];
        await page.evaluate((rows) => (window as any).apply({ rows, saved: [] }), screen(banner, footer));
        await page.locator(".terminal-native-flow").getByText(/Synthetic CLI v1\.2\.3/).waitFor();
        await page.waitForTimeout(500);
        const waited = await page.evaluate(
          async ({ rows, question }) => {
            const started = performance.now();
            (window as any).apply({ rows, state: "working" });
            while (
              performance.now() - started < 3000 &&
              ![...document.querySelectorAll(".transcript-message.user")].some((node) => node.textContent!.includes(question))
            )
              await new Promise((resolve) => setTimeout(resolve, 10));
            return Math.round(performance.now() - started);
          },
          { rows: screen([...banner, ...asked], footer), question },
        );
        // The rows of an earlier screen are kept for 350 ms when most of them leave.
        assert.ok(waited < 200, `${waited} ms`);
        assert.deepEqual(errors, []);
      }),
  );

test(
  "a conversation that cannot be read says so without blinking",
  { skip: process.platform !== "win32", timeout: 60000 },
  () =>
    open("claude", "failing", async (page) => {
      const notice = page.locator(".terminal-conversation .inline-error");
      await notice.waitFor({ state: "attached", timeout: 15000 });
      await page.evaluate(() => {
        const w = window as any,
          root = document.querySelector(".terminal-conversation")!;
        w.missing = 0;
        new MutationObserver(() => {
          if (!root.querySelector(".inline-error")) w.missing++;
        }).observe(root, { childList: true, subtree: true });
        w.before = w.requests;
        w.setState("working");
      });
      // It is still read again while the CLI works.
      await page.waitForFunction(() => (window as any).requests >= (window as any).before + 2, null, { timeout: 15000 });
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => (window as any).missing), 0);
      await page.evaluate(() => {
        (window as any).failing = false;
        (window as any).setState("idle");
      });
      await notice.waitFor({ state: "detached", timeout: 10000 });
    }),
);

test(
  "a question Codex asks meanwhile can be seen and answered from the first key to the last",
  { skip: process.platform !== "win32", timeout: 90000 },
  () =>
    open("codex", "", async (page, _directory, errors) => {
      const accent = (text: string) => `\x1b[38;2;40;90;160m${text}\x1b[0m`;
      const footer = [box(""), box("› Ask Codex to do anything"), box(""), "  gpt-5.4 default · /fixture", "  ? for shortcuts"];
      const above = [
        `• ${texts[0]}`,
        "",
        accent("? Which color?"),
        "",
        accent("  • Red"),
        accent("  • Blue"),
        "",
        accent("? What name?"),
        "",
        `• ${texts[1]}`,
        "",
      ];
      const working = (seconds: number) => ["• Working (" + seconds + "s • esc to interrupt)", ""];
      const queue = dim("•") + " Queued follow-up inputs";
      const keys = (more = "") => box(`  enter submit   ctrl+] skip   shift+→ main prompt${more}`);
      const choices = (chosen: number, typed = "Other") => [
        queue,
        "",
        box(""),
        box("  1 of 2"),
        box("  Which color?"),
        box(""),
        ...["Red", "Blue", "Green", typed].map((choice, index) =>
          box(`  ${index + 1 === chosen ? "›" : " "} ${index + 1}. ${choice}`),
        ),
        box(""),
        keys("   ctrl+↑ next question"),
      ];
      const field = (typed: string) => [queue, "", box(""), box("  What name?"), box(""), box(`  ${typed}`), box(""), keys()];
      const saved = [
        item("q", "user", question),
        item("a1", "assistant", texts[0], { phase: "commentary" }),
        item("call", "assistant", "Which color?\n- Red\n- Blue\n\nWhat name?", { phase: "final_answer" }),
      ];
      let seconds = 0;
      /** The clock above goes on while the user thinks and types. */
      const show = async (below: string[]) => {
        for (let tick = 0; tick < 3; tick++) {
          await page.evaluate((rows) => (window as any).apply({ rows }), screen(above, [...working(++seconds), ...below]));
          await page.waitForTimeout(90);
        }
      };
      await page.evaluate((step) => (window as any).apply(step), { at: 0, state: "working", saved });
      await show([queue, "  ? 2 questions", "    ctrl+↑ to answer", "", ...footer]);
      const watch = (found: string[]) =>
        page.evaluate((keys) => {
          const w = window as any;
          cancelAnimationFrame(w.watching);
          w.watch(() => [document.querySelector<HTMLElement>(".terminal-conversation")!.hidden, ...w.where(keys)]);
        }, found);
      const seen = () => page.evaluate(() => (window as any).seen as { t: number; now: (string | boolean)[] }[]);
      const always = (samples: Awaited<ReturnType<typeof seen>>, from: number, name: string) => {
        assert.ok(samples.length > from, `${name}: ${JSON.stringify(samples)}`);
        for (const { t, now } of samples.slice(from))
          assert.ok(now.every((value) => value === "seen" || value === false), `${name} at ${t} ms: ${JSON.stringify(now)}`);
      };
      await page.locator(".transcript-message", { hasText: "What name?" }).waitFor({ timeout: 10000 });
      // The reader looks at something older when the question is opened.
      await page.waitForFunction(
        () => {
          const body = document.querySelector(".terminal-conversation-body")!;
          return body.scrollTop > 100 && body.scrollHeight - body.clientHeight - body.scrollTop < 4;
        },
        null,
        { timeout: 5000 },
      );
      await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>(".terminal-conversation-body")!;
        body.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
        body.scrollTop = 0;
      });
      await page.waitForFunction(() => document.querySelector("[data-following=false]"), null, { timeout: 5000 });
      await page.evaluate(() => (window as any).native.input("\x1b[1;5A"));
      await show(choices(1));
      const visible = (found: string[]) =>
        page.waitForFunction(
          (keys) => (window as any).where(keys).every((value: string) => value === "seen"),
          found,
          { timeout: 5000 },
        );
      const panel = ["Working (", "Queued follow-up", "1 of 2", "Which color?", "1. Red", "2. Blue", "3. Green", "enter submit"];
      await visible(panel);
      await watch(panel);
      for (const chosen of [2, 3, 4, 3, 4]) await show(choices(chosen));
      for (const typed of ["b", "blue", "blue 3"]) await show(choices(4, typed));
      always(await seen(), 0, "choices");
      assert.deepEqual(await page.evaluate(() => (window as any).where(["4. blue 3"])), ["seen"]);
      // The next one has no choices, only a field to type in.
      await show(field("Type your answer"));
      const open = ["Working (", "What name?", "enter submit"];
      await visible([...open, "Type your answer"]);
      await watch(open);
      for (const typed of ["h", "har", "harbor"]) {
        await show(field(typed));
        assert.deepEqual(await page.evaluate((key) => (window as any).where([key]), `  ${typed}`), ["seen"]);
      }
      always(await seen(), 0, "field");
      // What is asked stands in the conversation once, and not as rows.
      const asked = await page.evaluate(() => {
        const root = document.querySelector(".terminal-conversation")!;
        return [
          [...root.querySelectorAll(".transcript-message")].filter((node) => node.textContent!.includes("Which color?")).length,
          [...root.querySelectorAll("[data-native-row]")].filter((node) => node.textContent!.includes("? W")).length,
        ];
      });
      assert.deepEqual(asked, [1, 0]);
      assert.deepEqual(errors, []);
    }),
);

test(
  "a surface Harbor does not know is on display soon, however often the rest is painted",
  { skip: process.platform !== "win32", timeout: 60000 },
  () =>
    open("claude", "", async (page, _directory, errors) => {
      const rule = "─".repeat(width),
        composer = ["", rule, "❯ ", rule, "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"];
      const saved = [item("q", "user", question), item("a1", "assistant", texts[0])];
      await page.evaluate((step) => (window as any).apply(step), {
        at: 0,
        state: "working",
        saved,
        rows: screen([box(`❯ ${question}`), "", `● ${texts[0]}`, ""], ["✻ Working… (1s · ↓ 47 tokens)", ...composer]),
      });
      await page.waitForFunction(() => (window as any).where(["auto mode on"])[0] === "seen", null, { timeout: 10000 });
      const began = Date.now();
      let shownAfter = 0;
      for (let tick = 0; tick < 40 && !shownAfter; tick++) {
        await page.evaluate(
          (rows) => (window as any).apply({ rows }),
          screen([`● ${texts[0]}`, "", `  step ${tick}`, ""], ["  A new kind of question from the CLI?", "", "  [ first ]   [ second ]", "", "  what to press is in its own words"]),
        );
        await page.waitForTimeout(80);
        if (await page.evaluate(() => [...document.querySelectorAll(".terminal-conversation [data-native-row]")].some((row) => row.textContent!.includes("A new kind of question"))))
          shownAfter = Date.now() - began;
      }
      // Not at once: a repaint in parts looks the same for a moment.
      assert.ok(shownAfter > 1000 && shownAfter < 3000, String(shownAfter));
      assert.deepEqual(errors, []);
    }),
);

test(
  "a dialog of Claude, short or taller than the terminal, stands below the turn that asks",
  { skip: process.platform !== "win32", timeout: 90000 },
  () =>
    open("claude", "", async (page, _directory, errors) => {
      const rule = "─".repeat(width),
        composer = ["", rule, "❯ ", rule, "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"],
        running = [`● ${texts[0]}`, "", "  \x1b[1mRunning 1 shell command…\x1b[0m", dim(`  ⎿  $ ${commands[0]}`), ""];
      const saved = [item("q", "user", question), item("a1", "assistant", texts[0]), call(1, commands[0])];
      const work = screen([box(`❯ ${question}`), "", ...running], ["✻ Working… (2s · ↓ 47 tokens)", ...composer]);
      await page.evaluate((step) => (window as any).apply(step), { at: 0, state: "working", saved, rows: work });
      const inTurn = () =>
        page.evaluate(
          ([asked, text]) => [
            [...document.querySelectorAll(".terminal-conversation .transcript-message.user")].some((node) => node.textContent!.includes(asked)),
            [...document.querySelectorAll(".terminal-conversation :is(.transcript-message, .transcript-commentary)")].some((node) => node.textContent!.includes(text)),
          ],
          [question, texts[0]],
        );
      for (const rows of [3, 40]) {
        await page.evaluate((painted) => (window as any).apply({ rows: painted }), work);
        await page.waitForFunction(() => (window as any).where(["auto mode on"])[0] === "seen", null, { timeout: 10000 });
        await page.waitForFunction(() => document.querySelector(".transcript-message.user"), null, { timeout: 10000 });
        const dialog = [
          rule,
          "  Bash command",
          "",
          ...Array.from({ length: rows }, (_, row) => `   printf 'line ${row}' >> report.txt`),
          "",
          "  Do you want to proceed?",
          "  ❯ 1. Yes",
          "    2. No",
          "",
          "  esc to cancel · tab to amend",
        ];
        await page.evaluate((painted) => (window as any).apply({ rows: painted }), [...running, ...dialog].slice(-height));
        await page.waitForFunction(
          () => (window as any).where(["❯ 1. Yes", "2. No", "Do you want to proceed?"]).every((value: string) => value === "seen"),
          null,
          { timeout: 5000 },
        );
        for (let look = 0; look < 6; look++) {
          assert.deepEqual(await inTurn(), [true, true], `${rows} rows, look ${look}`);
          await page.waitForTimeout(200);
        }
      }
      // The status is erased and painted anew above a draft, also above one
      // that looks like the choice of a dialog.
      for (const draft of ["first idea", "1. first idea"]) {
        const typed = (status: string) => work.map((line) => (line.startsWith("✻") ? status : line === "❯ " ? `❯ ${draft}` : line));
        await page.evaluate((painted) => (window as any).apply({ rows: painted }), typed("✻ Working… (2s · ↓ 47 tokens)"));
        await page.waitForFunction((words) => (window as any).where([words, "Working…"]).every((value: string) => value === "seen"), draft, { timeout: 10000 });
        await page.waitForTimeout(400);
        await page.evaluate(() => {
          cancelAnimationFrame((window as any).watching);
          (window as any).watch(() => (window as any).where(["Working…"]));
        });
        for (let again = 0; again < 2; again++) {
          await page.evaluate((painted) => (window as any).apply({ rows: painted }), typed(""));
          await page.waitForTimeout(150);
          await page.evaluate((painted) => (window as any).apply({ rows: painted }), typed("✻ Working… (3s · ↓ 47 tokens)"));
          await page.waitForTimeout(400);
        }
        const seen = await page.evaluate(() => (window as any).seen as { now: string[] }[]);
        assert.deepEqual([...new Set(seen.map(({ now }) => now[0]))], ["seen"], draft);
      }
      assert.deepEqual(errors, []);
    }),
);

test(
  "a text being written leaves an earlier place alone, and goes when the CLI drops it",
  { skip: process.platform !== "win32", timeout: 60000 },
  () =>
    open("claude", "", async (page, _directory, errors) => {
      const rule = "─".repeat(width);
      const rows = screen([box(`❯ ${question}`), ""], ["✻ Working… (2s · ↓ 47 tokens)", "", rule, "❯ ", rule, "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"]);
      const saved = [
        ...ended(Array.from({ length: 12 }, (_, n) => ({ ...item(`old${n}`, n % 2 ? "assistant" : "user", `지난 대화의 ${n}번째 글입니다. 화면을 채우려고 둔 문장입니다.`), turnId: `old${n >> 1}` }))),
        item("q", "user", question),
      ];
      const apply = (step: Omit<Step, "at">) => page.evaluate((value) => (window as any).apply(value), step);
      await apply({ state: "working", saved, rows });
      await page.locator(".transcript-message.user", { hasText: question }).waitFor({ timeout: 15000 });
      const line = (n: number) => `${n}번째 문단은 쓰이는 대로 바로 보입니다.\n\n`;
      let from = 0;
      const write = async (count: number) => {
        for (let n = 0; n < count; n++) {
          await apply({ live: { answer: "turn:0:0:0", from, text: line(n) } });
          from += line(n).length;
          await page.waitForTimeout(40);
        }
      };
      await write(8);
      const body = () =>
        page.evaluate(() => {
          const { scrollTop, scrollHeight, clientHeight } = document.querySelector(".terminal-conversation-body")!;
          return { top: scrollTop, below: scrollHeight - clientHeight - scrollTop };
        });
      const text = page.locator(".terminal-conversation").getByText("번째 문단은 쓰이는 대로");
      assert.equal(await text.count(), 8);
      await page.waitForFunction(() => {
        const { scrollTop, scrollHeight, clientHeight } = document.querySelector(".terminal-conversation-body")!;
        return scrollHeight - clientHeight - scrollTop < 4;
      }, null, { timeout: 5000 });
      // The reader looks at something older while it goes on.
      await page.evaluate(() => {
        const view = document.querySelector<HTMLElement>(".terminal-conversation-body")!;
        view.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true }));
        view.scrollTop = 40;
      });
      await page.waitForFunction(() => document.querySelector("[data-following=false]"), null, { timeout: 5000 });
      const before = await body();
      await write(6);
      assert.equal((await body()).top, before.top);
      // Esc: nothing draws or saves it, and the CLI has come to rest.
      await apply({ state: "idle", rows: rows.map((row) => (row.startsWith("✻") ? "" : row.replace(" · esc to interrupt", ""))) });
      await page.getByRole("button", { name: /맨 아래로/ }).click();
      await page.waitForFunction(() => !document.querySelector(".terminal-conversation")!.textContent!.includes("번째 문단은 쓰이는"), null, { timeout: 12000 });
      assert.deepEqual(errors, []);
    }),
);
