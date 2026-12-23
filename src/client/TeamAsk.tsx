import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight } from "lucide-react";
import { api } from "./api";
import { TEAM_TEXT_SIZE, teamPermissionAnswers, type TeamAsk } from "../shared/team";
import { withoutMarks } from "./team-list";
import { overLimit } from "./team-words";
import "./team-ask.css";

/** Answers that are being written, so that a look at another tab costs none. */
const drafts = new Map<string, string>();

/** The focus of a question that goes away goes on to the next one, else to the
 * field for messages, else to where the user is in this part of the window. */
function passFocusOn(box: Element) {
  const place = box.closest("section")!;
  const index = [...place.querySelectorAll(".ask-box")].indexOf(box);
  queueMicrotask(() => {
    const asks = place.querySelectorAll(".ask-box");
    const fields = [
      ...((asks[index] || asks[0])?.querySelectorAll<HTMLElement>("button, textarea") || []),
      ...place.querySelectorAll<HTMLElement>(".team-composer textarea"),
      ...place.querySelectorAll<HTMLElement>("[aria-current], [aria-selected=true]"),
      ...place.querySelectorAll<HTMLElement>("button"),
    ];
    fields.find((field) => field.offsetParent)?.focus();
  });
}

/** An open question of a team, or a command that waits for permission, with
 * everything it takes to answer it. */
export const TeamAskBox = memo(function TeamAskBox({
  teamId,
  ask,
}: {
  teamId: string;
  ask: TeamAsk;
}) {
  const key = `${teamId}/${ask.id}`;
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(() => drafts.get(key) || "");
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  const permission = ask.kind === "permission";
  const options = ask.options?.length ? ask.options : permission ? teamPermissionAnswers : [];
  const long = overLimit(text, TEAM_TEXT_SIZE);
  useLayoutEffect(
    () => () => {
      if (box.current!.contains(document.activeElement)) passFocusOn(box.current!);
    },
    [],
  );
  const write = (value: string) => {
    setText(value);
    if (value) drafts.set(key, value);
    else drafts.delete(key);
  };
  async function send(answer: string) {
    if (!answer || state) return;
    setState("busy");
    setError("");
    try {
      await api(`/teams/${encodeURIComponent(teamId)}/questions/${encodeURIComponent(ask.id)}`, {
        answer,
      });
      drafts.delete(key);
      // The form goes, and what had the focus with it.
      if (box.current?.contains(document.activeElement)) box.current.focus();
      setState("sent");
    } catch (e) {
      setError((e as Error).message);
      setState("");
    }
  }
  const sendText = () => {
    if (!long) void send(text.trim());
  };
  const typed = (event: KeyboardEvent) => {
    // The Enter that ends a Korean syllable is not the one that sends.
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    sendText();
  };
  return (
    <div
      className="ask-box"
      data-kind={ask.kind}
      ref={box}
      tabIndex={-1}
      onKeyDown={(event) => {
        // A key that is still held must not answer the next question too.
        if (event.repeat && event.target instanceof HTMLButtonElement) event.preventDefault();
      }}
    >
      <small>{permission ? `${ask.who} · 허락이 필요한 명령` : `${ask.who}의 질문`}</small>
      <p>{withoutMarks(ask.text)}</p>
      {ask.part && <small>멈춘 부분</small>}
      {(ask.part || ask.detail) && <pre>{ask.part || ask.detail}</pre>}
      {ask.part && ask.detail && (
        <details>
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            명령 전체 보기 · {ask.detail.length.toLocaleString()}자
          </summary>
          <pre>{ask.detail}</pre>
        </details>
      )}
      {state === "sent" ? (
        <p role="status">답을 보냈습니다.</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            sendText();
          }}
        >
          {options.map((option) => (
            <button
              key={option}
              type="button"
              aria-disabled={!!state || undefined}
              onClick={() => void send(option)}
            >
              {withoutMarks(option)}
            </button>
          ))}
          {!permission && (
            <div>
              <textarea
                rows={1}
                value={text}
                aria-label={`${ask.who}에게 직접 답하기`}
                placeholder="직접 답하기"
                onChange={(event) => write(event.target.value)}
                onKeyDown={typed}
              />
              <button
                className="ask-box-send"
                aria-disabled={!!state || undefined}
                disabled={!text.trim() || !!long}
              >
                보내기
              </button>
            </div>
          )}
          {(long || error) && <p role="alert">{long || error}</p>}
        </form>
      )}
    </div>
  );
});
