import type { TerminalInfo } from "../shared/types.js";

/** What was last seen of the work of a terminal's AI. */
export interface WorkSeen {
  kind?: string;
  conversation?: string;
  /** It was at work. */
  worked?: boolean;
  /** Nobody could see it since: the line was down, or Harbor closed. */
  away?: boolean;
  /** How the turn ended, where something told. */
  ending?: TerminalInfo["restsAfter"];
}

/**
 * Keeps when the last work of an AI ended, whether a hook, its runtime or only
 * its screen told of it. `works` counts a question to the user too. Without
 * `clear` the screen shows neither work nor its end. True when `info` changed.
 */
export function noteRest(
  info: TerminalInfo,
  seen: WorkSeen,
  { kind, works, clear }: { kind?: string; works: boolean; clear: boolean },
) {
  // Without a line its state is the one of before.
  if (info.connectionState && info.connectionState !== "connected") {
    seen.away = true;
    return false;
  }
  const conversation = info.agentSessionId || info.resumeThreadId;
  // Another AI, or a new conversation of this one, has done nothing yet.
  const another =
    !kind ||
    (!!seen.kind && seen.kind !== kind) ||
    (!!seen.conversation && !!conversation && seen.conversation !== conversation);
  if (another) seen.conversation = seen.worked = seen.ending = undefined;
  seen.kind = kind;
  if (kind && conversation) seen.conversation = conversation;

  let since = another ? undefined : info.restsSince,
    after = another ? undefined : info.restsAfter;
  if (kind && works) {
    // How it ends can be told while the screen still shows the work.
    if (!seen.worked) seen.ending = undefined;
    seen.worked = true;
    since = after = undefined;
  } else if (seen.worked && clear) {
    seen.worked = false;
    if (!seen.away) {
      since = Date.now();
      after = seen.ending;
    }
  }
  if (!seen.worked) seen.away = false;
  if (since === info.restsSince && after === info.restsAfter) return false;
  if (since) info.restsSince = since;
  else delete info.restsSince;
  if (after) info.restsAfter = after;
  else delete info.restsAfter;
  return true;
}
