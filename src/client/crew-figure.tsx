import type { CSSProperties, ReactNode } from "react";
import { crewHash } from "./crew-poses";

/**
 * The body parts of the characters. One figure stands or sits around x=68:
 * head 43-93 wide with its chin at y=76, shoulders at (51,83) and (85,83),
 * feet on the ground at y=111. CrewCharacter puts one figure together with
 * what it does, CrewScene several. Nothing here needs the stylesheet: the
 * colours come with the figure, the stylesheet only adds motion.
 */

export const crewCharacters = ["cat", "robot", "fox", "human", "penguin", "dog", "frog"] as const;
export type CrewCharacterKind = (typeof crewCharacters)[number];
export const crewCharacterNames: Record<CrewCharacterKind, string> = {
  cat: "고양이",
  robot: "로봇",
  fox: "여우",
  human: "사람",
  penguin: "펭귄",
  dog: "강아지",
  frog: "개구리",
};
/** The figure a stored name stands for. */
export const crewKind = (name: string): CrewCharacterKind =>
  crewCharacters.find((kind) => kind === name) || "robot";

export type Cast = readonly { id: string; role: string; kind: CrewCharacterKind }[];
/**
 * Who is drawn as which animal. Everybody keeps the one it was first drawn
 * with, whoever comes or goes above it in the list; a newcomer gets one that
 * nobody has. Claude's own list names no ids, only a role and a text that
 * changes: a row with a new text is the one of that role that is missing.
 */
export function castAgents(had: Cast, now: readonly { id: string; role: string }[]): Cast {
  if (had.length === now.length && now.every((one, i) => one.id === had[i].id)) return had;
  const left = [...had];
  const take = (same: (one: Cast[number]) => boolean) => {
    const at = left.findIndex(same);
    return at < 0 ? undefined : left.splice(at, 1)[0].kind;
  };
  const known = now.map((one) => take((other) => other.id === one.id));
  const kinds = now.map((one, i) => known[i] || take((other) => other.role === one.role));
  return now.map((one, i) => {
    kinds[i] ||=
      crewCharacters.find((kind) => !kinds.includes(kind)) ||
      crewCharacters[i % crewCharacters.length];
    return { ...one, kind: kinds[i]! };
  });
}

/** One figure: which animal, which of its four sets of clothes, and whether
 * it wears the crown. */
export type Who = { kind: CrewCharacterKind; outfit?: number; leader?: boolean };

type Coat = Record<"fur" | "shade" | "face" | "ear" | "ink" | "hand" | "leg" | "foot", string>;
const coats: Record<CrewCharacterKind, Coat> = {
  cat: {
    fur: "#e7ad65",
    shade: "#c3884e",
    face: "#f9e5c6",
    ear: "#d8988a",
    ink: "#473d3d",
    hand: "#f3dcb9",
    leg: "#e7ad65",
    foot: "#f3dcb9",
  },
  robot: {
    fur: "#8aaebe",
    shade: "#799aa9",
    face: "#d5e8e9",
    ear: "#799aa9",
    ink: "#a9dfda",
    hand: "#a7c3cd",
    leg: "#799aa9",
    foot: "#5f7f90",
  },
  fox: {
    fur: "#d88b56",
    shade: "#b66a43",
    face: "#f4e3c9",
    ear: "#d8988a",
    ink: "#473d3d",
    hand: "#7c574a",
    leg: "#7c574a",
    foot: "#6b4a40",
  },
  human: {
    fur: "#e8b69c",
    shade: "#bd8c77",
    face: "#e8b69c",
    ear: "#d99987",
    ink: "#473d3d",
    hand: "#e8b69c",
    leg: "#5d6c83",
    foot: "#6b524c",
  },
  penguin: {
    fur: "#526574",
    shade: "#384b5a",
    face: "#f2e8d4",
    ear: "#526574",
    ink: "#473d3d",
    hand: "#5f7382",
    leg: "#e0ad59",
    foot: "#e0ad59",
  },
  dog: {
    fur: "#ddbc8c",
    shade: "#ae855b",
    face: "#fae8cb",
    ear: "#ae855b",
    ink: "#473d3d",
    hand: "#f3dfbd",
    leg: "#ddbc8c",
    foot: "#f3dfbd",
  },
  frog: {
    fur: "#8caf74",
    shade: "#668f55",
    face: "#d6e4ac",
    ear: "#668f55",
    ink: "#3e5542",
    hand: "#9abb82",
    leg: "#8caf74",
    foot: "#7ba065",
  },
};

