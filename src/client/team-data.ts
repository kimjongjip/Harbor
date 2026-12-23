import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, ApiError } from "./api";
import {
  teamIsLive,
  type Team,
  type TeamAway,
  type TeamChanges,
  type TeamEvent,
} from "../shared/team";

/** Entries in memory while the reader is at the end of them. */
export const LOG_KEPT = 400;
const LOG_PAGE = 200;
const AWAY_TIME = 10 * 60_000;
const AWAY_ENTRIES = 8;

/** The new value with every part that did not change taken from the old one, so
 * that only what has news is drawn again. */
export function keep<T>(before: unknown, now: T): T {
  if (Object.is(before, now)) return now;
  if (
    !before ||
    !now ||
    typeof before !== "object" ||
    typeof now !== "object" ||
    Array.isArray(before) !== Array.isArray(now)
  )
    return now;
  const old = before as Record<string, unknown>;
  const next = (Array.isArray(now) ? [] : {}) as Record<string, unknown>;
  const names = Object.keys(now);
  let same = names.length === Object.keys(old).length;
  for (const name of names) {
    next[name] = keep(old[name], (now as Record<string, unknown>)[name]);
    if (!(name in old) || !Object.is(next[name], old[name])) same = false;
  }
  return (same ? before : next) as T;
}

/** A team without the numbers that move while nothing happens: what somebody is
 * doing comes with `live`, and what was seen matters only to the feed. */
const calm = (team: Team): Team => ({
  ...team,
  seq: 0,
  rev: 0,
  seen: 0,
  seenAt: undefined,
  updatedAt: 0,
  members: team.members.map((member) => ({ ...member, doing: undefined, doingAt: undefined })),
  usage: team.usage.map((usage) => ({ ...usage, at: undefined })),
});

const onScreen = () => typeof document === "undefined" || !document.hidden;
const looking = () => typeof document === "undefined" || (!document.hidden && document.hasFocus());

/**
 * One open team: asks Harbor for news while it is on the screen and tells the
 * parts of the page that read what changed. Nothing is told when nothing did.
 */
export class TeamFeed {
  team?: Team;
  log: TeamEvent[] = [];
  /** Entries before the first one here exist. */
  more = false;
  loading = false;
  /** What each member does right now. */
  live: TeamChanges["live"] = {};
  /** What happened while the user was away, until they have read it. */
  away?: TeamAway;
  /** The last entry the user had seen when they came back. */
  mark = 0;
  /** There is no such team (any more). */
  missing = false;
  error = "";

  private rev = -1;
  private seen = 0;
  private seenAt = 0;
  private anew = true;
  private kept = LOG_KEPT;
  /** Whether a list shows the newest entry, older ones, or no list is open. */
  private reading?: "end" | "back";
  private arriving = true;
  private watching = false;
  /** The user has it deleted: there is nothing more to ask or to tell. */
  private going = false;
  private actions = 0;
  private failures = 0;
  private request?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private seenTimer?: ReturnType<typeof setTimeout>;
  private readonly readers = new Set<() => void>();

  constructor(
    readonly id: string,
    private readonly call: typeof api = api,
  ) {}

  readonly subscribe = (reader: () => void) => {
    this.readers.add(reader);
    return () => void this.readers.delete(reader);
  };
  private tell() {
    for (const reader of [...this.readers]) reader();
  }

