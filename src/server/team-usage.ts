import type { AgentProvider } from "../shared/agent-provider.js";
import type { AccountQuota } from "../shared/host-insights.js";
import type { LimitReading, LimitWindow, TeamUsage } from "./team-ports.js";

/**
 * How much of its plan an AI has left on a server. Turns report it by
 * themselves; Harbor asks the account only when nothing fresh is known.
 */

/** Older than this: ask again. */
const FRESH_MS = 2 * 60_000;
/** Older than this, a value says how much was left at most, not how much is.
 * A refusal without a reset time holds as long. */
const OLD_MS = 15 * 60_000;
/** A server that does not answer must not hold up a turn. */
const PATIENCE_MS = 20_000;
const HOUR_MS = 3_600_000;
/** What a single model has to itself is no window of the provider: used up, it
 * would stop every member for days, whichever model they use. A turn that needs
 * this model is refused by the service, and that is tried again after a while. */
type SharedWindow = LimitWindow & { kind: Exclude<LimitWindow["kind"], "model-week"> };
const isShared = (w: LimitWindow): w is SharedWindow => w.kind !== "model-week";
/** When a window without a reset time is over at the latest. */
const lengths: Record<SharedWindow["kind"], number> = {
  session: 5 * HOUR_MS,
  week: 7 * 24 * HOUR_MS,
  other: 31 * 24 * HOUR_MS,
};

type Known = {
  windows: Map<SharedWindow["kind"], SharedWindow & { at: number }>;
  refused?: { at: number; until: number };
  /** The newest value of any kind. */
  at: number;
};

/**
 * The label is the only sign of what a window limits: "5시간 한도",
 * "7일 한도", "7일 Fable 한도", "GPT-5 Spark 7일 한도", "Gemini · 5시간".
 * Those of single models are left out. A name in front means one as well,
 * unless every window has such a name: then it is only what the plan is called.
 */
function accountWindows(quota: AccountQuota): SharedWindow[] {
  const all = [...(quota.session ? [quota.session] : []), ...quota.windows].map((w) => {
    const [, before = "", count, unit, after = ""] = /^(.*?)(?: ·)? ?(\d+)(시간|일) ?(.*?) ?(?:한도)?$/.exec(w.label) || [];
    const hours = Number(count) * (unit === "일" ? 24 : 1);
    return {
      single: !!after,
      everyday: !before || /^(?:codex|gemini)$/i.test(before),
      window: {
        kind: hours <= 24 ? ("session" as const) : hours >= 144 && hours <= 192 ? ("week" as const) : ("other" as const),
        left: w.remaining,
        ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
      },
    };
  });
  const shared = all.filter((w) => !w.single);
  const everyday = shared.filter((w) => w.everyday);
  return (everyday.length ? everyday : shared).map((w) => w.window);
}

export function createTeamUsage(deps: {
  /** Codex and Claude of this server, as the usage panel reads them. */
  quota(hostId: string): Promise<AccountQuota[]>;
  agy?(hostId: string): Promise<AccountQuota>;
  now?(): number;
}): TeamUsage {
  const now = deps.now ?? Date.now;
  const known = new Map<string, Known>();
  const asked = new Map<string, number>();
  const asking = new Map<string, Promise<void>>();
  const keyOf = (hostId: string, provider: AgentProvider) => `${provider} ${hostId}`;

  const learn = (hostId: string, provider: AgentProvider, windows: SharedWindow[], at: number) => {
    const key = keyOf(hostId, provider);
    const entry: Known = known.get(key) ?? { windows: new Map(), at };
    known.set(key, entry);
    entry.at = Math.max(entry.at, at);
    // Of several windows of one kind the tightest one decides: it comes last.
    for (const w of [...windows].sort((a, b) => b.left - a.left)) {
      const old = entry.windows.get(w.kind);
      if (!old || old.at <= at) entry.windows.set(w.kind, { ...w, at });
    }
    return entry;
  };
  const alive = (entry: Known, t: number) =>
    [...entry.windows.values()].filter((w) => t < (w.resetsAt ?? w.at + lengths[w.kind]));

  const view = (hostId: string, provider: AgentProvider): LimitReading | undefined => {
    const entry = known.get(keyOf(hostId, provider));
    if (!entry) return undefined;
    const t = now();
    const windows = alive(entry, t);
    const reached = !!entry.refused && t < entry.refused.until;
    return {
      provider,
      hostId,
      state: reached ? "reached" : windows.some((w) => t - w.at < OLD_MS) ? "open" : "unknown",
      windows: windows.map(({ at: _, ...w }) => w),
      at: entry.at,
    };
  };

  /** Every window has to be fresh: a turn may report only some of them. */
  const fresh = (hostId: string, provider: AgentProvider) => {
    const entry = known.get(keyOf(hostId, provider));
    if (!entry) return false;
    const t = now();
    if (entry.refused && t < entry.refused.until) return t - entry.refused.at < FRESH_MS;
    const windows = alive(entry, t);
    return windows.length > 0 && windows.every((w) => t - w.at < FRESH_MS);
  };

  /** One read at a time for a server, and none sooner than every two minutes
   * when it brings nothing. */
  const ask = (hostId: string, provider: AgentProvider): Promise<void> => {
    const agy = provider === "antigravity";
    if (agy && !deps.agy) return Promise.resolve();
    const key = keyOf(hostId, agy ? provider : "claude");
    const running = asking.get(key);
    if (running) return running;
    if (now() - (asked.get(key) ?? -Infinity) < FRESH_MS) return Promise.resolve();
    asked.set(key, now());
    const task = (async () => {
      for (const quota of agy ? [await deps.agy!(hostId)] : await deps.quota(hostId)) {
        const windows = accountWindows(quota);
        if (!windows.length) continue;
        const entry = learn(hostId, quota.provider, windows, quota.updatedAt);
        // The limit was raised or reset early.
        if (entry.refused && quota.updatedAt > entry.refused.at && windows.every((w) => w.left > 1)) entry.refused = undefined;
      }
    })()
      .catch(() => {})
      .finally(() => asking.delete(key));
    asking.set(key, task);
    return task;
  };

  return {
    known: view,
    async read(hostId, provider) {
      if (!fresh(hostId, provider)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const patience = new Promise<void>((done) => {
          timer = setTimeout(done, PATIENCE_MS);
        });
        await Promise.race([ask(hostId, provider), patience]);
        clearTimeout(timer);
      }
      return view(hostId, provider) ?? { provider, hostId, state: "unknown", windows: [], at: now() };
    },
    observe({ hostId, provider, state, windows, at }) {
      if (state === "unknown" && !windows.length) return;
      const shared = windows.filter(isShared);
      const entry = learn(hostId, provider, shared, at);
      if (state === "reached") {
        const resets = shared.filter((w) => w.left <= 1 && w.resetsAt).map((w) => w.resetsAt!);
        entry.refused = { at, until: resets.length ? Math.max(...resets) : at + OLD_MS };
      } else if (state === "open" && entry.refused && at >= entry.refused.at) entry.refused = undefined;
    },
  };
}
