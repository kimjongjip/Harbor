import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { insetChoiceDialog } from "./terminal-native-chrome";
import { watchClaudeClock } from "./claude-clock-recovery";
import { TerminalSideChat } from "./TerminalSideChat";
import { sideBinding, validateSidePaste, type SideChat } from "../shared/side-question";
import { Markdown as SideMarkdown } from "./RichMarkdown";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ImageAddon } from "@xterm/addon-image";
import "@xterm/xterm/css/xterm.css";
import {
  remoteDesktop,
  desktopMessage,
  desktopClientId,
  desktopLease,
} from "./desktop-session";
import {
  api,
  getToken,
  ApiError,
  hasConnectionMonitoring,
  reportViewConnection,
} from "./api";
import { SocketWatchdog } from "./socket-watchdog";
import { settledResize } from "./settled-resize";
import { applySize, drawHiddenRows, restWhileHidden } from "./hidden-terminal";
import { registerTerminalDraft } from "./terminalDraft";
import { registerIdeAnnotation } from "./ide/annotationBridge";
import { selectionText } from "./ide/state";
import type { ServerEvent, TerminalInfo } from "../shared/types";
import { installTerminalLinks } from "./terminalLinks";
import { restoreTerminalReplay, writeTerminal } from "./terminalReplay";
import {
  installTerminalSelection,
  writeLocalClipboard,
} from "./terminalSelection";
import {
  snapshotTerminalAnnotation,
  buildAnnotationPrompt,
  buildAnnotationAttachments,
  annotationLimit,
  annotationApiError,
  annotationUnavailable,
  type TerminalAnnotationReference,
  type TerminalAnnotationSnapshot,
} from "./terminalAnnotation";
import { TerminalAnnotationDialog } from "./TerminalAnnotationDialog";
import { AtomicAnnotationInput } from "./annotationInput";
import {
  attachmentReflected,
  terminalComposer,
  waitForAttachment,
} from "./terminalAttachmentQueue";
import { usePreview } from "./ResourcePreview";
import { terminalTheme, terminalColors, useTheme } from "./Theme";
import { useTypography } from "./Typography";
import { measuredFontFamily, terminalFontFamily } from "./typography-settings";
import { richSelectedText } from "./TerminalRich";
import { TerminalReader } from "./TerminalReader";
import { LiveDrafts } from "./live-drafts";
import { useTerminalHistorySession } from "./useTerminalHistorySession";
import { TerminalControlStatus } from "./TerminalControlStatus";
import { publishTerminalControl } from "./terminal-control-events";
import { TerminalUsageBar } from "./TerminalUsageBar";
import { ReconnectTerminalDialog } from "./ReconnectTerminalDialog";
import type { RichTerminalBlock } from "../shared/rich-terminal";
import { useNotifications } from "./Notifications";
import {
  CheckCircle2,
  Copy,
  Quote,
  FileUp,
  LoaderCircle,
  Upload,
  X,
} from "lucide-react";
import {
  droppedTerminalFiles,
  droppedTerminalPath,
  isTerminalFileDrag,
  isTerminalPasteShortcut,
  protectTerminalFileNavigation,
  resolveTerminalUploadTarget,
  terminalImageFile,
  terminalClipboardImages,
  terminalPathForPaste,
  terminalSelectedText,
  TERMINAL_FILE_MIME,
  TERMINAL_UPLOAD_COUNT,
  uploadTerminalFile,
} from "./terminalClipboard";
import "./terminal-drop.css";

interface TransferItem {
  id: number;
  name: string;
  percent: number;
  status: "queued" | "uploading" | "done" | "error" | "cancelled";
  path?: string;
  pathInserted?: boolean;
  error?: string;
}
const transferWord = ({ status, percent, pathInserted }: TransferItem) =>
  ({
    queued: "",
    uploading: `${percent}%`,
    done: pathInserted ? "입력됨" : "저장됨",
    error: "실패",
    cancelled: "취소됨",
  })[status];

function mergeRichBlocks(
  previous: RichTerminalBlock[],
  incoming: RichTerminalBlock[],
) {
  const merged = new Map(previous.map((block) => [block.id, block]));
  for (const block of incoming) {
    const live = merged.get(block.id);
    // A replay fetch may finish after the live layout-ready event.
    if (!live || live.state !== "ready") merged.set(block.id, block);
  }
  return [...merged.values()]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-64);
}

/** Every pane is there all the time: one that has no news must not draw its
 * whole conversation again because another terminal has some. */
export default memo(TerminalPane);

