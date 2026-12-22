import type { Scene, SceneLane } from "./harbor-scene.js";
import {
  dayAfter,
  joinSpans,
  journalCut,
  journalDateLabel,
  placeKey,
  spanLabel,
  spanTime,
  weekDates,
  type JournalDay,
  type JournalProject,
} from "./journal.js";

/** What the journal's pictures show, the same on its page and in its files. */
export type JournalScene = Omit<Scene, "id" | "width" | "sky" | "narrow" | "pad">;
const HOUR = 3_600_000;

/** One boat for each project; its sails are up while the work goes on. */
function fleet(projects: JournalProject[]) {
  const found = new Map<string, JournalProject[]>();
  for (const project of projects)
    if (project.spans.length)
      found.set(placeKey(project), [...(found.get(placeKey(project)) || []), project]);
  return [...found.values()]
    .map((list): SceneLane => {
      const spans = joinSpans(list.flatMap((project) => project.spans));
      const goesOn = list.at(-1)!.works.some((work) => work.outcome === "ongoing");
      return {
        name: list.at(-1)!.name,
        spans,
        end: spanLabel(spanTime(spans)),
        ...(goesOn ? { state: "working" } : {}),
      };
    })
    .sort((a, b) => a.spans[0][0] - b.spans[0][0]);
}

export function journalDayScene(day: JournalDay, projects = day.projects): JournalScene {
  const lanes = fleet(projects);
  const all = lanes.flatMap((lane) => lane.spans);
  const first = new Date(all.length ? Math.min(...all.map(([from]) => from)) : day.to - 14 * HOUR);
  first.setMinutes(0, 0, 0);
  const from = first.getTime(),
    last = all.length ? Math.max(...all.map(([, end]) => end)) : day.to;
  const to = from + Math.max(3, Math.ceil((last - from) / HOUR)) * HOUR;
  const step = [1, 2, 3, 4, 6].find((n) => (to - from) / HOUR / n <= 8) || 8;
  const marks: JournalScene["marks"] = [];
  if (all.length)
    for (let at = from; at <= to; at += step * HOUR)
      marks.push({ at, label: `${new Date(at).getHours()}시` });
  return { from, to, marks, lanes, seed: day.date, row: 36 };
}

export function journalWeekScene(
  monday: string,
  days: JournalDay[],
  wanted: (project: JournalProject) => boolean = () => true,
): JournalScene {
  const noon = (date: string) => journalCut(date, 12 * 60);
  return {
    from: noon(monday) - 12 * HOUR,
    to: noon(dayAfter(monday, 6)) + 12 * HOUR,
    seed: monday,
    row: 34,
    marks: weekDates(monday).map((date) => ({
      at: noon(date),
      label: `${journalDateLabel(date).at(-3)} ${Number(date.slice(8))}`,
    })),
    lanes: fleet(
      [...days].sort((a, b) => a.from - b.from).flatMap((day) => day.projects.filter(wanted)),
    ),
  };
}

/** An evening at which nothing has happened yet; the moon stands at its hour. */
export const journalCalmScene = (night: number, seed: string, present = ""): JournalScene => ({
  from: night - 9 * HOUR,
  to: night + HOUR,
  now: night,
  present,
  seed,
  marks: [],
  lanes: [],
});
