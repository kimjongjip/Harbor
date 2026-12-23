const fs = require("node:fs");
const path = require("node:path");

const alive = (child) =>
  Boolean(child && child.exitCode === null && child.signalCode === null);
const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const nothing = {
  teams: 0,
  working: 0,
  waiting: 0,
  titles: [],
  keepAwake: false,
};
const LINES = 5;
/** One line of a menu. A single & would underline the next letter there. */
const line = (title) => {
  const letters = [...title.replace(/\s+/g, " ").trim()];
  const text =
    letters.length > 40
      ? letters.slice(0, 39).join("") + "…"
      : letters.join("");
  return text.replaceAll("&", "&&");
};
const LOST = "저장하지 않은 편집 내용과 아직 올리고 있는 파일은 사라집니다.";

/**
 * Harbor without a window. While a team works, closing the last window only
 * hides it: the app, its backend and the terminals stay as they are, behind an
 * icon in the tray. All of Electron comes in from outside.
 */
class Background {
  constructor({
    file,
    createTray,
    createMenu,
    blocker,
    ask,
    hide,
    show,
    quit,
    retry,
    unsaved,
    onBattery,
    retryMs = 5 * 60000,
    stopMs = 15000,
  }) {
    Object.assign(this, {
      file,
      createTray,
      createMenu,
      blocker,
      ask,
      hide,
      show,
      quit,
      retry,
      unsaved,
      onBattery,
      retryMs,
      stopMs,
    });
    this.state = nothing;
    this.asking = new Set();
    this.hidden = false;
    this.failed = false;
    try {
      const { lastWindow } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (lastWindow === "hide" || lastWindow === "quit")
        this.answer = lastWindow;
    } catch {
      /* Never asked. */
    }
  }

  // ---- The backend ----

  /** Only a backend that this desktop started: quitting does not end another
   * one, so the teams of that one are no reason to stay. */
  watch(child) {
    this.child = child;
    child.on("message", (message) => {
      if (this.child === child) this.receive(message);
    });
  }
  send(type) {
    if (alive(this.child) && this.child.connected)
      this.child.send({ type }, () => {});
  }
  receive(message) {
    if (message?.type === "harbor:teams-stopped") this.stopped?.();
    if (message?.type !== "harbor:background") return;
    const before = this.state;
    this.state = {
      teams: count(message.teams),
      working: count(message.working),
      waiting: count(message.waiting),
      titles: (Array.isArray(message.titles) ? message.titles : [])
        .filter((title) => typeof title === "string")
        .map(line),
      keepAwake: message.keepAwake === true,
    };
    if (this.hidden) {
      if (this.state.waiting > before.waiting)
        this.tell("팀이 답을 기다립니다", "누르면 Harbor가 열립니다.", true);
      else if (this.state.teams < before.teams) {
        const left = [...this.state.titles];
        const over = before.titles.filter((title) => {
          const at = left.indexOf(title);
          if (at >= 0) left.splice(at, 1);
          return at < 0;
        });
        this.tell(
          "팀이 끝났거나 멈췄습니다",
          over.join(", ").replaceAll("&&", "&") || "누르면 Harbor가 열립니다.",
          true,
        );
      }
    }
    this.update();
  }
  /** From the supervisor. A backend that crashed counts with its last word
   * until the next one speaks: a crash must not turn into a quit. */
  async backendStatus({ phase }) {
    // It says `failed` after each attempt, and goes on at once if there is
    // another one.
    this.phase = phase;
    await undefined;
    if (this.phase !== phase) return;
    this.failed = phase === "failed";
    if (phase === "ready") {
      this.toldFailure = false;
      // Another program's backend answers now.
      if (!alive(this.child)) this.state = nothing;
    }
    if (this.failed && this.hidden && !this.toldFailure) {
      this.toldFailure = true;
      this.tell(
        "Harbor 서버가 멈췄습니다",
        "5분마다 다시 켜 봅니다. 누르면 Harbor가 열립니다.",
        true,
      );
    }
    this.update();
  }
  get active() {
    return this.state.teams > 0 && !this.failed;
  }

