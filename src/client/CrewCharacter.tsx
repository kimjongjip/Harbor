import { memo, type ReactNode } from "react";
import type { TerminalAgentState } from "../shared/terminal-agents";
import {
  Arm,
  Arms,
  Chair,
  Coffee,
  Ground,
  Head,
  Legs,
  Mirror,
  Palm,
  Standing,
  Tail,
  Torso,
  crewPaint,
  crewPhase,
  type CrewCharacterKind,
  type Who,
} from "./crew-figure";
import type { CrewPose } from "./crew-poses";

export {
  CrewFace,
  crewCharacterNames,
  crewCharacters,
  crewKind,
  type CrewCharacterKind,
} from "./crew-figure";

export type DeskScene = "read" | "write" | "test" | "code";
/** What to put on the desk, from the words of a CLI: a tool's name such as
 * "WebFetch", or a task. Whole words only: a "thread" is not read. */
export function crewDeskScene(activity: string | undefined): DeskScene {
  const text = (activity || "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  if (
    /\b(?:read|search|fetch|grep|glob|explor|review|inspect|download)|자료|검색|읽|검토|찾/i.test(
      text,
    )
  )
    return "read";
  if (/\b(?:edit|write|writing|draft|patch)|문서|작성|수정|고치/i.test(text)) return "write";
  if (/\b(?:bash|test|run|build|comput|measur|verify)|명령|실행|검증|측정/i.test(text))
    return "test";
  return "code";
}

/** What the picture shows: a pose, or what the state asks for. */
type Shown = CrewPose | "work" | "cheer" | "failed" | "still";
function shownPose(state: TerminalAgentState, pose: CrewPose | undefined): Shown {
  if (state === "working") return pose === "think" ? "think" : "work";
  if (state === "waiting") return pose || "call";
  if (state === "idle") return pose || "coffee";
  return state === "completed" ? "cheer" : state === "failed" ? "failed" : "still";
}
/** Animals that sleep curled up; the others put their head on the desk. */
const curls = (kind: CrewCharacterKind) => kind === "cat" || kind === "fox" || kind === "dog";
/** Poses that take the figure away from its desk. */
const leavesDesk = (shown: Shown, kind: CrewCharacterKind) =>
  ["stretch", "rope", "dumbbell", "plant", "habit", "walk"].includes(shown) ||
  (shown === "nap" && curls(kind));
/** Poses with something beside the figure fill the picture as they are; the
 * others are moved to its middle. */
const hasProp = (shown: Shown, kind: CrewCharacterKind) =>
  shown === "plant" ||
  shown === "nap" ||
  (shown === "habit" && (kind === "robot" || kind === "frog"));

/* ---- things ------------------------------------------------------------- */

function Room({ away }: { away: boolean }) {
  return (
    <g>
      <rect className="crew-wall" x="1" y="1" width="198" height="124" rx="12" />
      <rect className="crew-window-frame" x="132" y="12" width="49" height="41" rx="5" />
      <rect className="crew-window" x="136" y="16" width="41" height="33" rx="2" />
      <circle className="crew-sun" cx="165" cy="26" r="6" />
      <path className="crew-cloud" d="M139 38h16v-3h-4v-3h-7v3h-5zM156 45h18v-3h-5v-3h-7v3h-6z" />
      <path d="M156 16v33M136 36h41" className="crew-window-grid" />
      <path className="crew-shelf" d="M18 25h28v4H18z" />
      <path fill="#9b8bce" d="M22 15h5v10h-5z" />
      <path fill="#dfb36d" d="M29 12h5v13h-5z" />
      <path fill="#8bb6ae" d="M36 17h5v8h-5z" />
      {away ? (
        <ellipse className="crew-rug" cx="100" cy="114" rx="76" ry="8" />
      ) : (
        <ellipse className="crew-shadow" cx="100" cy="111" rx="77" ry="7" />
      )}
    </g>
  );
}

const Laptop = ({ lit }: { lit: boolean }) => (
  <g>
    <path fill="#c0cbd6" d="M78 91h47l7 3H76z" />
    <rect fill="#4d657a" x="98" y="61" width="42" height="32" rx="4" />
    <rect fill="#273d4b" x="102" y="65" width="34" height="24" rx="2" />
    {lit && (
      <g fill="#9fd4bb">
        <path d="m106 70 3 3-3 3h2l3-3-3-3zM114 75h7v2h-7z" />
        <path className="crew-code-lines" d="M106 81h18v2h-18zM127 81h5v2h-5z" />
      </g>
    )}
  </g>
);