function TerminalPane({
  info,
  active,
  focused = active,
  terminalColorsSupported = false,
  showHarborPanel = true,
  hostName,
  notice,
  onNoticeRead,
}: {
  info: TerminalInfo;
  active: boolean;
  focused?: boolean;
  terminalColorsSupported?: boolean;
  showHarborPanel?: boolean;
  /** This terminal's unread alert. */
  notice?: string;
  onNoticeRead?(id: string): void;
  hostName?: string;
}) {
  const open = usePreview();
  const { theme } = useTheme();
  const { settings: typography, fontsReady } = useTypography();
  const typographyRef = useRef(typography);
  typographyRef.current = typography;
  const [nativeTerminal, setNativeTerminal] = useState<Terminal | null>(null);
  const [richBlocks, setRichBlocks] = useState<RichTerminalBlock[]>([]);
  const [liveDrafts] = useState(() => new LiveDrafts());
  const [reconnectDialog, setReconnectDialog] = useState(false);
  const [rawOutput, setRawOutput] = useState(false);
  const historySessionId = useTerminalHistorySession(
    nativeTerminal,
    info,
    active,
  );
  const side = sideBinding(info);
  const canSwitchView = Boolean(
    historySessionId || info.agentKind || info.agentConnected,
  );
  const { push, isServerNoticeEnabled } = useNotifications();
  const openRef = useRef(open);
  openRef.current = open;
  const [linkHint, setLinkHint] = useState("");
  const element = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const colorsRef = useRef({
    supported: terminalColorsSupported,
    colors: terminalColors(theme),
  });
  colorsRef.current = {
    supported: terminalColorsSupported,
    colors: terminalColors(theme),
  };
  const sendColorsRef = useRef<(() => void) | null>(null);
  const resizeRef = useRef<(() => void) | null>(null);
  const visibilityRef = useRef({ active, focused });
  visibilityRef.current = { active, focused };
  const [mirroredCrew, setMirroredCrew] = useState<string>();
  const [connected, setConnected] = useState(false);
  const [viewEpoch, setViewEpoch] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState("연결 중…");
  const [inputError, setInputError] = useState("");
  const [controlReason, setControlReason] = useState("");
  const readOnlyRef = useRef(remoteDesktop);
  const [controlRefresh, setControlRefresh] = useState(0);
  const controlClaimedRef = useRef<(() => void) | null>(null);
  const applyReadOnlyRef = useRef((_value: boolean) => {});
  applyReadOnlyRef.current = (value) => {
    const previous = readOnlyRef.current;
    readOnlyRef.current = value;
    if (termRef.current) termRef.current.options.disableStdin = value;
    if (previous && !value) {
      setControlReason("");
      controlClaimedRef.current?.();
    }
  };
  const reconnectViewRef = useRef<((reason?: string) => void) | null>(null);
  const recoveryFailures = useRef(0);
  const infoRef = useRef(info);
  infoRef.current = info;
  const hostNameRef = useRef(hostName);
  hostNameRef.current = hostName;
  const [uploading, setUploading] = useState(false);
  const [imageStatus, setImageStatus] = useState("");
  const [dragging, setDragging] = useState(false);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [uploadDestination, setUploadDestination] = useState("");
  const [uploadAdvice, setUploadAdvice] = useState("");
  const [copied, setCopied] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const copySelectionRef = useRef<(() => void) | null>(null);
  const quoteSelectionRef = useRef<(() => void) | null>(null);
  const [annotation, setAnnotation] = useState<
    readonly TerminalAnnotationReference[] | null
  >(null);
  const annotationRef = useRef(annotation);
  annotationRef.current = annotation;
  const annotationEpoch = useRef(0);
  const pendingAnnotationNumbers = useRef(new Set<number>());
  const releaseAnnotations = (numbers: number[]) => {
    const valid = numbers.filter(
      (number) => Number.isSafeInteger(number) && number > 0,
    );
    if (valid.length)
      void api(`/terminals/${info.id}/annotations/remove`, {
        numbers: valid,
      }).catch(() => {});
  };
  const releasePendingAnnotations = (numbers: number[]) => {
    const unused = numbers.filter((number) =>
      pendingAnnotationNumbers.current.delete(number),
    );
    releaseAnnotations(unused);
  };
  const insertAnnotationRef = useRef<
    | ((
        references: readonly TerminalAnnotationReference[],
      ) => Promise<string | null>)
    | null
  >(null);
  const container = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<((files: File[]) => Promise<void>) | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      disableStdin: readOnlyRef.current,
      fontSize: typographyRef.current.terminalSize,
      fontFamily: terminalFontFamily(typographyRef.current.terminalFont),
      lineHeight: typographyRef.current.terminalLineHeight,
      scrollback: 5000,
      minimumContrastRatio: 4.5,
      theme: terminalTheme(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element.current!);
    restWhileHidden(term);
    term.loadAddon(
      new ImageAddon({
        sixelSupport: true,
        iipSupport: true,
        pixelLimit: 4 * 1024 * 1024,
        storageLimit: 32,
        sixelSizeLimit: 4 * 1024 * 1024,
        iipSizeLimit: 2 * 1024 * 1024,
        showPlaceholder: true,
      }),
    );
    const disposeLinks = installTerminalLinks(
      term,
      (href) =>
        openRef.current(href, {
          hostId: infoRef.current.hostId,
          cwd: infoRef.current.cwd,
        }),
      setLinkHint,
    );
    termRef.current = term;
    setNativeTerminal(term);
    fitRef.current = fit;
    let socket: WebSocket | undefined;
    let watchdog: SocketWatchdog | undefined;
    let restoreAbort: AbortController | undefined;
    let stopped = false;
    let replayReceived = false;
    let notificationsReady = false;
    let screenReady = false;
    let bracketedPasteSeen = false;
    const resetPasteModeEvidence = (authoritative = false) => {
      bracketedPasteSeen = authoritative;
    };
    const observePasteMode = (params: (number | number[])[]) => {
      if (params.includes(2004)) bracketedPasteSeen = true;
      return false; // Let xterm apply the actual DECSET/DECRST operation.
    };
    const pasteModeSet = term.parser.registerCsiHandler(
      { prefix: "?", final: "h" },
      observePasteMode,
    );
    const pasteModeReset = term.parser.registerCsiHandler(
      { prefix: "?", final: "l" },
      observePasteMode,
    );
    let connectionGeneration = 0;
    let rendering = Promise.resolve();
    let needsRedraw = false;
    let repaintTimer: ReturnType<typeof setTimeout> | undefined;
    let repaintTarget: { cols: number; rows: number } | undefined;
    let lastSentSize = "";
    let imageUpload: AbortController | undefined;
    let terminalEnded = false;
    let cancellationReason = "";
    let lastComposerPaste = 0;
    let attachmentSending = false;
    let composerInputGeneration = 0;
    let annotationRegistering = false;
    let annotationInserting = false;
    let statusTimeout: ReturnType<typeof setTimeout>;
    let transferDismissTimeout: ReturnType<typeof setTimeout>;
    // Newer backends record notices globally. Older backends need live local
    // parsing; a reconnect's replay must never generate fresh notifications.
    let lastOscNoticeAt = -Infinity;
    const localNotice = (value: string, osc = false) => {
      if (stopped || !notificationsReady || isServerNoticeEnabled()) return;
      const body = value
        .replace(/[\x00-\x1f\x7f]/g, " ")
        .trim()
        .slice(0, 1000);
      if (!body) return;
      if (osc) lastOscNoticeAt = Date.now();
      push({
        target: "terminal",
        targetId: info.id,
        title: infoRef.current.title,
        body,
      });
    };
    const osc9 = term.parser.registerOscHandler(9, (data) => {
      if (!data.startsWith("4;")) localNotice(data, true);
      return true;
    });
    const osc777 = term.parser.registerOscHandler(777, (data) => {
      if (data.startsWith("notify;"))
        localNotice(data.slice(7).replaceAll(";", " · "), true);
      return true;
    });
    const bell = term.onBell(() => {
      if (Date.now() - lastOscNoticeAt >= 1000)
        localNotice("확인이 필요합니다.");
    });
    let retry: ReturnType<typeof setTimeout>;
    const send = (data: unknown) => {
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(desktopMessage(data)));
    };
    const sendColors = () => {
      const current = colorsRef.current;
      if (current.supported && !infoRef.current.exited)
        send({ type: "terminal-colors", id: info.id, colors: current.colors });
    };
    sendColorsRef.current = sendColors;
    const imageNotice = (message: string, error = false) => {
      if (stopped) return;
      setImageStatus(message);
      clearTimeout(statusTimeout);
      statusTimeout = setTimeout(
        () => setImageStatus(""),
        error ? 10000 : 2500,
      );
      push({
        target: "terminal",
        targetId: info.id,
        title: error ? "파일 전송 확인" : "파일 전송",
        body: message,
      });
    };
    const terminalReady = () =>
      !stopped &&
      !readOnlyRef.current &&
      !terminalEnded &&
      !infoRef.current.exited &&
      !["disconnected", "reconnecting", "connecting"].includes(
        infoRef.current.connectionState || "",
      ) &&
      screenReady &&
      notificationsReady &&
      socket?.readyState === WebSocket.OPEN;
    const agentPasteReady = () =>
      term.modes.bracketedPasteMode ||
      (infoRef.current.agentKind !== "claude" && !bracketedPasteSeen);
    // A Codex that Harbor does not hear from may take an image for a text.
    const imageAdvice = (paths: string[]) => {
      const { agentConnected, agentKind, screenAgent, program = "" } =
        infoRef.current;
      return !agentConnected &&
        ([agentKind, screenAgent].includes("codex") ||
          ["codex", "resume"].includes(program)) &&
        paths.some(terminalImageFile)
        ? "경로만 넣었습니다. Codex에 [Image #1]이 보이는지 확인하세요."
        : "";
    };
    const pastePath = (path: string, image: boolean) => {
      if (!terminalReady()) return false;
      const nativeAgent = !!infoRef.current.agentConnected;
      const nativeImage =
        image &&
        nativeAgent &&
        infoRef.current.agentKind !== "claude" &&
        agentPasteReady();
      const text = nativeImage
        ? terminalPathForPaste(path, true)
        : ` ${terminalPathForPaste(path, false)} `;
      // Keep each image in its own bracketed paste event for Codex's path detector.
      if (
        nativeAgent &&
        !bracketedPasteSeen &&
        !term.modes.bracketedPasteMode
      ) {
        // Old backends may have evicted DEC2004 from replay. Only an explicit
        // user attachment gets this bounded paste event; parser mode and ordinary
        // text input stay untouched. An observed disable never enters this path.
        send({
          type: "terminal-input",
          id: info.id,
          data: `\x1b[200~${text}\x1b[201~`,
        });
      } else {
        attachmentSending = true;
        try {
          term.paste(text);
        } finally {
          attachmentSending = false;
        }
      }
      if (nativeAgent && agentPasteReady()) lastComposerPaste = Date.now();
      return true;
    };
    const pasteFiles = async (files: File[]) => {
      if (!files.length || stopped) return;
      if (imageUpload) {
        imageNotice("현재 파일 전송이 끝난 뒤 다시 올려 주세요.", true);
        return;
      }
      if (files.length > TERMINAL_UPLOAD_COUNT) {
        imageNotice(
          `파일은 한 번에 ${TERMINAL_UPLOAD_COUNT}개까지 올릴 수 있습니다.`,
          true,
        );
        return;
      }
      if (!terminalReady()) {
        imageNotice("터미널 연결을 확인한 뒤 파일을 올려 주세요.", true);
        return;
      }
      const snapshot = {
        id: infoRef.current.id,
        terminalId: infoRef.current.id,
        hostId: infoRef.current.hostId,
        cwd: infoRef.current.cwd,
      };
      const sameTarget = () =>
        infoRef.current.id === snapshot.id &&
        infoRef.current.hostId === snapshot.hostId &&
        infoRef.current.cwd === snapshot.cwd;
      const controller = new AbortController();
      clearTimeout(transferDismissTimeout);
      imageUpload = controller;
      cancellationReason = "";
      cancelRef.current = () => {
        cancellationReason = "전송을 취소했습니다.";
        controller.abort();
      };
      const items: TransferItem[] = files.map((file, id) => ({
        id,
        name: file.name || "파일",
        percent: 0,
        status: "queued",
      }));
      const update = () => {
        if (!stopped) setTransfers(items.map((item) => ({ ...item })));
      };
      // What went wrong stands beside the button that copies the paths.
      const advise = (message: string) => {
        if (!stopped) setUploadAdvice(message);
        imageNotice(message, true);
      };
      update();
      setCopied(false);
      setUploadAdvice("");
      setUploading(true);
      setUploadDestination("");
      clearTimeout(statusTimeout);
      setImageStatus("");
      try {
        const target = await resolveTerminalUploadTarget(
          snapshot,
          controller.signal,
        );
        if (!stopped) setUploadDestination(target.cwd);
        for (let i = 0; i < files.length; i++) {
          const item = items[i];
          if (controller.signal.aborted || !sameTarget() || !terminalReady()) {
            controller.abort();
            break;
          }
          item.status = "uploading";
          update();
          try {
            item.path = await uploadTerminalFile(
              files[i],
              target,
              controller.signal,
              (value) => {
                item.percent = value.percent;
                update();
              },
            );
            item.percent = 100;
            item.status = "done";
          } catch (error) {
            item.status = controller.signal.aborted ? "cancelled" : "error";
            if (!controller.signal.aborted)
              item.error = (error as Error).message;
          }
          update();
        }
        const saved = items.filter(
          (item) => item.status === "done" && item.path,
        );
        const failed = items.filter((item) => item.status === "error");
        if (controller.signal.aborted || !sameTarget() || !terminalReady()) {
          items
            .filter(
              (item) => item.status === "queued" || item.status === "uploading",
            )
            .forEach((item) => {
              item.status = "cancelled";
            });
          update();
          advise(
            `${cancellationReason || "터미널 상태가 바뀌어 전송을 중단했습니다."}${saved.length ? ` 저장된 ${saved.length}개의 경로는 복사할 수 있습니다.` : ""}`,
          );
          return;
        }
        const waitingForComposer =
          infoRef.current.agentConnected && !agentPasteReady();
        if (waitingForComposer && saved.length) {
          advise(
            `파일 ${saved.length}개를 저장했습니다. AI 입력창이 준비되면 아래에서 경로를 복사해 붙여넣으세요.${failed.length ? ` ${failed.length}개는 올리지 못했습니다.` : ""}`,
          );
          return;
        }
        let inserted = 0;
        const acknowledgeBatch =
          saved.length > 1 &&
          !!infoRef.current.agentConnected &&
          infoRef.current.agentKind !== "claude";
        const inputGeneration = composerInputGeneration;
        const batchGeneration = connectionGeneration;
        const readComposer = () =>
          term.modes.synchronizedOutputMode
            ? null
            : terminalComposer(term.buffer.active);
        const batchReady = () =>
          !controller.signal.aborted &&
          sameTarget() &&
          terminalReady() &&
          (!acknowledgeBatch ||
            (!!infoRef.current.agentConnected &&
              agentPasteReady() &&
              composerInputGeneration === inputGeneration &&
              connectionGeneration === batchGeneration));
        const stopBatch = () => {
          if (stopped) return;
          const remaining = saved.filter((item) => !item.pathInserted).length;
          advise(
            remaining
              ? `파일은 저장했지만 ${remaining}개를 입력창에 넣지 못했습니다. 아래에서 경로를 복사하세요.`
              : "입력창에 첨부가 보이는지 확인하세요.",
          );
          update();
        };
        for (const item of saved) {
          // Codex coalesces adjacent paste events into one burst. Giving each
          // event its own turn lets its image detector examine one path at a time.
          if (infoRef.current.agentConnected && agentPasteReady()) {
            const remaining = 350 - (Date.now() - lastComposerPaste);
            if (remaining > 0)
              await new Promise((resolve) => setTimeout(resolve, remaining));
          }
          if (
            !batchReady() ||
            (infoRef.current.agentConnected && !agentPasteReady())
          ) {
            advise(
              "파일은 저장했지만 입력창에 모두 넣지 못했습니다. 아래에서 경로를 복사하세요.",
            );
            return;
          }
          const before = acknowledgeBatch
            ? await waitForAttachment({
                signal: controller.signal,
                ready: batchReady,
                read: readComposer,
              })
            : null;
          if (acknowledgeBatch && !before) {
            stopBatch();
            return;
          }
          if (!batchReady()) {
            stopBatch();
            return;
          }
          if (pastePath(item.path!, terminalImageFile(item.path!))) {
            inserted++;
            item.pathInserted = true;
            update();
          }
          if (before && item.pathInserted) {
            const reflected = await waitForAttachment({
              signal: controller.signal,
              ready: batchReady,
              read: () =>
                attachmentReflected(
                  before,
                  readComposer(),
                  item.path!,
                  terminalImageFile(item.path!),
                )
                  ? true
                  : null,
            });
            if (!reflected) {
              stopBatch();
              return;
            }
            lastComposerPaste = Date.now();
          }
        }
        const advice = imageAdvice(saved.map((item) => item.path!));
        setUploadAdvice(advice);
        imageNotice(
          saved.length
            ? `${advice || `파일 ${saved.length}개를 입력창에 넣었습니다.`}${failed.length ? ` ${failed.length}개는 올리지 못했습니다.` : ""}`
            : "파일을 올리지 못했습니다.",
          failed.length > 0,
        );
        if (saved.length === files.length && inserted === saved.length) {
          transferDismissTimeout = setTimeout(() => {
            if (stopped) return;
            setTransfers([]);
            setUploadAdvice("");
          }, 2000);
        }
      } catch (error) {
        items
          .filter(
            (item) => item.status === "queued" || item.status === "uploading",
          )
          .forEach((item) => {
            item.status = controller.signal.aborted ? "cancelled" : "error";
            if (!controller.signal.aborted)
              item.error = (error as Error).message;
          });
        update();
        imageNotice(
          controller.signal.aborted
            ? cancellationReason || "파일 전송이 취소되었습니다."
            : (error as Error).message || "파일을 올리지 못했습니다.",
          true,
        );
      } finally {
        imageUpload = undefined;
        cancelRef.current = null;
        if (!stopped) setUploading(false);
      }
    };
    uploadRef.current = pasteFiles;
    const paste = (event: ClipboardEvent) => {
      const images = terminalClipboardImages(event.clipboardData);
      if (!images.length) {
        composerInputGeneration++;
        return; // Let xterm handle ordinary text unchanged.
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      void pasteFiles(images);
    };
    const mount = element.current!;
    // The typeset transcript and plain terminal share one input. Listen on
    // the pane's DOM so portalled transcript rows and empty padding both work.
    const focusSurface =
      mount.closest<HTMLElement>(".terminal-card") ??
      container.current ??
      mount;
    const focusAfterClick = (event: MouseEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        !visibilityRef.current.active ||
        readOnlyRef.current ||
        infoRef.current.exited ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.detail !== 1 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (
        !mount.contains(target) &&
        !target.closest(".terminal-card-header") &&
        !target.matches(
          ".terminal-card, .terminal-card-body, .terminal-instance, .terminal-surface",
        )
      )
        return;
      if (
        target.closest(
          '.xterm, a, button, input, textarea, select, label, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="dialog"], [role="menuitem"]',
        )
      )
        return;
      if (mount.ownerDocument.getSelection()?.isCollapsed === false) return;
      if (mount.ownerDocument.activeElement !== term.textarea) term.focus();
    };
    focusSurface.addEventListener("click", focusAfterClick);
    const disposeSelection = installTerminalSelection(mount, term, () => true, {
      onChange: () => setHasSelection(Boolean(selectedText())),
      onNotice: (message) => {
        setCopyStatus(message);
        clearTimeout(copyStatusTimeout);
        copyStatusTimeout = setTimeout(() => setCopyStatus(""), 7000);
      },
    });
    const selectedText = () =>
      richSelectedText(mount) ??
      terminalSelectedText(
        mount,
        disposeSelection.getSelection() ?? term.getSelection(),
      );
    let copyStatusTimeout: ReturnType<typeof setTimeout>;
    const copyFeedback = (failed = false) => {
      if (stopped) return;
      setCopyStatus(
        failed
          ? "복사하지 못했습니다. 창을 활성화한 뒤 다시 시도해 주세요."
          : "복사했습니다.",
      );
      clearTimeout(copyStatusTimeout);
      copyStatusTimeout = setTimeout(
        () => setCopyStatus(""),
        failed ? 6000 : 2500,
      );
    };
    const copySelected = () => {
      const text = selectedText();
      if (!text) return;
      void writeLocalClipboard(text).then(
        () => copyFeedback(),
        () => copyFeedback(true),
      );
    };
    copySelectionRef.current = copySelected;
    const captureAnnotation = async (external?: TerminalAnnotationSnapshot) => {
      if (annotationRegistering || annotationInserting) {
        if (external)
          throw new Error(
            "앞의 인용을 넣는 중입니다. 잠시 뒤 다시 시도해 주세요.",
          );
        return;
      }
      const text = external?.text || selectedText();
      if (!text) return;
      const epoch = annotationEpoch.current;
      const thread =
        infoRef.current.agentSessionId || infoRef.current.resumeThreadId;
      const connection = connectionGeneration;
      annotationRegistering = true;
      try {
        if (!terminalReady() || !infoRef.current.agentConnected)
          throw new Error(annotationUnavailable);
        if ((annotationRef.current?.length || 0) >= annotationLimit)
          throw new Error(
            `인용은 한 번에 ${annotationLimit}개까지 가능합니다. 일부를 지워 주세요.`,
          );
        const snapshot =
          external ||
          snapshotTerminalAnnotation(term, text, {
            terminalId: info.id,
            hostName: hostNameRef.current || infoRef.current.hostId,
            title: infoRef.current.title,
            threadId: thread,
            cwd: infoRef.current.cwd,
          });
        setCopyStatus("인용을 넣는 중…");
        let registered: {
          number: number;
          displayNumber?: number;
          reference?: string;
        };
        try {
          registered = await api<typeof registered>(
            `/terminals/${info.id}/annotations`,
            { snapshot },
          );
        } catch (error) {
          throw new Error(annotationApiError(error));
        }
        if (stopped || annotationEpoch.current !== epoch) {
          releaseAnnotations([registered.number]);
          if (external)
            throw new Error(
              "대화가 바뀌어 인용하지 못했습니다. 다시 선택해 주세요.",
            );
          return;
        }
        if (
          !terminalReady() ||
          connectionGeneration !== connection ||
          thread !==
            (infoRef.current.agentSessionId || infoRef.current.resumeThreadId)
        ) {
          releaseAnnotations([registered.number]);
          throw new Error(
            "대화나 연결이 바뀌어 인용하지 못했습니다. 다시 선택해 주세요.",
          );
        }
        if (
          !Number.isSafeInteger(registered.number) ||
          registered.number < 1 ||
          annotationRef.current?.some(
            (item) => item.number === registered.number,
          )
        )
          throw new Error(annotationUnavailable);
        const captured = Object.freeze({
          number: registered.number,
          displayNumber: registered.displayNumber,
          reference: registered.reference,
          snapshot,
          annotation: "",
        });
        pendingAnnotationNumbers.current.add(registered.number);
        const next = [...(annotationRef.current || []), captured];
        annotationRef.current = next;
        setAnnotation(next);
        setCopyStatus("");
      } catch (error) {
        if (!stopped && annotationEpoch.current === epoch)
          setCopyStatus((error as Error).message);
        if (external) throw error;
      } finally {
        annotationRegistering = false;
      }
    };
    quoteSelectionRef.current = () => {
      void captureAnnotation();
    };
    const unregisterIdeAnnotation = registerIdeAnnotation(
      info.id,
      async (selection) => {
        const current = infoRef.current;
        if (
          selection.terminalId !== current.id ||
          selection.hostId !== current.hostId
        )
          throw new Error("인용할 파일과 입력할 터미널의 서버가 다릅니다.");
        await captureAnnotation(
          Object.freeze({
            text: selectionText(selection),
            source: Object.freeze({
              terminalId: current.id,
              hostName: hostNameRef.current || current.hostId,
              title: current.title,
              threadId: current.agentSessionId || current.resumeThreadId,
              cwd: selection.root,
            }),
            capturedAt: new Date().toISOString(),
          }),
        );
      },
    );
    insertAnnotationRef.current = async (references) => {
      if (annotationInserting || annotationRegistering)
        return "앞의 인용을 넣는 중입니다. 잠시 뒤 다시 눌러 주세요.";
      if (
        references.some((item) => item.snapshot.source.terminalId !== info.id)
      )
        return "인용한 터미널과 입력 대상이 다릅니다. 원래 터미널에서 다시 열어 주세요.";
      const threadId =
        infoRef.current.agentSessionId || infoRef.current.resumeThreadId;
      if (
        threadId &&
        references.some(
          (item) =>
            item.snapshot.source.threadId &&
            item.snapshot.source.threadId !== threadId,
        )
      )
        return "인용한 뒤 대화가 바뀌었습니다. 인용을 지우고 지금 대화에서 다시 선택해 주세요.";
      if (!terminalReady())
        return "터미널 연결이 끊겨 입력하지 못했습니다. 질문은 그대로 유지됩니다.";
      if (!infoRef.current.agentConnected || !term.modes.bracketedPasteMode) {
        return "AI 입력창이 준비된 뒤 다시 눌러 주세요. 질문은 그대로 유지됩니다.";
      }
      let prompt: string;
      let attachments: { number: number; annotation: string }[];
      try {
        attachments = buildAnnotationAttachments(references);
        prompt = buildAnnotationPrompt(references);
      } catch (error) {
        return (error as Error).message;
      }
      const epoch = annotationEpoch.current;
      const inputGeneration = composerInputGeneration;
      const connection = connectionGeneration;
      annotationInserting = true;
      try {
        let validation: { ready: boolean };
        try {
          validation = await api<{ ready: boolean }>(
            `/terminals/${info.id}/annotations/attach`,
            {
              annotations: attachments,
            },
          );
        } catch (error) {
          return annotationApiError(error);
        }
        if (!validation.ready) return annotationUnavailable;
        if (
          stopped ||
          annotationEpoch.current !== epoch ||
          composerInputGeneration !== inputGeneration ||
          connectionGeneration !== connection ||
          !terminalReady() ||
          !infoRef.current.agentConnected ||
          !term.modes.bracketedPasteMode ||
          threadId !==
            (infoRef.current.agentSessionId || infoRef.current.resumeThreadId)
        )
          return "입력이나 연결이 바뀌어 넣지 않았습니다. 다시 눌러 주세요.";
        composerInputGeneration++;
        term.paste(prompt);
        for (const item of references)
          pendingAnnotationNumbers.current.delete(item.number);
        disposeSelection.clear();
        term.clearSelection();
        mount.ownerDocument.getSelection()?.removeAllRanges();
        requestAnimationFrame(() => {
          if (!stopped) term.focus();
        });
        setCopyStatus("인용을 입력창에 넣었습니다.");
        clearTimeout(copyStatusTimeout);
        copyStatusTimeout = setTimeout(() => setCopyStatus(""), 4000);
        return null;
      } finally {
        annotationInserting = false;
      }
    };
    const selectionChanged = () => setHasSelection(Boolean(selectedText()));
    const terminalSelection = term.onSelectionChange(selectionChanged);
    mount.ownerDocument.addEventListener("selectionchange", selectionChanged);
    // xterm deduplicates identical ranges. After clearing an annotation, selecting
    // that same text again can skip its event; reconcile once native mouseup ends.
    let selectionFrame = 0;
    const selectionFinished = () => {
      cancelAnimationFrame(selectionFrame);
      selectionFrame = requestAnimationFrame(selectionChanged);
    };
    mount.ownerDocument.addEventListener("mouseup", selectionFinished, true);
    const ownsCopyEvent = (event: Event) => {
      // Browser selection can focus the document instead of xterm's textarea.
      // An unrelated input/dialog must retain its own clipboard handling.
      if (
        event.target instanceof Element &&
        event.target.closest('input,textarea,[contenteditable="true"]') &&
        !event.target.closest(".terminal-mount")
      )
        return false;
      const browserSelection = mount.ownerDocument.getSelection();
      if (
        browserSelection &&
        !browserSelection.isCollapsed &&
        browserSelection.toString()
      )
        return Boolean(terminalSelectedText(mount, ""));
      return (
        (event.target instanceof Node && mount.contains(event.target)) ||
        (visibilityRef.current.active &&
          visibilityRef.current.focused &&
          Boolean(selectedText()) &&
          (event.target === mount.ownerDocument.body ||
            event.target === mount.ownerDocument.documentElement))
      );
    };
    const copyEvent = (event: ClipboardEvent) => {
      if (!ownsCopyEvent(event)) return;
      const text = selectedText();
      if (!text || !event.clipboardData) return;
      // The native Edit > Copy menu can dispatch copy without a renderer keydown.
      // Write synchronously to that trusted event and keep remote stdin untouched.
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      event.stopImmediatePropagation();
      copyFeedback();
    };
    const copyShortcut = (event: KeyboardEvent) => {
      if (!ownsCopyEvent(event)) return;
      if (
        event.key.toLowerCase() !== "c" ||
        event.altKey ||
        (!event.ctrlKey && !event.metaKey)
      )
        return;
      if (!selectedText() && !event.shiftKey) return; // Ordinary Ctrl+C remains SIGINT.
      event.preventDefault();
      event.stopImmediatePropagation();
      copySelected();
    };
    mount.ownerDocument.addEventListener("copy", copyEvent, true);
    mount.ownerDocument.addEventListener("keydown", copyShortcut, true);
    const pasteShortcut = (event: KeyboardEvent) => {
      if (!isTerminalPasteShortcut(event)) return;
      // xterm otherwise sends Ctrl+V as 0x16 and cancels Chromium's paste.
      // Keep the browser default so trusted clipboard image/text data arrives
      // locally; a remote CLI must never try to read its server's clipboard.
      event.stopImmediatePropagation();
    };
    mount.addEventListener("keydown", pasteShortcut, true);
    // Capture before xterm's textarea listener, which only reads text/plain.
    mount.addEventListener("paste", paste, true);
    const pane = container.current!;
    let dragDepth = 0;
    const dragEnter = (event: DragEvent) => {
      if (!isTerminalFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth++;
      setDragging(true);
    };
    const dragOver = (event: DragEvent) => {
      if (!isTerminalFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer)
        event.dataTransfer.dropEffect =
          terminalReady() && !imageUpload ? "copy" : "none";
      setDragging(true);
    };
    const dragLeave = (event: DragEvent) => {
      if (!isTerminalFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!isTerminalFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth = 0;
      setDragging(false);
      try {
        const transfer = event.dataTransfer!;
        if (transfer.types.includes(TERMINAL_FILE_MIME)) {
          if (!terminalReady())
            throw new Error("터미널에 연결된 뒤 파일을 놓아 주세요.");
          const path = droppedTerminalPath(transfer, infoRef.current.hostId);
          if (infoRef.current.agentConnected && !agentPasteReady())
            throw new Error("AI 입력창이 준비된 뒤 파일을 놓아 주세요.");
          pastePath(path, terminalImageFile(path));
          imageNotice(imageAdvice([path]) || "경로를 넣었습니다.");
        } else void pasteFiles(droppedTerminalFiles(transfer));
      } catch (error) {
        imageNotice((error as Error).message, true);
      }
    };
    const dragEnd = () => {
      dragDepth = 0;
      setDragging(false);
    };
    pane.addEventListener("dragenter", dragEnter, true);
    pane.addEventListener("dragover", dragOver, true);
    pane.addEventListener("dragleave", dragLeave, true);
    pane.addEventListener("drop", drop, true);
    window.addEventListener("dragend", dragEnd);
    const unprotectNavigation = protectTerminalFileNavigation();
    const sendSize = (cols: number, rows: number) => {
      if (socket?.readyState !== WebSocket.OPEN || readOnlyRef.current) return;
      const key = `${cols}:${rows}`;
      if (key === lastSentSize) return;
      lastSentSize = key;
      send({ type: "terminal-resize", id: info.id, cols, rows });
    };
    const fittedSize = () => ({
      cols: Math.min(500, Math.max(10, term.cols)),
      rows: Math.min(200, Math.max(3, term.rows)),
    });
    const visible = () =>
      visibilityRef.current.active &&
      !!element.current?.clientWidth &&
      !!element.current?.clientHeight;
    const resize = () => {
      // Replaying cursor-addressed output at today's size corrupts the screen.
      // Both observers and visibility effects wait for the replay write barrier.
      if (!screenReady || repaintTimer || !visible() || readOnlyRef.current)
        return;
      if (!element.current?.clientWidth || !element.current?.clientHeight)
        return;
      fit.fit();
      applySize(term);
      const size = fittedSize();
      const tui =
        infoRef.current.agentConnected ||
        infoRef.current.program === "codex" ||
        infoRef.current.program === "resume" ||
        term.buffer.active.type === "alternate";
      if (needsRedraw && tui && !terminalEnded && !infoRef.current.exited) {
        needsRedraw = false;
        repaintTarget = size;
        const rows = size.rows > 3 ? size.rows - 1 : size.rows + 1;
        term.resize(size.cols, rows);
        sendSize(size.cols, rows);
        // Legacy backends have no resize history. Give the native TUI a real
        // size change so it redraws, without sending any keyboard input.
        repaintTimer = setTimeout(() => {
          repaintTimer = undefined;
          if (stopped || readOnlyRef.current) {
            repaintTarget = undefined;
            needsRedraw = true;
            return;
          }
          if (visible()) fit.fit();
          else if (repaintTarget)
            term.resize(repaintTarget.cols, repaintTarget.rows);
          const target = visible() ? fittedSize() : repaintTarget;
          repaintTarget = undefined;
          if (target) sendSize(target.cols, target.rows);
        }, 120);
      } else sendSize(size.cols, size.rows);
    };
    resizeRef.current = resize;
    controlClaimedRef.current = () => {
      // Sizes rejected while a phone owned input must be sent again after the
      // user's explicit takeover. Never replay keystrokes rejected before it.
      lastSentSize = "";
      sendColors();
      resize();
    };
    const connect = () => {
      setConnected(false);
      const connection = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${getToken()}`,
      );
      socket = connection;
      const generation = ++connectionGeneration;
      const current = () =>
        !stopped &&
        generation === connectionGeneration &&
        socket === connection;
      const recover = (reason: string, code?: number, recreate = false) => {
        if (!current()) return;
        connectionGeneration++;
        watchdog?.dispose();
        restoreAbort?.abort();
        notificationsReady = false;
        screenReady = false;
        clearTimeout(repaintTimer);
        repaintTimer = undefined;
        repaintTarget = undefined;
        cancellationReason = "연결이 끊겨 전송을 중단했습니다.";
        imageUpload?.abort();
        setConnected(false);
        setConnectionStatus("다시 연결 중…");
        reportViewConnection(info.id, reason, code);
        connection.close();
        const delay = Math.min(
          1000 * 2 ** Math.min(recoveryFailures.current++, 4),
          10000,
        );
        retry = setTimeout(
          recreate ? () => setViewEpoch((value) => value + 1) : connect,
          delay,
        );
      };
      restoreAbort = new AbortController();
      const restoreSignal = restoreAbort.signal;
      watchdog = new SocketWatchdog({
        expectsReplay: true,
        heartbeat: hasConnectionMonitoring(),
        onStall: (reason) =>
          recover(
            reason,
            undefined,
            reason === "replay-timeout" && replayReceived,
          ),
      });
      reconnectViewRef.current = (reason = "manual") => {
        reportViewConnection(info.id, reason);
        setViewEpoch((value) => value + 1);
      };
      type LiveOutput = string | { cols: number; rows: number };
      let waiting: LiveOutput[] = [];
      const writeLive = (data: LiveOutput) => {
        if (typeof data === "string") term.write(data);
        else
          term.write("", () => {
            if (current() && readOnlyRef.current)
              term.resize(data.cols, data.rows);
          });
      };
      connection.onopen = () => {
        if (!current()) return;
        watchdog?.opened();
        setConnected(false);
        replayReceived = false;
        notificationsReady = false;
        screenReady = false;
        lastSentSize = "";
        sendColors();
        send({
          type: "subscribe",
          sessions: [],
          terminals: [info.id],
          state: false,
        });
        // A completed answer may have arrived while this view was offline.
        void api<{ blocks: RichTerminalBlock[] }>(
          `/terminals/${info.id}/rich`,
          undefined,
          "GET",
        )
          .then((value) => {
            if (current())
              setRichBlocks((previous) =>
                mergeRichBlocks(previous, value.blocks),
              );
          })
          .catch(() => {});
      };
      connection.onmessage = (e) => {
        if (!current()) return;
        watchdog?.message();
        const event: ServerEvent = JSON.parse(e.data);
        if (event.type === "terminal-control" && event.id === info.id) {
          const control =
            event.control && event.control.expiresAt > Date.now()
              ? event.control
              : null;
          // Hidden terminal views still parse output. Update their authority
          // before processing the following resize, even with no active banner.
          applyReadOnlyRef.current(
            remoteDesktop
              ? control?.clientId !== desktopClientId || !desktopLease(info.id)
              : !!control && control.clientId !== "local",
          );
          publishTerminalControl(event);
        }
        const output = (data: LiveOutput) => {
          if (!notificationsReady) waiting.push(data);
          else writeLive(data);
        };
        if (event.type === "terminal-data" && event.id === info.id) {
          if (!replayReceived) {
            // The first subscribed packet is always the replay, including an empty one.
            replayReceived = true;
            needsRedraw = !event.replay || !!event.replay.truncated;
            rendering = rendering
              .then(async () => {
                if (
                  !(await restoreTerminalReplay(
                    term,
                    event.data,
                    event.replay,
                    current,
                    () =>
                      resetPasteModeEvidence(event.replay?.snapshot === true),
                    restoreSignal,
                  ))
                )
                  return;
                notificationsReady = true;
                for (const data of waiting) writeLive(data);
                waiting = [];
                // New output now follows the restored parser state. Fit only
                // after these buffered live writes, never in the middle of them.
                await writeTerminal(term, "", restoreSignal);
                if (!current()) return;
                screenReady = true;
                watchdog?.ready();
                if (recoveryFailures.current)
                  reportViewConnection(info.id, "ready");
                recoveryFailures.current = 0;
                setConnected(true);
                resize();
              })
              .catch((error) => {
                if (!current()) return;
                push({
                  target: "terminal",
                  targetId: info.id,
                  title: "터미널 화면 복원 실패",
                  body: (error as Error).message,
                });
                recover("restore-failed", undefined, true);
              });
          } else output(event.data);
        }
        if (
          event.type === "terminal-resize" &&
          event.id === info.id &&
          readOnlyRef.current
        ) {
          output({ cols: event.cols, rows: event.rows });
        }
        if (event.type === "terminal-exit" && event.id === info.id) {
          terminalEnded = true;
          cancellationReason = "터미널이 종료되어 전송을 중단했습니다.";
          imageUpload?.abort();
          const ended =
            event.persistent === false &&
            event.connectionIssue &&
            event.connectionIssue !== "remote-exit"
              ? "SSH 연결 끊김"
              : `터미널 종료: ${event.exitCode}`;
          output(`\r\n\x1b[90m[${ended}]\x1b[0m\r\n`);
        }
        if (event.type === "terminal-rich" && event.id === info.id) {
          setRichBlocks((previous) =>
            [
              ...previous.filter((block) => block.id !== event.block.id),
              event.block,
            ].slice(-64),
          );
        }
        if (event.type === "terminal-rich-reset" && event.id === info.id)
          setRichBlocks([]);
        if (event.type === "terminal-live" && event.id === info.id)
          liveDrafts.apply(event);
        if (event.type === "error") {
          // Harbor errors are UI notices, not bytes produced by the remote PTY.
          // Injecting one per rejected key corrupts cursor-addressed CLI output.
          if (/여기서 제어|제어권/.test(event.message)) {
            setControlReason(event.message);
            if (!readOnlyRef.current) {
              applyReadOnlyRef.current(true);
              setControlRefresh((value) => value + 1);
            }
          } else setInputError(event.message);
        }
      };
      connection.onclose = (event) => recover("socket-close", event.code);
      connection.onerror = () => recover("socket-error");
    };
    const annotationInput = new AtomicAnnotationInput();
    const input = term.onData((data) => {
      // A user's edit/submit supersedes the pending attachment batch. Programmatic
      // attachment paste and terminal protocol replies do not count as edits.
      if (!attachmentSending && data && (!data.startsWith("\x1b") || data.startsWith("\x1b[200~")))
        composerInputGeneration++;
      // Replaying an old capability/cursor query must not inject its answer
      // into the shell's current input line when a view reconnects.
      if (
        notificationsReady &&
        !readOnlyRef.current &&
        !terminalEnded &&
        !infoRef.current.exited &&
        !["disconnected", "reconnecting", "connecting"].includes(
          infoRef.current.connectionState || "",
        )
      ) {
        const outgoing =
          infoRef.current.agentConnected && term.modes.bracketedPasteMode
            ? annotationInput.transform(term.buffer.active, data)
            : data;
        if (outgoing)
          send({ type: "terminal-input", id: info.id, data: outgoing });
      }
    });
    const composerKeys = term.onKey(() => {
      composerInputGeneration++;
    });
    const unregisterDraft = registerTerminalDraft(info.id, (draft) => {
      const current = infoRef.current;
      if (
        draft.sessionId !== (current.agentSessionId || current.resumeThreadId)
      )
        throw new Error(
          "주 대화가 변경되어 입력하지 않았습니다. 원래 대화를 다시 연결하세요.",
        );
      if (
        !terminalReady() ||
        !current.agentConnected ||
        !term.modes.bracketedPasteMode ||
        current.agentState === "working"
      )
        throw new Error(
          "AI 입력칸이 준비되지 않아 입력하지 않았습니다. 답변·승인을 확인하거나 요청문을 복사해 직접 붙여넣으세요.",
        );
      composerInputGeneration++;
      term.paste(" " + draft.text);
      term.focus();
    });
    // Explicit calls (tab shown, font changed) fit at once; observed size
    // changes wait until the size holds.
    const settled = settledResize(resize);
    const observer = new ResizeObserver(settled.schedule);
    observer.observe(element.current!);
    connect();
    return () => {
      stopped = true;
      settled.cancel();
      focusSurface.removeEventListener("click", focusAfterClick);
      annotationEpoch.current++;
      releasePendingAnnotations([...pendingAnnotationNumbers.current]);
      annotationRef.current = null;
      connectionGeneration++;
      resizeRef.current = null;
      controlClaimedRef.current = null;
      clearTimeout(repaintTimer);
      if (repaintTarget) sendSize(repaintTarget.cols, repaintTarget.rows);
      sendColorsRef.current = null;
      uploadRef.current = null;
      imageUpload?.abort();
      cancelRef.current = null;
      clearTimeout(statusTimeout);
      clearTimeout(transferDismissTimeout);
      clearTimeout(copyStatusTimeout);
      copySelectionRef.current = null;
      quoteSelectionRef.current = null;
      insertAnnotationRef.current = null;
      disposeSelection();
      terminalSelection.dispose();
      cancelAnimationFrame(selectionFrame);
      mount.ownerDocument.removeEventListener(
        "mouseup",
        selectionFinished,
        true,
      );
      mount.ownerDocument.removeEventListener(
        "selectionchange",
        selectionChanged,
      );
      mount.ownerDocument.removeEventListener("copy", copyEvent, true);
      mount.ownerDocument.removeEventListener("keydown", copyShortcut, true);
      mount.removeEventListener("keydown", pasteShortcut, true);
      mount.removeEventListener("paste", paste, true);
      pane.removeEventListener("dragenter", dragEnter, true);
      pane.removeEventListener("dragover", dragOver, true);
      pane.removeEventListener("dragleave", dragLeave, true);
      pane.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", dragEnd);
      unprotectNavigation();
      clearTimeout(retry);
      watchdog?.dispose();
      restoreAbort?.abort();
      reconnectViewRef.current = null;
      socket?.close();
      observer.disconnect();
      input.dispose();
      composerKeys.dispose();
      unregisterDraft();
      unregisterIdeAnnotation();
      osc9.dispose();
      osc777.dispose();
      bell.dispose();
      pasteModeSet.dispose();
      pasteModeReset.dispose();
      disposeLinks();
      term.dispose();
    };
  }, [info.id, viewEpoch]);
  useEffect(() => {
    let stale = false;
    void api<{ blocks: RichTerminalBlock[] }>(
      `/terminals/${info.id}/rich`,
      undefined,
      "GET",
    )
      .then((value) => {
        if (!stale)
          setRichBlocks((previous) => mergeRichBlocks(previous, value.blocks));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [info.id, info.agentSessionId]);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontFamily = measuredFontFamily(typography.terminalFont, fontsReady);
    term.options.fontSize = typography.terminalSize;
    term.options.lineHeight = typography.terminalLineHeight;
    term.refresh(0, term.rows - 1);
    resizeRef.current?.();
  }, [
    typography.terminalFont,
    typography.terminalSize,
    typography.terminalLineHeight,
    fontsReady,
  ]);
  useLayoutEffect(() => {
    if (termRef.current) termRef.current.options.theme = terminalTheme(theme);
    sendColorsRef.current?.();
  }, [theme, terminalColorsSupported]);
  useLayoutEffect(() => {
    // Rows that the conversation covers can wait for xterm's own next frame.
    if (active && termRef.current && !element.current?.dataset.covered)
      drawHiddenRows(termRef.current);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      if (!visibilityRef.current.active) return;
      resizeRef.current?.();
      if (focused && visibilityRef.current.focused) termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, focused]);
  useEffect(() => {
    if (!nativeTerminal || !active || rawOutput || !connected || info.exited || info.agentKind !== "claude") return;
    return watchClaudeClock(nativeTerminal,info.id,()=>visibilityRef.current.active &&
      !!container.current?.querySelector('.terminal-conversation[data-following="true"]:not([hidden])') &&
      !nativeTerminal.hasSelection() && window.getSelection()?.isCollapsed !== false,
      ()=>`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?token=${getToken()}`,
      ()=>new Terminal({allowProposedApi:true,scrollback:0}),
      ()=>reconnectViewRef.current?.("restore-failed"));
  }, [nativeTerminal,active,rawOutput,connected,info.id,info.exited,info.agentKind,info.agentSessionId]);
  // The upload panel says its advice itself; any other message still shows.
  const uploadNote =
    transfers.length && uploadAdvice && imageStatus.startsWith(uploadAdvice)
      ? ""
      : imageStatus;
  // What this connection lacks; its title says what that means.
  const lacks =
    info.persistent === false
      ? "일반 SSH"
      : info.persistent &&
          info.connectionState === "connected" &&
          info.integration === "unavailable"
        ? "AI 연동 안 됨"
        : "";
  const withoutRecord =
    !rawOutput &&
    canSwitchView &&
    !historySessionId &&
    !info.exited &&
    info.connectionState === "connected";
  // A plain SSH terminal says it in a notice of its own.
  const ended =
    info.exited && info.persistent !== false ? info.disconnectReason : "";
  return (
    <div
      ref={container}
      className={`terminal-instance terminal-with-footer ${active ? "active" : ""} ${dragging ? "file-drop-active" : ""}`}
    >
      <TerminalControlStatus
        id={info.id}
        active={active}
        refresh={controlRefresh}
        blockedReason={controlReason}
        onReadOnlyChange={(value) => applyReadOnlyRef.current(value)}
        onClaim={() => {
          setInputError("");
          setControlReason("");
          termRef.current?.focus();
        }}
      />
      {annotation && (
        <TerminalAnnotationDialog
          annotations={annotation}
          disabled={!connected || Boolean(info.exited)}
          onClose={() => {
            annotationEpoch.current++;
            releasePendingAnnotations([...pendingAnnotationNumbers.current]);
            annotationRef.current = null;
            setAnnotation(null);
          }}
          onRemove={(number) => {
            annotationEpoch.current++;
            releasePendingAnnotations([number]);
            const next =
              annotationRef.current?.filter((item) => item.number !== number) ??
              null;
            annotationRef.current = next;
            setAnnotation(next);
          }}
          onUpdateAnnotation={(number, value) => {
            annotationEpoch.current++;
            const next =
              annotationRef.current?.map((item) =>
                item.number === number
                  ? Object.freeze({ ...item, annotation: value })
                  : item,
              ) ?? null;
            annotationRef.current = next;
            setAnnotation(next);
          }}
          onInsert={async () => {
            const epoch = annotationEpoch.current;
            const error = insertAnnotationRef.current
              ? await insertAnnotationRef.current(annotationRef.current || [])
              : "터미널을 사용할 수 없습니다. 질문은 그대로 유지됩니다.";
            if (!error && annotationEpoch.current === epoch) {
              annotationEpoch.current++;
              annotationRef.current = null;
              setAnnotation(null);
            }
            return error;
          }}
        />
      )}
      <div className="terminal-footer">
        {info.cliApprovalMode === "full-access" && (
          <span
            className="terminal-footer-note"
            title="이 터미널은 승인 없이 명령을 실행하도록 시작했습니다."
          >
            승인 생략
          </span>
        )}
        {lacks && !info.exited && (
          <span className="terminal-footer-note" title={info.persistenceDetail}>
            {lacks}
          </span>
        )}
        <span
          className="terminal-footer-status"
          role={uploadNote || copyStatus ? "status" : undefined}
          title={
            copyStatus ||
            uploadNote ||
            linkHint ||
            (withoutRecord ? "대화 기록을 찾지 못했습니다." : ended) ||
            undefined
          }
        >
          {copyStatus ||
            uploadNote ||
            linkHint ||
            (withoutRecord ? "원문으로 표시" : ended)}
        </span>
        {side && <TerminalSideChat key={info.id} scope={info.id} active={active} binding={side} disabled={!connected}
          renderAnswer={text=><SideMarkdown text={text}/>}
          client={{
            list:signal=>api<{chats:SideChat[]}>("/terminals/"+info.id+"/side-chats",undefined,"GET",signal).then(r=>r.chats),
            send:(text,chatId)=>api<{chat:SideChat}>("/terminals/"+info.id+"/side-chats",{text,...(chatId?{chatId}:{})}).then(r=>r.chat),
            cancel:chatId=>api<{chat:SideChat}>("/terminals/"+info.id+"/side-chats/"+chatId+"/cancel",{}).then(r=>r.chat),
            remove:chatId=>api("/terminals/"+info.id+"/side-chats/"+chatId,undefined,"DELETE").then(()=>undefined),
          }}
          insert={text=>{
            const term=termRef.current;
            if(!term || !connected || !visibilityRef.current.active || readOnlyRef.current ||
                insetChoiceDialog(term.buffer.active) || term.options.disableStdin || term.options.ignoreBracketedPasteMode || !term.modes.bracketedPasteMode ||
                JSON.stringify(sideBinding(infoRef.current))!==JSON.stringify(side))
              throw Error("지금은 입력창에 넣을 수 없습니다. 터미널을 확인한 뒤 다시 시도하세요.");
            validateSidePaste(text);
            term.paste(text);
            term.focus();
          }}/>}
        {canSwitchView && (
          <button
            type="button"
            className="terminal-footer-button"
            aria-pressed={rawOutput}
            onClick={() => {
              setRawOutput((value) => !value);
              termRef.current?.focus();
            }}
          >
            {rawOutput ? "기본 표시로" : "터미널 원문"}
          </button>
        )}
        {hasSelection && (
          <button
            type="button"
            className="terminal-footer-button"
            aria-label="선택한 터미널 텍스트 복사"
            title="Ctrl+C"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => copySelectionRef.current?.()}
          >
            <Copy size={13} /> 복사
          </button>
        )}
        {hasSelection && info.agentConnected && (
          <button
            type="button"
            className="terminal-footer-button"
            aria-label="선택한 내용 인용하여 질문"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => quoteSelectionRef.current?.()}
          >
            <Quote size={13} /> 인용하여 질문
          </button>
        )}
        <button
          type="button"
          className="terminal-footer-button"
          aria-label="터미널에 파일 올리기"
          disabled={!connected || info.exited || uploading}
          onClick={() => imageInput.current?.click()}
        >
          {uploading ? (
            <LoaderCircle size={13} className="spin" />
          ) : (
            <FileUp size={13} />
          )}
          파일 첨부
        </button>
        <input
          ref={imageInput}
          type="file"
          multiple
          hidden
          data-testid={`terminal-image-${info.id}`}
          onChange={(event) => {
            void uploadRef.current?.([...(event.target.files || [])]);
            event.target.value = "";
          }}
        />
      </div>
      {!connected &&
        !info.exited &&
        !["disconnected", "reconnecting"].includes(
          info.connectionState || "",
        ) && (
          <div className="terminal-connecting" role="status">
            <span>{connectionStatus}</span>
            <button
              type="button"
              className="button secondary small"
              onClick={() => reconnectViewRef.current?.()}
            >
              화면 다시 연결
            </button>
          </div>
        )}
      {info.exited && info.persistent === false && info.disconnectReason && (
        <div className="terminal-lifetime-notice" role="status">
          {info.disconnectReason}
        </div>
      )}
      {["disconnected", "reconnecting"].includes(
        info.connectionState || "",
      ) && (
        <div className="terminal-lifetime-notice" role="status">
          <span title={info.persistenceDetail}>
            {info.connectionState === "reconnecting"
              ? "다시 연결 중…"
              : info.disconnectReason || "서버 세션에 연결할 수 없습니다."}
          </span>
          <button
            className="button secondary small"
            disabled={info.connectionState === "reconnecting"}
            onClick={() => {
              void api(`/terminals/${info.id}/reconnect`, {}).catch((error) => {
                if (
                  error instanceof ApiError &&
                  error.code === "authentication"
                )
                  setReconnectDialog(true);
                else setCopyStatus((error as Error).message);
              });
            }}
          >
            {info.connectionIssue === "remote-missing"
              ? "다시 확인"
              : "다시 연결"}
          </button>
        </div>
      )}
      {reconnectDialog && (
        <ReconnectTerminalDialog
          terminal={info}
          onClose={() => setReconnectDialog(false)}
        />
      )}
      {dragging && (
        <div className="terminal-file-drop" role="status">
          <Upload size={30} />
          <b>
            {uploading
              ? "현재 파일 전송이 끝나면 놓아 주세요"
              : "이 터미널에 파일 놓기"}
          </b>
        </div>
      )}
      {transfers.length > 0 && (
        <section
          className="terminal-upload-panel"
          aria-label="터미널 파일 전송"
        >
          <header>
            <b
              role="status"
              title={uploadDestination && `저장 위치: ${uploadDestination}`}
            >
              {uploading
                ? transfers.every(
                    (item) =>
                      item.status !== "queued" && item.status !== "uploading",
                  )
                  ? "입력창에 넣는 중"
                  : "파일 전송 중"
                : "파일 전송"}
            </b>
            <span>
              {transfers.filter((item) => item.status === "done").length}/
              {transfers.length}
            </span>
            <button
              type="button"
              className="icon-button compact"
              aria-label={uploading ? "파일 전송 취소" : "파일 전송 닫기"}
              onClick={() =>
                uploading ? cancelRef.current?.() : setTransfers([])
              }
            >
              <X size={14} />
            </button>
          </header>
          {uploadAdvice && (
            <p className="terminal-upload-advice" role="status">
              {uploadAdvice}
            </p>
          )}
          <ul>
            {transfers.map((item) => (
              <li key={item.id} className={`transfer-${item.status}`}>
                <div>
                  <span title={item.path || item.name}>{item.name}</span>
                  <small>{transferWord(item)}</small>
                </div>
                {item.status === "uploading" && (
                  <progress
                    max={100}
                    value={item.percent}
                    aria-label={`${item.name} 전송률`}
                  />
                )}
                {item.error && <p>{item.error}</p>}
              </li>
            ))}
          </ul>
          {!uploading && transfers.some((item) => item.path) && (
            <button
              type="button"
              className="terminal-copy-paths"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    transfers
                      .filter(
                        (item) =>
                          !transfers.some(
                            (value) => value.path && !value.pathInserted,
                          ) || !item.pathInserted,
                      )
                      .flatMap((item) =>
                        item.path
                          ? [terminalPathForPaste(item.path, false)]
                          : [],
                      )
                      .join(" "),
                  );
                  setCopied(true);
                } catch {
                  setImageStatus(
                    "경로를 복사하지 못했습니다. 파일 탐색기에서 저장된 파일을 확인하세요.",
                  );
                }
              }}
            >
              {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
              {copied
                ? "경로 복사됨"
                : transfers.some((item) => item.pathInserted) &&
                    transfers.some((item) => item.path && !item.pathInserted)
                  ? "남은 경로 복사"
                  : "저장된 경로 복사"}
            </button>
          )}
        </section>
      )}
      <div className="terminal-surface">
        <div
          className="terminal-mount"
          ref={element}
          data-testid={`terminal-${info.id}`}
        >
          {/* Over the oldest visible rows: a strip of its own would take a row
              from the terminal, and the CLI paints everything again then. */}
          {(inputError || notice) && (
            <div className="terminal-attentions">
              {inputError && (
                <div className="terminal-attention" role="alert">
                  <span>{inputError}</span>
                  <button type="button" onClick={() => setInputError("")}>
                    닫기
                  </button>
                </div>
              )}
              {notice && (
                <div className="terminal-attention" role="status">
                  <span title={notice}>{notice}</span>
                  <button type="button" onClick={() => onNoticeRead?.(info.id)}>
                    읽음
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {(info.agentKind || info.screenAgent) && !info.exited && (
          <TerminalUsageBar
            terminal={nativeTerminal}
            drafts={liveDrafts}
            visible={showHarborPanel}
            onRosterShown={setMirroredCrew}
            hostId={info.hostId}
            terminalId={info.id}
            cwd={info.cwd}
            provider={(info.agentKind || info.screenAgent)!}
            sessionId={
              historySessionId || info.agentSessionId || info.resumeThreadId
            }
            active={active}
            working={info.agentState === "working" || !!info.screenWorking}
            waiting={(info.agentState === "waiting" || !!info.screenAsks) && !info.screenWorking}
            talking={info.awaitsPeer}
            restsSince={info.restsSince}
            restsAfter={info.restsAfter}
          />
        )}
      </div>
      {nativeTerminal && (
        <TerminalReader
          term={nativeTerminal}
          info={info}
          blocks={richBlocks}
          drafts={liveDrafts}
          historySessionId={historySessionId}
          raw={rawOutput}
          active={active}
          mirroredCrew={showHarborPanel ? mirroredCrew : undefined}
          onLink={(href) =>
            open(href, {
              hostId: info.hostId,
              cwd: info.cwd,
            })
          }
        />
      )}
    </div>
  );
}
