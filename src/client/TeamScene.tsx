import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { CrewCharacter, CrewFace, FRAME_WIDTH, crewKind, useStrips } from "./CrewCharacter";
import { CrewScene } from "./CrewScene";
import { CrewMotion, useCalm, useCrewClock, useInSight } from "./crew-motion";
import { idleGroups, restPose, type CrewGroup, type CrewPose } from "./crew-poses";
import {
  FIGURE_HEIGHT,
  bubblePlaces,
  keepOrder,
  sceneLayout,
  type Bubble,
  type Place,
  type SceneLayout,
} from "./team-scene-layout";
import { standingOf, type SceneMember } from "./team-scene-member";
import "./terminal-crew.css";
import "./team-scene.css";

type Look = SceneMember["look"];

const atDesk = (look: Look) => look !== "asleep" && look !== "done" && look !== "paused";
/** Free for a break, alone or with others. */
const free = (look: Look) => look === "asleep" || look === "done";
/** The joy about a finished team. */
const CHEER_MS = 12_000;
/** Bubbles at the same time. */
const WORDS = 3;
/** The way to another place; the same time stands in team-scene.css. */
const WALK_MS = 1200;

const drawn: Record<Exclude<Look, "asleep" | "done">, CrewPose> = {
  working: "type",
  thinking: "think",
  calling: "call",
  queued: "phone",
  failed: "oops",
  paused: "coffee",
};

/** What one alone does now. `seen`: its break goes on, also where nothing
 * moves. */
const useAlone = (
  { id, look, scene, since }: Pick<SceneMember, "id" | "look" | "scene" | "since">,
  seen: boolean,
): CrewPose =>
  useCrewClock(seen && free(look), () => {
    if (!free(look)) return (look === "working" && scene) || drawn[look];
    const time = Date.now() - since;
    return look === "done" && time < CHEER_MS ? "cheer" : restPose(id, time);
  });

/** One member with nothing but its picture. A change of what it does in its
 * break draws only this again. */
const Figure = memo(function Figure({
  id,
  animal,
  outfit,
  look,
  scene,
  since,
  seen,
  moves,
  walks,
}: Pick<SceneMember, "id" | "animal" | "outfit" | "look" | "scene" | "since"> & {
  seen: boolean;
  moves: boolean;
  /** On its way to another place, to the left or to the right. */
  walks?: "left" | "right";
}) {
  const alone = useAlone({ id, look, scene, since }, seen);
  return (
    <CrewCharacter
      character={crewKind(animal)}
      outfit={outfit}
      seed={id}
      pose={walks ? "walk" : alone}
      still={!moves || look === "paused"}
      flip={walks === "left"}
    />
  );
});

/** Who plays together now. */
const deal = (members: SceneMember[]) =>
  JSON.stringify(
    idleGroups(
      members.filter((one) => free(one.look)),
      Date.now(),
    ),
  );
const player = ({ id, animal, outfit }: SceneMember) => ({
  id,
  kind: crewKind(animal),
  outfit,
});
/** The pictures of what they do together, and of the way there. They begin when
 * these can be drawn, or somebody would be gone for a moment. */
const stripsOf = (groups: readonly CrewGroup[], members: readonly SceneMember[]) =>
  groups.flatMap(({ play, ids }) =>
    ids.flatMap((id) => {
      const kind = crewKind(members.find((one) => one.id === id)!.animal);
      return [[kind, play] as const, [kind, "walk"] as const];
    }),
  );
/** One member somewhere else on the page, as it is in the office at the same
 * moment: with `members` it may be playing. */
export const TeamPortrait = ({
  member,
  members,
  motion,
}: {
  member: SceneMember;
  members: SceneMember[];
  motion: boolean;
}) => {
  const { id, animal, outfit, look } = member;
  const calm = useCalm();
  const dealt = useCrewClock(motion && free(look), () =>
    free(look) && !calm ? deal(members) : "[]",
  );
  const group = (JSON.parse(dealt) as CrewGroup[]).find(({ ids }) => ids.includes(id));
  const ready = useStrips(stripsOf(group ? [group] : [], members));
  // Its own picture is there when the play is over.
  const alone = useAlone(member, true);
  useStrips([[crewKind(animal), alone]]);
  return (
    <CrewMotion.Provider value={motion}>
      {group && ready ? (
        <CrewScene
          play={group.play}
          members={group.ids.map((one) => player(members.find(({ id }) => id === one)!))}
          only={id}
        />
      ) : (
        <CrewCharacter
          character={crewKind(animal)}
          outfit={outfit}
          seed={id}
          pose={alone}
          still={look === "paused"}
        />
      )}
    </CrewMotion.Provider>
  );
};

