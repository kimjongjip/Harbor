import { memo, useId, useRef, useState } from "react";
import {
  DEBATE_MODERATOR_NAME,
  debateCriticStance,
  debateIdeaStage,
  type Debate,
  type DebateGpu,
} from "../shared/debate";

/**
 * The roundtable seen from above: the moderator at the head, the debaters
 * around the table, the round in the middle, and an arrow for every
 * question or task: who asked whom. An arrow still waiting for its answer
 * keeps moving; a new one is drawn in.
 */

type Seat = {
  id: string;
  name: string;
  provider: string;
  role: "moderator" | "critic" | "debater";
  x: number;
  y: number;
  /** Label below the seat, or above it for seats at the top. */
  below: boolean;
};
type Edge = {
  key: string;
  from: string;
  to: string;
  kind: "question" | "task";
  /** The target has not spoken since. */
  pending: boolean;
  count: number;
  /** The newest message behind the arrow, to draw it in once. */
  messageId: string;
};

const W = 300,
  H = 220,
  C = { x: W / 2, y: 112 };
const SEAT = 15;

function seats(d: Debate): Seat[] {
  const list: Omit<Seat, "x" | "y" | "below">[] = [
    ...(d.moderator
      ? [{ id: d.moderator.id, name: DEBATE_MODERATOR_NAME, provider: d.moderator.provider, role: "moderator" as const }]
      : []),
    ...d.participants.map((p) => ({
      id: p.id,
      name: p.name,
      provider: p.provider,
      role: debateCriticStance(p.stance) ? ("critic" as const) : ("debater" as const),
    })),
  ];
  const n = list.length;
  // The moderator sits at the head; without one the debaters face each other.
  const start = d.moderator ? -90 : -90 + 180 / Math.max(1, n);
  return list.map((s, i) => {
    const angle = ((start + (360 / n) * i) * Math.PI) / 180;
    const x = C.x + 116 * Math.cos(angle),
      y = C.y + 76 * Math.sin(angle);
    return { ...s, x, y, below: Math.sin(angle) > -0.35 };
  });
}

/** Questions and the moderator's tasks: in the current round, or in the
 * whole topic added up. */
function edges(d: Debate, scope: "round" | "topic"): Edge[] {
  const messages = d.messages;
  const answeredAfter = (target: string, index: number) =>
    messages.some(
      (m, i) =>
        i > index &&
        m.participantId === target &&
        m.topic === d.topic &&
        !m.failed &&
        (m.kind === "answer" || m.kind === "summary"),
    );
  const by = new Map<string, Edge>();
  messages.forEach((m, index) => {
    if (m.topic !== d.topic || m.stage || !m.to?.length || !m.participantId) return;
    if (m.kind !== "answer" && m.kind !== "moderator") return;
    if (scope === "round") {
      // This round's questions, and the moderator's tasks for this round.
      const forRound = m.kind === "moderator" ? m.round + 1 : m.round;
      if (forRound !== d.round) return;
    }
    for (const to of m.to) {
      const key = `${m.participantId}>${to}`;
      const pending = !answeredAfter(to, index);
      const old = by.get(key);
      by.set(key, {
        key,
        from: m.participantId,
        to,
        kind: m.kind === "moderator" ? "task" : "question",
        pending: pending || !!old?.pending,
        count: (old?.count || 0) + 1,
        messageId: m.id,
      });
    }
  });
  return [...by.values()];
}

function arrowPath(a: Seat, b: Seat) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length,
    uy = dy / length;
  const sx = a.x + ux * (SEAT + 2),
    sy = a.y + uy * (SEAT + 2);
  const ex = b.x - ux * (SEAT + 5),
    ey = b.y - uy * (SEAT + 5);
  const mx = (sx + ex) / 2,
    my = (sy + ey) / 2;
  // Bend toward the table, and to one side so that A→B and B→A part.
  const cx = mx + (C.x - mx) * 0.3 - uy * 12,
    cy = my + (C.y - my) * 0.3 + ux * 12;
  const f = (v: number) => v.toFixed(1);
  return {
    d: `M${f(sx)} ${f(sy)} Q${f(cx)} ${f(cy)} ${f(ex)} ${f(ey)}`,
    mid: { x: (sx + 2 * cx + ex) / 4, y: (sy + 2 * cy + ey) / 4 },
  };
}

