import { useState, type ReactNode } from "react";
import type { MessageItem } from "../shared/types";

/** Whose words these are, or to whom the AI here says them. */
export const talkLabel = (item: Pick<MessageItem, "way" | "detail">) =>
  `${item.way === "to" ? "→ " : ""}${item.detail || "다른 세션"}`;

/** What two sessions say to each other: long texts show their beginning, so
 * the rounds stay in view. */
export function TalkText({
  text,
  children,
}: {
  text: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const long = text.length > 700 || text.split("\n").length > 12;
  return (
    <>
      <div className="talk-text" data-folded={(long && !open) || undefined}>
        {children}
      </div>
      {long && (
        <button
          type="button"
          className="talk-more"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "접기" : "더 보기"}
        </button>
      )}
    </>
  );
}
