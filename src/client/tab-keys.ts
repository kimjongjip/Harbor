import type { KeyboardEvent } from "react";

/** For a row with `role="tablist"`: one Tab stop, and the arrows, Home and End
 *  go from tab to tab and open it. */
export function tabKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const tabs = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]:not(:disabled)'),
  ];
  const now = tabs.indexOf(event.target as HTMLElement);
  if (now < 0) return;
  const next =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? (now + 1) % tabs.length
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? (now - 1 + tabs.length) % tabs.length
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? tabs.length - 1
            : -1;
  if (next < 0) return;
  event.preventDefault();
  event.stopPropagation();
  tabs[next].focus();
  tabs[next].click();
}
/** Only the chosen tab is reached with the Tab key. */
export const tabStop = (chosen: boolean) => (chosen ? 0 : -1);
