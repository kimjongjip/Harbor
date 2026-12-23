import { posix, win32 } from "node:path";
import { z } from "zod";
import { NOTE_EVIDENCE_LIMIT, NOTE_FIELD_LIMIT, NOTE_TEXT_LIMIT } from "../shared/notes.js";
import { wellFormed } from "./note-store.js";
import type { Notes } from "./notes.js";
import type { TeamNotes } from "./team-ports.js";

const plain = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
const isWindows = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
/** A file as the folder the user chose has it. What a member does in its own
 * copy ends up in that folder, and the copy is gone some day. */
export function projectFile(file: string, copies: (string | undefined)[]): string {
  const name = plain(file.trim());
  for (const copy of copies) {
    const root = copy && plain(copy);
    if (!root) continue;
    const inside = isWindows(copy)
      ? name.toLowerCase().startsWith(`${root.toLowerCase()}/`)
      : name.startsWith(`${root}/`);
    if (inside) return name.slice(root.length + 1);
  }
  return file.trim();
}

const cut = (text: string | undefined, limit: number) => {
  const whole = text?.trim() || "";
  return whole.length > limit ? `${wellFormed(whole.slice(0, limit - 1)).trimEnd()}…` : whole;
};
const why = (error: unknown) =>
  error instanceof z.ZodError
    ? error.issues.map((issue) => [issue.path.join("."), issue.message].filter(Boolean).join(": ")).join(" ")
    : error instanceof Error
      ? error.message
      : String(error);

/** The project's shared notes for a team. They belong to the folder the user
 * chose, not to a member's copy of it. */
export function createTeamNotes(notes: Notes, hostName: (hostId: string) => string | undefined): TeamNotes {
  return {
    digest(hostId, cwd) {
      try {
        // Made for a debate, which cannot write into the notes. A member can.
        const [title, , ...rest] = notes.discussion(hostId, cwd).split("\n");
        return title
          ? [
              title,
              "Your tool `note` adds a lasting fact or a finished trial. Harbor puts the team's result there by itself.",
              ...rest,
            ].join("\n")
          : "";
      } catch {
        return "";
      }
    },
    save(team, member, note) {
      try {
        const project = notes.projectOf(team.hostId, team.cwd);
        if (!project)
          return "Not saved: the user has no project notes for this folder. Put it into a file in the team's folder if others need it.";
        if (note.kind === "trial" && !note.outcome)
          return "Not saved: say with `outcome` how the trial ended: kept, dropped or open.";
        const paths = isWindows(team.cwd) ? win32 : posix;
        const evidence = (note.files || []).slice(0, NOTE_EVIDENCE_LIMIT).map((file) => {
          const name = projectFile(file, [member.cwd]);
          return paths.isAbsolute(name) || /^~(?:[\\/]|$)/.test(name) ? name : paths.join(team.cwd, name);
        });
        const text = cut(note.text, NOTE_TEXT_LIMIT);
        const { entry, duplicate } = notes.store.add(
          project.id,
          note.kind === "fact"
            ? { kind: "fact", text, evidence }
            : {
                kind: "trial",
                text,
                outcome: note.outcome!,
                result: cut(note.result, NOTE_FIELD_LIMIT),
                reason: cut(note.reason, NOTE_FIELD_LIMIT),
                evidence,
              },
          {
            by: "agent",
            provider: member.provider,
            title: `${member.name} (팀 ${team.title})`,
            hostId: team.hostId,
            host: hostName(team.hostId),
          },
        );
        return duplicate
          ? `The notes of ${project.name} say this already (${entry.id}).`
          : `Saved in the notes of ${project.name} as ${entry.id}.`;
      } catch (error) {
        return `Not saved: ${why(error)}`;
      }
    },
    conclude(team, text, file) {
      try {
        return !!notes.conclude(team.hostId, team.cwd, {
          title: `팀 결과: ${team.title}`,
          text,
          record: file,
          source: "팀",
        });
      } catch {
        return false;
      }
    },
  };
}