const cloth = {
  green: ["#6a9e90", "#83b5a6"],
  slate: ["#728da5", "#a5bfce"],
  lilac: ["#818bb6", "#a0a7c6"],
  blue: ["#718caf", "#a1b6cd"],
  sky: ["#87a8b5", "#a9c6ca"],
  rose: ["#bd8e83", "#d6aaa0"],
  sand: ["#b49869", "#d4bb8a"],
  plum: ["#94809f", "#b5a4bf"],
  moss: ["#8d9c72", "#afbd95"],
  brick: ["#a87467", "#c6968a"],
} as const;
/** The shirts of each animal; the first is the one everybody knows. */
const wardrobe: Record<CrewCharacterKind, readonly (keyof typeof cloth)[]> = {
  cat: ["green", "plum", "blue", "brick"],
  robot: ["slate", "brick", "moss", "plum"],
  fox: ["lilac", "green", "moss", "slate"],
  human: ["blue", "moss", "brick", "plum"],
  penguin: ["sky", "sand", "rose", "plum"],
  dog: ["rose", "blue", "green", "plum"],
  frog: ["sand", "plum", "brick", "blue"],
};
/** 0-3, whatever number was stored. */
const outfitOf = (outfit: number | undefined) => Math.abs(Math.trunc(outfit || 0)) % 4;

const painted = new Map<string, CSSProperties>();
/** The colours of a figure as CSS variables for the element around it. */
export function crewPaint(kind: CrewCharacterKind, outfit?: number): CSSProperties {
  const set = outfitOf(outfit),
    key = kind + set;
  let paint = painted.get(key);
  if (!paint) {
    const coat = coats[kind],
      name = wardrobe[kind][set],
      [shirt, light] = cloth[name];
    paint = {
      "--fur": coat.fur,
      "--fur-shadow": coat.shade,
      "--face": coat.face,
      "--ear": coat.ear,
      "--ink": coat.ink,
      "--hand": coat.hand,
      "--leg": coat.leg,
      "--foot": coat.foot,
      "--shirt": shirt,
      "--shirt-light": light,
      "--sleeve": `color-mix(in srgb, ${shirt} 88%, #2f3947)`,
      "--extra": name === "sand" ? "#7488a0" : "#ecd9b0",
      "--pants":
        kind === "human"
          ? coat.leg
          : kind === "penguin"
            ? coat.face
            : `color-mix(in srgb, ${shirt} 66%, #3b4452)`,
    } as CSSProperties;
    painted.set(key, paint);
  }
  return paint;
}

/** Starts one figure's motion somewhere else than its neighbour's, so that
 * they do not blink and breathe together. */
export const crewPhase = (seed: string | undefined): CSSProperties | undefined =>
  seed ? ({ "--crew-phase": `-${(crewHash(seed) % 80) / 10}s` } as CSSProperties) : undefined;

type Eyes = "open" | "happy" | "closed";