/**
 * How something comes to its new place: it walks there, or moves together with
 * the group it is in. Without `moves` it is there at once, as when only the
 * window has changed its size.
 */
function useWay(
  x: number | undefined,
  y: number | undefined,
  group: string | undefined,
  moves: boolean,
) {
  const [at, setAt] = useState<{
    x?: number;
    y?: number;
    group?: string;
    way?: "walk" | "glide";
    /** It walks to the left. */
    back?: boolean;
  }>({ x, y, group });
  if (at.x !== x || at.y !== y || at.group !== group)
    setAt({
      x,
      y,
      group,
      way: !moves ? undefined : group && at.group === group ? "glide" : "walk",
      back: (x ?? 0) < (at.x ?? 0),
    });
  useEffect(() => {
    if (!at.way) return;
    const timer = setTimeout(() => setAt((there) => ({ ...there, way: undefined })), WALK_MS);
    return () => clearTimeout(timer);
  }, [at]);
  return at;
}

/** A member with its name and what it does. A click opens it. */
const Seat = memo(function Seat({
  member,
  x,
  y,
  group,
  selected,
  seen,
  moves,
  walks,
  onPick,
}: {
  member: SceneMember;
  /** Its place in the office; without one it is a line of the list. */
  x?: number;
  y?: number;
  /** The group it plays in, which draws it. */
  group?: string;
  selected: boolean;
  seen: boolean;
  moves: boolean;
  /** It walks to its new place, or steps from foot to foot until the others
   * of its new group have come. Otherwise it is there at once. */
  walks: boolean;
  onPick(id: string): void;
}) {
  const { way, back } = useWay(x, y, group, walks);
  const { id, name, job, animal, outfit, leader, look, scene, doing, since } = member;
  const away = !!group && way !== "walk";
  // What is true of the whole team stands in the head of its page.
  const text =
    look === "done" || look === "paused" ? "" : (look === "working" && doing) || standingOf(member);
  return (
    <button
      type="button"
      className="team-seat"
      data-member={id}
      data-look={look}
      data-way={way}
      aria-pressed={selected}
      title={[name, job, look === "failed" && doing].filter(Boolean).join(" · ")}
      style={x === undefined ? undefined : { transform: `translate(${x}px, ${y}px)` }}
      onClick={() => onPick(id)}
    >
      <span
        className="team-figure"
        data-away={away || undefined}
      >
        {x === undefined ? (
          <CrewFace kind={crewKind(animal)} outfit={outfit} size={24} />
        ) : (
          <Figure
            {...{ id, animal, outfit, look, scene, since }}
            seen={seen}
            moves={moves && !away}
            walks={way === "walk" ? (back ? "left" : "right") : undefined}
          />
        )}
      </span>
      <span className="team-name-line">
        <b data-leader={leader || undefined}>{name}</b>
        {job && <span>{job}</span>}
      </span>
      {text && (
        <span className="team-doing">
          <span>{text}</span>
        </span>
      )}
    </button>
  );
});

