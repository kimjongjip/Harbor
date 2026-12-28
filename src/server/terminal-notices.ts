import { plainLine } from "../shared/answer-markdown.js";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { TerminalNotice } from "../shared/notices.js";

/** Parse attention OSCs as they arrive, including split sequences; never replay alerts. */
export type RebootOutcome = "opening" | "ready" | "failed";
export type TeamNoticeKind = "question" | "done" | "stopped";
const teamNews: Record<TeamNoticeKind, string> = {
  question: "답을 기다립니다.",
  done: "팀이 끝났습니다.",
  stopped: "팀이 멈췄습니다.",
};
export class TerminalNotices extends EventEmitter {
  private parsers = new Map<
    string,
    {
      mode: "text" | "escape" | "osc" | "oscEscape";
      text: string;
      overflow: boolean;
    }
  >();
  private notices: TerminalNotice[] = [];
  /** Asked before a CLI's own notice is shown: whether to pass it over. */
  constructor(
    private readonly skip: (
      terminalId: string,
    ) => boolean | Promise<boolean> = () => false,
  ) {
    super();
  }
  private recovery = new Map<string, Map<string, RebootOutcome>>();
  reboot(
    hostId: string,
    hostName: string,
    boot: string,
    terminalId: string,
    outcome: RebootOutcome,
  ) {
    const id = "reboot-" + hostId + "-" + boot;
    for (const group of this.recovery.keys())
      if (!this.notices.some((n) => n.id === group))
        this.recovery.delete(group);
    const tabs = this.recovery.get(id) || new Map<string, RebootOutcome>();
    if (tabs.get(terminalId) === outcome) return;
    tabs.set(terminalId, outcome);
    this.recovery.set(id, tabs);
    const outcomes = [...tabs.values()];
    const restored = outcomes.filter((v) => v === "ready").length;
    const failed = outcomes.filter((v) => v === "failed").length;
    const opening = tabs.size - restored - failed;
    const body = [
      restored && `대화 ${restored}개를 복구했습니다.`,
      opening && `대화 ${opening}개를 복구하는 중입니다.`,
      failed && `${failed}개 탭은 대화 기록을 확인해 주세요.`,
    ]
      .filter(Boolean)
      .join(" ");
    const notice = this.notices.find((n) => n.id === id);
    if (notice) notice.body = body;
    else
      this.notices = [
        {
          id,
          title: hostName + " 서버 재부팅",
          body,
          terminalId,
          at: Date.now(),
          read: false,
        },
        ...this.notices,
      ].slice(0, 100);
    this.emit("change");
  }
  /** One notice a night for the CLI updates; new outcomes mark it unread. */
  cliUpdate(night: string, terminalId: string, body: string) {
    const id = "cli-update-" + night;
    const notice = this.notices.find((n) => n.id === id);
    if (notice) {
      if (notice.body === body) return;
      notice.body = body;
      notice.terminalId = terminalId;
      notice.at = Date.now();
      notice.read = false;
      this.notices = [notice, ...this.notices.filter((n) => n !== notice)];
    } else
      this.notices = [
        {
          id,
          title: "CLI 업데이트",
          body,
          terminalId,
          at: Date.now(),
          read: false,
        },
        ...this.notices,
      ].slice(0, 100);
    this.emit("change");
  }
  /** One notice a team: the last thing the user has to know about it. */
  team(teamId: string, title: string, kind: TeamNoticeKind) {
    const id = "team-" + teamId;
    this.notices = [
      {
        id,
        terminalId: "",
        teamId,
        title,
        body: teamNews[kind],
        at: Date.now(),
        read: false,
      },
      ...this.notices.filter((n) => n.id !== id),
    ].slice(0, 100);
    this.emit("change");
  }
  /** Follows the teams as they are now: one whose news the user has seen or
   * whose question is answered, on any device, has no unread notice, and a
   * deleted one has none at all. */
  followTeams(teams: { id: string; title: string; unseen: number; asking: unknown[] }[]) {
    const known = new Map(teams.map((team) => [team.id, team]));
    const kept = this.notices.filter((n) => !n.teamId || known.has(n.teamId));
    let changed = kept.length !== this.notices.length;
    this.notices = kept;
    for (const notice of kept) {
      const team = notice.teamId && known.get(notice.teamId);
      if (!team) continue;
      const read =
        notice.read ||
        !team.unseen ||
        (notice.body === teamNews.question && !team.asking.length);
      if (read === notice.read && team.title === notice.title) continue;
      notice.read = read;
      notice.title = team.title;
      changed = true;
    }
    if (changed) this.emit("change");
  }
  list() {
    return this.notices.map((n) => ({ ...n }));
  }
  append(id: string, title: string, data: string) {
    let parser = this.parsers.get(id);
    if (!parser) {
      parser = { mode: "text", text: "", overflow: false };
      this.parsers.set(id, parser);
    }
    const finish = () => {
      if (!parser!.overflow) {
        const text = parser!.text;
        if (text.startsWith("9;") && !text.startsWith("9;4;"))
          this.push(id, title, text.slice(2));
        else if (text.startsWith("777;notify;"))
          this.push(id, title, text.slice(11).replaceAll(";", " · "));
      }
      parser!.text = "";
      parser!.overflow = false;
      parser!.mode = "text";
    };
    for (const c of data) {
      if (parser.mode === "text") {
        if (c === "\x1b") parser.mode = "escape";
        else if (c === "\x07")
          this.push(
            id,
            title,
            "확인이 필요합니다.",
          );
      } else if (parser.mode === "escape") {
        parser.mode = c === "]" ? "osc" : c === "\x1b" ? "escape" : "text";
      } else if (parser.mode === "oscEscape") {
        if (c === "\\") finish();
        else {
          parser.mode = "osc";
          parser.overflow = true;
        }
      } else if (c === "\x07") finish();
      else if (c === "\x1b") parser.mode = "oscEscape";
      else if (!parser.overflow) {
        parser.text += c;
        if (parser.text.length > 2000) {
          parser.overflow = true;
          parser.text = "";
        }
      }
    }
  }
  private push(terminalId: string, title: string, value: string) {
    const body = plainLine(value.replace(/[\x00-\x1f\x7f]/g, " ")).slice(
      0,
      1000,
    );
    if (!body) return;
    const skip = this.skip(terminalId);
    if (skip === false) this.add(terminalId, title, body);
    else if (skip !== true)
      void skip.then((passed) => {
        if (!passed) this.add(terminalId, title, body);
      });
  }
  private add(terminalId: string, title: string, body: string) {
    const at = Date.now();
    if (
      this.notices.some(
        (n) =>
          n.terminalId === terminalId && n.body === body && at - n.at < 5000,
      )
    )
      return;
    this.notices.unshift({
      id: randomUUID(),
      terminalId,
      title,
      body,
      at,
      read: false,
    });
    this.notices = this.notices.slice(0, 100);
    this.emit("change");
  }
  /** Those of one terminal or team; without an id, all. */
  read(id?: string) {
    let changed = false;
    for (const notice of this.notices)
      if (!notice.read && (!id || notice.terminalId === id || notice.teamId === id)) {
        notice.read = true;
        changed = true;
      }
    if (changed) this.emit("change");
  }
  close(id: string) {
    this.parsers.delete(id);
  }
}
