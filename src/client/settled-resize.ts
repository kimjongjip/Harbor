/**
 * Moving a window to a monitor with another scale, or dragging its edge,
 * changes its size several times within a moment, sometimes to a size it
 * leaves again right away. Every size a terminal sends makes the CLI in it
 * redraw its whole screen (Claude Code reprints the conversation), so a
 * terminal follows its observed size only once that size has held briefly.
 */
export const RESIZE_SETTLE_MS = 150;

/** Calls `apply` once observed changes have paused for RESIZE_SETTLE_MS. */
export function settledResize(apply: () => void, wait = RESIZE_SETTLE_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        apply();
      }, wait);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
