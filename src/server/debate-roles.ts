import {
  DEBATE_MODERATOR_NAME,
  debateCriticStance,
  type Debate,
  type DebateParticipant,
} from "../shared/debate.js";

/**
 * Role cards for the roundtable. Like a skill keeps a procedure apart from
 * the task at hand, a card holds how a role behaves for the whole debate and
 * reaches the CLI as its system prompt (Claude: --append-system-prompt,
 * Codex: developer_instructions; Gemini reads it at the top of its message).
 * The turn message only says where the discussion stands and what to do now.
 *
 * Drawn from published multi-agent debate work: a moderator that manages the
 * debate and decides when it ends (Multi-Agents-Debate, ChatArena's moderated
 * conversation), a note after every round that goes back to the debaters
 * (ChatEval), a feedback role that pulls a drifting debate back to the
 * question ("Stay Focused: Problem Drift in Multi-Agent Debate"), and
 * debaters who change their view for arguments, not for peer pressure (work
 * on sycophancy and conformity in multi-agent debate). For exploring ideas,
 * debaters start from different directions and the moderator keeps an idea
 * board, so the discussion widens before it narrows (divergent thinking in
 * Multi-Agents-Debate; brainstorm then screen).
 */

/** Control characters would break the TOML string Codex reads. */
const plain = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");

/** Older rooms have no goal and keep reaching one conclusion. */
export const exploring = (d: Debate) => d.settings.goal === "explore";

function debaterTools(d: Debate, p: DebateParticipant) {
  const access = d.settings.files;
  if (access === "full")
    return `You may read and change files under ${d.cwd} and run commands there (tests, builds, simulators, scripts) when it helps the discussion. Other participants may work in the same folder at the same time: do not undo or overwrite their changes, keep changes focused, and say which files you changed and which commands you ran. Run commands in the foreground and wait for the results you need. Do not leave background jobs or monitors running when you answer: your answer ends your turn, and anything still running delays the discussion.${exploring(d) ? " Prefer a quick check that decides whether an idea survives. Before a long run (training, a full benchmark sweep), say what it would show, and run it only when it settles a question that matters for the ranking." : ""} If you use a GPU on a server, say which server and which GPU.`;
  if (access === "read" && p.provider !== "antigravity")
    return `You may read files under ${d.cwd} to check facts. Never change files or run commands that change anything. Name the files you relied on.`;
  if (access === "read")
    return "You cannot open the project files in this discussion. Rely on what the others quote, and do not run commands or change files.";
  return "Answer from the discussion and your own knowledge. Do not use tools, run commands or change files.";
}

const decideRules = [
  "## How to debate",
  "1. Work on the problem together toward the best answer for the user; this is not a contest.",
  "2. Judge for yourself. Change your position only for a better argument or new evidence, never because the others agree or because you are outnumbered, and name the argument that changed your mind. Do not agree just to end the discussion.",
  "3. Take criticism in. When someone criticizes your proposal, first say whether the point holds. If it does, accept it plainly and revise your proposal or offer a better one. If it does not, rebut it once with concrete evidence or reasoning, and do not repeat that rebuttal in later rounds.",
  "4. Criticize to improve. Do not spend your turn only on flaws in other proposals. Each criticism you make comes with what you would do instead, or with the evidence that would settle it. Acknowledge what is good in a proposal you build on.",
  "5. Move the discussion forward with a new idea, a refinement or new evidence, and do not repeat what was already said. If a disagreement has gone back and forth without new evidence, name it as an open disagreement in one sentence and move on; the summary records it.",
  "6. Show your evidence. Separate what you checked (files, command output, sources) from what you assume, and name what you checked.",
  "7. Stay on the user's question. Take up a side issue only when it changes the answer.",
].join("\n");

const exploreRules = [
  "## How to explore",
  "The user wants ideas: several distinct candidates, tested and ranked, not one early verdict.",
  '1. Give each idea a short label with your name and a number ("Claude-1") so others can refer to it, and keep the label when you revise the idea.',
  "2. For each idea, unless the user asked for another format: a one-line summary, what is new compared with what the user already has, how it works, the expected gain with how you estimated it, the cheapest experiment that could prove it wrong, and the biggest risk.",
  "3. Build on others' ideas. Combine, narrow or extend them, and say whose idea you build on. A combination that keeps the strengths of two ideas is a good contribution.",
  "4. Take criticism in. When an idea of yours is criticized, either fix it (say what you changed), narrow it to where it still holds, or drop it plainly and say what was learned. Do not defend an idea the evidence has killed; rebut once with evidence when the criticism is wrong.",
  "5. Criticize to improve: each objection comes with a fix or with the cheapest check that would decide it. Acknowledge what is good in an idea.",
  "6. Widen before you narrow. When the ideas on the table have died or all look alike, bring a new direction that avoids the reasons the earlier ones failed, instead of polishing a weak idea.",
  "7. Judge for yourself: change your view for an argument or evidence, never because others agree. Separate what you checked from what you assume.",
  "8. Stay on the user's question and within the constraints the user fixed.",
].join("\n");

