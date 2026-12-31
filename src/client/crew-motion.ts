import { createContext, useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { crewCharacters, type CrewCharacterKind } from "./crew-cast";
import { restPose, type CrewPose } from "./crew-poses";

/* ---- how the characters look: chosen in the terminal panel, kept in this browser -- */

type CrewAppearance = {
  character: "auto" | CrewCharacterKind;
  /** Percent. */
  scale: number;
  motion: boolean;
};
const key = "harbor.crewAppearance";
let appearance: CrewAppearance | undefined;
const listeners = new Set<() => void>();

function stored(): CrewAppearance {
  let value: Partial<CrewAppearance> | null = null;
  try {
    value = JSON.parse(localStorage.getItem(key) || "null");
  } catch {
    /* Then it looks as it does without a choice. */
  }
  const { character, scale, motion } = value || {};
  return {
    character: crewCharacters.find((kind) => kind === character) || "auto",
    scale: Number.isFinite(scale) ? Math.max(70, Math.min(150, scale!)) : 100,
    motion: motion !== false,
  };
}
const present = () => (appearance ??= stored());
function reload(event: StorageEvent) {
  // Another window changed it. A null key means that everything was cleared.
  if (event.key !== key && event.key !== null) return;
  appearance = stored();
  for (const changed of listeners) changed();
}
function watchAppearance(changed: () => void) {
  if (!listeners.size) addEventListener("storage", reload);
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
    if (!listeners.size) removeEventListener("storage", reload);
  };
}
export const useCrewAppearance = () => useSyncExternalStore(watchAppearance, present);
export function changeCrewAppearance(next: Partial<CrewAppearance>) {
  appearance = { ...present(), ...next };
  try {
    localStorage.setItem(key, JSON.stringify(appearance));
  } catch {
    /* It still holds until the page is closed. */
  }
  for (const changed of listeners) changed();
}

/* ---- whether they may move ------------------------------------------------------- */

const calmQuery = "(prefers-reduced-motion: reduce)";
function watchPage(changed: () => void) {
  const calm = matchMedia(calmQuery);
  document.addEventListener("visibilitychange", changed);
  calm.addEventListener("change", changed);
  return () => {
    document.removeEventListener("visibilitychange", changed);
    calm.removeEventListener("change", changed);
  };
}
const pageShown = () => document.visibilityState !== "hidden" && !matchMedia(calmQuery).matches;

/**
 * Whether characters may move now: the user has it switched on, the system
 * does not ask for calm, and the page is on the screen. `visible` is what the
 * caller knows about its own place. Give the answer to the figures below with
 * <CrewMotion.Provider>.
 */
export function useCrewMotion(visible: boolean): boolean {
  const wanted = useCrewAppearance().motion;
  const shown = useSyncExternalStore(watchPage, pageShown);
  return visible && wanted && shown;
}
/** Whether nothing may move at all, also not where it is looked at. */
export function useCalm(): boolean {
  const wanted = useCrewAppearance().motion;
  const calm = useSyncExternalStore(watchPage, () => matchMedia(calmQuery).matches);
  return calm || !wanted;
}
/** Figures stand still where nobody says that they may move. */
export const CrewMotion = createContext(false);
/** Whether an element that is always there is on the screen, not scrolled away
 * or hidden. */
export function useInSight(place: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(true);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) =>
      setSeen(entries[entries.length - 1].isIntersecting),
    );
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, [place]);
  return seen;
}

/* ---- one timer for all that moves ------------------------------------------------- */

/** Draws a part of a picture for a moment and says for how many ms it stays. */
type Act = (time: number) => number;
const acts = new Set<Act>();
let turn: ReturnType<typeof setTimeout> | undefined;
/**
 * The pictures change a few times in a second and stand still in between: a
 * timer wakes only for that, and all that is due changes at once. An animation
 * would have the window drawn anew sixty times in a second for as long as it is
 * seen.
 */
function nextTurn() {
  clearTimeout(turn);
  if (!acts.size) return;
  const now = performance.now();
  let left = Infinity;
  for (const act of acts) left = Math.min(left, act(now));
  turn = setTimeout(nextTurn, Math.max(20, left + 1));
}
export function onStage(act: Act) {
  acts.add(act);
  nextTurn();
  return () => {
    acts.delete(act);
    if (!acts.size) clearTimeout(turn);
  };
}

/* ---- one clock for what follows from the time of day ------------------------------ */

const ticking = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
function everyFewSeconds(tick: () => void) {
  if (!ticking.size)
    clock = setInterval(() => {
      for (const each of ticking) each();
    }, 5000);
  ticking.add(tick);
  return () => {
    ticking.delete(tick);
    if (!ticking.size) clearInterval(clock);
  };
}
const standStill = () => () => {};

/** Something that follows from the time of day, looked at every few seconds
 * while `running`. The component is drawn again only when it has changed, so
 * `read` must return a plain value. */
export const useCrewClock = <T extends string | number | undefined>(
  running: boolean,
  read: () => T,
): T => useSyncExternalStore(running ? everyFewSeconds : standStill, read);

/** What a figure does in its break. `since` is when the break began; without
 * it, it began when the figure was first seen at rest. */
export function useRestPose(
  seed: string,
  resting: boolean,
  running: boolean,
  since?: number,
): CrewPose | undefined {
  const [seen, setSeen] = useState({ resting, at: Date.now() });
  if (seen.resting !== resting) setSeen({ resting, at: Date.now() });
  return useCrewClock(running && resting, () =>
    resting ? restPose(seed, Date.now() - (since ?? seen.at)) : undefined,
  );
}
