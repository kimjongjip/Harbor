import { dayNumberLabel, type DayNumber } from "./day.js";
import {
  joinSpans,
  journalDateLabel,
  journalOutcomeLabel,
  spanLabel,
  spanTime,
  weekLabel,
  weekRange,
  weekYear,
  type JournalDay,
  type JournalFigure,
  type JournalImage,
  type JournalTalk,
  type JournalWeekView,
  type JournalWork,
} from "./journal.js";
import { drawingSvg, drawTime, escapeXml, paperColors } from "./journal-figure.js";
import { dayCounts, drawFigure, flowNote, numberNote, talkPlace } from "./journal-text.js";

/** The journal as pages any browser opens, without Harbor and without a net.
 * Each stands alone and looks like the page in Harbor. */
export const JOURNAL_LIST = "일지 목록.html";
/** Names of the files, without ".html". */
export const dayFileName = (date: string) => `${date} ${journalDateLabel(date).split(" ").at(-1)}`;
export const weekFolderName = (monday: string) => `${monday} ${weekLabel(monday)}`;
export const WEEK_FILE = "주간 정리";
/** Goes up when the pages change their look: those on disk are written again. */
export const JOURNAL_LOOK = 4;

type Picture = (image: JournalImage) => string | undefined;
const e = escapeXml;
/** The address of a file from its names. */
const address = (...names: string[]) => names.map(encodeURIComponent).join("/");
const link = (to: string, text: string) => `<a href="${to}">${e(text)}</a>`;

const style = `
:root{--text:#20242c;--soft:#3d434e;--muted:#626a78;--line:#dde1e7}
*{box-sizing:border-box}
body{margin:0;color:var(--text);background:#f5f7f9;font:15px/24px Pretendard,"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
h1,h2,h3,h4,p,figure,ul,dl,dd{margin:0;padding:0;font-weight:inherit;font-size:inherit}
main{padding:20px 24px 48px}
nav{display:flex;gap:20px;margin-bottom:10px;font-size:13px;color:var(--muted)}
a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:4px}
main>header{padding-bottom:14px}h1{font-size:26px;line-height:36px;font-weight:700;letter-spacing:-.02em}
.sum,small,dt,.where,.how{color:var(--muted)}small,dt,.where,.how,.state,.columns h3{font-size:13px}
section{margin-bottom:14px;padding:16px 22px 20px;border:1px solid var(--line);border-radius:8px;background:#fff}
h2{font-weight:700}h4{font-weight:600}.project>h2{font-size:18px;line-height:27px;letter-spacing:-.015em}.project>h2 small{float:right;font-weight:400}
.tops{display:flex;flex-wrap:wrap;gap:0 14px}.tops>section{flex:1 1 340px}.tops h2{margin-bottom:6px}
ul{list-style:none;color:var(--soft)}li{position:relative;padding-left:14px}li+li{margin-top:3px}li:before{position:absolute;left:2px;color:var(--muted);content:"·";font-weight:700}
.columns{display:grid;grid-template-columns:minmax(0,.78fr) minmax(0,1.35fr) minmax(0,1fr);gap:22px 44px;margin-top:12px;padding-top:14px;border-top:1px solid var(--line)}
.of2{grid-template-columns:minmax(0,1fr) minmax(0,1.7fr)}.of1{grid-template-columns:minmax(0,1fr)}
.columns>div+div{position:relative}.columns>div+div:before{position:absolute;top:0;bottom:0;left:-22px;border-left:1px solid var(--line);content:""}
.columns h3{margin-bottom:8px;font-weight:600;color:var(--muted)}.lead{font-size:16px;line-height:26px}.lead+h4,ul+h4{margin-top:14px}
.talk+.talk,.work+.work,ul+.work,.numbers,figure{margin-top:15px}.said,.work{display:grid;grid-template-columns:28px minmax(0,1fr);gap:1px 8px;color:var(--soft)}.said .mine{color:var(--text)}
.work{grid-template-columns:58px minmax(0,1fr)}.work>div{color:var(--soft)}.work h4{color:var(--text)}.state{color:var(--muted)}.partial,.ongoing{font-weight:600;color:var(--text)}.failed{font-weight:600;color:#b92e45}
.settled{display:grid;grid-template-columns:78px minmax(0,1fr);gap:0 8px;margin:6px 0 0 36px}.settled b{font-weight:600;font-size:14px}.settled .open{color:var(--muted)}
.numbers dl{display:grid;grid-template-columns:auto minmax(0,1fr);margin-top:4px}.numbers dl>*{padding:5px 18px 5px 0;border-top:1px solid var(--line);color:var(--text);font-size:15px}.numbers small{margin-left:14px}
figure svg,figure img{display:block;max-width:100%;height:auto;margin:4px 0}
.day{display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:0 22px}.day+.day{margin-top:7px}.day>div{color:var(--soft)}.days>h2{margin-bottom:8px}.days>h2 small{float:right;font-weight:400}
@media(max-width:1000px){.columns{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr)}.columns.of1{grid-template-columns:minmax(0,1fr)}.of3>:first-child{grid-column:1/-1}.of3>:nth-child(2):before{display:none}}
@media(max-width:680px){main{padding:14px 10px 32px}section{padding:14px 16px 16px}.columns,.columns.of2{grid-template-columns:minmax(0,1fr)}.columns>div+div:before{display:none}.settled{margin-left:0}.day{grid-template-columns:minmax(0,1fr) auto}.day>div{grid-column:1/-1}}
@media print{body{background:#fff}main{padding:0}nav{display:none}.talk,.work,figure{break-inside:avoid}}
`;

