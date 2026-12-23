import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { crewCharacters, type CrewCharacterKind } from "./crew-figure";
import { idlePose, type CrewBreak } from "./crew-poses";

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
 * caller knows about its own place. Put the answer on an element around the
 * figures as data-crew-motion="on" or "off"; terminal-crew.css does the rest.
 */
export function useCrewMotion(visible: boolean): boolean {
  const wanted = useCrewAppearance().motion;
  const shown = useSyncExternalStore(watchPage, pageShown);
  return visible && wanted && shown;
}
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

/* ---- one clock for all of them --------------------------------------------------- */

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

/** What a figure does that is idle since it was first seen so; undefined while
 * it is not idle. */
export function useIdlePose(
  seed: string,
  kind: CrewCharacterKind,
  idle: boolean,
  running: boolean,
): CrewBreak | undefined {
  const [since, setSince] = useState({ idle, at: Date.now() });
  if (since.idle !== idle) setSince({ idle, at: Date.now() });
  return useCrewClock(running && idle, () =>
    idle ? idlePose(seed, Date.now() - since.at, kind) : undefined,
  );
}
