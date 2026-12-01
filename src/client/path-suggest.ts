import type { FileEntry } from "../shared/types";

/** Split typed text into the folder to list and the name to match there.
 * "/home/jongjip/lab" lists /home/jongjip for "lab"; "/home/jongjip/" lists
 * the folder itself; a bare name ("notes") looks in `base`. Windows paths
 * ("D:\work\Doc") work the same way. */
export function pathQuery(
  text: string,
  base?: string,
): { dir: string; prefix: string } | null {
  if (!text.trim()) return null;
  const cut = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  if (cut < 0) return base ? { dir: base, prefix: text } : null;
  let dir = text.slice(0, cut + 1);
  const prefix = text.slice(cut + 1);
  if (!/^(?:[\\/]|~(?:[\\/]|$)|[A-Za-z]:[\\/])/.test(dir)) {
    if (!base) return null;
    const separator = base.includes("\\") && !base.includes("/") ? "\\" : "/";
    dir = base.replace(/[\\/]+$/, "") + separator + dir;
  }
  // Keep a root ("/", "C:\") intact; drop the separator after other folders.
  if (!/^(?:[\\/]|[A-Za-z]:[\\/])$/.test(dir)) dir = dir.replace(/[\\/]+$/, "");
  return { dir, prefix };
}

/** Names starting with the typed text first, then names containing it;
 * folders before files. Hidden entries appear once the text starts with ".". */
export function rankEntries(
  entries: readonly FileEntry[],
  prefix: string,
  limit = 50,
): FileEntry[] {
  const needle = prefix.toLocaleLowerCase();
  const starts: FileEntry[] = [],
    contains: FileEntry[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") && !needle.startsWith(".")) continue;
    const name = entry.name.toLocaleLowerCase();
    if (name.startsWith(needle)) starts.push(entry);
    else if (needle && name.includes(needle)) contains.push(entry);
  }
  const order = (a: FileEntry, b: FileEntry) =>
    Number(b.kind === "directory") - Number(a.kind === "directory") ||
    a.name.localeCompare(b.name);
  return [...starts.sort(order), ...contains.sort(order)].slice(0, limit);
}

/** The text that continues browsing into an entry: folders end with a separator. */
export function completion(entry: FileEntry) {
  if (entry.kind !== "directory") return entry.path;
  const separator =
    entry.path.includes("\\") && !entry.path.includes("/") ? "\\" : "/";
  return entry.path.replace(/[\\/]+$/, "") + separator;
}
