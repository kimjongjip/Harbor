import { createElement, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FIGURE_FONT, FIGURE_WIDTH, type Drawing, type Shape } from "../shared/journal-figure";

const camel = (name: string) => name.replace(/-(\w)/g, (_all, c: string) => c.toUpperCase());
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

/** A drawing among the text, as wide as there is room for. */
export function Picture({ draw }: { draw(width: number): Drawing }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    // Never wider than its place: half a pixel would bring a scrollbar.
    const read = () =>
      setWidth(Math.min(FIGURE_WIDTH, Math.floor(box.current?.getBoundingClientRect().width || 0)));
    read();
    const seen = new ResizeObserver(read);
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, []);
  const drawing = width ? draw(width) : undefined;
  return (
    <div className="journal-drawing" ref={box}>
      {drawing && (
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
      )}
    </div>
  );
}
