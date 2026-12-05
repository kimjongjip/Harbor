interface WorkspaceTabPlacement {
  key: string;
  home: string;
  own: string[];
  other: string[];
}
interface Window {
  harborDesktop?: {
    readonly platform: string;
    awaitWorkspaceActivation?: () => Promise<boolean>;
    readonly version: string;
    updateState?: () => Promise<import("./UpdateButton").DesktopUpdateState>;
    checkUpdate?: () => Promise<
      import("./UpdateButton").DesktopUpdateState | null
    >;
    installUpdate?: () => Promise<
      import("./UpdateButton").DesktopUpdateState | null
    >;
    restartUpdate?: () => Promise<
      import("./UpdateButton").DesktopUpdateState | null
    >;
    onUpdateState?: (
      callback: (state: import("./UpdateButton").DesktopUpdateState) => void,
    ) => () => void;
    backendState?: () => Promise<{
      phase: "ready" | "recovering" | "failed";
      attempt: number;
      revision: number;
    }>;
    onBackendState?: (
      callback: (state: {
        phase: "ready" | "recovering" | "failed";
        attempt: number;
        revision: number;
      }) => void,
    ) => () => void;
    retryBackend?: () => Promise<unknown>;
    onDownload?: (
      callback: (download: import("./downloads").DesktopDownload) => void,
    ) => () => void;
    showDownload?: (id: string) => Promise<boolean>;
    cancelDownload?: (id: string) => Promise<boolean>;
    writeClipboardText?: (text: string) => Promise<boolean>;
    detachedTerminals: () => Promise<string[]>;
    workspaceTabs?: () => WorkspaceTabPlacement;
    newWorkspace?: () => Promise<boolean>;
    onWorkspaceTabs?: (
      callback: (value: WorkspaceTabPlacement) => void,
    ) => () => void;
    receiveTab?: (
      id: string,
      before?: string,
      paneDrop?: boolean,
    ) => Promise<boolean>;
    onDetachedTerminals: (callback: (ids: string[]) => void) => () => void;
    focusTerminalWindow: (id: string) => Promise<boolean>;
    onTerminalSelection?: (callback: (id: string) => void) => () => void;
    detachTerminal: (id: string) => Promise<boolean>;
    startTabDrag: (id: string) => Promise<string | null>;
    readonly nativeTabTearOff?: boolean;
    endTabDrag: (token: string) => Promise<boolean>;
    cancelTabDrag: (token: string) => void;
  };
}
