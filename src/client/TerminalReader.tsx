import { useState } from "react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalInfo } from "../shared/types";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import type { LiveDrafts } from "./live-drafts";
import { TerminalRich } from "./TerminalRich";
import { TerminalConversation } from "./TerminalConversation";

/**
 * The typeset layer over xterm and the conversation reader that covers it.
 * When the reader steps aside for a native CLI menu, the real terminal shows
 * again, so the typeset layer must follow it and keep covering reply markers.
 */
export function TerminalReader({
  term,
  info,
  blocks,
  drafts,
  historySessionId,
  raw,
  active,
  mirroredCrew,
  onLink,
}: {
  term: Terminal;
  info: TerminalInfo;
  blocks: RichTerminalBlock[];
  /** Texts the model is writing. */
  drafts?: LiveDrafts;
  historySessionId?: string;
  raw: boolean;
  active: boolean;
  mirroredCrew?: string;
  onLink?(text: string): void;
}) {
  const [menu, setMenu] = useState(false);
  const reading = !raw && !!historySessionId;
  return (
    <>
      <TerminalRich
        term={term}
        info={info}
        blocks={blocks}
        covered={reading && !menu}
        active={active}
        raw={raw}
        nativeMenu={reading && menu}
      />
      {historySessionId && (
        <TerminalConversation
          key={`${info.id}:${info.hostId}:${info.agentKind || info.program}:${historySessionId}`}
          term={term}
          info={info}
          historySessionId={historySessionId}
          nativeWhileWorking
          mirroredCrew={mirroredCrew}
          mode={raw ? "terminal" : "auto"}
          blocks={blocks}
          drafts={drafts}
          active={active}
          onLink={onLink}
          onNativeMenu={setMenu}
        />
      )}
    </>
  );
}
