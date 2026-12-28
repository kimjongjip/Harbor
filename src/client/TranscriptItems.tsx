import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { MessageItem } from "../shared/types";
import { userMessageView } from "./user-origin";
import { Markdown } from "./RichMarkdown";
import { transcriptEntries, type TranscriptEntry } from "./transcript-steps";
import { CommentaryLine, SystemLine, TalkLine, WorkStep } from "./TranscriptWork";
import "./transcript-items.css";
import "./talk-text.css";

export interface TranscriptItemsProps {
  items: MessageItem[];
  provider: string;
  hostId: string;
  cwd: string;
  sessionId?: string;
  completed?: boolean;
  historical?: boolean;
  selectionActive?: boolean;
  /** Show each work step expanded (inside an already folded work group). */
  stepsOpen?: boolean;
  /** Show only this many of the newest steps, while the work still runs, so
   * the page keeps its height. A step the reader opened stays. */
  newest?: number;
  onAll?(): void;
  /** The reader opened a step. */
  onOpened?(): void;
}

const recordId = (entry: TranscriptEntry) =>
  entry.kind === "step" ? (entry.call || entry.result)!.id : entry.item.id;

const TranscriptMessage = memo(function TranscriptMessage({
  item,
  provider,
  hostId,
  cwd,
}: {
  item: MessageItem;
  provider: string;
  hostId: string;
  cwd: string;
}) {
  return (
    <article
      className={`history-message transcript-message ${item.kind}`}
      data-history-message={item.id}
      data-rich-block={`conversation-${item.kind}-${item.id}`}
      data-terminal-rich="true"
    >
      {(item.kind === "user" || item.kind === "assistant") && (
        <b>{item.kind === "user" ? "나" : provider}</b>
      )}
      {!!item.imageCount && <small>이미지 {item.imageCount}개</small>}
      <div className="conversation-message-content">
        {item.kind === "user" ? (
          <div className="conversation-question">{item.text}</div>
        ) : item.kind === "assistant" ? (
          <Markdown text={item.text} location={{ hostId, cwd }} />
        ) : (
          <pre>
            {item.text}
            {item.detail ? `\n${item.detail}` : ""}
          </pre>
        )}
      </div>
    </article>
  );
});

/** A message of the user that only the CLI's screen has yet, drawn as the saved
 * one will be. */
export function UnsavedQuestion({ text, waiting, hint }: { text: string; waiting: boolean; hint?: string }) {
  const key = hint && /^(.+?) to send(?: now|…)$/i.exec(hint)?.[1];
  return (
    <div className="transcript-items conversation-unsaved-question" data-waiting={waiting || undefined}>
      <article className="history-message transcript-message user">
        <b>
          나
          {waiting && (
            <small>
              아직 읽지 않음{key ? ` · 바로 보내기 ${key}` : hint ? ` · ${hint}` : ""}
            </small>
          )}
        </b>
        <div className="conversation-message-content">
          <div className="conversation-question">{text}</div>
        </div>
      </article>
    </div>
  );
}

/** Display existing records only. Folding changes DOM visibility, never the data or AI context. */
export const TranscriptItems = memo(
  function TranscriptItems({
    items,
    provider,
    hostId,
    cwd,
    sessionId,
    selectionActive = false,
    stepsOpen = false,
    newest,
    onAll,
    onOpened,
  }: TranscriptItemsProps) {
    const entries = useMemo(() => transcriptEntries(items), [items]);
    const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
    const notify = useRef(onOpened);
    notify.current = onOpened;
    const choose = useCallback((id: string, open: boolean) => {
      setOpened((ids) => {
        const next = new Set(ids);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      });
      if (open) notify.current?.();
    }, []);
    let first = 0;
    if (newest !== undefined) {
      const kept = entries.findIndex((entry) => opened.has(recordId(entry)));
      first = Math.max(0, entries.length - newest);
      if (kept >= 0) first = Math.min(first, kept);
    }
    const context = useMemo(
      () => ({ provider, hostId, cwd, sessionId, selectionActive }),
      [provider, hostId, cwd, sessionId, selectionActive],
    );
    return (
      <div className="transcript-items">
        {first > 0 && (
          <button
            type="button"
            className="transcript-output-more transcript-earlier"
            onClick={onAll}
          >
            … 앞의 작업 {first}개 더 보기
          </button>
        )}
        {entries.slice(first).map((entry) => {
          switch (entry.kind) {
            case "message":
              return (
                <TranscriptMessage
                  key={`${entry.item.kind}:${entry.item.id}`}
                  item={entry.item}
                  provider={provider}
                  hostId={hostId}
                  cwd={cwd}
                />
              );
            case "system":
              return userMessageView(entry.item).origin === "channel" ? (
                <TalkLine
                  key={`system:${entry.item.id}`}
                  item={entry.item}
                  context={context}
                />
              ) : (
                <SystemLine
                  key={`system:${entry.item.id}`}
                  item={entry.item}
                  outputs={entry.outputs}
                />
              );
            case "talk":
              return entry.item.text ? (
                <TalkLine
                  key={`talk:${entry.item.id}`}
                  item={entry.item}
                  context={context}
                />
              ) : null;
            case "commentary":
              return (
                <CommentaryLine
                  key={`commentary:${entry.item.id}`}
                  item={entry.item}
                  context={context}
                />
              );
            case "step":
              return (
                <WorkStep
                  key={entry.key}
                  call={entry.call}
                  result={entry.result}
                  context={context}
                  defaultOpen={stepsOpen}
                  compact={newest !== undefined}
                  onChoose={choose}
                />
              );
            case "item":
              return (
                <WorkStep
                  key={`${entry.item.kind}:${entry.item.id}`}
                  item={entry.item}
                  context={context}
                  defaultOpen={stepsOpen}
                  compact={newest !== undefined}
                  onChoose={choose}
                />
              );
          }
        })}
      </div>
    );
  },
  (previous, next) =>
    previous.provider === next.provider &&
    previous.hostId === next.hostId &&
    previous.cwd === next.cwd &&
    previous.sessionId === next.sessionId &&
    previous.completed === next.completed &&
    previous.historical === next.historical &&
    previous.selectionActive === next.selectionActive &&
    previous.stepsOpen === next.stepsOpen &&
    previous.newest === next.newest &&
    previous.items.length === next.items.length &&
    previous.items.every((item, index) => item === next.items[index]),
);