function centre(d: Debate) {
  const max = d.settings.maxRounds;
  if (d.status === "draft") return { big: "준비", small: "질문을 기다림" };
  if (d.status === "framing")
    return d.topic
      ? { big: "결과", small: "사회자와 이야기하는 중" }
      : { big: "주제", small: "사회자와 다듬는 중" };
  if (d.status === "done") return { big: "완료", small: `${d.round}라운드 · 정리됨` };
  if (d.status === "stopped") return { big: "멈춤", small: `${d.round}/${max}라운드` };
  if (d.phase === "opening")
    return { big: "시작", small: d.settings.goal === "explore" ? "탐색 방향 정하는 중" : "쟁점 정하는 중" };
  if (d.phase === "summary") return { big: "정리", small: "최종 정리 중" };
  // An "ideate" room says whether this round generates ideas or tests them.
  const stage =
    d.settings.goal === "ideate"
      ? debateIdeaStage(max, d.round) === "verify"
        ? " · 후보 검증"
        : " · 아이디어 내기"
      : "";
  return {
    big: `${d.round}/${max}`,
    small:
      d.status === "paused"
        ? "라운드 · 확인 대기"
        : d.phase === "moderate"
          ? "라운드 정리 중"
          : "라운드" + stage,
  };
}

const gib = (mib: number) =>
  mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${mib} MiB`;
export const gpuText = (g: DebateGpu) =>
  `${g.host} · GPU ${g.gpu}${g.memoryMiB ? ` · ${gib(g.memoryMiB)}` : ""}`;

export const DebateTable = memo(function DebateTable({
  debate: d,
  motion,
}: {
  debate: Debate;
  motion: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const [scope, setScope] = useState<"round" | "topic">("round");
  // When each message first showed; those already there when the table
  // first showed (0) are not drawn in.
  const seen = useRef<Map<string, number> | null>(null);
  const all = seats(d);
  const byId = new Map(all.map((s) => [s.id, s]));
  const list = edges(d, scope).filter((e) => byId.has(e.from) && byId.has(e.to));
  if (!seen.current) seen.current = new Map(d.messages.map((m) => [m.id, 0]));
  const shown = Date.now();
  for (const m of d.messages) if (!seen.current.has(m.id)) seen.current.set(m.id, shown);
  const fresh = new Set(
    list
      .filter((e) => {
        const at = seen.current!.get(e.messageId) || 0;
        return at > 0 && shown - at < 2500;
      })
      .map((e) => e.key),
  );
  const working = all.filter((s) => d.participantStatus[s.id]?.state === "working");
  const waiting = new Map<string, Edge["kind"]>();
  for (const e of edges(d, "round"))
    if (e.pending && !waiting.has(e.to)) waiting.set(e.to, e.kind);
  const gpus = all.flatMap((s) =>
    (d.participantStatus[s.id]?.gpu || []).map((g) => ({ seat: s, g })),
  );
  const middle = centre(d);
  const max = d.settings.maxRounds;
  const label = [
    `토론 테이블: ${middle.big} ${middle.small}`,
    working.length ? `${working.map((s) => s.name).join(", ")} 발언 중` : "",
    list.length ? `질문·과제 ${list.length}개` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <section className="debate-table" aria-label="토론 테이블" data-motion={motion ? "on" : "off"}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        <defs>
          {["moderator", "claude", "codex", "antigravity"].map((tone) => (
            <marker
              key={tone}
              id={`${id}-${tone}`}
              viewBox="0 0 10 10"
              refX="7"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0 1 L9 5 L0 9 z" className={`debate-table-head tone-${tone}`} />
            </marker>
          ))}
        </defs>
        <ellipse className="debate-table-top" cx={C.x} cy={C.y} rx={70} ry={42} />
        <text className="debate-table-big" x={C.x} y={C.y - 3} textAnchor="middle">
          {middle.big}
        </text>
        <text className="debate-table-small" x={C.x} y={C.y + 13} textAnchor="middle">
          {middle.small}
        </text>
        {d.topic > 0 && d.status !== "framing" && (
          <g className="debate-table-rounds" aria-hidden>
            {Array.from({ length: max }, (_, i) => (
              <circle
                key={i}
                cx={C.x - ((max - 1) * 9) / 2 + i * 9}
                cy={C.y + 26}
                r={2.8}
                data-done={i + 1 < d.round || (i + 1 === d.round && d.status === "done") || undefined}
                data-now={(i + 1 === d.round && d.status !== "done") || undefined}
              />
            ))}
          </g>
        )}
        {list.map((e) => {
          const from = byId.get(e.from)!,
            to = byId.get(e.to)!;
          const { d: path, mid } = arrowPath(from, to);
          const tone = e.kind === "task" ? "moderator" : from.provider;
          return (
            <g
              key={e.key}
              className="debate-table-arrow"
              data-kind={e.kind}
              data-pending={e.pending || undefined}
              data-fresh={fresh.has(e.key) || undefined}
              data-tone={tone}
            >
              <title>
                {`${from.name} → ${to.name} · ${e.kind === "task" ? "과제" : "질문"}${e.count > 1 ? ` ${e.count}번` : ""}${e.pending ? " · 답 기다리는 중" : ""}`}
              </title>
              <path
                d={path}
                pathLength={100}
                markerEnd={`url(#${id}-${tone})`}
                strokeWidth={Math.min(4, 1.4 + (e.count - 1) * 0.7)}
              />
              {e.pending && motion && (
                <circle r={2.6} className="debate-table-spark">
                  <animateMotion dur="1.8s" repeatCount="indefinite" path={path} />
                </circle>
              )}
              {scope === "topic" && e.count > 1 && (
                <text className="debate-table-count" x={mid.x} y={mid.y} textAnchor="middle">
                  {e.count}
                </text>
              )}
            </g>
          );
        })}
        {all.map((s) => {
          const status = d.participantStatus[s.id];
          const wait = waiting.get(s.id);
          return (
            <g
              key={s.id}
              className="debate-table-seat"
              data-role={s.role}
              data-provider={s.provider}
              data-state={status?.state}
              data-seat={s.name}
            >
              {status?.state === "working" && (
                <circle className="debate-table-halo" cx={s.x} cy={s.y} r={SEAT + 3} />
              )}
              <circle className="debate-table-chair" cx={s.x} cy={s.y} r={SEAT} />
              <text className="debate-table-initial" x={s.x} y={s.y + 4.5} textAnchor="middle">
                {s.role === "moderator" ? "사" : s.name.slice(0, 1).toUpperCase()}
              </text>
              <text
                className="debate-table-name"
                x={s.x}
                y={s.below ? s.y + SEAT + 12 : s.y - SEAT - 6}
                textAnchor="middle"
              >
                {s.name.length > 9 ? s.name.slice(0, 8) + "…" : s.name}
                {s.role === "critic" ? " · 허점" : ""}
              </text>
              {wait && (
                <g className="debate-table-badge" data-kind={wait}>
                  <circle cx={s.x + SEAT - 2} cy={s.y - SEAT + 2} r={6} />
                  <text x={s.x + SEAT - 2} y={s.y - SEAT + 5} textAnchor="middle">
                    {wait === "task" ? "!" : "?"}
                  </text>
                </g>
              )}
              {!!status?.gpu?.length && (
                <g className="debate-table-gpu">
                  <rect x={s.x - SEAT - 10} y={s.y + SEAT - 9} width={22} height={11} rx={3} />
                  <text x={s.x - SEAT + 1} y={s.y + SEAT - 0.5} textAnchor="middle">
                    GPU
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <div className="debate-table-bar">
        <div className="debate-table-scope" role="group" aria-label="화살표 범위">
          <button type="button" aria-pressed={scope === "round"} onClick={() => setScope("round")}>
            이번 라운드
          </button>
          <button type="button" aria-pressed={scope === "topic"} onClick={() => setScope("topic")}>
            주제 전체
          </button>
        </div>
        <span className="debate-table-legend">
          <i data-kind="question" /> 질문 <i data-kind="task" /> 사회자 과제 <i data-kind="pending" /> 답 기다림
        </span>
      </div>
      {working.length > 0 && (
        <p className="debate-table-now">
          <b>{working.map((s) => s.name).join(", ")}</b> 발언 중
        </p>
      )}
      {gpus.length > 0 && (
        <ul className="debate-table-gpus" aria-label="사용 중인 GPU">
          {gpus.map(({ seat, g }) => (
            <li key={`${seat.id}-${g.hostId}-${g.gpu}`} title={g.task || undefined}>
              <b>{seat.name}</b> {gpuText(g)}
              {g.task ? <small> · {g.task}</small> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
});
