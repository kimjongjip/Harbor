import type { Team, TeamChanges } from "./team.js";

/** Parts of a team that the phone gets again only when they changed. */
export const mobileTeamLists = [
  "members",
  "tasks",
  "opinions",
  "gatherings",
  "questions",
  "checks",
  "plan",
] as const;
type Lists = Pick<Team, (typeof mobileTeamLists)[number]>;

/** What an open team page on the phone asks for again and again. */
export type MobileTeamChanges = Omit<TeamChanges, "team"> & {
  /** Texts the page does not show are empty, and lists the phone already has
   * are left out. */
  team?: Omit<Team, keyof Lists> & Partial<Lists>;
  /** Stands for the lists as they are now. The phone gives it back. */
  have?: string;
};