const skulls: Record<CrewCharacterKind, ReactNode> = {
  cat: (
    <>
      <path fill="var(--fur)" d="M43 50V29l16 10h17l16-10v37l-8 9H52l-9-9Z" />
      <path fill="var(--ear)" d="M48 37v12l9-6zM87 37v12l-9-6z" />
      <path fill="var(--face)" d="M51 61h12v-5h10v5h12v8l-6 6H57l-6-6Z" />
      <path fill="var(--fur-shadow)" d="M61 40h4v9h-4zM69 40h4v9h-4zM44 54h7v3h-7zM85 54h7v3h-7z" />
    </>
  ),
  fox: (
    <>
      <path fill="var(--fur)" d="M43 51 40 23 58 38H77L96 23 91 54v14L81 76H53L43 68Z" />
      <path fill="var(--ear)" d="M46 32l2 14 8-5zM90 32l-3 14-8-5z" />
      <path fill="var(--face)" d="M45 53l21 10 24-10-4 16-9 7H57l-9-7Z" />
    </>
  ),
  dog: (
    <>
      <rect fill="var(--fur)" x="44" y="39" width="48" height="37" rx="14" />
      <path
        fill="var(--ear)"
        d="M49 40Q34 36 35 61q0 13 10 8l7-21zM86 40q16-4 15 21 0 13-10 8l-8-21z"
      />
      <path fill="var(--face)" d="M54 60q14-9 28 0v10l-8 6H62l-8-6z" />
    </>
  ),
  penguin: (
    <>
      <path fill="var(--fur)" d="M44 55c0-36 48-36 48 0v11l-9 11H53l-9-11z" />
      <path fill="var(--face)" d="M49 54c0-16 14-17 19-7 5-10 19-9 19 7v12l-8 9H57l-8-9z" />
    </>
  ),
  frog: (
    <>
      <rect fill="var(--fur)" x="43" y="46" width="50" height="29" rx="12" />
      <circle fill="var(--fur)" cx="58.5" cy="46" r="12" />
      <circle fill="var(--fur)" cx="77.5" cy="46" r="12" />
      <circle fill="#e6edd4" cx="58.5" cy="48" r="8" />
      <circle fill="#e6edd4" cx="77.5" cy="48" r="8" />
      <path fill="var(--face)" d="M47 63q21-7 42 0v4q-21 17-42 0z" />
    </>
  ),
  robot: (
    <>
      <path fill="#799aa9" d="M65 29h5v10h-5zM39 48h6v17h-6zM91 48h6v17h-6z" />
      <circle fill="#dfb86f" cx="67.5" cy="28" r="4" />
      <rect fill="#a7c3cd" x="44" y="38" width="48" height="36" rx="7" />
      <rect fill="#243e51" x="50" y="44" width="36" height="24" rx="5" />
      <path fill="#d5e8e9" d="M49 40h33v3H49z" />
    </>
  ),
  human: (
    <>
      <path fill="#6b524c" d="M45 49V39q0-13 23-13t23 13v10z" />
      <rect fill="var(--fur)" x="42" y="51" width="9" height="12" rx="4" />
      <rect fill="var(--fur)" x="85" y="51" width="9" height="12" rx="4" />
      <path fill="var(--fur)" d="M47 42q0-10 21-10t21 10v18c0 10-9 17-21 17S47 70 47 60z" />
      <path
        fill="#6b524c"
        d="M45 48v-9c0-11 9-15 23-15 15 0 23 6 23 16v8l-5-2-1-9-8-4c-5 7-14 10-25 7l-2 8z"
      />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path stroke="#927166" strokeWidth="3" d="M54 33q10 2 19-3" />
        <path stroke="#584740" strokeWidth="1.5" d="M54 48q4-2 8 0m12 0q4-2 8 0" />
        <path stroke="#9f7867" strokeWidth="1.2" opacity=".5" d="M68 59v3h2" />
      </g>
    </>
  ),
};

function Mouth({ kind, sad }: { kind: CrewCharacterKind; sad?: boolean }) {
  if (kind === "robot")
    return (
      <path
        fill="none"
        stroke="#91c4b4"
        strokeWidth="2"
        strokeLinecap="round"
        d={sad ? "M63 65q5-4 10 0" : "M64 63h8"}
      />
    );
  if (kind === "penguin") return <path fill="#e0ad59" d="m61 63 7-4 8 4-8 6z" />;
  return (
    <>
      {kind !== "frog" && kind !== "human" && (
        <path fill={kind === "dog" ? "#5e4b43" : "#bd7279"} d="M65 62h6l-3 3z" />
      )}
      <path
        fill="none"
        stroke="var(--ink)"
        strokeWidth="1.2"
        strokeLinecap="round"
        d={
          sad
            ? kind === "frog"
              ? "M57 69q11-6 22 0"
              : "M62 69.5q6-5 12 0"
            : kind === "frog"
              ? "M55 64q13 11 26 0"
              : kind === "human"
                ? "M62 66q6 6 12 0"
                : "M62 66q3 4 6 0 3 4 6 0"
        }
      />
      <path fill="#d88d84" opacity=".45" d="M50 61h7v3h-7zM79 61h7v3h-7z" />
    </>
  );
}

