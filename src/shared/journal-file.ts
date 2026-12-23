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
  type JournalOutcome,
  type JournalWeekView,
} from "./journal.js";
import { drawingSvg, drawTime, escapeXml, paperColors } from "./journal-figure.js";
import { dayCounts, drawFigure, flowNote, numberNote } from "./journal-text.js";

/** The journal as pages any browser opens, without Harbor and without a net.
 * Each stands alone and looks like the page in Harbor. */
export const JOURNAL_LIST = "일지 목록.html";
/** Names of the files, without ".html". */
export const dayFileName = (date: string) => `${date} ${journalDateLabel(date).split(" ").at(-1)}`;
export const weekFolderName = (monday: string) => `${monday} ${weekLabel(monday)}`;
export const WEEK_FILE = "주간 정리";
/** Goes up when the pages change their look: those on disk are written again. */
export const JOURNAL_LOOK = 2;

type Picture = (image: JournalImage) => string | undefined;
const e = escapeXml;
/** The address of a file from its names. */
const address = (...names: string[]) => names.map(encodeURIComponent).join("/");
const link = (to: string, text: string) => `<a href="${to}">${e(text)}</a>`;

const style = `
:root{--text:#20242c;--soft:#3d434e;--muted:#626a78;--line:#dde1e7}
*{box-sizing:border-box}
body{margin:0;color:var(--text);background:#fff;font:15px/24px Pretendard,"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
h1,h2,h3,p,figure{margin:0;font-weight:inherit;font-size:inherit}
main{max-width:1048px;margin:0 auto;padding:28px 24px 64px}
nav{display:flex;gap:20px;margin-bottom:18px;font-size:13px;color:var(--muted)}
a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;text-underline-offset:4px}
header{padding-bottom:22px}h1{font-size:25px;line-height:36px;font-weight:700;letter-spacing:-.02em}
.lead{font-size:18px;line-height:29px;font-weight:500;letter-spacing:-.012em}h1+.lead{margin-top:8px}.sum{margin-top:6px;color:var(--muted)}
section{border-top:1px solid var(--line);padding:18px 0 20px}
.row{display:grid;grid-template:"side name main end"/76px 224px minmax(0,1fr) auto;column-gap:24px;align-items:baseline}
.whole{grid-template-areas:"side main main end"}
.side{grid-area:side}.label{grid-area:name}.main{grid-area:main;color:var(--soft)}.end{grid-area:end;white-space:nowrap}
.side,.end,small,.how>*{font-size:13px;color:var(--muted)}.how>*{line-height:21px}
h2,h3{font-weight:600}.side h2{color:var(--text)}.name h2{font-size:17px;line-height:26px;font-weight:700;letter-spacing:-.012em}
.item{margin-top:12px}.item:first-child{margin-top:0}.field h3{font-weight:400;color:var(--muted)}
.side b{font-weight:400}.side .partial,.side .ongoing{font-weight:600;color:var(--text)}.side .failed{font-weight:600;color:#b92e45}
.main b{font-weight:600;color:var(--text)}.main b+small{margin-left:14px}
.figure{align-items:start}figure svg,figure img{display:block;max-width:100%;height:auto;margin:3px 0}
.days .row+.row{margin-top:10px}
@media(max-width:860px){.row{grid-template:"side name end" auto "side main end" auto/76px minmax(0,1fr) auto}.whole{grid-template:"side main end"/76px minmax(0,1fr) auto}.how,.field{grid-template:"side name main end"/76px 96px minmax(0,1fr) auto}}
@media(max-width:600px){main{padding:20px 20px 48px}.row{grid-template:"side end" auto "name name" auto "main main" auto/minmax(0,1fr) auto;column-gap:12px}.whole{grid-template:"side end" auto "main main" auto/minmax(0,1fr) auto}.name{grid-template:"name end" auto "main main" auto/minmax(0,1fr) auto}.how,.field{grid-template:"name main"/84px minmax(0,1fr)}.side:empty,.end:empty{display:none}}
@media print{main{padding:0}nav{display:none}.item,figure{break-inside:avoid}}
`;

/** One line as in Harbor: how it stands, its name, the text, the time. Without
 * a name the text takes both places. */
const row = (cells: { side?: string; name?: string; main?: string; end?: string }, kind = "") =>
  `<div class="row ${cells.name === undefined ? "whole " : ""}${kind}"><div class="side">${cells.side || ""}</div>${
    cells.name === undefined ? "" : `<div class="label">${cells.name}</div>`
  }<div class="main">${cells.main || ""}</div><div class="end">${cells.end || ""}</div></div>`;
