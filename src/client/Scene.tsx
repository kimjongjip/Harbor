import {
  createElement,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { dayAmount, type DayNumber } from "../shared/day";
import { drawHarbor, type HarborDrawing, type Scene } from "../shared/harbor-scene";
import { FIGURE_FONT, type Drawing, type Shape } from "../shared/journal-figure";
import "./day.css";

const camel = (name: string) =>
  name === "class" ? "className" : name.replace(/-(\w)/g, (_all, c: string) => c.toUpperCase());
function shape(item: Shape | string, key: number): ReactNode {
  if (typeof item === "string") return item;
  const { fill, stroke, ...rest } = item.at;
  return createElement(
    item.tag,
    {
      key,
      ...Object.fromEntries(Object.entries(rest).map(([name, value]) => [camel(name), value])),
      // As a style, a colour may be one of the theme's.
      ...(fill || stroke
        ? { style: { ...(fill ? { fill } : {}), ...(stroke ? { stroke } : {}) } }
        : {}),
    },
    // <title> takes one text.
    item.tag === "title" ? item.in?.join("") : item.in?.map(shape),
  );
}
const svg = (drawing: Drawing) => (
  <svg
    viewBox={`0 0 ${drawing.width} ${drawing.height}`}
    width={drawing.width}
    height={drawing.height}
    fontFamily={FIGURE_FONT}
    role="img"
    aria-label={drawing.label}
  >
    {drawing.shapes.map(shape)}
  </svg>
);

/** A drawing among the text. */
export const Picture = ({ drawing }: { drawing: Drawing }) => (
  <div className="journal-drawing">{svg(drawing)}</div>
);

/** The widest the pages' text gets; the picture's names stand in line with it. */
const TEXT = 1120;
export interface ScenePress {
  label: string;
  act(): void;
}
/** The harbour across the whole page, with the page's title in its sky. */
export function Harbor({
  scene,
  sky,
  children,
  lane,
  mark,
}: {
  scene: Omit<Scene, "id" | "width" | "sky" | "narrow" | "pad">;
  /** Its height on a wide and on a narrow page. */
  sky: [wide: number, narrow: number];
  children: ReactNode;
  /** What a press on a lane, or below one of the marks, does. */
  lane?(index: number): ScenePress | undefined;
  mark?(index: number): ScenePress | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const read = () => setWidth(Math.round(box.current?.clientWidth || 0));
    read();
    const seen = new ResizeObserver(read);
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);
  const id = `scene${useId().replace(/[^\w]/g, "")}`;
  const same = JSON.stringify([scene, sky]);
  const narrow = width < 640;
  const pad = narrow ? 16 : Math.max(28, Math.round((width - TEXT) / 2));
  const drawing: HarborDrawing | undefined = useMemo(
    () => (width ? drawHarbor({ ...scene, id, width, narrow, pad, sky: sky[narrow ? 1 : 0] }) : undefined),
    [same, width],
  );
  const picture = useMemo(() => drawing && svg(drawing), [drawing]);
  const half = scene.marks.length > 1 ? (scene.marks[1].at - scene.marks[0].at) / 2 : 0;
  return (
    <div className="scene" ref={box}>
      {picture}
      {drawing &&
        lane &&
        drawing.tracks.map(({ top, height }, n) => {
          const press = lane(n);
          return (
            press && (
              <button
                key={n}
                type="button"
                className="scene-press"
                style={{ top, height, left: pad - 10, right: pad - 10 }}
                aria-label={press.label}
                title={press.label}
                onClick={press.act}
              />
            )
          );
        })}
      {drawing &&
        mark &&
        scene.marks.map(({ at }, n) => {
          const press = mark(n),
            left = drawing.place(at - half);
          return (
            press && (
              <button
                key={n}
                type="button"
                className="scene-press"
                style={{ top: sky[narrow ? 1 : 0], bottom: 0, left, width: drawing.place(at + half) - left }}
                aria-label={press.label}
                title={press.label}
                onClick={press.act}
              />
            )
          );
        })}
      <div className="scene-title" style={{ paddingInline: pad }}>
        {children}
      </div>
    </div>
  );
}

/** A number that came out, with what it was before. */
export function NumberFigure({ number, evidence }: { number: DayNumber; evidence?: boolean }) {
  const { name, from, value, unit, missing } = number;
  const most = Math.max(Math.abs(from ?? 0), Math.abs(value));
  // Lengths compare only what is counted from zero.
  const bars = from !== undefined && from >= 0 && value >= 0 && most > 0;
  return (
    <div className="day-number">
      <span>{name}</span>{" "}
      <strong>
        {from !== undefined && <span>{dayAmount(from)} → </span>}
        {dayAmount(value, unit)}
      </strong>
      {bars && (
        <i aria-hidden="true">
          <b style={{ width: `${Math.max(1.5, (100 * from!) / most)}%` }} />
          <b style={{ width: `${Math.max(1.5, (100 * value) / most)}%` }} />
        </i>
      )}
      {evidence ? (
        <small>
          {number.evidence}
          {missing && <em> (지금은 이 파일이 없음)</em>}
        </small>
      ) : (
        missing && (
          <small>
            <em>근거 파일 없음</em>
          </small>
        )
      )}
    </div>
  );
}
