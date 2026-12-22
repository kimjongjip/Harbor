import { drawHarbor } from "./harbor-scene.js";
import {
  journalDateLabel,
  weekLabel,
  weekRange,
  weekYear,
  type JournalImage,
  type JournalWeekView,
} from "./journal.js";
import { drawingSvg, escapeXml } from "./journal-figure.js";
import {
  journalCalmScene,
  journalDayScene,
  journalWeekScene,
  type JournalScene,
} from "./journal-scene.js";
import { dayCounts, journalBlocks, journalHtml, type JournalBlock } from "./journal-text.js";

/** The journal as pages any browser opens, without Harbor and without a net.
 * Each stands alone, except for the font of its titles beside it. */
export const JOURNAL_FONT = "글꼴/MaruBuri-Bold.woff2";
export const JOURNAL_LIST = "일지 목록.html";
/** Names of the files, without ".html". */
export const dayFileName = (date: string) => `${date} ${journalDateLabel(date).split(" ").at(-1)}`;
export const weekFolderName = (monday: string) => `${monday} ${weekLabel(monday)}`;
export const WEEK_FILE = "주간 정리";

type Picture = (image: JournalImage) => string | undefined;
const e = escapeXml;
/** The address of a file from its names. */
const address = (...names: string[]) => names.map(encodeURIComponent).join("/");
const link = (to: string, text: string) => `<a href="${to}">${e(text)}</a>`;

const style = (up: string) => `
@font-face{font-family:"Harbor MaruBuri";src:url("${up}${JOURNAL_FONT.split("/").map(encodeURIComponent).join("/")}") format("woff2");font-weight:700;font-display:swap}
:root{--text:#182033;--muted:#59657c;--line:#dde3ee;--sea:#12607c;--title:"Harbor MaruBuri","MaruBuri","Nanum Myeongjo",Batang,AppleMyungjo,serif}
*{box-sizing:border-box}
body{margin:0;color:var(--text);background:#fff;font:16px/1.6 Pretendard,"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
h1,h2,h3,h4,p,ul,figure{margin:0;padding:0}ul{list-style:none}a{color:inherit;text-underline-offset:3px}
header.top{position:relative;overflow:hidden;background:#0e3a56;color:#fff}
header.top svg{display:block;width:100%;height:auto}.phone{display:none}
.head{position:absolute;inset:0 0 auto;padding:16px 28px;text-shadow:0 1px 9px rgb(8 26 54/.4)}
header.top nav{display:flex;gap:18px;font-size:15px;font-weight:500;min-height:24px}
header.top h1{margin-top:8px;font:700 38px/1.25 var(--title);letter-spacing:-.01em}
header.top p{margin-top:4px;font-size:15px;font-weight:500}
main,header.top{width:100%;max-width:1120px;margin:0 auto}
main{padding:0 28px 72px}
.lead{padding:30px 0 8px;font-family:var(--title);font-weight:700;font-size:20px;line-height:1.55}
.lead li+li{margin-top:8px}.lead li:first-child{font-size:27px;line-height:1.45}
section{display:grid;grid-template-columns:196px minmax(0,1fr);gap:10px 52px;padding:30px 0}
section+section,.weeks{border-top:1px solid var(--line)}
h3{font:700 25px/1.35 var(--title)}h3+p{margin-top:5px;font-size:15px;color:var(--muted)}
h4{margin:20px 0 4px;font-size:15px}section>div>h4:first-child{margin-top:4px}
section li,.decide li{position:relative;margin-top:5px;padding-left:17px}
section li:before{content:"";position:absolute;top:.72em;left:0;width:9px;height:2.5px;border-radius:2px;background:#71a0b0}
.works li{margin:0 0 20px;padding-left:92px}.works li:before{display:none}.works strong{font-size:18px}
.works b{position:absolute;left:0;top:3px;font-size:14px;color:var(--sea)}.works .done{color:#1b7a50}.works .partial{color:#8f5200}.works .failed{color:#b3323a}
small,.small{color:var(--muted);font-size:14px}
table{width:100%;margin:8px 0;border-collapse:collapse;font-size:15px}th,td{padding:8px 14px 8px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{color:var(--muted);font-weight:500}td:nth-child(2){font-size:18px;font-weight:700}
figure{margin-top:24px}figcaption{margin-bottom:8px;font-size:15px;font-weight:700}figure svg,figure img{display:block;max-width:100%;height:auto}
.decide{margin:18px 0;padding:18px 22px 20px;border-radius:14px;background:#ffefcb}.decide h4{margin:0;color:#8f5200}
.decide li{padding-left:22px}.decide li:before{content:"";position:absolute;top:.52em;left:2px;width:9px;height:9px;border-radius:50%;background:#eda31a}
.weeks{padding:26px 0}.weeks:first-child{border:0}.weeks h2{font:700 25px/1.35 var(--title)}.weeks li{margin-top:7px}.weeks li a{font-weight:600}
@media(max-width:720px){section{grid-template-columns:minmax(0,1fr)}.wide,header.top p{display:none}.phone{display:block}.head,main{padding-inline:16px}header.top h1{font-size:28px}.works li{padding-left:0}.works b{position:static;display:block}}
@media print{header.top,.decide{print-color-adjust:exact;-webkit-print-color-adjust:exact}section,figure{break-inside:avoid}}
`;

