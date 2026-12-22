import { dayNumberLabel, type DayNumber } from "./day.js";
import {
  joinSpans,
  journalDateLabel,
  journalOutcomeLabel,
  placeKey,
  spanLabel,
  spanTime,
  weekLabel,
  weekRange,
  weekYear,
  type JournalDay,
  type JournalFigure,
  type JournalImage,
  type JournalWeekView,
  type JournalWork,
} from "./journal.js";
import {
  drawBars,
  drawFlow,
  drawingSvg,
  drawTime,
  escapeXml,
  paperColors,
  type Drawing,
  type FigureColors,
} from "./journal-figure.js";

/** A page as plain parts, from which the readable file, the Word document and
 * the copied text are made alike. */
export type JournalBlock =
  | { kind: "title" | "day" | "project" | "label"; text: string }
  | { kind: "text" | "small"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "works"; items: JournalWork[] }
  | { kind: "numbers"; items: DayNumber[] }
  | { kind: "drawing"; key: string; title: string; note?: string; drawing: Drawing }
  | { kind: "image"; title: string; note: string; image: JournalImage };

export const numberNote = (evidence: string, missing?: boolean) =>
  `근거: ${evidence}${missing ? " (지금은 이 파일이 없음)" : ""}`;
export const flowNote = "AI가 대화를 읽고 그린 그림";
export const drawFigure = (figure: Exclude<JournalFigure, JournalImage>, colors: FigureColors) =>
  figure.kind === "bars" ? drawBars(figure, colors) : drawFlow(figure, colors);

export function dayCounts(day: Pick<JournalDay, "counts" | "projects">) {
  const { conversations, files, checks, failed } = day.counts;
  const time = spanTime(day.projects.flatMap((project) => project.spans));
  return [
    ...(time ? [`AI가 일한 시간 ${spanLabel(time)}`] : []),
    `대화 ${conversations}개`,
    ...(files ? [`바뀐 파일 ${files}개`] : []),
    ...(checks ? [`검사 ${checks}번${failed ? `, 그중 실패 ${failed}번` : ""}`] : []),
  ];
}

const figureBlocks = (key: string, figures: JournalFigure[], colors: FigureColors) =>
  figures.map((figure, n): JournalBlock =>
    figure.kind === "image"
      ? { kind: "image", title: figure.title, note: `원본: ${figure.path}`, image: figure }
      : {
          kind: "drawing",
          key: `${key}:${n}`,
          title: figure.title,
          note: figure.kind === "bars" ? numberNote(figure.evidence, figure.missing) : flowNote,
          drawing: drawFigure(figure, colors),
        },
  );
const listed = (text: string, items: string[]): JournalBlock[] =>
  items.length ? [{ kind: "label", text }, { kind: "list", items }] : [];

/** A week in the order of its days, or one day, or one project of them. */
export function journalBlocks(
  view: JournalWeekView,
  { date, place }: { date?: string; place?: string } = {},
  colors = paperColors,
): JournalBlock[] {
  const wanted = (project: { name: string; projectId?: string }) =>
    !place || placeKey(project) === place;
  const blocks: JournalBlock[] = [];
  const week = !date && view.week;
  if (!date)
    blocks.push(
      { kind: "title", text: `${weekYear(view.monday)}년 ${weekLabel(view.monday)}` },
      { kind: "small", text: weekRange(view.monday) },
    );
  if (week) {
    if (!place) blocks.push({ kind: "list", items: week.headline });
    for (const [n, project] of week.projects.entries()) {
      if (!wanted(project)) continue;
      blocks.push(
        { kind: "project", text: project.name },
        ...listed("한 일", project.did),
        ...(project.numbers.length
          ? [{ kind: "label", text: "나온 숫자" } as const, { kind: "numbers", items: project.numbers } as const]
          : []),
        ...figureBlocks(`${view.monday}:${n}`, project.figures, colors),
        ...listed(
          "안 된 것과 이유",
          project.failed.map(({ what, why }) => (why ? `${what}: ${why}` : what)),
        ),
        ...listed("남은 일", project.left),
      );
    }
  }
  for (const day of [...view.days].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (date && day.date !== date) continue;
    const projects = day.projects.map((project, n) => ({ project, n })).filter(({ project }) => wanted(project));
    if (!projects.length) continue;
    blocks.push({ kind: "day", text: journalDateLabel(day.date) });
    if (!place) blocks.push({ kind: "list", items: day.headline });
    const lanes = projects
      .map(({ project }) => ({ name: project.name, spans: joinSpans(project.spans) }))
      .filter((lane) => lane.spans.length);
    if (!place) blocks.push({ kind: "small", text: dayCounts(day).join(", ") });
    if (lanes.length)
      blocks.push({
        kind: "drawing",
        key: `${day.date}:time`,
        title: "AI가 일한 시간",
        drawing: drawTime(lanes, colors),
      });
    for (const { project, n } of projects)
      blocks.push(
        { kind: "project", text: project.name },
        ...(project.summary ? [{ kind: "text", text: project.summary } as const] : []),
        ...(project.works.length ? [{ kind: "works", items: project.works } as const] : []),
        ...(project.numbers.length
          ? [{ kind: "label", text: "나온 숫자" } as const, { kind: "numbers", items: project.numbers } as const]
          : []),
        ...figureBlocks(`${day.date}:${n}`, project.figures, colors),
        ...listed("남은 일", project.left),
      );
    if (!place) blocks.push(...listed("내가 정하거나 답할 것", day.decide));
    if (day.missed) blocks.push({ kind: "small", text: day.missed });
  }
  return blocks;
}

