import type { Debate } from "../shared/debate";

const same = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** The room polls every second while it runs and every few seconds after.
 * Keep the previous objects wherever the new copy says the same, so memoized
 * messages do not render again for a status line or an unchanged poll. */
export function keepDebate(previous: Debate | undefined, next: Debate): Debate {
  if (!previous || previous.id !== next.id) return next;
  if (same(previous, next)) return previous;
  const old = new Map(previous.messages.map((m) => [m.id, m]));
  const messages = next.messages.map((m) => {
    const kept = old.get(m.id);
    return kept && same(kept, m) ? kept : m;
  });
  return {
    ...next,
    participants: same(previous.participants, next.participants)
      ? previous.participants
      : next.participants,
    moderator: same(previous.moderator, next.moderator)
      ? previous.moderator
      : next.moderator,
    messages:
      messages.length === previous.messages.length &&
      messages.every((m, i) => m === previous.messages[i])
        ? previous.messages
        : messages,
  };
}