function page(
  title: string,
  up: string,
  scene: JournalScene,
  sky: number,
  head: { nav?: string; facts?: string },
  body: string,
) {
  const wide = drawingSvg(drawHarbor({ ...scene, id: "wide", width: 1120, sky })),
    phone = drawingSvg(drawHarbor({ ...scene, id: "phone", width: 390, narrow: true, sky: 150 }));
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)}</title>
<style>${style(up)}</style></head><body>
<header class="top"><div class="wide">${wide}</div><div class="phone" aria-hidden="true">${phone}</div><div class="head"><nav>${head.nav || ""}</nav><h1>${e(title)}</h1>${head.facts ? `<p>${e(head.facts)}</p>` : ""}</div></header>
<main>
${body}
</main></body></html>
`;
}

/** Each project beside its name; what stands before the first one leads. */
function sections(blocks: JournalBlock[], picture: Picture) {
  const parts: string[] = [];
  let lead: JournalBlock[] = [],
    decide: JournalBlock[] = [];
  let project: { name: string; summary: string; blocks: JournalBlock[] } | undefined;
  const close = () => {
    if (project)
      parts.push(
        `<section><div><h3>${e(project.name)}</h3>${project.summary}</div><div>${journalHtml(project.blocks, picture)}</div></section>`,
      );
    project = undefined;
  };
  for (const block of blocks) {
    if (block.kind === "project") {
      close();
      project = { name: block.text, summary: "", blocks: [] };
    } else if (block.kind === "label" && block.text === "내가 정하거나 답할 것") {
      close();
      decide = [block];
    } else if (decide.length === 1) decide = [...decide, block];
    else if (!project) lead = [...lead, block];
    else if (block.kind === "text" && !project.blocks.length) project.summary = `<p>${e(block.text)}</p>`;
    else project.blocks.push(block);
  }
  close();
  return [
    ...(lead.length ? [`<div class="lead">${journalHtml(lead, picture)}</div>`] : []),
    ...(decide.length ? [`<div class="decide">${journalHtml(decide, picture)}</div>`] : []),
    ...parts,
  ].join("\n");
}

export function dayFile(view: JournalWeekView, date: string, picture: Picture) {
  const day = view.days.find((one) => one.date === date)!;
  const blocks = journalBlocks(view, { date }).filter(
    (block) => block.kind !== "day" && block.kind !== "small" && !(block.kind === "drawing" && block.key.endsWith(":time")),
  );
  return page(
    journalDateLabel(date),
    "../",
    journalDayScene(day),
    146,
    {
      nav: `${link(`../${address(JOURNAL_LIST)}`, "일지 목록")}${view.week ? link(address(`${WEEK_FILE}.html`), `${weekLabel(view.monday)} 정리`) : ""}`,
      facts: dayCounts(day).join(", "),
    },
    `${sections(blocks, picture)}${day.missed ? `\n<p class="small">${e(day.missed)}</p>` : ""}`,
  );
}

export function weekFile(view: JournalWeekView, picture: Picture) {
  const blocks = journalBlocks({ ...view, days: [] }).filter(
    (block) => block.kind !== "title" && block.kind !== "small",
  );
  const days = [...view.days].sort((a, b) => (a.date < b.date ? -1 : 1));
  return page(
    weekLabel(view.monday),
    "../",
    journalWeekScene(view.monday, view.days),
    176,
    {
      nav: link(`../${address(JOURNAL_LIST)}`, "일지 목록"),
      facts: `${weekYear(view.monday)}년 ${weekRange(view.monday)}`,
    },
    `${sections(blocks, picture)}
<div class="weeks"><h2>이 주의 일지</h2><ul>${days
      .map((day) => `<li>${link(address(`${dayFileName(day.date)}.html`), journalDateLabel(day.date))}<br>${e(day.headline[0] || "")}</li>`)
      .join("")}</ul></div>`,
  );
}

/** Every week with its days, the newest first. */
export function listFile(weeks: JournalWeekView[], night: number) {
  return page(
    "Harbor 일지",
    "",
    journalCalmScene(night, "list"),
    176,
    { facts: "날마다 한 장, 주마다 한 장" },
    weeks
      .map((view) => {
        const folder = weekFolderName(view.monday);
        return `<div class="weeks"><h2>${e(`${weekYear(view.monday)}년 ${weekLabel(view.monday)}`)}</h2><ul>${
          view.week
            ? `<li>${link(address(folder, `${WEEK_FILE}.html`), WEEK_FILE)}<br>${e(view.week.headline[0] || "")}</li>`
            : ""
        }${view.days
          .map((day) => `<li>${link(address(folder, `${dayFileName(day.date)}.html`), journalDateLabel(day.date))}<br>${e(day.headline[0] || "")}</li>`)
          .join("")}</ul></div>`;
      })
      .join("\n"),
  );
}