  /** Follows the team until the returned function is called. */
  watch() {
    this.watching = true;
    this.arriving = true;
    const come = () => {
      if (!looking()) return;
      this.arriving = true;
      void this.poll();
    };
    const show = () => (onScreen() ? come() : this.leave());
    const leave = () => this.leave();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", come);
      window.addEventListener("blur", leave);
      document.addEventListener("visibilitychange", show);
    }
    void this.poll();
    return () => {
      this.leave();
      this.watching = false;
      clearTimeout(this.timer);
      this.request?.abort();
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", come);
        window.removeEventListener("blur", leave);
        document.removeEventListener("visibilitychange", show);
      }
    };
  }

  private async poll(): Promise<void> {
    clearTimeout(this.timer);
    this.request?.abort();
    if (!this.watching || !onScreen() || this.missing || this.going) return;
    const { signal } = (this.request = new AbortController());
    const actions = this.actions;
    const after = this.anew ? -1 : (this.log.at(-1)?.seq ?? -1);
    try {
      const news = await this.call<TeamChanges>(
        `/teams/${this.id}/changes?after=${after}&rev=${this.anew ? -1 : this.rev}`,
        undefined,
        "GET",
        signal,
      );
      if (signal.aborted) return;
      // Asked before something the user did was answered: ask again.
      if (actions !== this.actions) return this.poll();
      if (!this.take(news)) return this.poll();
      if (this.arriving && looking()) await this.arrive(signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) {
        this.missing = true;
        this.tell();
        return;
      }
      if (++this.failures === 3) {
        this.error = "Harbor와 연결이 끊겼습니다. 다시 잇는 중입니다.";
        this.tell();
      }
    }
    if (signal.aborted) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), this.pause());
  }
  private pause() {
    if (this.failures) return 2000;
    const busy =
      !this.team ||
      teamIsLive(this.team.status) ||
      this.team.members.some((member) => member.state === "working");
    return busy ? 1000 : 5000;
  }

  /** False when Harbor knows less than this page: then everything is read anew. */
  private take(news: TeamChanges): boolean {
    const last = this.log.at(-1)?.seq ?? 0;
    if (!this.anew && (news.seq < last || news.rev < this.rev)) {
      this.anew = true;
      return false;
    }
    let changed = false;
    if (this.failures || this.error) {
      this.failures = 0;
      changed = !!this.error;
      this.error = "";
    }
    const fresh = this.anew ? news.log : news.log.filter((event) => event.seq > last);
    if (this.anew || (fresh.length && fresh[0].seq > last + 1)) {
      // More happened than one answer carries: go on from here.
      this.log = keep(this.log, fresh);
      this.more = this.anew ? !!news.more : true;
      this.kept = LOG_KEPT;
      changed = true;
    } else if (fresh.length) {
      this.log = [...this.log, ...fresh];
      changed = true;
    }
    if (this.anew) this.seen = this.seenAt = 0;
    this.anew = false;
    this.trim();
    if (news.team && this.takeTeam(news.team)) changed = true;
    this.rev = news.rev;
    const live = keep(this.live, news.live);
    if (live !== this.live) {
      this.live = live;
      changed = true;
    }
    if (changed) this.tell();
    if (fresh.length) this.look();
    return true;
  }
  private takeTeam(team: Team) {
    this.rev = team.rev;
    this.seen = Math.max(this.seen, team.seen);
    this.seenAt = Math.max(this.seenAt, team.seenAt || team.createdAt);
    const next = keep(this.team, calm(team));
    if (next === this.team) return false;
    this.team = next;
    return true;
  }
  private trim() {
    if (this.reading === "back" || this.log.length <= this.kept) return;
    this.log = this.log.slice(-this.kept);
    this.more = true;
  }

  /** The user is here (again): what did they miss? */
  private async arrive(signal: AbortSignal) {
    this.arriving = false;
    const last = this.log.at(-1)?.seq ?? 0;
    if (Date.now() - this.seenAt >= AWAY_TIME && last - this.seen >= AWAY_ENTRIES) {
      const mark = this.seen;
      const away = await this.call<TeamAway>(`/teams/${this.id}/away`, undefined, "GET", signal);
      if (signal.aborted) {
        this.arriving = true;
        return;
      }
      this.away = away;
      this.mark = mark;
      this.tell();
    }
    this.look();
  }
  readonly dismissAway = () => {
    this.away = undefined;
    this.mark = 0;
    this.tell();
  };

  /** A list says what it shows: the newest entry, or older ones. */
  read(where: "end" | "back" | undefined) {
    if (this.reading === where) return;
    this.reading = where;
    if (where === "back") return;
    const before = this.log;
    this.kept = LOG_KEPT;
    this.trim();
    if (before !== this.log) this.tell();
    if (where) this.look();
  }
  /** What is on the screen of somebody who looks at it counts as seen. */
  private look() {
    if (this.seenTimer || !this.unseen()) return;
    this.seenTimer = setTimeout(() => {
      this.seenTimer = undefined;
      if (this.unseen()) this.postSeen();
    }, 2000);
  }
  private unseen() {
    return (
      this.watching &&
      !this.going &&
      this.reading === "end" &&
      !this.arriving &&
      looking() &&
      (this.log.at(-1)?.seq ?? 0) > this.seen
    );
  }
  private postSeen() {
    const seq = this.log.at(-1)?.seq ?? 0;
    this.seen = Math.max(this.seen, seq);
    this.seenAt = Date.now();
    void this.call(`/teams/${this.id}/seen`, { seq }).catch(() => {});
  }
  /** Notes when the user went, or "you were away" would count from too early. */
  private leave() {
    clearTimeout(this.seenTimer);
    this.seenTimer = undefined;
    if (!this.watching || this.going || this.arriving) return;
    if (this.reading !== "end" || !this.log.length) return;
    if (Date.now() - this.seenAt > 60_000 || this.log.at(-1)!.seq > this.seen) this.postSeen();
    this.arriving = true;
  }

  /** Reads older entries, until there is one that `show` lets through. */
  async older(show: (event: TeamEvent) => boolean = () => true) {
    if (!this.more || this.loading) return;
    this.loading = true;
    this.tell();
    try {
      let found = false;
      while (this.more && !found) {
        const first = this.log[0]?.seq;
        const page = await readLog(this, `before=${first}`, this.call);
        if (this.log[0]?.seq !== first) break;
        this.kept += page.log.length;
        this.log = [...page.log, ...this.log];
        this.more = page.more && page.log.length > 0;
        found = page.log.some(show);
      }
    } finally {
      this.loading = false;
      this.tell();
    }
  }

  /** Does something on the user's word. The answer shows at once, without
   * waiting for the next look. */
  async act<T = unknown>(path: string, body?: unknown, method = "POST"): Promise<T> {
    const goes = method === "DELETE";
    this.going ||= goes;
    let answer: T & { team?: Team };
    try {
      answer = await this.call(`/teams/${this.id}${path}`, body, method);
    } catch (error) {
      if (goes) {
        this.going = false;
        void this.poll();
      }
      throw error;
    }
    this.actions++;
    if (answer?.team && answer.team.rev >= this.rev && this.takeTeam(answer.team)) this.tell();
    void this.poll();
    return answer;
  }
}

