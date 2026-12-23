import { useCallback, useEffect, useRef, useState } from "react";
import { mobileTeamLists, type MobileTeamChanges } from "../../shared/mobile-team";
import type { Team, TeamEvent } from "../../shared/team";

export type TeamApi = <T = any>(path: string, body?: unknown) => Promise<T>;

/** A team as this phone has it. */
export type TeamFeed = Pick<MobileTeamChanges, "log" | "live" | "seq" | "rev"> & {
  team: Team;
  /** Entries before the first one here exist. */
  more: boolean;
  have: string;
};

const READ_MS = 3000;
/** A finished team hardly changes. */
const READ_OVER_MS = 15_000;
/** Entries kept while the reader is at the newest one. */
const KEPT = 300;

/** What the phone has after a reply to `after=<old.seq>`. Nothing when the PC
 * knows less than the phone: then all has to be read anew. */
export function withChanges(
  old: TeamFeed | undefined,
  { team, log, more, live, seq, rev, have }: MobileTeamChanges,
): TeamFeed | undefined {
  if (old && seq < old.seq) return undefined;
  if (!team && !old) return undefined;
  const same = Object.fromEntries(
    mobileTeamLists.flatMap((name) => (team && !team[name] && old ? [[name, old.team[name]]] : [])),
  );
  const next = {
    team: team ? ({ ...team, ...same } as Team) : old!.team,
    have: have ?? old!.have,
    live,
    seq,
    rev,
  };
  // With a gap in between, what lies before it is read again page by page.
  if (!old || more) return { ...next, log, more: !!more };
  const fresh = log.filter((event) => event.seq > old.seq);
  return { ...next, log: fresh.length ? [...old.log, ...fresh] : old.log, more: old.more };
}

/** Reads the team `id` while the phone is awake. `trim` tells whether nobody
 * reads far above. */
export function useTeamFeed(id: string, api: TeamApi, trim: () => boolean) {
  const [feed, setFeed] = useState<TeamFeed>();
  /** Why there is nothing, or nothing new. `gone`: the PC has no such team. */
  const [problem, setProblem] = useState<{ text: string; gone?: boolean }>();
  const [loading, setLoading] = useState(false);
  const latest = useRef(feed);
  const read = useRef(async () => {});
  const put = useCallback((next: TeamFeed) => {
    latest.current = next;
    setFeed(next);
  }, []);
  useEffect(() => {
    let closed = false,
      asked = 0,
      taken = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async (): Promise<void> => {
      const old = latest.current,
        turn = ++asked;
      try {
        const reply = await api<MobileTeamChanges>(
          `/teams/${encodeURIComponent(id)}/changes?after=${old?.seq ?? -1}&rev=${old?.rev ?? -1}${old ? `&have=${old.have}` : ""}`,
        );
        // Something that was asked later is here already.
        if (closed || turn < taken) return;
        taken = turn;
        let next = withChanges(latest.current, reply);
        if (!next && latest.current) {
          latest.current = undefined;
          return ask();
        }
        if (!next) throw new Error("no team");
        if (next.log.length > KEPT && trim())
          next = { ...next, log: next.log.slice(-KEPT), more: true };
        put(next);
        setProblem(undefined);
      } catch (error) {
        if (closed || turn < taken) return;
        const { status, message } = error as Error & { status?: number };
        setProblem(
          status === 404
            ? { text: message, gone: true }
            : { text: "PC와 연결이 끊겼습니다. 다시 잇는 중입니다." },
        );
      }
      clearTimeout(timer);
      if (closed || document.visibilityState !== "visible") return;
      const over = /^(done|stopped)$/.test(latest.current?.team.status || "");
      timer = setTimeout(() => void ask(), over ? READ_OVER_MS : READ_MS);
    };
    read.current = ask;
    const wake = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void ask();
    };
    document.addEventListener("visibilitychange", wake);
    void ask();
    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [id, api, put, trim]);
  /** Reads older entries, until there is one that `show` lets through. */
  const older = useCallback(
    async (show: (event: TeamEvent) => boolean) => {
      setLoading(true);
      try {
        for (let found = false; !found && latest.current?.more;) {
          const first = latest.current.log[0]?.seq ?? latest.current.seq + 1;
          const page = await api<{ log: TeamEvent[]; more: boolean }>(
            `/teams/${encodeURIComponent(id)}/log?before=${first}`,
          );
          const now = latest.current;
          // The page was read anew in the meantime.
          if ((now.log[0]?.seq ?? now.seq + 1) !== first) return;
          put({ ...now, log: [...page.log, ...now.log], more: page.more && page.log.length > 0 });
          found = page.log.some(show);
        }
      } finally {
        setLoading(false);
      }
    },
    [id, api, put],
  );
  return { feed, problem, loading, older, read: useCallback(() => read.current(), []) };
}

/** What is being written to a team. It outlives a reload of the app. */
export type TeamDraft = { to: string; text: string; answers: Record<string, string> };
const DRAFT = "harbor.mobile.team-draft.";
export function useTeamDraft(id: string) {
  const [draft, setDraft] = useState<TeamDraft>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(DRAFT + id) || "null");
      if (saved) return saved;
    } catch {}
    return { to: "all", text: "", answers: {} };
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT + id, JSON.stringify(draft));
    } catch {}
  }, [id, draft]);
  return [draft, setDraft] as const;
}

/** The phone is no longer connected: nothing of the teams stays on it. */
export function forgetTeams() {
  try {
    for (const key of Object.keys(sessionStorage))
      if (key.startsWith(DRAFT)) sessionStorage.removeItem(key);
  } catch {}
}