const numberCells = (number: DayNumber) => [
  number.name,
  dayNumberLabel(number),
  `${number.evidence}${number.missing ? " (지금은 이 파일이 없음)" : ""}`,
];

export function journalPlain(blocks: JournalBlock[]) {
  const line = (block: JournalBlock): string[] => {
    switch (block.kind) {
      case "title":
        return [block.text];
      case "day":
        return ["", "", `■ ${block.text}`];
      case "project":
        return ["", `[${block.text}]`];
      case "label":
        return [`${block.text}:`];
      case "text":
      case "small":
        return [block.text];
      case "list":
        return block.items.map((item) => `- ${item}`);
      case "works":
        return block.items.flatMap((work) => [
          `- (${journalOutcomeLabel[work.outcome]}) ${work.title}${work.result ? `: ${work.result}` : ""}`,
          ...(work.did ? [`  한 방법: ${work.did}`] : []),
          ...(work.why ? [`  이유: ${work.why}`] : []),
        ]);
      case "numbers":
        return block.items.map((number) => {
          const [name, value, evidence] = numberCells(number);
          return `- ${name}: ${value} (${evidence})`;
        });
      case "drawing":
        return block.key.endsWith(":time") ? [] : [`(그림: ${block.title})`];
      case "image":
        return [`(그림: ${block.title}, ${block.image.path})`];
    }
  };
  return blocks.flatMap(line).join("\n").trim();
}

/** `picture` gives an image's address; without it, pictures are left out. */
export function journalHtml(
  blocks: JournalBlock[],
  picture?: (image: JournalImage) => string | undefined,
): string {
  const e = escapeXml;
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "title":
          return `<h1>${e(block.text)}</h1>`;
        case "day":
          return `<h2>${e(block.text)}</h2>`;
        case "project":
          return `<h3>${e(block.text)}</h3>`;
        case "label":
          return `<h4>${e(block.text)}</h4>`;
        case "text":
          return `<p>${e(block.text)}</p>`;
        case "small":
          return `<p class="small">${e(block.text)}</p>`;
        case "list":
          return `<ul>${block.items.map((item) => `<li>${e(item)}</li>`).join("")}</ul>`;
        case "works":
          return `<ul class="works">${block.items
            .map(
              (work) =>
                `<li><b class="${work.outcome}">${journalOutcomeLabel[work.outcome]}</b> <strong>${e(work.title)}</strong>${work.result ? `<br>${e(work.result)}` : ""}${work.did ? `<br><small>한 방법: ${e(work.did)}</small>` : ""}${work.why ? `<br><small>이유: ${e(work.why)}</small>` : ""}</li>`,
            )
            .join("")}</ul>`;
        case "numbers":
          return `<table><tr><th>이름</th><th>값</th><th>근거 파일</th></tr>${block.items
            .map((number) => `<tr>${numberCells(number).map((cell) => `<td>${e(cell)}</td>`).join("")}</tr>`)
            .join("")}</table>`;
        case "drawing":
          return picture
            ? `<figure><figcaption>${e(block.title)}</figcaption>${drawingSvg(block.drawing)}${block.note ? `<small>${e(block.note)}</small>` : ""}</figure>`
            : "";
        case "image": {
          const source = picture?.(block.image);
          return source
            ? `<figure><figcaption>${e(block.title)}</figcaption><img src="${e(source)}" alt="${e(block.title)}"><small>${e(block.note)}</small></figure>`
            : "";
        }
      }
    })
    .join("\n");
}