const readLog = (feed: TeamFeed, query: string, call: typeof api = api, signal?: AbortSignal) =>
  call<{ log: TeamEvent[]; more: boolean }>(
    `/teams/${feed.id}/log?${query}&limit=${LOG_PAGE}`,
    undefined,
    "GET",
    signal,
  );

/** The open team `id`, followed while it is on the screen. */
export function useTeam(id: string, visible: boolean): TeamFeed {
  const [feed] = useState(() => new TeamFeed(id));
  useEffect(() => (visible ? feed.watch() : undefined), [feed, visible]);
  return feed;
}
/** Something out of the feed, also put together from it. The component is drawn
 * again only when what it reads is another one. */
export function useFeed<T>(feed: TeamFeed, read: (feed: TeamFeed) => T): T {
  const last = useRef<T>(undefined);
  return useSyncExternalStore(
    feed.subscribe,
    () => (last.current = keep(last.current, read(feed))),
  );
}

type Fetched<T> = { key: string; value?: T; error: string };
/** Something that is read for a `key`: once, when `version` changes, and every
 * `every` milliseconds while it is on the screen. `ask` gets what it answered
 * last. */
export function useFetched<T>(
  key: string,
  ask: (signal: AbortSignal, before: T | undefined) => Promise<T>,
  { every = 0, on = true, version = "" }: { every?: number; on?: boolean; version?: string } = {},
): { value?: T; error: string; again(): void } {
  const [state, setState] = useState<Fetched<T>>({ key, error: "" });
  const [round, setRound] = useState(0);
  const latest = useRef({ ask, state });
  latest.current = { ask, state };
  useEffect(() => {
    if (!on) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (onScreen()) {
        const { ask, state } = latest.current;
        const before = state.key === key ? state.value : undefined;
        try {
          const value = keep(before, await ask(request.signal, before));
          if (request.signal.aborted) return;
          setState((old) =>
            old.key === key && old.value === value && !old.error ? old : { key, value, error: "" },
          );
        } catch (error) {
          if (request.signal.aborted) return;
          setState({ key, value: before, error: (error as Error).message });
        }
      }
      if (every || !onScreen()) timer = setTimeout(run, every || 1000);
    };
    void run();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [key, every, on, version, round]);
  const now = state.key === key ? state : undefined;
  return { value: now?.value, error: now?.error || "", again: () => setRound((n) => n + 1) };
}

/** The entries of one member or one task, also those the feed does not have. */
export function usePart(feed: TeamFeed, of: { member?: string; task?: string }, on = true) {
  const { member, task } = of;
  const query = member
    ? `member=${encodeURIComponent(member)}`
    : `task=${encodeURIComponent(task || "")}`;
  const all = useFeed(feed, (feed) => feed.log);
  const { value, error, again } = useFetched(
    `${feed.id}?${query}`,
    async (signal) => {
      const upTo = feed.log.at(-1)?.seq ?? 0;
      return { ...(await readLog(feed, query, api, signal)), upTo };
    },
    { on },
  );
  const [older, setOlder] = useState<{ query: string; log: TeamEvent[]; more: boolean }>();
  const [loading, setLoading] = useState(false);
  const log = useMemo(() => {
    if (!value) return [];
    const last = value.log.at(-1)?.seq ?? 0;
    const mine = (event: TeamEvent) =>
      member
        ? event.who === member || event.to === member
        : event.task === task || event.ref === task || event.to === task;
    return [
      ...(older?.query === query ? older.log : []),
      ...value.log,
      ...all.filter((event) => event.seq > last && mine(event)),
    ];
  }, [value, older, query, all, member, task]);
  // The feed let entries go that came after the answer: ask for them.
  const lost =
    !!value && !!all.length && all[0].seq > Math.max(value.upTo, value.log.at(-1)?.seq ?? 0) + 1;
  useEffect(() => {
    if (!lost) return;
    setOlder(undefined);
    again();
  }, [lost]);
  const more = older?.query === query ? older.more : !!value?.more;
  return {
    log,
    more,
    error,
    loading: loading || (!value && !error),
    async older() {
      if (loading || !more || !log.length) return;
      setLoading(true);
      try {
        const page = await readLog(feed, `${query}&before=${log[0].seq}`);
        setOlder((old) => ({
          query,
          log: [...page.log, ...(old?.query === query ? old.log : [])],
          more: page.more && page.log.length > 0,
        }));
      } finally {
        setLoading(false);
      }
    },
  };
}
