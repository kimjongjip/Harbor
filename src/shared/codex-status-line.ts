/*
 * Codex's live footer: the status line `model · folder · title` and the hints
 * below it. Read by the browser (to find an unbound Codex conversation) and
 * by the server (to know Codex is running in a terminal whose launch never
 * reached Harbor). Only the footer is read, never the transcript or a draft.
 */

/** A row of Codex's footer hints, or its status line. The keys of a question end
 * with `esc to interrupt` too, but have bars between them. */
export const codexFooterRow =
  /^ {2,}(?:(?:.*(\? for shortcuts|← for agents|tab to queue(?: message)?|\d+% context left)|[^|]*esc to interrupt)(?:\s+(?:[·•]\s*)?(?:Pursuing goal|Goal(?: [a-z]+){1,3})\s*\([^()]*\))?(?:\s+(?:[·•]\s*)?⚠\s+\d+\s+warnings?(?:\s*[·•]\s*f\d+\s+to view)?)?|gpt-[\w.-]+\b.*)$/i;

const clippedEnd = /(?:…|\.\.\.)$/;
const statusModel = String.raw`^ {2,}(?:gpt-[\w.-]+|o\d[\w.-]*|codex[\w.-]*)(?: [\w-]+)? · `;
const titledStatus = new RegExp(statusModel + String.raw`[^\r\n]+? · (.+)$`, "i");
const untitledStatus = new RegExp(statusModel + String.raw`[^·\r\n]+$`, "i");
// Codex 0.17x ends the line with the active agent, "Main [default]";
// without a title the agent alone follows the folder.
const agentLabel = /^[^·[\]]{1,40} \[[\w .-]{1,40}\]$/;
// What Codex shows below its status line: the shortcuts or queue hint, the
// goal state and the warning counter, each alone or together.
const goalState = String.raw`(?:Pursuing goal|Goal(?: [a-z]+){1,3})\s*\([^()]*\)`;
const warnings = String.raw`⚠\s+\d+\s+warnings?(?:\s*[·•]\s*f\d+\s+to view)?`;
const hintOnly = new RegExp(
  String.raw`^ {2,}(?:${goalState})?\s*(?:[·•]\s*)?(?:${warnings})?\s*$`,
  "i",
);
const footerHint = (line: string) =>
  !line.trim() ||
  codexFooterRow.test(line.trimEnd()) ||
  hintOnly.test(line.trimEnd());

/** The title on Codex's status line `model · folder · title`; "" for a status
 * line without one; undefined when the row is not a status line. */
function statusTitle(line: string): string | undefined {
  const status = titledStatus.exec(line);
  if (!status) return untitledStatus.test(line) ? "" : undefined;
  const title = status[1]
    .trim()
    .replace(/ · [^·[\]]{1,40} \[[\w .-]{1,40}\]$/, "");
  return agentLabel.test(title) ? "" : title;
}

/**
 * The status line among the last rows of a full-screen CLI taking input,
 * given bottom row first. null: no status line (an overlay, or a draft while
 * a turn runs shows the queue hint instead); "": a status line without a
 * usable title; otherwise the title. Codex hides the shortcuts hint while
 * the composer holds a draft, so the status line counts wherever it is in
 * the last rows, as long as only footer hints follow it.
 */
export function codexStatusTitle(bottomUp: Iterable<string>): string | null {
  for (const text of bottomUp) {
    const title = statusTitle(text);
    if (title === undefined) {
      if (!footerHint(text)) return null;
      continue;
    }
    if (
      title.length > 180 ||
      /[\x00-\x1f\x7f]/.test(title) ||
      // A clipped title must keep enough of its start to search for.
      (clippedEnd.test(title) &&
        title.replace(clippedEnd, "").trimEnd().replace(/\s/g, "").length < 12)
    )
      return "";
    return title;
  }
  return null;
}

/** How many of the last rows may hold the status line. */
export const CODEX_STATUS_ROWS = 6;
