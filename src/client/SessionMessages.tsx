import { useEffect, useState } from "react";
import { ArrowRight, MessageSquare, Send, X } from "lucide-react";
import type { HostView, TerminalInfo } from "../shared/types";
import type { MailboxMessage } from "../shared/mailbox";
import { api } from "./api";
import { messageDelivery, peerHint } from "./peer-status";
import { when } from "./when";

export default function SessionMessages({
  terminalId,
  terminals,
  hosts,
  messages,
  onError,
}: {
  terminalId: string;
  terminals: TerminalInfo[];
  hosts: HostView[];
  messages: MailboxMessage[];
  onError: (message: string) => void;
}) {
  const terminal = terminals.find((t) => t.id === terminalId);
  const [to, setTo] = useState(terminalId);
  const recipient = terminals.find((t) => t.id === to && !t.exited);
  const hint = recipient && peerHint(recipient);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<MailboxMessage | null>(null);
  const [allHistory, setAllHistory] = useState(terminalId === "__all__");
  useEffect(() => {
    setTo(
      terminalId === "__all__"
        ? terminals.find((t) => !t.exited)?.id || ""
        : terminalId,
    );
    setAllHistory(terminalId === "__all__");
    setReply(null);
  }, [terminalId]);
  const visible = messages
    .filter(
      (m) =>
        allHistory ||
        m.sender.terminalId === terminalId ||
        m.recipient.terminalId === terminalId,
    )
    .slice()
    .reverse();
  useEffect(() => {
    for (const message of visible)
      if (message.status === "queued")
        void api(`/mailbox/${message.id}/read`, {}).catch(() => {});
  }, [visible.map((m) => `${m.id}-${m.status}`).join(",")]);
  return (
    <aside className="session-mailbox" aria-label="세션 메시지">
      <div className="mailbox-history-filter">
        <button
          className={!allHistory ? "active" : ""}
          aria-pressed={!allHistory}
          title={terminal?.title}
          disabled={terminalId === "__all__"}
          onClick={() => setAllHistory(false)}
        >
          이 세션
        </button>
        <button
          className={allHistory ? "active" : ""}
          aria-pressed={allHistory}
          onClick={() => setAllHistory(true)}
        >
          전체 기록
        </button>
      </div>
      <div className="mailbox-history">
        {visible.length ? (
          visible.map((message) => (
            <article
              key={message.id}
              className={`mailbox-message ${message.author === "agent" ? "from-agent" : "from-user"}`}
            >
              <div
                className="mailbox-message-route"
                title={[message.sender.hostName, message.recipient.hostName]
                  .filter(Boolean)
                  .join(" → ")}
              >
                <b>{message.sender.title}</b>
                <ArrowRight size={12} />
                <span>{message.recipient.title}</span>
              </div>
              <div className="mailbox-message-text">{message.text}</div>
              <footer>
                <time>{when(message.createdAt)}</time>
                <span>{messageDelivery(message, terminals)}</span>
                {message.sender.terminalId && (
                  <button
                    onClick={() => {
                      setTo(message.sender.terminalId!);
                      setReply(
                        message.recipient.kind === "user" ? message : null,
                      );
                    }}
                  >
                    {message.recipient.kind === "user"
                      ? "답장"
                      : "이 세션에 보내기"}
                  </button>
                )}
              </footer>
            </article>
          ))
        ) : (
          <div className="mailbox-empty">
            <MessageSquare size={28} />
            <b>메시지가 없습니다</b>
          </div>
        )}
      </div>
      <form
        className="mailbox-compose"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api("/mailbox", {
              toTerminalId: to,
              text,
              replyToId: reply?.id,
            });
            setText("");
            setReply(null);
          } catch (err) {
            onError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {reply && (
          <div className="mailbox-reply">
            <span>{reply.sender.title}에게 답장</span>
            <button
              type="button"
              aria-label="답장 취소"
              onClick={() => setReply(null)}
            >
              <X size={12} />
            </button>
          </div>
        )}
        <label>
          받는 세션
          <select
            aria-label="메시지 받을 세션"
            value={recipient ? to : ""}
            onChange={(e) => {
              setTo(e.target.value);
              setReply(null);
            }}
          >
            {!recipient && <option value="">세션 선택</option>}
            {terminals
              .filter((t) => !t.exited)
              .map((t) => (
                <option value={t.id} key={t.id}>
                  {t.title} · {hosts.find((h) => h.id === t.hostId)?.name}
                </option>
              ))}
          </select>
        </label>
        {hint && <p className="mailbox-delivery">{hint}</p>}
        <textarea
          aria-label="세션에 보낼 메시지"
          placeholder="메시지"
          value={text}
          maxLength={16000}
          rows={4}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="button primary"
          disabled={
            busy ||
            !text.trim() ||
            !recipient
          }
        >
          <Send size={14} />
          보내기
        </button>
      </form>
    </aside>
  );
}
