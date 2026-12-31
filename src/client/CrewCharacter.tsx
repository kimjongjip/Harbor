import { memo, useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import { crewEdition, type CrewCharacterKind } from "./crew-cast";
import { CrewMotion, onStage } from "./crew-motion";
import { crewFrame, crewHash, crewScores, type CrewPose } from "./crew-poses";

export {
  crewCharacterNames,
  crewCharacters,
  crewKind,
  crewOf,
  type CrewCharacterKind,
} from "./crew-cast";

/** One picture of a strip; the feet stand at y=287. */
export const FRAME_WIDTH = 320;
export const FRAME_HEIGHT = 292;
const picture = (kind: CrewCharacterKind, what: CrewPose | "face") =>
  `/crew/${kind}-${what}.webp?v=${crewEdition}`;

/** Two of one animal in a large team differ a little in their colours. */
const tints = [
  undefined,
  "hue-rotate(-18deg) saturate(1.1)",
  "hue-rotate(22deg) saturate(0.85)",
  "saturate(0.5) brightness(1.05)",
];
export const crewTint = (outfit = 0): CSSProperties | undefined => {
  const filter = tints[Math.abs(Math.trunc(outfit)) % tints.length];
  return filter ? { filter } : undefined;
};

/** Kept, so that a pose that comes back is there at once. */
const loaded = new Map<string, HTMLImageElement>();
/** Asks for a strip until it can be drawn: Harbor may be starting again, or the
 * line to it is away for a while. */
function whenLoaded(strip: string, done: () => void) {
  let over = false,
    wait = 2000,
    timer: ReturnType<typeof setTimeout> | undefined;
  const ask = () => {
    const image = new Image();
    image.src = strip;
    image.decode().then(
      () => {
        loaded.set(strip, image);
        if (!over) done();
      },
      () => {
        if (over) return;
        timer = setTimeout(ask, wait);
        wait = Math.min(wait * 2, 60_000);
      },
    );
  };
  ask();
  return () => {
    over = true;
    clearTimeout(timer);
  };
}
/** The strip to show, nothing before the first one is there. The one before
 * stays until the new one can be drawn, that no figure is gone for a moment. */
export function useStrip(kind: CrewCharacterKind, pose: CrewPose) {
  const [shown, setShown] = useState(() =>
    loaded.has(picture(kind, pose)) ? { kind, pose } : undefined,
  );
  useEffect(() => {
    if (shown?.kind === kind && shown.pose === pose) return;
    const show = () => setShown({ kind, pose });
    if (loaded.has(picture(kind, pose))) return show();
    return whenLoaded(picture(kind, pose), show);
  }, [kind, pose, shown]);
  return shown;
}
/** Whether all of these can be drawn. It asks for those that are missing. */
export function useStrips(wanted: readonly (readonly [CrewCharacterKind, CrewPose])[]): boolean {
  const strips = wanted.map(([kind, pose]) => picture(kind, pose));
  const missing = strips.filter((strip) => !loaded.has(strip)).join(" ");
  const [, came] = useState(0);
  useEffect(() => {
    if (!missing) return;
    const stops = missing.split(" ").map((strip) => whenLoaded(strip, () => came((n) => n + 1)));
    return () => stops.forEach((stop) => stop());
  }, [missing]);
  return !missing;
}

/** A strip of four pictures, of which the frame around it shows one. The
 * picture is changed from outside of React. */
export const Strip = memo(function Strip({
  kind,
  pose,
  score,
  shift = 0,
  moves,
}: {
  kind: CrewCharacterKind;
  pose: CrewPose;
  score: readonly number[];
  /** Milliseconds it is ahead of the others. */
  shift?: number;
  moves: boolean;
}) {
  const strip = useRef<SVGImageElement>(null);
  useEffect(() => {
    const image = strip.current!;
    let now = 0;
    const show = (frame: number) => {
      if (frame !== now) image.setAttribute("x", String(-FRAME_WIDTH * (now = frame)));
    };
    if (!moves) return;
    const leave = onStage((time) => {
      const [frame, left] = crewFrame(score, time + shift);
      show(frame);
      return left;
    });
    return () => {
      leave();
      show(0);
    };
  }, [score, shift, moves]);
  return (
    <image
      ref={strip}
      href={picture(kind, pose)}
      width={FRAME_WIDTH * 4}
      height={FRAME_HEIGHT}
      preserveAspectRatio="none"
    />
  );
});

/** A figure at work, at rest, or in between: `pose` says what it does. */
export const CrewCharacter = memo(function CrewCharacter({
  character,
  pose,
  outfit,
  seed = "",
  still = false,
  flip = false,
}: {
  character: CrewCharacterKind;
  pose: CrewPose;
  outfit?: number;
  /** Shifts the motion against the others in the same place. */
  seed?: string;
  still?: boolean;
  /** They all look to the right; this one to the left. */
  flip?: boolean;
}) {
  const shown = useStrip(character, pose);
  const moves = useContext(CrewMotion) && !still;
  return (
    <svg
      className="crew-art"
      data-character={character}
      data-pose={pose}
      data-flip={flip || undefined}
      viewBox={`0 0 ${FRAME_WIDTH} ${FRAME_HEIGHT}`}
      aria-hidden="true"
      focusable="false"
      style={crewTint(outfit)}
    >
      {shown && (
        <Strip
          kind={shown.kind}
          pose={shown.pose}
          score={crewScores[shown.pose]}
          shift={(crewHash(seed) % 50) * 120}
          moves={moves}
        />
      )}
    </svg>
  );
});

/** Only the head, for lists and small marks. `size` is its width and height in
 * px; without it the place around it says how large it is. */
export const CrewFace = ({
  kind,
  outfit,
  leader,
  size,
}: {
  kind: CrewCharacterKind;
  outfit?: number;
  /** With a small crown. */
  leader?: boolean;
  size?: number;
}) => (
  <span
    className="crew-face"
    data-leader={leader || undefined}
    aria-hidden="true"
    style={size ? { width: size, height: size } : undefined}
  >
    <img src={picture(kind, "face")} alt="" draggable={false} style={crewTint(outfit)} />
  </span>
);
