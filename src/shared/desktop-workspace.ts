// Appearance only. Never copy drafts, credentials, editor contents or device tokens.
export const desktopPreferenceKeys = [
  "harbor.theme",
  "harbor.typography.v1",
  "harbor.crewAppearance",
  "harbor.sidebarWidth",
  "harbor.ideExplorerWidth",
  "harbor.serverOrder.v1",
  "harbor.usagePanelWidth",
  "harbor.terminalTree",
] as const;
export const workspacePages = [
  "hosts",
  "terminals",
  "files",
  "teams",
  "notes",
  "journal",
] as const;
export type WorkspacePage = (typeof workspacePages)[number];
export const workspaceSidebars = [
  "servers",
  "files",
  "activity",
  "teams",
  "notes",
  "journal",
] as const;
export type WorkspaceSidebar = (typeof workspaceSidebars)[number];
/** What a window that is still open from an older version calls them. */
export const currentWorkspaceName = (name: unknown) =>
  name === "day"
    ? "journal"
    : name === "research" || name === "debates"
      ? "teams"
      : name;
export interface DesktopWorkspace {
  activeId: string;
  page: WorkspacePage;
  workspaceView: "terminal" | "ide";
  sidebar: WorkspaceSidebar;
  sidebarVisible: boolean;
  preferences: Partial<Record<(typeof desktopPreferenceKeys)[number], string>>;
}
