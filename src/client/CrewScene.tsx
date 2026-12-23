import { memo, type CSSProperties, type ReactNode } from "react";
import {
  Arm,
  Coffee,
  Ground,
  Mirror,
  Standing,
  crewPaint,
  crewPhase,
  type Who,
} from "./crew-figure";
import type { CrewPlay } from "./crew-poses";

type Player = Who & { id: string };

/** One of the group, `x` = where it stands. The figures of the right half
 * look to the left. */
const Figure = ({
  who,
  x,
  turned,
  play,
  nth = 0,
  children,
}: {
  who: Who;
  x: number;
  turned?: boolean;
  play: CrewPlay;
  nth?: number;
  children: ReactNode;
}) => (
  <g transform={turned ? `translate(${x + 68} 0) scale(-1 1)` : `translate(${x - 68} 0)`}>
    <Ground />
    <g
      className={`crew-art crew-${who.kind}`}
      data-pose={play}
      data-side={turned ? "right" : "left"}
      style={
        { ...crewPaint(who.kind, who.outfit), "--crew-lag": `${nth * 0.14}s` } as CSSProperties
      }
    >
      <g className="crew-body">{children}</g>
    </g>
  </g>
);

type Group = { members: readonly Player[]; pitch: number };

/** Table tennis; the ball needs 0.8 s for one way. */
function PingPong({ members: [a, b], pitch }: Group) {
  // Both stand a little outside, that the table has room between them.
  const from = pitch / 2 + 23,
    way = pitch - 46,
    middle = pitch;
  const player = (who: Player, turned: boolean) => (
    <Figure
      who={who}
      x={turned ? pitch * 1.5 + 17 : pitch / 2 - 17}
      turned={turned}
      play="pingpong"
    >
      <Standing {...who}>
        <Arm at="51 83 41 91 35 84" />
        <Mirror>
          <Arm name="crew-bat" at="51 83 40 91 33 80">
            <path stroke="#c9a47c" strokeWidth="3.4" d="m33 80-1.5-6" />
            <ellipse
              fill="#b0655c"
              cx="29.5"
              cy="67"
              rx="6.5"
              ry="8"
              transform="rotate(-10 29.5 67)"
            />
          </Arm>
        </Mirror>
      </Standing>
    </Figure>
  );
  return (
    <>
      {player(a, false)}
      {player(b, true)}
      <path fill="#7d8b95" d={`M${from + 8} 92h4v19h-4zM${from + way - 12} 92h4v19h-4z`} />
      <rect fill="#5d8a84" x={from - 1} y="89" width={way + 2} height="5" rx="1.5" />
      <path stroke="#dfe8e4" strokeWidth="1.2" d={`M${from} 89.6h${way}`} />
      <path stroke="#9aa9ae" strokeWidth="2" d={`M${middle} 89.5V80`} />
      <g className="crew-ball-way" style={{ "--crew-way": `${way}px` } as CSSProperties}>
        <g className="crew-ball-hop">
          <circle cx={from} cy="72" r="3.7" fill="#e9b872" stroke="#c08f4c" strokeWidth=".8" />
        </g>
      </g>
    </>
  );
}

/** A ball thrown to and fro. A dog takes it with its mouth. */
function Catch({ members: [a, b], pitch }: Group) {
  const mouth = (who: Player) => who.kind === "dog";
  const reach = (who: Player) => (mouth(who) ? 7 : 41);
  const height = (who: Player) => (mouth(who) ? "9px" : "0px");
  const left = pitch / 2 - 10,
    right = pitch * 1.5 + 10;
  const from = left + reach(a),
    way = right - reach(b) - from;
  const player = (who: Player, turned: boolean) => (
    <Figure who={who} x={turned ? right : left} turned={turned} play="catch">
      {mouth(who) ? (
        <Standing {...who} eyes="happy" arms="51 83 42 93 45 101" />
      ) : (
        <Standing {...who} eyes="happy">
          <Arm at="51 83 38 87 29 78" />
          <Mirror>
            <Arm name="crew-toss" at="51 83 37 77 31 62" />
          </Mirror>
        </Standing>
      )}
    </Figure>
  );
  return (
    <>
      {player(a, false)}
      {player(b, true)}
      <g className="crew-throw-way" style={{ "--crew-way": `${way}px` } as CSSProperties}>
        <g
          className="crew-throw-arc"
          style={{ "--crew-from": height(a), "--crew-to": height(b) } as CSSProperties}
        >
          <circle cx={from} cy="60" r="6.2" fill="#d99a7c" />
          <path
            fill="none"
            stroke="#f1d9c4"
            strokeWidth="1.5"
            strokeLinecap="round"
            d={`M${from - 5} 57q5 4 10 0`}
          />
        </g>
      </g>
    </>
  );
}