/** The wall with its windows and shelves, the floor, and the corner. */
const Office = memo(function Office({ layout, width }: { layout: SceneLayout; width: number }) {
  const { wall, corner, height, margin, figure } = layout;
  // It is no doll's house: with large figures everything else is larger, too.
  const scale = Math.max(1, figure / 130);
  const things: ReactNode[] = [];
  const count = Math.max(1, Math.round(width / 420 / scale));
  for (let i = 0; i < count; i++) {
    const x = Math.round((width / count) * (i + 0.5));
    things.push(
      <g key={i} transform={`translate(${x} 0) scale(${scale})`}>
        <g transform="translate(-118 14)">
          <rect className="team-window-frame" width="78" height="44" rx="5" />
          <path className="team-window" d="M4 4h33v36H4zM41 4h33v36H41z" />
          <path className="team-cloud" d="M9 30h16v-3h-4v-3h-7v3H9zM49 24h18v-3h-5v-3h-7v3h-6z" />
          <circle className="team-sun" cx="29" cy="13" r="4.5" />
        </g>
        <g transform="translate(46 25)">
          <path className="team-shelf" d="M0 22h72v4H0z" />
          <path fill="#9b8bce" d="M7 8h7v14H7z" />
          <path fill="#dfb36d" d="M16 4h7v18h-7z" />
          <path fill="#8bb6ae" d="M25 10h7v12h-7z" />
          <path fill="#b9806a" d="M48 13h13l-2 9h-9z" />
          <path fill="#7fa377" d="M54 13Q46 9 47 1q8 3 7 12zM55 13q8-3 8-11-8 2-8 11z" />
        </g>
      </g>,
    );
  }
  return (
    <svg className="team-office" width={width} height={height} aria-hidden="true">
      <rect className="team-wall" width={width} height={wall} />
      <g className="team-wall-things">{things}</g>
      <rect className="team-skirting" y={wall} width={width} height="3" />
      {/* A small team leaves much of a wide room empty. */}
      {margin > 170 * scale && (
        <>
          <g transform={`translate(${margin / 2} ${wall}) scale(${scale}) translate(-30 -58)`}>
            <path fill="#7fa377" d="M30 62Q4 40 8 8q24 16 22 54z" />
            <path fill="#94b586" d="M30 62Q28 22 52 4q12 34-22 58z" />
            <path fill="#6d9168" d="M29 64Q14 34 30 0q14 30 1 64z" />
            <path fill="#b9806a" d="M15 60h31l-4 26H19z" />
            <path fill="#c9937c" d="M13 57h35v6H13z" />
          </g>
          <g
            transform={`translate(${width - margin / 2} ${wall}) scale(${scale}) translate(-62 -24)`}
          >
            <path className="team-sofa-back" d="M10 12Q10 0 22 0h80q12 0 12 12v28H10z" />
            <path className="team-sofa-seat" d="M12 27h50v16H12zM63 27h49v16H63z" />
            <path
              className="team-sofa"
              d="M8 18q8 0 8 8v14h92V26q0-8 8-8t8 8v24q0 4-4 4H4q-4 0-4-4V26q0-8 8-8z"
            />
            <path fill="#7d6b5b" d="M10 54h6v7h-6zM108 54h6v7h-6z" />
            <path fill="#dfb36d" d="m24 12 14-3 4 15-15 3z" />
          </g>
        </>
      )}
      {corner && (
        <rect
          className="team-corner"
          x={corner.x}
          y={corner.y + figure * FIGURE_HEIGHT * 0.72}
          width={corner.width}
          height={corner.height - figure * FIGURE_HEIGHT * 0.72 + 2}
          rx="14"
        />
      )}
    </svg>
  );
});

const Saying = memo(function Saying({
  from,
  to,
  text,
  bubble,
  height,
  onPick,
}: {
  from: string;
  /** Whom it is meant for, in words. */
  to?: string;
  text: string;
  bubble: Bubble;
  height: number;
  onPick(id: string): void;
}) {
  return (
    <button
      type="button"
      className="team-saying"
      data-from={from}
      tabIndex={-1}
      aria-hidden="true"
      style={
        {
          left: bubble.left,
          bottom: height - bubble.bottom,
          width: bubble.width,
          "--tail": `${bubble.tail}px`,
          "--lines": bubble.lines,
        } as CSSProperties
      }
      onClick={() => onPick(from)}
    >
      <span>
        {to && (
          <b>
            {bubble.towards !== undefined && (
              <svg viewBox="0 0 12 12" style={{ transform: `rotate(${bubble.towards}deg)` }}>
                <path d="M1 6h9.5M6.5 2l4 4-4 4" />
              </svg>
            )}
            {to}
          </b>
        )}{" "}
        {text}
      </span>
    </button>
  );
});

/**
 * The team at this moment. Who works sits at a desk, who has nothing to do is
 * in the corner, alone or playing with others, and the newest words stand over
 * the heads. Nothing here is made up except the play, and the play is silent.
 */
