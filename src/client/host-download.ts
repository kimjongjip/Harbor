import type { FileEntry } from "../shared/types";
import { getToken } from "./api";
import { trackDownload } from "./downloads";

/** Save a host's file, or a folder as one archive made on that host
 * (`.tar.gz` from an SSH server, `.zip` from this computer). The desktop
 * app shows the download in its tray until it is saved or fails. */
export function downloadHostEntry(
  hostId: string,
  entry: Pick<FileEntry, "kind" | "name" | "path">,
) {
  const folder = entry.kind === "directory";
  const href = new URL(
    `/api/hosts/${encodeURIComponent(hostId)}/files/${folder ? "download-folder" : "download"}?${new URLSearchParams({ path: entry.path, token: getToken() })}`,
    window.location.href,
  ).href;
  trackDownload(href, entry.name, folder, () => downloadHostEntry(hostId, entry));
  const link = document.createElement("a");
  link.href = href;
  // The server names a folder's archive and picks its extension.
  link.download = folder ? "" : entry.name;
  link.rel = "noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}