const Paws = () => (
  <>
    <g className="crew-paw crew-paw-left">
      <rect x="72" y="85" width="14" height="8" rx="4" />
      <path d="M78 89v3M81 89v3" />
    </g>
    <g className="crew-paw crew-paw-right">
      <rect x="89" y="86" width="14" height="8" rx="4" />
      <path d="M95 90v3M98 90v3" />
    </g>
  </>
);

function DeskTools({ scene }: { scene: DeskScene }) {
  if (scene === "read")
    return (
      <g>
        <path fill="#916848" d="M86 80q9-4 18 0 9-4 19-1l-3 15q-8-2-17 1-8-3-18-1z" />
        <path
          fill="#fff0c9"
          d="M87 78q9-3 17 1l-1 13q-7-4-17-1zM105 79q8-5 17-2l-3 14q-8-2-15 1z"
        />
        <path stroke="#ab896a" fill="none" d="m90 82 9 1m-9 3 7 1m10-5 9-2m-9 6 8-2" />
        <g className="crew-lens">
          <path d="m110 78 8 8" stroke="#a67752" strokeWidth="3.4" />
          <circle
            cx="106"
            cy="74"
            r="6.2"
            stroke="#537d88"
            strokeWidth="2.3"
            fill="#bfeaf2"
            fillOpacity=".75"
          />
        </g>
      </g>
    );
  if (scene === "write")
    return (
      <g>
        <path fill="#b5a6c1" d="m84 85 28-5 10 11-32 5z" />
        <path fill="#fff0cf" d="m85 82 27-4 8 11-30 5z" />
        <path stroke="#a58c78" d="m91 85 15-3m-12 6 11-2" />
        <g className="crew-pencil">
          <path fill="#e8ae52" d="m104 82 11-19 4 3-12 18-5 3z" />
          <path fill="#55526c" d="m104 82 3 2-5 3z" />
          <path fill="#ec8b89" d="m114 65 2-4 4 3-2 4z" />
        </g>
      </g>
    );
  if (scene === "test")
    return (
      <g>
        <rect x="98" y="64" width="41" height="28" rx="4" fill="#596980" />
        <rect x="101" y="67" width="34" height="19" rx="2" fill="#233e50" />
        <path stroke="#45646d" d="M102 76h32m-22-8v16m12-16v16" />
        <path
          stroke="#9ce0b4"
          fill="none"
          strokeWidth="1.7"
          d="m102 79 6-1 3-7 4 11 5-8 3 3 4-5 6 2"
        />
        {/* The screen's own colour slides away and uncovers the trace. */}
        <path className="crew-trace" fill="#233e50" d="M101.5 68h33v17h-33z" />
        <circle cx="131" cy="89" r="1.5" fill="#e9c979" />
      </g>
    );
  return null;
}

type Mark = "ask" | "done" | "failed" | "wait" | "dots";
/** A sign beside the head. In small pictures it is as large as it can be. */
const Bubble = ({ mark, large }: { mark: Mark; large: boolean }) => (
  <g transform={`translate(94 46) scale(${large ? 1.45 : 1.2}) translate(-94 -46)`}>
    <g className="crew-status-bubble" data-mark={mark}>
      <rect x="91" y="24" width="21" height="21" rx="7" />
      <path d="m96 43-2 6 9-6" />
      {mark === "dots" ? (
        <g className="crew-bubble-dots">
          <circle cx="96.5" cy="34.5" r="1.7" />
          <circle cx="101.5" cy="34.5" r="1.7" />
          <circle cx="106.5" cy="34.5" r="1.7" />
        </g>
      ) : mark === "wait" ? (
        <g className="crew-bubble-mark">
          <circle cx="101.5" cy="34.5" r="6.3" />
          <path className="crew-hand" d="M101.5 30.6v3.9l2.7 1.6" />
        </g>
      ) : (
        <path
          className="crew-bubble-mark"
          d={
            mark === "done"
              ? "m97 34 4 4 6-8"
              : mark === "failed"
                ? "m98 30 8 8m0-8-8 8"
                : "M98 31c0-4 8-4 8 0 0 3-4 3-4 6m0 3.4v.1"
          }
        />
      )}
    </g>
  </g>
);

