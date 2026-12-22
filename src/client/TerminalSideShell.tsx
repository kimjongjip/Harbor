import { settledResize } from "./settled-resize";
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { LoaderCircle, SquareTerminal, X } from "lucide-react";
import { api, getToken, hasConnectionMonitoring } from "./api";
import { desktopClientId, desktopLease, remoteDesktop } from "./desktop-session";
import { SocketWatchdog } from "./socket-watchdog";
import { restoreTerminalReplay } from "./terminalReplay";
import { isTerminalPasteShortcut } from "./terminalClipboard";
import { terminalColors, terminalTheme, useTheme } from "./Theme";
import { useTypography } from "./Typography";
import { measuredFontFamily, terminalFontFamily } from "./typography-settings";
import type { ServerEvent, TerminalInfo } from "../shared/types";
import "./terminal-side-shell.css";

type Reply = { shell: TerminalInfo | null };
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * A plain shell on the AI terminal's server, in the Harbor panel: for a quick
 * `git pull` or `rm` during a conversation without opening another terminal.
 * Its input never reaches the AI terminal; the server keeps it unlisted and
 * closes it with that terminal.
 */
export function TerminalSideShell({
  parentId,
  cwd,
  shown,
  focusRequest = 0,
}: {
  parentId: string;
  /** The AI terminal's folder, where a new shell starts. */
  cwd: string;
  /** The shell view is on screen (not the status view, not collapsed). */
  shown: boolean;
  /** Changes when the user picks the shell view: take the keyboard then. */
  focusRequest?: number;
}) {
  const { theme } = useTheme();
  const [shell, setShell] = useState<TerminalInfo | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ended, setEnded] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setShell(undefined);
    api<Reply>(`/terminals/${parentId}/shell`, undefined, "GET", controller.signal)
      .then((reply) => setShell(reply.shell && !reply.shell.exited ? reply.shell : null))
      .catch((reason) => {
        if (controller.signal.aborted) return;
        setShell(null);
        setError(message(reason));
      });
    return () => controller.abort();
  }, [parentId]);
  const open = async () => {
    setBusy(true);
    setError("");
    try {
      const reply = await api<Reply>(`/terminals/${parentId}/shell`, {
        colors: terminalColors(theme),
      });
      setEnded("");
      setShell(reply.shell);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/terminals/${parentId}/shell`, undefined, "DELETE");
      setEnded("");
      setShell(null);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  };
  if (shell === undefined)
    return (
      <section className="terminal-side-shell" aria-label="서버 셸" aria-busy="true">
        <p className="terminal-side-shell-note">셸 상태 확인 중…</p>
      </section>
    );
  if (!shell)
    return (
      <section className="terminal-side-shell" aria-label="서버 셸">
        <div className="terminal-side-shell-start">
          <SquareTerminal size={22} aria-hidden="true" />
          <b>서버 셸</b>
          <p>
            이 터미널과 같은 서버의 <code title={cwd}>{cwd}</code>에서 셸을
            엽니다. git 받아오기·파일 정리처럼 짧은 명령에 쓰세요. AI 대화에는
            입력되지 않습니다.
          </p>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() => void open()}
          >
            {busy ? <LoaderCircle size={13} className="spin" /> : null}
            {busy ? "여는 중…" : "셸 열기"}
          </button>
          <small>터미널을 닫거나 Harbor를 다시 시작하면 함께 닫힙니다.</small>
          {error && <p className="terminal-side-shell-error" role="alert">{error}</p>}
        </div>
      </section>
    );
  return (
    <section className="terminal-side-shell" aria-label="서버 셸">
      <div className="terminal-side-shell-bar">
        {/* Long folders lose their start, not the folder name. */}
        <span title={shell.cwd}>
          <bdi>{shell.cwd}</bdi>
        </span>
        <button
          type="button"
          className="icon-button compact"
          aria-label="셸 닫기"
          title="이 셸을 종료합니다. 실행 중인 명령도 끝납니다."
          disabled={busy}
          onClick={() => void close()}
        >
          <X size={14} />
        </button>
      </div>
      <ShellView
        key={shell.id}
        shell={shell}
        parentId={parentId}
        shown={shown}
        focusRequest={focusRequest}
        onEnded={setEnded}
      />
      {(ended || error) && (
        <div className="terminal-side-shell-ended" role="status">
          <span>{error || ended}</span>
          {ended && (
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => void open()}
            >
              새 셸 열기
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function ShellView({
  shell,
  parentId,
  shown,
  focusRequest,
  onEnded,
}: {
  shell: TerminalInfo;
  parentId: string;
  shown: boolean;
  focusRequest: number;
  onEnded(reason: string): void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const { theme } = useTheme();
  const { settings: typography, fontsReady } = useTypography();
  const [status, setStatus] = useState("셸에 연결 중…");
  const termRef = useRef<Terminal | null>(null);
  const resizeRef = useRef<() => void>(() => {});
  const sendRef = useRef<(value: object) => void>(() => {});
  const settings = useRef({ theme, typography, onEnded });
  settings.current = { theme, typography, onEnded };
  useEffect(() => {
    const { theme, typography } = settings.current;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: typography.terminalSize,
      fontFamily: terminalFontFamily(typography.terminalFont),
      lineHeight: typography.terminalLineHeight,
      scrollback: 3000,
      minimumContrastRatio: 4.5,
      theme: terminalTheme(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element.current!);
    termRef.current = term;
    let socket: WebSocket | undefined;
    let watchdog: SocketWatchdog | undefined;
    let restore: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false,
      ready = false,
      ended = false,
      failures = 0,
      generation = 0,
      lastSize = "";
    const end = (reason: string) => {
      if (ended) return;
      ended = true;
      settings.current.onEnded(reason);
    };
    // The shell answers to whoever controls its AI terminal.
    const send = (value: object) => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify(
          remoteDesktop
            ? { ...value, clientId: desktopClientId, controlToken: desktopLease(parentId) }
            : value,
        ),
      );
    };
    sendRef.current = send;
    const resize = () => {
      const mount = element.current;
      if (!ready || !mount?.clientWidth || !mount.clientHeight) return;
      fit.fit();
      // An ended shell still fits its last screen; it takes no size.
      if (ended) return;
      const cols = Math.min(500, Math.max(10, term.cols)),
        rows = Math.min(200, Math.max(3, term.rows));
      if (`${cols}:${rows}` === lastSize) return;
      lastSize = `${cols}:${rows}`;
      send({ type: "terminal-resize", id: shell.id, cols, rows });
    };
    resizeRef.current = resize;
    const connect = () => {
      const connection = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${getToken()}`,
      );
      socket = connection;
      const mine = ++generation;
      const current = () => !stopped && mine === generation && socket === connection;
      let replayed = false;
      let waiting: string[] = [];
      restore = new AbortController();
      const signal = restore.signal;
      const recover = () => {
        if (!current()) return;
        generation++;
        ready = false;
        watchdog?.dispose();
        restore?.abort();
        connection.close();
        setStatus("셸 연결을 복구하고 있습니다…");
        retry = setTimeout(
          () => {
            // Harbor restarted or the shell was closed elsewhere: say so
            // instead of showing a screen that no longer takes input.
            void api<Reply>(`/terminals/${parentId}/shell`, undefined, "GET")
              .then((reply) => {
                if (stopped) return;
                if (reply.shell?.id === shell.id && !reply.shell.exited) connect();
                else end("셸 연결이 끝났습니다.");
              })
              .catch(() => !stopped && recover());
          },
          Math.min(1000 * 2 ** Math.min(failures++, 4), 10000),
        );
      };
      watchdog = new SocketWatchdog({
        expectsReplay: true,
        heartbeat: hasConnectionMonitoring(),
        onStall: recover,
      });
      connection.onopen = () => {
        if (!current()) return;
        watchdog?.opened();
        lastSize = "";
        send({
          type: "terminal-colors",
          id: shell.id,
          colors: terminalColors(settings.current.theme),
        });
        send({ type: "subscribe", sessions: [], terminals: [shell.id], state: false });
      };
      connection.onmessage = (raw) => {
        if (!current()) return;
        watchdog?.message();
        const event: ServerEvent = JSON.parse(raw.data);
        if (event.type === "terminal-data" && event.id === shell.id) {
          if (replayed) {
            if (ready) term.write(event.data);
            else waiting.push(event.data);
            return;
          }
          // The first packet is the saved screen, then live output follows.
          replayed = true;
          void restoreTerminalReplay(term, event.data, event.replay, current, undefined, signal)
            .then((restored) => {
              if (!restored) return;
              for (const data of waiting) term.write(data);
              waiting = [];
              ready = true;
              failures = 0;
              watchdog?.ready();
              setStatus("");
              resize();
            })
            .catch(recover);
        } else if (event.type === "terminal-exit" && event.id === shell.id) {
          term.write(`\r\n\x1b[90m[셸 종료: ${event.exitCode}]\x1b[0m\r\n`);
          end("셸이 종료됐습니다.");
        } else if (event.type === "error") {
          // Input refused (another device controls this terminal, or the
          // shell has ended): a notice, never bytes on the screen.
          if (/종료된 터미널/.test(event.message)) end("셸이 종료됐습니다.");
          else setStatus(event.message);
        }
      };
      connection.onclose = recover;
      connection.onerror = recover;
    };
    const input = term.onData((data) => {
      // Replayed capability queries must not answer into the live shell.
      if (ready && !ended) send({ type: "terminal-input", id: shell.id, data });
    });
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      if (
        key === "c" &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        (event.shiftKey || term.hasSelection())
      ) {
        // Ctrl+C without a selection stays an interrupt for the shell.
        const text = term.getSelection();
        if (text) void navigator.clipboard?.writeText(text).catch(() => {});
        event.preventDefault();
        return false;
      }
      // Let the browser paste this computer's clipboard; xterm would send ^V.
      return !isTerminalPasteShortcut(event);
    });
    const settled = settledResize(() => resize());
    const observer = new ResizeObserver(settled.schedule);
    observer.observe(element.current!);
    connect();
    return () => {
      stopped = true;
      settled.cancel();
      generation++;
      clearTimeout(retry);
      watchdog?.dispose();
      restore?.abort();
      observer.disconnect();
      input.dispose();
      socket?.close();
      term.dispose();
      termRef.current = null;
    };
  }, [shell.id, parentId]);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = terminalTheme(theme);
    sendRef.current({ type: "terminal-colors", id: shell.id, colors: terminalColors(theme) });
  }, [theme, shell.id]);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = measuredFontFamily(typography.terminalFont, fontsReady);
    term.options.fontSize = typography.terminalSize;
    term.options.lineHeight = typography.terminalLineHeight;
    resizeRef.current();
  }, [typography.terminalFont, typography.terminalSize, typography.terminalLineHeight, fontsReady]);
  useEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(() => resizeRef.current());
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  // Only an explicit switch to the shell takes the keyboard, never a tab
  // change back to this terminal.
  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => termRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);
  return (
    <div className="terminal-side-shell-screen">
      <div className="terminal-side-shell-mount" ref={element} data-testid={`side-shell-${parentId}`} />
      {status && <p className="terminal-side-shell-status" role="status">{status}</p>}
    </div>
  );
}