const lines = (items: string[]) => items.map((item) => `<p>${e(item)}</p>`).join("");
const field = (name: string, main: string) => row({ name: `<h3>${e(name)}</h3>`, main }, "item field");
const item = (name: string, items: string[]) => (items.length ? field(name, lines(items)) : "");
const part = (html: string, name = "") => `<section${name && ` class="${name}"`}>${html}</section>`;
const how = (name: string, text?: string) => (text ? row({ name, main: e(text) }, "how") : "");
const outcome = (of: JournalOutcome) => `<b class="${of}">${journalOutcomeLabel[of]}</b>`;
/** The name of the page, what came out, and how much there was. */
const heading = (name: string, headline: string[], sum: string) =>
  `<h1>${e(name)}</h1>${headline.map((line) => `<p class="lead">${e(line)}</p>`).join("")}<p class="sum">${e(sum)}</p>`;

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
  items
    .map((number) =>
      field(
        number.name,
        `<b>${e(dayNumberLabel(number))}</b><small>${e(numberNote(number.evidence, number.missing))}</small>`,
      ),
    )
    .join("");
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
      return row(
        { name: e(figure.title), main: `<figure>${drawn}<small>${e(note)}</small></figure>` },
        "item figure",
      );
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
  return page(
    journalDateLabel(date),
    [
      link(`../${address(JOURNAL_LIST)}`, "일지 목록"),
      ...(view.week ? [link(address(`${WEEK_FILE}.html`), `${weekLabel(view.monday)} 정리`)] : []),
    ],
    heading(journalDateLabel(date), day.headline, dayCounts(day).join(", ")),
    [
      day.decide.length ? part(row({ side: "<h2>내가 정할 것</h2>", main: lines(day.decide) })) : "",
      lanes.length
        ? part(row({ side: "<h2>일한 시간</h2>", main: `<figure>${drawingSvg(drawTime(lanes, paperColors))}</figure>` }, "figure"))
        : "",
      ...day.projects.map((project) =>
        part(
          row(
            {
              name: `<h2>${e(project.name)}</h2>`,
              main: e(project.summary || ""),
              end: project.spans.length ? spanLabel(spanTime(project.spans)) : "",
            },
            "name",
          ) +
            project.works
              .map(
                (work) =>
                  row(
                    {
                      side: outcome(work.outcome),
                      name: `<h3>${e(work.title)}</h3>`,
                      main: e(work.result || ""),
                    },
                    "item",
                  ) +
                  how("한 방법", work.did) +
                  how("이유", work.why),
              )
              .join("") +
            numbers(project.numbers) +
            figures(project.figures, picture) +
            item("남은 일", project.left),
        ),
      ),
      part(`<small>${e([written(day), ...(day.missed ? [day.missed] : [])].join(". "))}</small>`),
    ],
  );
}

export function weekFile(view: JournalWeekView, picture: Picture) {
  const week = view.week!;
  const days = [...view.days].sort((a, b) => (a.date < b.date ? -1 : 1));
  return page(
    weekLabel(view.monday),
    [link(`../${address(JOURNAL_LIST)}`, "일지 목록")],
    heading(
      weekLabel(view.monday),
      week.headline,
      `${weekYear(view.monday)}년 ${weekRange(view.monday)}`,
    ),
    [
      ...week.projects.map((project) =>
        part(
          row({ name: `<h2>${e(project.name)}</h2>` }, "name") +
            item("한 일", project.did) +
            numbers(project.numbers) +
            figures(project.figures, picture) +
            project.failed
              .map(({ what, why }) =>
                row(
                  { side: outcome("failed"), name: `<h3>${e(what)}</h3>`, main: e(why || "") },
                  "item",
                ),
              )
              .join("") +
            item("남은 일", project.left),
        ),
      ),
      part(days.map((day) => dayLine(day)).join(""), "days"),
      part(`<small>${written(week)}</small>`),
    ],
  );
}
const dayLine = (day: JournalDay, folder?: string) =>
  row({
    name: link(
      address(...(folder ? [folder] : []), `${dayFileName(day.date)}.html`),
      journalDateLabel(day.date),
    ),
    main: lines(day.headline.slice(0, 1)),
  });

/** Every week with its days, the newest first. */
export function listFile(weeks: JournalWeekView[]) {
  return page(
    "Harbor 일지",
    [],
    heading("일지", [], "날마다 한 장, 주마다 한 장"),
    weeks.map((view) => {
      const folder = weekFolderName(view.monday);
      return part(
        row(
          {
            name: `<h2>${e(`${weekYear(view.monday)}년 ${weekLabel(view.monday)}`)}</h2>`,
            ...(view.week
              ? {
                  main: lines(view.week.headline.slice(0, 1)),
                  end: link(address(folder, `${WEEK_FILE}.html`), WEEK_FILE),
                }
              : {}),
          },
          "name",
        ) + view.days.map((day) => dayLine(day, folder)).join(""),
        "days",
      );
    }),
  );
}