const Sleep = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`} className="crew-sleep">
    <path d="M0 0h7l-7 8h7" />
    <path d="M11-14h9.5l-9.5 11h9.5" />
  </g>
);

const Book = () => (
  <g>
    <Arms at="51 83 45 95 51 93" />
    <path fill="#fff0c9" d="M53 77.5q9-2 15 2 6-4 15-2v5H53z" />
    <path className="crew-page" fill="#fff6dd" d="M68 80.5q5-6 12-6v5q-7 0-12 5z" />
    <path fill="#9b6f62" d="M50 80q11-1 18 3 7-4 18-3v21q-11-1-18 3-7-4-18-3z" />
    <path fill="#7f584e" d="M66.5 82h3v22h-3z" />
    <path fill="#e9d3a8" d="M54.5 86q4 0 8 1.4v5q-4-1.4-8-1.4z" />
    <circle fill="var(--hand)" cx="50" cy="93" r="4.8" />
    <circle fill="var(--hand)" cx="86" cy="93" r="4.8" />
  </g>
);

const Cheer = () => (
  <g className="crew-celebration">
    <g className="crew-cheer-left">
      <Arm at="51 83 36 71 29 55">
        <Palm x={29} y={54} />
      </Arm>
    </g>
    <Mirror>
      <g className="crew-cheer-right">
        <Arm at="51 83 36 71 29 55">
          <Palm x={29} y={54} />
        </Arm>
      </g>
    </Mirror>
    <g className="crew-confetti">
      <path
        fill="#dfaf55"
        d="m29 24 2-6 2 6 6 2-6 2-2 6-2-6-6-2zM111 26l2-5 2 5 5 2-5 2-2 5-2-5-5-2z"
      />
      <path fill="#88b8d2" d="m44 13 3 5-3 5-3-5zM127 43l4 3-4 3-4-3z" />
    </g>
  </g>
);

/* ---- at the desk -------------------------------------------------------- */

const marks: Partial<Record<Shown, Mark>> = {
  call: "ask",
  think: "dots",
  queue: "wait",
  failed: "failed",
  cheer: "done",
};

/** Behind the desk, or on a chair where there is none: small pictures have a
 * desk only for somebody who works or asks. */
function AtDesk({
  full,
  shown,
  scene,
  ...who
}: Who & { full: boolean; shown: Shown; scene?: DeskScene }) {
  const busy = shown === "work" || shown === "think" || shown === "call";
  const desk = full || busy;
  // An arm at rest: the hand on the desk, or on the knee.
  const rest = desk ? "51 83 46 93 58 91" : "51 83 43 94 54 97.5";
  const mark = marks[shown];
  return (
    <g transform={desk ? undefined : "translate(17 0)"}>
      <Chair />
      <g className="crew-body">
        <Tail {...who} />
        <Legs {...who} />
        <Torso {...who} />
        {shown === "work" ? (
          <>
            <Arm at="51 83 48 92 74 90" />
            <Mirror>
              <Arm at="51 83 45 91 41 90" />
            </Mirror>
          </>
        ) : shown === "coffee" || shown === "think" ? (
          <Arm at={rest} />
        ) : shown === "call" ? (
          <>
            <Mirror>
              <Arm at="51 83 44 92 40 91" />
            </Mirror>
            <Arm name="crew-wave" at="51 83 35 68 29 45">
              <Palm x={29} y={44} />
            </Arm>
          </>
        ) : (
          shown !== "read" && shown !== "cheer" && <Arms at={rest} />
        )}
        <Head {...who} eyes={shown === "cheer" ? "happy" : "open"} sad={shown === "failed"} />
        {/* A hand at the chin. */}
        {shown === "think" && (
          <Mirror>
            <Arm at="51 83 41 95 54 78" />
          </Mirror>
        )}
      </g>
      {full ? (
        <g>
          <rect fill="#b59c82" x="32" y="94" width="141" height="7" rx="2" />
          <path fill="#947d69" d="M39 101h6v15h-6zM160 101h6v15h-6z" />
          {shown === "work" && <Paws />}
          <Laptop lit={busy} />
          {shown !== "coffee" && (
            <g>
              <path fill="#baa5cc" d="M148 80h12v14h-12zM160 82h5v8h-5v-3h2v-2h-2z" />
              <path className="crew-steam" d="M151 75q-3-3 0-6M156 77q3-3 0-6" />
            </g>
          )}
        </g>
      ) : (
        <g className="crew-mini-workstation">
          <path fill="#947d69" d="M40 103h5v10h-5zM128 103h5v10h-5z" />
          <rect fill="#b59c82" x="34" y="98" width="105" height="6" rx="2" />
          <g transform="translate(-2 4)">
            {shown === "work" && <Paws />}
            <Laptop lit />
          </g>
        </g>
      )}
      {shown === "work" && scene ? (
        <g data-scene={scene} transform={full ? undefined : "translate(0 3)"}>
          <DeskTools scene={scene} />
        </g>
      ) : (
        shown === "work" &&
        who.leader && (
          <g className="crew-main-desk-cycle" transform={full ? undefined : "translate(0 3)"}>
            <g className="crew-desk-reading">
              <DeskTools scene="read" />
            </g>
            <g className="crew-desk-writing">
              <DeskTools scene="write" />
            </g>
            <g className="crew-desk-testing">
              <DeskTools scene="test" />
            </g>
          </g>
        )
      )}
      {shown === "work" && who.leader && full && (
        <g>
          <path
            d="M16 48q12-12 24-6m52-17q11-9 27-6"
            fill="none"
            stroke="#acb8af"
            strokeDasharray="2 3"
          />
          <g className="crew-plane">
            <path fill="#e6ae71" d="m15 46 14-5-5 12-3-6z" />
            <path fill="#f9dfaf" d="m15 46 14-5-8 6z" />
          </g>
        </g>
      )}
      {shown === "read" && <Book />}
      {/* Hidden while it works. */}
      {(shown === "coffee" || shown === "work") && <Coffee />}
      {shown === "cheer" && <Cheer />}
      {mark && (full || mark !== "done") && <Bubble mark={mark} large={!full} />}
    </g>
  );
}

/** Asleep with the head on the arms. */
function DeskNap({ full, ...who }: Who & { full: boolean }) {
  return (
    <g transform={full ? undefined : "translate(17 0)"}>
      <Chair />
      <g className="crew-body">
        <Legs {...who} />
        <path fill="var(--shirt)" d="M36 101q0-24 32-24t32 24z" />
      </g>
      {full ? (
        <g>
          <rect fill="#b59c82" x="32" y="94" width="141" height="7" rx="2" />
          <path fill="#947d69" d="M39 101h6v15h-6zM160 101h6v15h-6z" />
          <g transform="translate(26 0)">
            <Laptop lit={false} />
          </g>
        </g>
      ) : (
        <g>
          <path fill="#947d69" d="M25 101h5v12h-5zM106 101h5v12h-5z" />
          <rect fill="#b59c82" x="16" y="96" width="104" height="6" rx="2" />
        </g>
      )}
      <g transform={`translate(0 ${full ? 11 : 13}) rotate(-8 68 72)`}>
        <g className="crew-sleep-head">
          <Head {...who} eyes="closed" />
        </g>
      </g>
      <g transform={full ? undefined : "translate(0 2)"} fill="none" strokeLinecap="round">
        <path stroke="var(--sleeve)" strokeWidth="10" d="M37 91Q52 87 70 90M99 91Q86 87 74 90" />
        <circle fill="var(--hand)" cx="72" cy="90" r="5" />
      </g>
      <Sleep x={98} y={46} />
    </g>
  );
}

/* ---- away from the desk ------------------------------------------------- */

/** Asleep on a cushion, the tail around the body. */
const Curled = (who: Who) => (
  <g>
    <path className="crew-cushion" d="M31 103q0-8 9-8h88q9 0 9 8v3q0 6-9 6H40q-9 0-9-6z" />
    <g className="crew-body">
      <path fill="var(--shirt)" d="M60 103C56 72 78 62 100 65c22 3 32 18 27 38z" />
      <path fill="var(--fur)" d="M107 66.5c17 5 24 19 20 36.5H99c11-9 14-23 8-36.5z" />
      {who.kind === "fox" ? (
        <g>
          <path
            fill="var(--fur)"
            d="M127 92c4 16-17 20-36 19-9 0-17-3-21-8 6-6 15-8 23-7 14 1 24 2 34-4z"
          />
          <path fill="var(--face)" d="M91 96.5c-8-1-15 1-21 6.5 4 5 12 8 21 8-5-5-5-10 0-14.5z" />
        </g>
      ) : (
        <path
          fill="none"
          stroke="var(--fur)"
          strokeWidth="8.5"
          strokeLinecap="round"
          d="M124 97q-6 9-26 9-12 0-18-3"
        />
      )}
    </g>
    <g transform="translate(-6 36) rotate(-7 68 49) scale(.93)">
      <g className="crew-sleep-head">
        <Head {...who} eyes="closed" />
      </g>
    </g>
    <Sleep x={92} y={52} />
  </g>
);

const Rope = (who: Who) => (
  <g>
    <Ground rx={21} />
    <g transform="translate(0 -8)">
      <g className="crew-body">
        <path className="crew-rope crew-rope-high" d="M28 98C22-13 114-13 108 98" />
        <Standing {...who} eyes="happy" arms="51 83 41 95 28 98" />
        <path className="crew-rope crew-rope-low" d="M28 98C22 128 114 128 108 98" />
      </g>
    </g>
  </g>
);

const Weights = (who: Who) => (
  <g>
    <Ground />
    <g className="crew-body">
      <Tail {...who} />
      <Legs {...who} />
      <g className="crew-bar">
        <path stroke="#8d99a4" strokeWidth="3.6" d="M6 53h124" />
        <path
          fill="#596980"
          d="M12 40h1q3 0 3 3v20q0 3-3 3h-1q-3 0-3-3V43q0-3 3-3zM123 40h1q3 0 3 3v20q0 3-3 3h-1q-3 0-3-3V43q0-3 3-3z"
        />
        <path
          fill="#74849a"
          d="M19.5 44q2.5 0 2.5 2.5v13q0 2.5-2.5 2.5T17 59.5v-13q0-2.5 2.5-2.5zM116.5 44q2.5 0 2.5 2.5v13q0 2.5-2.5 2.5t-2.5-2.5v-13q0-2.5 2.5-2.5z"
        />
      </g>
      <Torso {...who} />
      <Arms name="crew-press" at="51 83 36 73 31 53" />
      <Head {...who} />
    </g>
  </g>
);

const Stretch = (who: Who) => (
  <g>
    <Ground />
    <g className="crew-body">
      <Legs {...who} />
      <g className="crew-upper">
        <Tail {...who} />
        <Torso {...who} />
        <Arms name="crew-wing" at="51 82 36 77 20 74" />
        <Head {...who} eyes="happy" />
      </g>
    </g>
  </g>
);

const Plant = (who: Who) => (
  <g>
    <Ground />
    <g className="crew-leaves">
      <path fill="#7fa377" d="M131 97q-3-13-14-15 1 12 14 15z" />
      <path fill="#94b586" d="M131 97q0-15 10-20 4 13-10 20z" />
      <path fill="#6d9168" d="M130 98q-2-17 1-24 6 9-1 24z" />
    </g>
    <path fill="#b9806a" d="M120 95h23l-3 16h-17z" />
    <path fill="#c9937c" d="M118 93h27v5h-27z" />
    <g className="crew-body">
      <Tail {...who} />
      <Legs {...who} />
      <Torso {...who} />
      <Arm at="51 83 42 93 49 99" />
      <Head {...who} />
    </g>
    <g className="crew-pour" strokeLinecap="round">
      <g transform="rotate(18 102 76)">
        <g className="crew-can">
          <path fill="#7f9bab" d="M100 71h14v13q0 2-2 2h-10q-2 0-2-2z" />
          <path fill="#6b8796" d="m113 80 10-10 3 2.5-12 12.5z" />
          <path fill="#8fabba" d="m120.5 69 5-2.5 3.5 4-3.5 4z" />
          <path fill="none" stroke="#6b8796" strokeWidth="2.6" d="M101 72q-1-8 6-8t6 8" />
        </g>
      </g>
      <path stroke="var(--fur)" strokeWidth="8.5" d="m96 91 6-15" />
      <circle fill="var(--hand)" cx="102" cy="76" r="5.2" />
      <path stroke="var(--sleeve)" strokeWidth="9.5" d="m85 83 11 8" />
    </g>
    <g className="crew-drops" fill="#6ea4b8">
      <path d="M128 81q3 5 0 6.5-3-1.5 0-6.5z" />
      <path d="M133 83q3 5 0 6.5-3-1.5 0-6.5z" />
      <path d="M130 88q3 5 0 6.5-3-1.5 0-6.5z" />
    </g>
  </g>
);

const hanging = "51 83 43 93 48 99";
/** Something only this animal does. */
const habits: Record<CrewCharacterKind, (who: Who) => ReactNode> = {
  // Washes a paw.
  cat: (who) => (
    <g>
      <Ground />
      <g className="crew-body">
        <Tail {...who} />
        <Legs {...who} />
        <Torso {...who} />
        <Mirror>
          <Arm at={hanging} />
        </Mirror>
        <Head {...who} eyes="happy">
          <path
            className="crew-tongue"
            fill="#dd8f8f"
            d="M65 66.5q-1 7-8 6.5-4-1-1.5-3.5 4-1 5.5-3.5z"
          />
        </Head>
        <Arm name="crew-lick" at="51 83 39 92 47 74">
          <rect fill="var(--hand)" x="41" y="66" width="12.5" height="12" rx="5.5" />
          <path stroke="var(--fur-shadow)" strokeWidth="1.1" d="M45 67.5v3.5M49.5 67.5v3.5" />
        </Arm>
      </g>
    </g>
  ),
  // Wags its tail and tilts its head.
  dog: (who) => (
    <g>
      <Ground />
      <g className="crew-body">
        <Legs {...who} />
        <path
          className="crew-wag"
          fill="none"
          stroke="var(--fur)"
          strokeWidth="8.5"
          strokeLinecap="round"
          d="M52 92Q38 88 36 72"
        />
        <Torso {...who} />
        <Arms at={hanging} />
        <g className="crew-tilt">
          <Head {...who}>
            <path fill="#dd8f8f" d="M65 69h7v5q-3.5 4-7 0z" />
          </Head>
        </g>
      </g>
    </g>
  ),
  // Brushes the tail in its arms.
  fox: (who) => (
    <g>
      <Ground />
      <g className="crew-body">
        <Legs {...who} />
        <Torso {...who} />
        <Head {...who} eyes="happy" />
        <Arm at="51 83 43 93 60 95" />
        <g className="crew-brush-tail">
          <path
            fill="var(--fur)"
            d="M86 104c-10 4-26 3-31-8-5-12 2-22 12-27 0 8 6 11 13 13 12 3 17 14 6 22z"
          />
          <path fill="var(--face)" d="M55 96c-5-12 2-22 12-27 0 6 3 9 8 11-7 3-15 7-20 16z" />
        </g>
        <Mirror>
          <Arm name="crew-stroke" at="51 83 41 91 54 92">
            <g transform="rotate(24 54 92)">
              <rect fill="#8d6f8f" x="49" y="85" width="20" height="5" rx="2.5" />
              <path
                stroke="#e8dcc8"
                strokeWidth="1.6"
                d="M57 90v3.5M60.5 90v3.5M64 90v3.5M67 90v3"
              />
            </g>
          </Arm>
        </Mirror>
      </g>
    </g>
  ),
  // Waddles up and down.
  penguin: (who) => (
    <g className="crew-waddle">
      <Ground />
      <g className="crew-body">
        <Standing {...who} arms="51 82 39 88 30 97" />
      </g>
    </g>
  ),
  // Hops, and catches a fly.
  frog: (who) => (
    <g>
      <Ground />
      <g className="crew-body">
        <Standing {...who} arms={hanging} />
      </g>
      <path
        className="crew-catch-tongue"
        stroke="#dd8f8f"
        strokeWidth="4"
        strokeLinecap="round"
        d="M72 66 112 48"
      />
      <g className="crew-fly">
        <g fill="#b9c7cd">
          <ellipse cx="112" cy="43" rx="5" ry="3" transform="rotate(-28 112 43)" />
          <ellipse cx="119" cy="43" rx="5" ry="3" transform="rotate(28 119 43)" />
        </g>
        <ellipse fill="#6b7683" cx="115.5" cy="47.5" rx="4.2" ry="3.2" />
      </g>
    </g>
  ),
  // Charges.
  robot: (who) => (
    <g>
      <Ground />
      <path
        fill="none"
        stroke="#6d7c8b"
        strokeWidth="3"
        strokeLinecap="round"
        d="M86 93q12 14 22 4t14-6"
      />
      <path fill="#64748a" d="M118 66h22q4 0 4 4v41h-30V70q0-4 4-4z" />
      <rect fill="#233e50" x="119" y="71" width="20" height="15" rx="2" />
      <path className="crew-bolt" fill="#dfb55c" d="m130.5 72.5-6 7h4l-1.5 5 6-7h-4z" />
      <circle cx="129" cy="96" r="4" fill="#8191a5" />
      <g className="crew-body">
        <Standing {...who} eyes="closed" arms="51 83 43 93 45 102">
          <path
            fill="#243e51"
            d="M59.5 82h17q2.5 0 2.5 2.5v.5h2v4h-2v.5q0 2.5-2.5 2.5h-17q-2.5 0-2.5-2.5v-5q0-2.5 2.5-2.5z"
          />
          <path className="crew-battery" fill="#9fd4bb" d="M59 84h18v6H59z" />
        </Standing>
      </g>
    </g>
  ),
  // Looks at its phone.
  human: (who) => (
    <g>
      <Ground />
      <g className="crew-body">
        <Standing {...who} arms={hanging} />
        <Mirror>
          <path fill="var(--shirt)" d="M49 80h18v17H49z" />
          <Arm at="51 83 43 95 58 91">
            <rect fill="#3e4c5b" x="55" y="77" width="13" height="19" rx="2.5" />
            <rect fill="#a9d2dc" x="57" y="79.5" width="9" height="13" rx="1" />
            <circle className="crew-thumb" fill="var(--hand)" cx="57" cy="90" r="3.2" />
          </Arm>
        </Mirror>
      </g>
    </g>
  ),
};

function Away({ shown, ...who }: Who & { shown: Shown }) {
  if (shown === "rope") return <Rope {...who} />;
  if (shown === "dumbbell") return <Weights {...who} />;
  if (shown === "stretch") return <Stretch {...who} />;
  if (shown === "plant") return <Plant {...who} />;
  if (shown === "nap") return <Curled {...who} />;
  if (shown === "habit") return habits[who.kind](who);
  return (
    <g>
      <Ground />
      <g className="crew-body">
        <Standing {...who} arms="51 83 42 92 40 101" />
      </g>
    </g>
  );
}

/** Original SVG artwork; motion stays in CSS, independently of React and xterm. */
export const CrewCharacter = memo(function CrewCharacter({
  character: kind,
  state,
  activity,
  scene,
  pose,
  miniature = false,
  leader = false,
  outfit,
  seed,
}: {
  character: CrewCharacterKind;
  state: TerminalAgentState;
  /** What it works on in the words of the CLI, or directly as a `scene`. */
  activity?: string;
  scene?: DeskScene;
  /** What it does while idle, or how it waits. */
  pose?: CrewPose;
  /** Without the room, for small places. */
  miniature?: boolean;
  leader?: boolean;
  outfit?: number;
  /** Shifts the motion against the others in the same place. */
  seed?: string;
}) {
  const shown = shownPose(state, pose);
  const who: Who = { kind, outfit, leader };
  const away = leavesDesk(shown, kind),
    prop = hasProp(shown, kind);
  return (
    <svg
      className={`crew-art crew-${kind}${miniature ? " miniature" : ""}`}
      data-state={state}
      data-pose={shown}
      data-leader={leader || undefined}
      viewBox={miniature ? "20 6 130 110" : "0 0 200 126"}
      aria-hidden="true"
      focusable="false"
      style={{ ...crewPaint(kind, outfit), ...crewPhase(seed) }}
    >
      {!miniature && <Room away={away} />}
      {away ? (
        <g transform={`translate(${(prop ? 0 : 17) + (miniature ? 0 : 15)} ${miniature ? 0 : 3})`}>
          <Away {...who} shown={shown} />
        </g>
      ) : shown === "nap" ? (
        <DeskNap {...who} full={!miniature} />
      ) : (
        <AtDesk
          {...who}
          full={!miniature}
          shown={shown}
          scene={scene || (activity || !leader ? crewDeskScene(activity) : undefined)}
        />
      )}
    </svg>
  );
});
