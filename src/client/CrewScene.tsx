import { memo, useContext, useEffect, useRef, type CSSProperties } from "react";
import {
  FRAME_HEIGHT,
  FRAME_WIDTH,
  Strip,
  crewTint,
  useStrip,
  type CrewCharacterKind,
} from "./CrewCharacter";
import { CrewMotion, onStage } from "./crew-motion";
import type { CrewPlay } from "./crew-poses";

type Player = { id: string; kind: CrewCharacterKind; outfit?: number };

/** One of the group, `x` = where it stands. Those on the right look to the left. */
function Figure({
  who,
  play,
  x,
  turned,
  score,
  moves,
}: {
  who: Player;
  play: CrewPlay;
  x: number;
  turned: boolean;
  score: readonly number[];
  moves: boolean;
}) {
  const shown = useStrip(who.kind, play);
  return (
    <svg
      className="crew-player"
      data-character={who.kind}
      x={x - FRAME_WIDTH / 2}
      width={FRAME_WIDTH}
      height={FRAME_HEIGHT}
      viewBox={`0 0 ${FRAME_WIDTH} ${FRAME_HEIGHT}`}
      style={crewTint(who.outfit)}
    >
      <g transform={turned ? `translate(${FRAME_WIDTH} 0) scale(-1 1)` : undefined}>
        {shown && <Strip kind={shown.kind} pose={shown.pose} score={score} moves={moves} />}
      </g>
    </svg>
  );
}

type Group = { members: readonly Player[]; pitch: number; moves: boolean };

/** One way of the ball. Each player swings back, hits, and is ready again. */
const FLIGHT = 720;
const strokes = [
  [2, 240, 0, 840, 1, 360],
  [0, 360, 1, 360, 3, 240, 0, 480],
];
/** Table tennis. */
function PingPong({ members: [a, b], pitch, moves }: Group) {
  // Both stand a little outside, that the table has room between them.
  const left = pitch / 2 - 18,
    right = pitch * 1.5 + 18,
    from = left + 118,
    way = right - 118 - from,
    ball = useRef<SVGCircleElement>(null);
  useEffect(() => {
    if (!moves) return;
    return onStage((time) => {
      const at = (time % (FLIGHT * 2)) / FLIGHT,
        part = Math.floor((at % 1) * 12) / 12,
        // It touches the table at two thirds of its way.
        up =
          part < 0.66 ? 1 - ((part - 0.2) / 0.46) ** 2 : 0.62 * (1 - ((part - 0.95) / 0.29) ** 2);
      ball.current?.setAttribute("cx", String(from + way * (at < 1 ? part : 1 - part)));
      ball.current?.setAttribute("cy", String(207 - 78 * up));
      return 60 - (time % 60);
    });
  }, [moves, from, way]);
  return (
    <>
      <Figure who={a} play="pingpong" x={left} turned={false} score={strokes[0]} moves={moves} />
      <Figure who={b} play="pingpong" x={right} turned score={strokes[1]} moves={moves} />
      <g transform={`translate(${pitch} 0)`}>
        <path
          fill="#b98a5c"
          d={`M${-way / 2 + 14} 222h13l-3 65h-12zM${way / 2 - 27} 222h13l2 65h-12z`}
        />
        <rect fill="#5f7f86" x={-way / 2} y="211" width={way} height="14" rx="6" />
        <rect fill="#7b9ba0" x={-way / 2} y="211" width={way} height="5" rx="2.5" />
        <path stroke="#d9dedb" strokeWidth="3.5" strokeLinecap="round" d="M0 211v-19" />
      </g>
      <circle ref={ball} cx={from + way * 0.3} cy="131" r="6.5" fill="#f3e3c4" stroke="#cda777" />
    </>
  );
}

/** Who speaks, who listens or drinks, and when they laugh. */
const talk = {
  speaks: [0, 840, 1, 240, 0, 960, 1, 240, 0, 720, 3, 600],
  listens: [1, 2520, 3, 1080],
  drinks: [1, 1080, 2, 1320, 1, 480, 3, 720],
};
const turns = (nth: number, count: number) =>
  Array.from({ length: count }, (_, turn) =>
    turn === nth ? talk.speaks : (turn + nth) % 2 ? talk.listens : talk.drinks,
  ).flat();
const scores = new Map<string, number[]>();
const chatScore = (nth: number, count: number) => {
  const key = `${nth}/${count}`;
  if (!scores.has(key)) scores.set(key, turns(nth, count));
  return scores.get(key)!;
};
/** A talk over a cup of coffee. */
const Chat = ({ members, pitch, moves }: Group) =>
  members.map((who, nth) => {
    const last = nth === members.length - 1;
    return (
      <Figure
        key={who.id}
        who={who}
        play="chat"
        x={pitch * (nth + 0.5) + (nth ? (last ? -14 : 0) : 14)}
        turned={last}
        score={chatScore(nth, members.length)}
        moves={moves}
      />
    );
  });

const plays = { pingpong: PingPong, chat: Chat };

/** One of the group from near: the neighbour goes out softly. */
const near = (at: number, count: number): CSSProperties => ({
  maskImage: `linear-gradient(90deg, ${at ? "transparent, #000 15%" : "#000"}, ${at < count - 1 ? "#000 85%, transparent" : "#000"})`,
});

/**
 * Two or more that spend their break together, in one picture. Everybody has
 * `pitch` of the figure's units for itself (320 is the picture of one figure),
 * so that names can stand below in even steps. Nobody says anything here:
 * words on the page are always real ones.
 */
export const CrewScene = memo(
  function CrewScene({
    play,
    members,
    pitch = FRAME_WIDTH,
    only,
  }: {
    play: CrewPlay;
    members: readonly Player[];
    pitch?: number;
    /** Only this one is shown. */
    only?: string;
  }) {
    const Play = plays[play];
    const moves = useContext(CrewMotion);
    const at = members.findIndex((one) => one.id === only);
    return (
      <svg
        className="crew-scene"
        data-play={play}
        viewBox={
          at < 0
            ? `0 0 ${pitch * members.length} ${FRAME_HEIGHT}`
            : `${pitch * at} 0 ${pitch} ${FRAME_HEIGHT}`
        }
        aria-hidden="true"
        focusable="false"
        style={at < 0 ? undefined : near(at, members.length)}
      >
        <Play members={members} pitch={pitch} moves={moves} />
      </svg>
    );
  },
  (a, b) =>
    a.play === b.play &&
    a.pitch === b.pitch &&
    a.only === b.only &&
    a.members.length === b.members.length &&
    a.members.every((one, i) => {
      const other = b.members[i];
      return one.id === other.id && one.kind === other.kind && one.outfit === other.outfit;
    }),
);