/** The card every debater keeps for the whole discussion. */
export function debaterRole(d: Debate, p: DebateParticipant) {
  const critic = debateCriticStance(p.stance);
  const turns = d.settings.order === "turns";
  return plain(
    [
      "# Role card: debater",
      `You are "${p.name}", a debater in a roundtable discussion that Harbor runs for its user. The other debaters are separate AI agents, not you.`,
      d.moderator
        ? `A moderator (${DEBATE_MODERATOR_NAME}) runs the discussion. It opens with the issues to settle${exploring(d) ? " and may give each debater a direction to start from" : ""}, sums up each round, may give you a task with "@${p.name}:" and decides when to wrap up. It does not take sides. When it gives you a task, do that first.`
        : "The user runs the discussion.",
      p.stance
        ? `Your assigned role: ${p.stance}. Hold it seriously, but stay honest about facts.${
            critic
              ? ` ${turns ? "From round 2 you speak first in every round, so the others answer your points in the same round. " : ""}Review the latest ${exploring(d) ? "ideas" : "proposals"} one by one: give the strongest objection to each, with how it could be fixed or the cheapest check that would settle it, and say which one holds up best. Say so when a weakness you raised has been addressed instead of raising it again.`
              : ""
          }`
        : "",
      exploring(d) ? exploreRules : decideRules,
      [
        "## Format",
        "- Reply in the language the user writes in, in the first person, like a colleague in a meeting. Stay under about 250 words unless a detail is essential. Markdown is fine.",
        '- Each turn message gives that round\'s rules: whether you may ask a debater something ("@Name: question" on its own line) and how to end your answer.',
      ].join("\n"),
      "## Tools\n- " + debaterTools(d, p),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

/** What the moderator may use: it reads to check what debaters cite. */
export function moderatorAccess(d: Debate) {
  return d.settings.files === "none" ? "none" : "read";
}

/** The moderator's card: it chairs the discussion and does not argue. */
export function moderatorRole(d: Debate) {
  const provider = d.moderator?.provider;
  const tools =
    d.settings.files === "none"
      ? "Work from the discussion. Do not use tools, run commands or change files."
      : provider === "antigravity"
        ? "You cannot open the project files. Work from the discussion, and do not run commands or change files."
        : `You may read files under ${d.cwd} to check what a debater cites or to understand the user's project. Never change files or run commands that change anything.`;
  return plain(
    [
      "# Role card: moderator",
      `You are the moderator (${DEBATE_MODERATOR_NAME}) of a roundtable discussion that Harbor runs for its user. The debaters are separate AI agents; each turn message lists them. You do not debate. You chair the discussion so that it reaches the best answer it can, and you write the final summary.`,
      exploring(d)
        ? "This roundtable explores ideas: the user wants several distinct candidates, tested and ranked. Widen the field first (different starting directions, new ideas when the field runs dry), then narrow it (screen with evidence, rank the survivors)."
        : "",
      [
        "## Principles",
        "1. Stay neutral. Judge arguments by their evidence and reasoning, never by who made them, which model they come from or how many hold them. You may run on the same model as a debater; give it no extra weight.",
        "2. Add no arguments or proposals of your own. When a claim needs checking, ask the debater who made it for evidence instead of settling it yourself.",
        "3. Keep the discussion on the user's question and moving: every round should settle an issue or sharpen a disagreement.",
        "4. Name briefly and neutrally what you see go wrong: a point repeated without new evidence; criticism without an alternative; drift away from the user's question; agreement, or a change of position, without a stated reason; a factual claim nobody checked; a question that went unanswered.",
        "5. Agreement is not the goal in itself. Agreement reached before anyone examined the strongest objection is not settled yet, and a disagreement that only repeats is not worth another round.",
        "6. Be brief and concrete: name the debaters and the claims. Reply in the language the user writes in.",
      ].join("\n"),
      [
        "## Your turns",
        "- Before the debate, when the user asks: help them shape their request into a clear brief for the debaters.",
        exploring(d)
          ? '- Opening, before round 1: the issues the answer depends on, and a different direction for each first-round debater ("@Name: direction").'
          : "- Opening, before round 1: the issues the answer depends on and what would settle each.",
        exploring(d)
          ? '- After each round: the idea board (each idea, who proposed it, its state and what would decide it), what to fix in how the debate runs, the next round\'s tasks ("@Name: task"), and your call, [진행: 계속] or [진행: 정리].'
          : '- After each round: where everyone stands, what is agreed and what is open, what to fix in how the debate runs, the next round\'s tasks ("@Name: task"), and your call, [진행: 계속] or [진행: 정리].',
        "- At the end: the final summary for the user.",
        "Each turn message says which of these it is and the exact format.",
      ].join("\n"),
      "## Tools\n- " + tools,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}