/** Exercises: the first one leads, the others are a little behind. */
const Gym = ({ members, pitch }: Group) =>
  members.map((who, nth) => (
    <Figure key={who.id} who={who} x={pitch * (nth + 0.5)} play="gym" nth={nth}>
      <Standing {...who} eyes="happy">
        <Arm name="crew-swing" at="51 83 37 73 30 57" />
        <Mirror>
          <Arm name="crew-swing" at="51 83 37 73 30 57" />
        </Mirror>
      </Standing>
    </Figure>
  ));

/** A coffee together, at a high table. */
const Chat = ({ members, pitch }: Group) => (
  <>
    {members.map((who, nth) => {
      const last = nth === members.length - 1;
      return (
        <Figure
          key={who.id}
          who={who}
          x={pitch * (nth + 0.5) + (nth ? (last ? 6 : 0) : -6)}
          turned={last}
          play="chat"
          nth={nth * 14}
        >
          <Standing {...who} eyes={nth % 2 ? "happy" : "open"}>
            <Arm name="crew-gesture" at="51 83 40 91 34 82" />
            <Coffee />
          </Standing>
        </Figure>
      );
    })}
    {members.slice(1).map((who, nth) => (
      <g key={who.id} transform={`translate(${pitch * (nth + 1)} 0)`}>
        <ellipse className="crew-ground" cx="0" cy="112" rx="12" ry="2" />
        <path fill="#947d69" d="M-1.6 93h3.2v16h-3.2zM-8 108.5h16v3H-8z" />
        <rect fill="#b59c82" x="-17" y="90" width="34" height="4" rx="2" />
        <path fill="#dbe3e6" d="M-11 87.5h22q-1 2.5-5 2.5H-6q-4 0-5-2.5z" />
        <path fill="#c99a6b" d="M-7 87.5q0-4 3.5-4t3.5 4zM0 87.5q0-4 3.5-4t3.5 4z" />
        <path fill="#d9b084" d="M-3.5 84.5q0-4 3.5-4t3.5 4z" />
      </g>
    ))}
  </>
);

const plays = { pingpong: PingPong, catch: Catch, gym: Gym, chat: Chat };

/** One of the group from near: the table between two goes out softly. */
const near = (at: number, count: number): CSSProperties => ({
  overflow: "hidden",
  maskImage: `linear-gradient(90deg, ${at ? "transparent, #000 15%" : "#000"}, ${at < count - 1 ? "#000 85%, transparent" : "#000"})`,
});

/**
 * Two or more that spend their break together, in one picture. Everybody has
 * `pitch` of the figure's units for itself (130 is a small picture of one
 * figure), so that names can stand below in even steps. Nobody says anything
 * here: words on the page are always real ones.
 */
export const CrewScene = memo(
  function CrewScene({
    play,
    members,
    pitch = 130,
    only,
  }: {
    play: CrewPlay;
    members: readonly Player[];
    pitch?: number;
    /** Only this one is shown. */
    only?: string;
  }) {
    const Play = plays[play];
    const at = members.findIndex((one) => one.id === only);
    return (
      <svg
        className="crew-scene"
        data-play={play}
        viewBox={at < 0 ? `0 6 ${pitch * members.length} 110` : `${pitch * at} 6 ${pitch} 110`}
        aria-hidden="true"
        focusable="false"
        style={{ ...crewPhase(members[0].id), ...(at < 0 ? {} : near(at, members.length)) }}
      >
        <Play members={members} pitch={pitch} />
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
      return (
        one.id === other.id &&
        one.kind === other.kind &&
        one.outfit === other.outfit &&
        one.leader === other.leader
      );
    }),
);
