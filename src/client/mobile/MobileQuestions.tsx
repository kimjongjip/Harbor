import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, MessageCircleQuestion } from "lucide-react";
import type { HarborRequest } from "../../shared/requests";
import { answerMessage, closeQuestion, closedQuestions, type OpenQuestion } from "./ai-questions";
import "./mobile-questions.css";

/** Answers that are being written, so that a look at another session costs
 * none. `option`: one of the AI's own, as chosen. */
type Draft = { option?: string; text: string };
const drafts = new Map<string, Draft>();
const nothing: Draft = { text: "" };
/** As tall as what is written in it. Safari has no CSS for that. */
const grow = (field: HTMLTextAreaElement | null) => {
  if (!field) return;
  const panel = field.closest(".ai-questions-panel"),
    top = panel?.scrollTop ?? 0;
  field.style.height = "0px";
  field.style.height = `${Math.min(140, Math.max(46, field.scrollHeight))}px`;
  if (panel) panel.scrollTop = top;
};

/** What the AI asks in this session: one row above the input, and all of it
 * with its choices when opened. A question that holds the CLI up (a request)
 * is answered by itself; those that Codex asked while it goes on are answered
 * together, in one message. */
export function MobileQuestions({
  requests,
  questions,
  elsewhere,
  open,
  setOpen,
  enabled,
  renderRequest,
  onSend,
  onShowChat,
}: {
  requests: HarborRequest[];
  questions: OpenQuestion[];
  /** Codex shows so many as open, and the chat that has them is not there. */
  elsewhere: number;
  open: boolean;
  setOpen(open: boolean): void;
  enabled: boolean;
  renderRequest(request: HarborRequest): ReactNode;
  /** Whether the message was sent. */
  onSend(text: string): Promise<boolean>;
  onShowChat(): void;
}) {
  const [closed, setClosed] = useState(closedQuestions);
  const [, setDrafted] = useState(0);
  const [busy, setBusy] = useState(false);
  // Codex's screen takes a moment to show that they are answered.
  const [answered, setAnswered] = useState(0);
  useEffect(() => setAnswered((count) => (count === elsewhere ? count : 0)), [elsewhere]);
  const panel = useId();
  const asked = questions.filter(({ id }) => !closed.includes(id));
  const count =
    requests.length +
    (asked.length || (questions.length || elsewhere === answered ? 0 : elsewhere));
  // The next question opens closed, when the last one is gone.
  const any = useRef(count);
  useEffect(() => {
    if (any.current && !count) setOpen(false);
    any.current = count;
  }, [count, setOpen]);
  if (!count) return null;
  const write = (id: string, draft: Draft) => {
    drafts.set(id, draft);
    setDrafted((n) => n + 1);
  };
  const said = asked.flatMap(({ id, title }) => {
    const { option, text } = drafts.get(id) ?? nothing;
    const answer = option ?? text.trim();
    return answer ? [{ id, title, answer }] : [];
  });
  async function send() {
    if (busy || !said.length) return;
    setBusy(true);
    try {
      if (!(await onSend(answerMessage(said)))) return;
      for (const { id } of said) drafts.delete(id);
      setAnswered(elsewhere);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }
  const approvals = requests.filter(({ kind }) => kind === "permission").length;
  return (
    <section className="ai-questions" aria-label="AI가 물어본 것" data-open={open || undefined}>
      <button
        className="ai-questions-row"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => {
          // The chat has what they say.
          const here = !!(requests.length || asked.length);
          if (!here) onShowChat();
          setOpen(!open || !here);
        }}
      >
        <MessageCircleQuestion size={19} aria-hidden="true" />
        <span>
          {approvals === count ? `허락을 기다리는 일 ${count}개` : `AI가 물어본 것 ${count}개`}
        </span>
        <b>{open ? "접기" : "답하기"}</b>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open && (
        <div className="ai-questions-panel" id={panel}>
          {requests.map(renderRequest)}
          {asked.map(({ id, title, options }) => {
            const { option, text } = drafts.get(id) ?? nothing;
            return (
              <article key={id}>
                <h3>{title}</h3>
                {!!options.length && (
                  <div role="group" aria-label="고를 수 있는 답">
                    {options.map((one) => (
                      <button
                        key={one}
                        aria-pressed={option === one}
                        disabled={busy}
                        onClick={() =>
                          write(id, { option: option === one ? undefined : one, text })
                        }
                      >
                        <span>{one}</span>
                        <Check size={18} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                )}
                <textarea
                  // Of its own for each render, so that it runs in each.
                  ref={(field) => grow(field)}
                  rows={1}
                  aria-label={`직접 답하기: ${title}`}
                  placeholder={options.length ? "직접 적기" : "답 적기"}
                  value={text}
                  readOnly={busy}
                  onChange={(event) => write(id, { text: event.target.value })}
                />
                <button
                  className="ai-questions-close"
                  disabled={busy}
                  onClick={() => {
                    drafts.delete(id);
                    setClosed((old) => closeQuestion(old, id));
                  }}
                >
                  답하지 않기
                </button>
              </article>
            );
          })}
          {!!asked.length && (
            <footer>
              <button
                className="primary"
                // While the CLI waits, what is typed goes into its dialog.
                disabled={!enabled || busy || !said.length || !!requests.length}
                onClick={() => void send()}
              >
                {busy
                  ? "보내는 중…"
                  : requests.length
                    ? "위의 것에 먼저 답하세요"
                    : said.length > 1
                      ? `답 ${said.length}개 보내기`
                      : "답 보내기"}
              </button>
            </footer>
          )}
          {!requests.length && !asked.length && (
            <p role="status">
              질문을 불러오고 있습니다. 계속 나오지 않으면 대화에서 질문을 읽고 아래 입력칸에 답을
              적어 보내세요.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