  // ---- The window ----

  /** The last window is being closed. */
  close() {
    return this.once(async () => {
      if (!this.active || !this.tray()) return this.leave();
      let answer = this.answer;
      if (!answer) {
        const { response, checkboxChecked } = await this.ask({
          type: "question",
          title: "Harbor",
          message: `${
            this.state.working
              ? "팀이 일하고 있습니다."
              : "끝나지 않은 팀이 있습니다."
          } 창을 닫아도 계속할까요?`,
          detail:
            "계속하면 창만 사라집니다. Harbor를 다시 실행하거나 작업 표시줄 오른쪽의 아이콘을 누르면 다시 열립니다.\n" +
            "종료하면 팀은 지금 하던 차례까지만 하고, Harbor를 다시 켜면 이어서 합니다.",
          buttons: ["창만 닫고 계속", "Harbor 종료", "취소"],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
          checkboxLabel: "다음부터 묻지 않기",
          checkboxChecked: true,
        });
        answer = ["hide", "quit"][response];
        if (!answer) return;
        if (checkboxChecked) this.remember(answer);
      }
      if (answer === "quit") return this.leave(true);
      this.hidden = true;
      this.update();
      this.hide();
      if (this.introduced) return;
      this.introduced = true;
      this.tell("Harbor가 계속 켜져 있습니다", "누르면 창이 다시 열립니다.");
    });
  }
  /** A window with unsaved text is closed, or its page is loaded again. Whether
   * the user gives the text up. */
  discard(win) {
    return this.once(async () => {
      // The question about all of Harbor covers each window, and behind the
      // icon the text stays.
      if (this.asking.has(this) || this.hidden) return false;
      const { response } = await this.ask(
        {
          type: "question",
          title: "Harbor",
          message: "저장하지 않은 내용이 있습니다. 버리고 계속할까요?",
          detail: LOST,
          buttons: ["버리고 계속", "취소"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        },
        win,
      );
      return response === 0;
    }, win);
  }
  /** A window can be seen again. */
  shown() {
    if (!this.hidden) return;
    this.hidden = false;
    this.toldFailure = false;
    this.update();
  }
  /** From the menu, the tray and the last window, never from `before-quit`: an
   * update and the end of a session go through there and cannot wait. */
  askAndQuit() {
    return this.once(() => this.leave());
  }
  async leave(knowsOfTeams = false) {
    const unsaved = await this.unsaved();
    const { teams, working } =
      this.active && !knowsOfTeams ? this.state : nothing;
    if (unsaved || teams) {
      if (unsaved && this.hidden) this.show();
      const buttons = ["종료", ...(working ? ["팀 멈추고 종료"] : []), "취소"];
      const cancelId = buttons.length - 1;
      const { response } = await this.ask({
        type: "question",
        title: "Harbor",
        message: `${
          working
            ? `팀 ${working}개가 일하고 있습니다.`
            : teams
              ? "끝나지 않은 팀이 있습니다."
              : "저장하지 않은 내용이 있습니다."
        } Harbor를 종료할까요?`,
        detail: [
          working &&
            "종료해도 지금 하던 차례는 끝까지 합니다. '팀 멈추고 종료'는 그 차례도 바로 멈춥니다.",
          teams && "Harbor를 다시 켜면 이어서 합니다.",
          unsaved && LOST,
        ]
          .filter(Boolean)
          .join("\n"),
        buttons,
        defaultId: unsaved ? cancelId : 0,
        cancelId,
        noLink: true,
      });
      if (response === cancelId) return;
      if (response) await this.stopTeams();
    }
    this.quit();
  }
  /** Ends the running turns, and waits for that no longer than it is worth. */
  stopTeams() {
    if (!alive(this.child)) return;
    return new Promise((done) => {
      const timer = setTimeout(done, this.stopMs);
      this.stopped = () => {
        clearTimeout(timer);
        done();
      };
      this.child.once("exit", this.stopped);
      this.send("harbor:teams-stop");
    });
  }
  /** One question at a time, about Harbor or about one window: closing again
   * changes nothing. */
  async once(task, about = this) {
    if (this.asking.has(about) || this.disposed) return;
    this.asking.add(about);
    try {
      return await task();
    } catch {
      /* The window of the question is gone. Closing again asks again. */
    } finally {
      this.asking.delete(about);
    }
  }
  remember(answer) {
    this.answer = answer;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ lastWindow: answer }), {
        mode: 0o600,
      });
      fs.renameSync(tmp, this.file);
    } catch {
      console.warn("Could not save how Harbor closes its last window");
    }
    this.update();
  }

  // ---- Tray and sleep ----

  /** undefined where there is none: then nothing may be hidden behind it. */
  tray() {
    if (this.icon || this.disposed) return this.icon;
    try {
      this.icon = this.createTray();
      for (const event of ["click", "balloon-click"])
        this.icon.on(event, () => this.show());
    } catch {
      this.icon = undefined;
    }
    return this.icon;
  }
  tell(title, content, important = false) {
    // Only Windows has these.
    this.tray()?.displayBalloon?.({
      title,
      content,
      iconType: "none",
      noSound: !important,
      respectQuietTime: true,
    });
  }
  menu() {
    const { teams, waiting, titles } = this.state;
    const open = () => this.show();
    return [
      { label: "Harbor 열기", click: open },
      ...(teams ? [{ type: "separator" }] : []),
      ...titles.slice(0, LINES).map((label) => ({ label, enabled: false })),
      ...(titles.length > LINES
        ? [{ label: `그 밖에 ${titles.length - LINES}개`, enabled: false }]
        : []),
      ...(waiting
        ? [{ label: `답을 기다리는 팀 ${waiting}개`, click: open }]
        : []),
      { type: "separator" },
      ...(this.answer
        ? [
            {
              label: "창을 닫을 때 다시 묻기",
              click: () => this.remember(undefined),
            },
          ]
        : []),
      { label: "Harbor 종료", click: () => void this.askAndQuit() },
    ];
  }
  tip() {
    const { teams, working, waiting } = this.state;
    if (this.failed) return "Harbor · 서버가 멈췄습니다";
    if (!teams) return "Harbor";
    return `Harbor · 팀 ${teams}개 · ${
      waiting
        ? `${waiting}개가 답을 기다립니다`
        : working
          ? "일하는 중"
          : "사용량이 풀리기를 기다리는 중"
    }`;
  }
  update() {
    if (this.disposed) return;
    // Also while the window is open: who has seen the icon finds it later.
    if (this.active || this.hidden) {
      const tray = this.tray();
      const [menu, tip] = [this.menu(), this.tip()];
      const text = JSON.stringify([menu, tip]);
      // A menu that is open closes when it is replaced.
      if (tray && text !== this.text) {
        this.text = text;
        tray.setToolTip(tip);
        tray.setContextMenu(this.createMenu(menu));
      }
    } else if (this.icon) {
      // Not at once: a click on the icon itself can lead here.
      const { icon } = this;
      this.icon = this.text = undefined;
      setImmediate(() => icon.destroy());
    }

    const awake = this.active && this.state.keepAwake && !this.onBattery();
    if (awake && this.blocking === undefined)
      this.blocking = this.blocker.start("prevent-app-suspension");
    if (!awake) this.letSleep();

    // Nobody sees the button for this while the window is hidden.
    if (!this.failed || !this.hidden) {
      clearTimeout(this.again);
      this.again = undefined;
    } else
      this.again ??= setTimeout(() => {
        this.again = undefined;
        this.retry();
      }, this.retryMs);
  }
  letSleep() {
    if (this.blocking !== undefined) this.blocker.stop(this.blocking);
    this.blocking = undefined;
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.again);
    this.letSleep();
    this.icon?.destroy();
    this.icon = undefined;
  }
}
module.exports = { Background };