const part = (html: string, name = "") => `<section${name && ` class="${name}"`}>${html}</section>`;
/** A few lines under a small name; nothing when there are none. */
const list = (name: string, items: string[] = []) =>
  items.length ? `${name && `<h4>${e(name)}</h4>`}<ul>${items.map((item) => `<li>${e(item)}</li>`).join("")}</ul>` : "";
const tops = (cards: [name: string, items: string[]][]) => {
  const shown = cards.filter(([, items]) => items.length);
  return shown.length
    ? `<div class="tops">${shown.map(([name, items]) => part(`<h2>${e(name)}</h2>${list("", items)}`)).join("")}</div>`
    : "";
};
/** A project in the same three columns as in Harbor. */
function project(name: string, time: number, about: string, columns: [name: string, html: string][]) {
  const shown = columns.filter(([, html]) => html);
  return part(
    `<h2>${e(name)}${time ? `<small>${spanLabel(time)}</small>` : ""}</h2>${about && `<p class="sum">${e(about)}</p>`}` +
      `<div class="columns of${shown.length}">${shown.map(([title, html]) => `<div><h3>${title}</h3>${html}</div>`).join("")}</div>`,
    "project",
  );
}
const stands = (summary: string | undefined, ...lists: string[]) =>
  `${summary ? `<p class="lead">${e(summary)}</p>` : ""}${lists.join("")}`;
const talk = (one: JournalTalk) => {
  let before = "";
  const said = one.said.map((line) => {
    const [, who = "", text = line] = /^(사용자|AI)\s*[:：]\s*(.*)$/s.exec(line) || [];
    const name = who === before ? "" : who === "사용자" ? "나" : who;
    before = who;
    return `<dt>${name}</dt><dd${who === "사용자" ? ' class="mine"' : ""}>${e(text)}</dd>`;
  });
  const settled = (name: string, items: string[], kind = "") =>
    items.length
      ? `<div class="settled"><b${kind && ` class="${kind}"`}>${name}</b><div>${items.map((item) => `<p>${e(item)}</p>`).join("")}</div></div>`
      : "";
  return `<div class="talk"><h4>${e(one.title)}</h4><p class="where">${e(talkPlace(one))}</p><dl class="said">${said.join("")}</dl>${settled("정한 것", one.decided)}${settled("안 풀린 것", one.open, "open")}</div>`;
};
const work = ({ title, outcome, result, did, why }: JournalWork) =>
  `<div class="work"><span class="state ${outcome}">${journalOutcomeLabel[outcome]}</span><div><h4>${e(title)}</h4>${
    result ? `<p>${e(result)}</p>` : ""
  }${did ? `<p class="how">방법: ${e(did)}</p>` : ""}${why ? `<p class="how">이유: ${e(why)}</p>` : ""}</div></div>`;
/** The name of the page, and how much there was. */
const heading = (name: string, sum: string) => `<h1>${e(name)}</h1><p class="sum">${e(sum)}</p>`;