export const TeamScene = memo(function TeamScene({
  members,
  height,
  motion,
  selected,
  onPick,
}: {
  members: SceneMember[];
  /** What the office may take at most. Where that is too little there is a list. */
  height: number;
  motion: boolean;
  selected?: string;
  onPick(id: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const letter = useRef<HTMLElement>(null);
  const [{ width, em }, setSize] = useState({ width: 0, em: 0 });
  useLayoutEffect(() => {
    const measure = () => {
      const next = {
        // Not without the scroll bar: the room would change with it, and it with the room.
        width: box.current!.offsetWidth,
        em: letter.current!.getBoundingClientRect().width,
      };
      setSize((had) => (had.width === next.width && had.em === next.em ? had : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    observer.observe(letter.current!);
    return () => observer.disconnect();
  }, []);
  const seen = useInSight(box),
    moves = seen && motion,
    calm = useCalm();

  const [order, setOrder] = useState<readonly string[]>([]);
  const nextOrder = keepOrder(
    order,
    members.filter((one) => atDesk(one.look)).map((one) => one.id),
  );
  if (nextOrder !== order) setOrder(nextOrder);
  const dealt = useCrewClock(moves, () => (calm ? "[]" : deal(members)));
  const ready = useStrips(stripsOf(JSON.parse(dealt) as CrewGroup[], members));
  const playing = ready ? dealt : "[]";
  const layout = useMemo(
    () =>
      width
        ? sceneLayout({
            desks: nextOrder,
            resting: members.filter((one) => !atDesk(one.look)).map((one) => one.id),
            groups: JSON.parse(playing) as CrewGroup[],
            width,
            height,
            em,
          })
        : undefined,
    [nextOrder, members, playing, width, height, em],
  );
  // They walk to another place, but not when only the room changes its size.
  const room = `${width} ${height}`;
  const [before, setBefore] = useState({ room, layout });
  useLayoutEffect(() => setBefore({ room, layout }), [room, layout]);
  const walks = moves && before.room === room && before.layout?.cell === layout?.cell;
  const goes = (id: string) => {
    const from = before.layout?.at[id],
      to = layout?.at[id];
    return walks && !!from && !!to && (from.x !== to.x || from.y !== to.y);
  };

  const byId = new Map(members.map((one) => [one.id, one]));
  const words = members
    .flatMap(({ id, says }) => (says ? [{ ...says, member: id }] : []))
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, WORDS)
    .map((one) => {
      const name = one.to && byId.get(one.to)?.name;
      return { ...one, name: one.to === "all" ? "모두에게" : one.to === "user" ? "나에게" : name };
    });
  const bubbles =
    layout &&
    bubblePlaces(
      words.map((one) => ({ ...one, text: (one.name ? `→ ${one.name} ` : "") + one.text })),
      layout,
      width,
      em * 0.8667,
    );
  const groups = (layout?.groups || []).map((group) => ({
    ...group,
    key: `${group.play} ${group.ids.join(" ")}`,
    comes: group.ids.some(goes),
  }));
  const groupOf = new Map(groups.flatMap((group) => group.ids.map((id) => [id, group] as const)));
  return (
    <CrewMotion.Provider value={moves}>
      <div
        ref={box}
        className="team-scene"
        role="group"
        aria-label="팀원"
        data-view={!width ? undefined : layout ? "office" : "list"}
        data-crew-motion={moves ? "on" : "off"}
      >
        <i ref={letter} className="team-letter" />
        {layout ? (
          <div
            className="team-space"
            data-tight={layout.tight || undefined}
            style={
              {
                height: layout.height,
                "--cell": `${layout.cell}px`,
                "--figure": `${layout.figure}px`,
                "--place": `${layout.place}px`,
              } as CSSProperties
            }
          >
            <Office layout={layout} width={width} />
            {groups.map((group) => (
              <Play
                key={group.key}
                group={group}
                layout={layout}
                members={byId}
                comes={group.comes}
                walks={goes(group.ids[0])}
              />
            ))}
            {members.map((member) => (
              <Seat
                key={member.id}
                member={member}
                x={layout.at[member.id].x}
                y={layout.at[member.id].y}
                group={groupOf.get(member.id)?.key}
                selected={member.id === selected}
                seen={seen}
                moves={moves}
                walks={goes(member.id) || !!groupOf.get(member.id)?.comes}
                onPick={onPick}
              />
            ))}
            {words.map(({ id, member, text, name }) => (
              <Saying
                key={id}
                from={member}
                to={name}
                text={text}
                bubble={bubbles![id]}
                height={layout.height}
                onPick={onPick}
              />
            ))}
          </div>
        ) : (
          !!width &&
          members.map((member) => (
            <Seat
              key={member.id}
              member={member}
              selected={member.id === selected}
              seen={seen}
              moves={false}
              walks={false}
              onPick={onPick}
            />
          ))
        )}
      </div>
    </CrewMotion.Provider>
  );
});

/** A group in its place; the names stand below it. */
function Play({
  group,
  layout,
  members,
  comes,
  walks,
}: {
  group: CrewGroup & Place;
  layout: SceneLayout;
  members: ReadonlyMap<string, SceneMember>;
  /** Somebody is still on the way when it begins. */
  comes: boolean;
  walks: boolean;
}) {
  const { cell, figure } = layout;
  const { way } = useWay(group.x, group.y, group.play, walks);
  const [late] = useState(comes);
  return (
    <div
      className="team-play"
      data-way={way}
      data-late={late || undefined}
      style={{
        width: group.ids.length * cell,
        transform: `translate(${group.x}px, ${group.y}px)`,
      }}
    >
      <CrewScene
        play={group.play}
        pitch={Math.round((FRAME_WIDTH * cell) / figure)}
        members={group.ids.map((id) => player(members.get(id)!))}
      />
    </div>
  );
}