export function Head({
  kind,
  leader,
  eyes = "open",
  sad,
  children,
}: Who & {
  eyes?: Eyes;
  sad?: boolean;
  /** What moves along with the head. */
  children?: ReactNode;
}) {
  // The frog's eyes sit on top of its head.
  const up = kind === "frog" ? "translate(0 -6)" : undefined;
  return (
    <g className="crew-head">
      {skulls[kind]}
      <g transform={up}>
        {eyes === "open" ? (
          <g className="crew-gaze">
            <g className="crew-eyes" fill="var(--ink)">
              <path d="M58 52h1q2 0 2 2v3q0 2-2 2h-1q-2 0-2-2v-3q0-2 2-2zM77 52h1q2 0 2 2v3q0 2-2 2h-1q-2 0-2-2v-3q0-2 2-2z" />
              <path fill="#fff8e8" d="M57 53h2v2h-2zM76 53h2v2h-2z" />
            </g>
          </g>
        ) : (
          <path
            className={eyes === "happy" ? "crew-happy-eyes" : "crew-closed-eyes"}
            fill="none"
            stroke="var(--ink)"
            strokeWidth="2.5"
            strokeLinecap="round"
            d={
              eyes === "happy" ? "M55 57q4-7 8 0M74 57q4-7 8 0" : "M54.5 55q4 4 8 0M73.5 55q4 4 8 0"
            }
          />
        )}
      </g>
      <Mouth kind={kind} sad={sad} />
      {children}
      {leader && (
        <g
          className="crew-crown"
          fill="#dfb55c"
          stroke="#ac803c"
          strokeWidth=".7"
          strokeLinejoin="round"
        >
          <path d="m53 32-3-14 11 7 7-12 7 12 11-7-3 14z" />
          <path fill="#f2ce78" d="M53 31h30v5H53z" />
          <path fill="#8daeb1" stroke="none" d="m68 24 3 4-3 4-3-4z" />
          <circle cx="50" cy="17" r="2" />
          <circle cx="68" cy="12" r="2" />
          <circle cx="86" cy="17" r="2" />
        </g>
      )}
    </g>
  );
}

export function Tail({ kind }: Pick<Who, "kind">) {
  if (kind === "fox")
    return (
      <g className="crew-tail">
        <path fill="var(--fur)" d="M48 94C15 98 21 72 26 64L34 76 49 82Z" />
        <path fill="var(--face)" d="M26 64 34 76q-6 2.5-11.6 0Q23.4 69 26 64z" />
      </g>
    );
  if (kind !== "cat" && kind !== "dog") return null;
  return (
    <path
      className="crew-tail"
      fill="var(--fur)"
      d="M45 91C24 94 24 79 31 75L35 80C30 83 33 88 45 85Z"
    />
  );
}

/** From the neck to the hips. Two of one animal differ in their shirt and in
 * a scarf, dungarees, or stripes with a bow tie. */
export function Torso({ kind, outfit }: Pick<Who, "kind" | "outfit">) {
  const set = outfitOf(outfit);
  return (
    <g>
      <path fill="var(--shirt)" d="M49 71h38v26H49z" />
      <path fill="var(--shirt-light)" d="M54 73h28v6H54z" />
      {set === 3 && <path fill="var(--shirt-light)" d="M49 83h38v3.5H49zM49 90h38v3.5H49z" />}
      {kind === "penguin" && <path fill="var(--face)" d="M57 78h22v19H57z" />}
      {set === 1 ? (
        <g fill="var(--extra)">
          <path d="M50 73h36v5q-18 7-36 0z" />
          <path d="m73 79 9-2 2 14-9 2z" />
          <path fill="none" stroke="var(--sleeve)" strokeWidth="1.4" d="m75 90 9-2" />
        </g>
      ) : set === 2 ? (
        <g>
          <path fill="var(--pants)" d="M56 73h4v10h16V73h4v24H56z" />
          <path fill="none" stroke="var(--sleeve)" strokeWidth="1.2" d="M62 90h12" />
          <circle fill="var(--extra)" cx="58" cy="84.5" r="1.8" />
          <circle fill="var(--extra)" cx="78" cy="84.5" r="1.8" />
        </g>
      ) : set === 3 ? (
        <path fill="var(--extra)" d="m68 78.5-8-4v8zM68 78.5l8-4v8z" />
      ) : (
        <rect fill="#ead5a6" x="63" y="73" width="10" height="4" rx="2" />
      )}
    </g>
  );
}

export function Legs({ kind }: Pick<Who, "kind">) {
  const leg = (
    <g className="crew-leg">
      <path fill="var(--leg)" d={kind === "robot" ? "M55.5 97h6v10h-6z" : "M53.5 97h10v11h-10z"} />
      <path
        fill="var(--foot)"
        d={
          kind === "frog" || kind === "penguin"
            ? "M50 111q-1-4 4-5h8q3 0 3 5l-4-1.4-3.5 1.4-3.5-1.4z"
            : kind === "robot"
              ? "M51 106h14v5H51z"
              : "M54 105.5h8q4 0 4 5.5H50.5q0-5.5 3.5-5.5z"
        }
      />
    </g>
  );
  return (
    <g>
      {leg}
      <Mirror>{leg}</Mirror>
      <path
        fill="var(--pants)"
        d="M50 93h36v7q0 2.5-2.5 2.5H72q-2 0-2-2V99h-4v1.5q0 2-2 2H52.5q-2.5 0-2.5-2.5z"
      />
    </g>
  );
}

