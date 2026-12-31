/* The characters: who there is, and who is drawn as which one. */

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
/** Of all the pictures together, in their addresses: a browser keeps them for a
 * day, and must not show old ones after an update. The test of the poses knows
 * the new one. */
export const crewEdition = "23f6f6a6";
/** The figure a stored name stands for. */
export const crewKind = (name: string): CrewCharacterKind =>
  crewCharacters.find((kind) => kind === name) || "robot";
/** The usual figure of each CLI. */
export const crewOf = {
  claude: "cat",
  codex: "robot",
  antigravity: "fox",
} as const satisfies Record<string, CrewCharacterKind>;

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
