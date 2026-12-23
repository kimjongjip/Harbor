import { api } from "./api";

/** Reads a file for its preview. A relative path that is not below `cwd` can
 * also lie in `also`. */
export async function readPreview<T extends { resolvedFrom?: string }>(
  { hostId, cwd, also }: { hostId: string; cwd: string; also?: string },
  path: string,
): Promise<T> {
  const read = (cwd: string) =>
    api<T>(
      `/hosts/${encodeURIComponent(hostId)}/files/preview?${new URLSearchParams({ path, cwd })}`,
      undefined,
      "GET",
    );
  try {
    return await read(cwd);
  } catch (error) {
    if (!also || also === cwd || /^(?:[A-Za-z]:[/\\]|[/\\]|~[/\\])/.test(path)) throw error;
    // Where it is not there either, the first answer says more.
    const found = await read(also).catch(() => {
      throw error;
    });
    return { ...found, resolvedFrom: found.resolvedFrom || also };
  }
}

// Older running backends expand ~/ for filenames, but reject it as cwd.
// Resolve through that existing endpoint without restarting any terminals.
export async function resolvePreviewBase(hostId: string, cwd: string) {
  if (cwd !== "~" && !cwd.startsWith("~/") && !cwd.startsWith("~\\")) return cwd;
  const result = await api<{ kind: string; path: string }>(
    `/hosts/${hostId}/files/preview?${new URLSearchParams({ path: cwd === "~" ? "~/" : cwd, cwd: "" })}`,
    undefined, "GET",
  );
  if (result.kind !== "directory") throw new Error("기준 폴더가 디렉터리가 아닙니다.");
  return result.path;
}