/**
 * An arm in two parts, `at` = "shoulder elbow hand". The whole turns about
 * the shoulder (class `name`), the forearm with what the hand holds about the
 * elbow (class `name`-fore). It is drawn as the left arm of the picture.
 */
export function Arm({ at, name, children }: { at: string; name?: string; children?: ReactNode }) {
  const [sx, sy, ex, ey, hx, hy] = at.split(" ").map(Number);
  return (
    <g
      className={name}
      style={name ? { transformOrigin: `${sx}px ${sy}px` } : undefined}
      strokeLinecap="round"
    >
      <g
        className={name && `${name}-fore`}
        style={name ? { transformOrigin: `${ex}px ${ey}px` } : undefined}
      >
        <path stroke="var(--fur)" strokeWidth="8.5" d={`M${ex} ${ey}L${hx} ${hy}`} />
        <circle fill="var(--hand)" cx={hx} cy={hy} r="5.2" />
        {children}
      </g>
      <path stroke="var(--sleeve)" strokeWidth="9.5" d={`M${sx} ${sy}L${ex} ${ey}`} />
    </g>
  );
}

/** Draws its content on the other side of the body. */
export const Mirror = ({ children }: { children: ReactNode }) => (
  <g transform="translate(136 0) scale(-1 1)">{children}</g>
);

/** Both arms alike. */
export const Arms = ({ at, name }: { at: string; name?: string }) => (
  <>
    <Arm at={at} name={name} />
    <Mirror>
      <Arm at={at} name={name} />
    </Mirror>
  </>
);

/** On its own feet. `arms` are both alike; other arms come as children. */
export const Standing = ({
  arms,
  eyes,
  children,
  ...who
}: Who & { arms?: string; eyes?: Eyes; children?: ReactNode }) => (
  <>
    <Tail {...who} />
    <Legs {...who} />
    <Torso {...who} />
    {arms && <Arms at={arms} />}
    <Head {...who} eyes={eyes} />
    {children}
  </>
);

/** An open hand. */
export const Palm = ({ x, y }: { x: number; y: number }) => (
  <g fill="var(--hand)">
    <circle cx={x} cy={y} r="5.8" />
    <circle cx={x - 4.4} cy={y - 5} r="2.3" />
    <circle cx={x} cy={y - 7} r="2.4" />
    <circle cx={x + 4.4} cy={y - 5} r="2.3" />
  </g>
);

export const Chair = () => (
  <path className="crew-chair" d="M46 77q0-6 6-6h32q6 0 6 6v24h-3v10h-6v-10H55v10h-6v-10h-3z" />
);

/** The arm turns about the shoulder and brings the cup to the mouth; the cup
 * turns back about the hand and tips a little. */
export const Coffee = () => (
  <g className="crew-coffee">
    <path stroke="var(--fur)" strokeWidth="8.5" strokeLinecap="round" d="M93 96 99 85" />
    <path stroke="var(--sleeve)" strokeWidth="9.5" strokeLinecap="round" d="M85 83 93 96" />
    <g className="crew-cup">
      <path
        fill="#c5a9cf"
        d="M84 77h14v11q0 3-3 3h-8q-3 0-3-3zM98 80h2q4 0 4 4t-4 4h-2v-2.5h1.5q1.5 0 1.5-1.5t-1.5-1.5H98z"
      />
      <ellipse fill="#79604f" stroke="#dfc4e4" strokeWidth="1.5" cx="91" cy="77" rx="7" ry="2" />
      <path className="crew-steam" d="M88 72q-3-3 0-6M94 72q3-3 0-6" />
    </g>
    <circle fill="var(--hand)" cx="99.5" cy="84" r="4.8" />
  </g>
);

/** The shadow under the feet. */
export const Ground = ({ rx = 23 }: { rx?: number }) => (
  <ellipse className="crew-ground" cx="68" cy="112.5" rx={rx} ry="2.6" />
);

/** Only the head, for lists and small marks. It stands still and needs no
 * stylesheet; `size` is its width and height in px. */
export function CrewFace({ kind, outfit, leader, size = 28 }: Who & { size?: number }) {
  return (
    <svg
      className="crew-face"
      width={size}
      height={size}
      viewBox={leader ? "34 8 68 76" : "34 16 68 68"}
      style={crewPaint(kind, outfit)}
      aria-hidden="true"
      focusable="false"
    >
      <path fill="var(--shirt)" d="M49 71h38v13H49z" />
      <Head kind={kind} leader={leader} />
    </svg>
  );
}
