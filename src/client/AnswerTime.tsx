import { useSyncExternalStore } from "react";
import { dayStart, when } from "./when";

// "오늘" ends at midnight, also in a window that nothing else changes.
const watchers = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
const tell = () => {
  clearTimeout(timer);
  const now = Date.now();
  if (watchers.size)
    timer = setTimeout(tell, new Date(now).setHours(24, 0, 0, 0) - now + 1000);
  for (const watcher of [...watchers]) watcher();
};
const visible = () => document.visibilityState === "visible" && tell();
function watch(watcher: () => void) {
  if (!watchers.size) document.addEventListener("visibilitychange", visible);
  watchers.add(watcher);
  if (watchers.size === 1) tell();
  return () => {
    watchers.delete(watcher);
    if (watchers.size) return;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", visible);
  };
}
const today = () => dayStart(Date.now());

/** When the AI had written its answer, below it. */
export function AnswerTime({ at }: { at: number }) {
  const now = useSyncExternalStore(watch, today);
  return (
    <time
      className="answer-time"
      dateTime={new Date(at).toISOString()}
    >
      {when(at, now)}
    </time>
  );
}
