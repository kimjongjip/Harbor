/**
 * Teams and debates that are open as tabs beside the terminals. A room's key,
 * "team:<id>" or "debate:<id>", is also its leaf in the saved split layout.
 * The layout drops leaves it does not know, so the open rooms are read from
 * this PC before the first drawing, not asked for.
 */
export type RoomKind = "team" | "debate";
/** So many rooms of one kind are open at most; the oldest one makes place. */
export const ROOM_TABS = 8;
/** A room that was just made may not be in the list of its kind yet. */
const NEW_ROOM_MS = 15000;

const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const debateId = new RegExp(`^${id}$`, "i");
const key = new RegExp(`^(team|debate):(${id})$`, "i");

export const roomKey = (kind: RoomKind, roomId: string) => `${kind}:${roomId}`;
export function roomOf(value: string): { kind: RoomKind; id: string } | undefined {
  const match = key.exec(value);
  return match ? { kind: match[1] as RoomKind, id: match[2] } : undefined;
}

function lastOfEachKind(rooms: string[]) {
  const count = { team: 0, debate: 0 };
  return rooms
    .reverse()
    .filter((room) => ++count[roomOf(room)!.kind] <= ROOM_TABS)
    .reverse();
}

const storageKey = (name: string, window: string | null) =>
  window ? `harbor.${name}.${window}` : `harbor.${name}`;

/** The rooms this window had open. Before 2.6.0 there were only debates. */
export function savedRooms(read: (key: string) => string | null, window: string | null): string[] {
  const list = (text: string | null) => {
    const value: unknown = JSON.parse(text || "[]");
    return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
  };
  try {
    const saved = read(storageKey("roomTabs", window));
    const rooms: string[] =
      saved === null
        ? list(read(storageKey("debateTabs", window)))
            .filter((v) => debateId.test(v))
            .map((v) => roomKey("debate", v))
        : list(saved).filter((v) => roomOf(v));
    return lastOfEachKind([...new Set(rooms)]);
  } catch {
    return [];
  }
}
export function saveRooms(
  write: (key: string, value: string) => void,
  window: string | null,
  rooms: string[],
) {
  write(storageKey("roomTabs", window), JSON.stringify(rooms));
}

export const addRoom = (rooms: string[], room: string) =>
  rooms.includes(room) ? rooms : lastOfEachKind([...rooms, room]);

/** Without the rooms that were deleted elsewhere. A kind whose list has not
 * arrived keeps all its tabs. */
export function knownRooms(
  rooms: string[],
  known: Record<RoomKind, string[] | undefined>,
  openedAt: Map<string, number>,
  now: number,
) {
  const next = rooms.filter((room) => {
    const { kind, id } = roomOf(room)!;
    return (
      !known[kind] || known[kind].includes(id) || now - (openedAt.get(room) || 0) < NEW_ROOM_MS
    );
  });
  return next.length === rooms.length ? rooms : next;
}