function page(title: string, nav: string[], head: string, parts: string[]) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)}</title>
<style>${style}</style></head><body><main>
${nav.length ? `<nav>${nav.join("")}</nav>` : ""}
<header>${head}</header>
${parts.filter(Boolean).join("\n")}
</main></body></html>
`;
}

const numbers = (items: DayNumber[]) =>
  items.length
    ? `<div class="numbers"><h4>나온 숫자</h4><dl>${items
        .map(
          (number) =>
            `<dt>${e(number.name)}</dt><dd><b>${e(dayNumberLabel(number))}</b><small>${e(numberNote(number.evidence, number.missing))}</small></dd>`,
        )
        .join("")}</dl></div>`
    : "";
const figures = (items: JournalFigure[], picture: Picture) =>
  items
    .map((figure) => {
      const source = figure.kind === "image" ? picture(figure) : "";
      if (figure.kind === "image" && !source) return "";
      const drawn =
        figure.kind === "image"
          ? `<img src="${e(source!)}" alt="${e(figure.title)}">`
          : drawingSvg(drawFigure(figure, paperColors));
      const note =
        figure.kind === "image"
          ? `원본: ${figure.path}`
          : figure.kind === "flow"
            ? flowNote
            : numberNote(figure.evidence, figure.missing);
      return `<figure><h4>${e(figure.title)}</h4>${drawn}<small>${e(note)}</small></figure>`;
    })
    .join("");
const written = ({ writtenAt }: Pick<JournalDay, "writtenAt">) => {
  const d = new Date(writtenAt);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}에 씀`;
};

export function dayFile(view: JournalWeekView, date: string, picture: Picture) {
  const day = view.days.find((one) => one.date === date)!;
  const lanes = day.projects
    .map((project) => ({ name: project.name, spans: joinSpans(project.spans) }))
    .filter((lane) => lane.spans.length);
  const decide = day.projects.flatMap((project) => project.decide || []);
  return page(
    journalDateLabel(date),
    [
      link(`../${address(JOURNAL_LIST)}`, "일지 목록"),
      ...(view.week ? [link(address(`${WEEK_FILE}.html`), `${weekLabel(view.monday)} 정리`)] : []),
    ],
    heading(journalDateLabel(date), dayCounts(day).join(", ")),
    [
      tops([
        ["이날의 핵심", day.headline],
        ["내가 정할 것", decide.length ? decide : day.decide],
      ]),
      lanes.length ? part(`<h2>AI가 일한 시간</h2><figure>${drawingSvg(drawTime(lanes, paperColors))}</figure>`) : "",
      ...day.projects.map((one) =>
        project(one.name, spanTime(one.spans), one.about || "", [
          ["어디까지 왔나", stands(one.summary, list("하는 중", one.now), list("다음에 할 것", one.left))],
          ["나눈 얘기", (one.talks || []).map(talk).join("")],
          ["한 일과 결과", one.works.map(work).join("") + numbers(one.numbers) + figures(one.figures, picture)],
        ]),
      ),
      `<small>${e([written(day), ...(day.missed ? [day.missed] : [])].join(". "))}</small>`,
    ],
  );
}

export function weekFile(view: JournalWeekView, picture: Picture) {
  const week = view.week!;
  const days = [...view.days].sort((a, b) => (a.date < b.date ? -1 : 1));
  return page(
    weekLabel(view.monday),
    [link(`../${address(JOURNAL_LIST)}`, "일지 목록")],
    heading(weekLabel(view.monday), `${weekYear(view.monday)}년 ${weekRange(view.monday)}`),
    [
      tops([["이 주의 핵심", week.headline]]),
      ...week.projects.map((one) =>
        project(
          one.name,
          spanTime(
            days.flatMap((day) => day.projects.filter(({ name }) => name === one.name).flatMap(({ spans }) => spans)),
          ),
          "",
          [
            ["어디까지 왔나", stands(one.summary, list("다음에 할 것", one.left))],
            ["나눈 얘기", list("", one.talked)],
            [
              "한 일과 결과",
              list("", one.did) +
                one.failed.map(({ what, why }) => work({ title: what, outcome: "failed", result: why })).join("") +
                numbers(one.numbers) +
                figures(one.figures, picture),
            ],
          ],
        ),
      ),
      part(`<h2>날마다</h2>${days.map((day) => dayLine(day)).join("")}`, "days"),
      `<small>${written(week)}</small>`,
    ],
  );
}
const dayLine = (day: JournalDay, folder?: string) =>
  `<div class="day">${link(
    address(...(folder ? [folder] : []), `${dayFileName(day.date)}.html`),
    journalDateLabel(day.date),
  )}<div>${day.headline.map((line) => `<p>${e(line)}</p>`).join("")}</div></div>`;

/** Every week with its days, the newest first. */
export function listFile(weeks: JournalWeekView[]) {
  return page(
    "Harbor 일지",
    [],
    heading("일지", "날마다 한 장, 주마다 한 장"),
    weeks.map((view) => {
      const folder = weekFolderName(view.monday);
      return part(
        `<h2>${e(`${weekYear(view.monday)}년 ${weekLabel(view.monday)}`)}${
          view.week ? `<small>${link(address(folder, `${WEEK_FILE}.html`), WEEK_FILE)}</small>` : ""
        }</h2>${view.days.map((day) => dayLine(day, folder)).join("")}`,
        "days",
      );
    }),
  );
}
