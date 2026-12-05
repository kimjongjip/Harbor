import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { DirectoryView, FileEntry, HostView } from "../shared/types";
import { api, getToken } from "./api";
import { Modal } from "./Dialogs";
import { PathSuggestInput } from "./PathSuggestInput";
import { downloadHostEntry } from "./host-download";
import { fileUrl, usePreview } from "./ResourcePreview";
import { useFileDrop } from "./useFileDrop";
import { selectionFromFiles, type UploadSelection } from "./upload-selection";
import { prepareUploadSelection } from "./upload-plan";
import { needsFileAuthentication } from "./file-errors";
import { uploadInChunks } from "./chunked-upload";

export default function DirectoryTree({
  host,
  initialPath,
  onTerminal,
  onBrowse,
  onConnect,
}: {
  host?: HostView;
  initialPath?: string;
  onTerminal: (hostId: string, path: string) => void;
  onBrowse: (hostId: string, path: string) => void;
  onConnect: (host: HostView) => void;
}) {
  const preview = usePreview();
  const [root, setRoot] = useState<DirectoryView | null>(null);
  const [address, setAddress] = useState(initialPath || host?.defaultCwd || "");
  const [nodes, setNodes] = useState<Record<string, DirectoryView>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [authRequired, setAuthRequired] = useState(false);
  function reportError(value: unknown) {
    setError(typeof value === "string" ? value : (value as Error).message);
    setAuthRequired(needsFileAuthentication(value));
  }
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState("");
  const [menu, setMenu] = useState<{
    entry: FileEntry;
    parent: string;
    x: number;
    y: number;
  } | null>(null);
  const [removing, setRemoving] = useState<{
    entry: FileEntry;
    parent: string;
  } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [uploadState, setUploadState] = useState("");
  const [uploading, setUploading] = useState(false);
  const generation = useRef(0);
  const uploadBusy = useRef(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
    return () => uploadAbort.current?.abort();
  }, []);
  const hostId = host?.id;
  const drop = useFileDrop({
    scopeKey: hostId,
    rootPath: root?.path,
    busy: uploading || busy,
    onFiles: (selection, path) => upload(selection, path),
    onError: reportError,
  });
  async function load(path: string) {
    if (!hostId) return;
    const gen = ++generation.current;
    setBusy(true);
    setError("");
    setMenu(null);
    try {
      const view = await api<DirectoryView>(
        `/hosts/${hostId}/files?${new URLSearchParams({ path })}`,
        undefined,
        "GET",
      );
      if (gen !== generation.current) return;
      setRoot(view);
      setAddress(view.path);
      setNodes({});
      setExpanded([]);
    } catch (err) {
      if (gen === generation.current) reportError(err);
    } finally {
      if (gen === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    setRoot(null);
    setNodes({});
    setExpanded([]);
    setSelected("");
    const path = initialPath || host?.defaultCwd || "";
    setAddress(path);
    if (hostId) void load(path);
    return () => {
      generation.current++;
    };
  }, [hostId, initialPath, host?.status]);
  async function toggle(entry: FileEntry) {
    if (expanded.includes(entry.path)) {
      setExpanded((prev) => prev.filter((p) => p !== entry.path));
      return;
    }
    const gen = generation.current;
    if (!nodes[entry.path]) {
      try {
        const view = await api<DirectoryView>(
          `/hosts/${hostId}/files?${new URLSearchParams({ path: entry.path })}`,
          undefined,
          "GET",
        );
        if (generation.current !== gen) return;
        setNodes((prev) => ({ ...prev, [entry.path]: view }));
      } catch (err) {
        if (generation.current === gen) reportError(err);
        return;
      }
    }
    if (generation.current === gen)
      setExpanded((prev) => [...new Set([...prev, entry.path])]);
  }
  /** Reread one shown folder after a change, keeping the rest of the tree. */
  async function reread(path: string) {
    if (!hostId) return;
    const gen = generation.current;
    try {
      const view = await api<DirectoryView>(
        `/hosts/${hostId}/files?${new URLSearchParams({ path })}`,
        undefined,
        "GET",
      );
      if (generation.current !== gen) return;
      if (path === root?.path) setRoot(view);
      else setNodes((prev) => ({ ...prev, [path]: view }));
    } catch (err) {
      if (generation.current === gen) reportError(err);
    }
  }
  /** Go to a typed or suggested entry: open a folder as the root, or show a
   * file selected in its folder and preview it as a click on it would. */
  async function reveal(entry: FileEntry, dir: string) {
    if (entry.kind === "directory" || entry.kind === "symlink") {
      await load(entry.path);
      return;
    }
    await load(dir);
    setSelected(entry.path);
    requestAnimationFrame(() =>
      document
        .querySelector(".directory-row.selected")
        ?.scrollIntoView({ block: "nearest" }),
    );
    if (hostId) preview(entry.path, { hostId, cwd: dir });
  }
  function confirmRemove(entry: FileEntry, parent: string) {
    setMenu(null);
    setRemoveError("");
    setRemoving({ entry, parent });
  }
  async function upload(selection: UploadSelection, target = root?.path) {
    if (
      !target ||
      !hostId ||
      uploadBusy.current ||
      (!selection.files.length && !selection.directories.length)
    )
      return;
    uploadBusy.current = true;
    const controller = new AbortController();
    uploadAbort.current = controller;
    setUploading(true);
    setError("");
    const gen = generation.current;
    const rootPath = root?.path;
    let completed = 0;
    let changed = false;
    try {
      setUploadState(`${host?.name} · 폴더와 파일 업로드 준비 → ${target}`);
      const plan = await prepareUploadSelection(
        hostId,
        target,
        selection,
        controller.signal,
      );
      const originals = new Map(
        selection.files.map((item) => [item.relativePath, item.file]),
      );
      changed = plan.directoryCount > 0;
      for (const [i, item] of plan.files.entries()) {
        controller.signal.throwIfAborted();
        const file = originals.get(item.relativePath);
        if (!file) throw new Error("업로드할 파일 목록을 확인하지 못했습니다.");
        const status = (percent?: number) => {
          if (generation.current === gen)
            setUploadState(
              `${i + 1}/${plan.files.length} · ${item.relativePath}${percent === undefined ? "" : ` ${percent}%`} → ${target}`,
            );
        };
        status();
        let shown = -1;
        await uploadInChunks(
          file,
          {
            start: `/api/hosts/${encodeURIComponent(hostId)}/files/uploads`,
            body: { path: item.directory, name: item.name, size: file.size },
          },
          {
            headers: () => ({ "X-Harbor-Token": getToken() }),
            signal: controller.signal,
            onProgress: ({ percent }) => {
              if (percent === shown || file.size < 8 * 1024 * 1024) return;
              shown = percent;
              status(percent);
            },
          },
        );
        completed++;
        changed = true;
      }
      if (generation.current === gen)
        setUploadState(
          `${completed}개 파일${plan.directoryCount ? ` · ${plan.directoryCount}개 폴더` : ""} 업로드 완료 · ${target}`,
        );
    } catch (err) {
      if (generation.current === gen) {
        if (!controller.signal.aborted) reportError(err);
        setUploadState(
          `${controller.signal.aborted ? "업로드 취소" : "업로드 중단"} · ${completed}개 파일 완료 · ${target}`,
        );
      }
    } finally {
      uploadBusy.current = false;
      uploadAbort.current = null;
      setUploading(false);
      if (changed && generation.current === gen) {
        try {
          const view = await api<DirectoryView>(
            `/hosts/${hostId}/files?${new URLSearchParams({ path: target })}`,
            undefined,
            "GET",
          );
          if (generation.current === gen) {
            if (target === rootPath) setRoot(view);
            else {
              setNodes((prev) => ({ ...prev, [target]: view }));
              setExpanded((prev) => [...new Set([...prev, target])]);
            }
          }
        } catch (err) {
          if (generation.current === gen) reportError(err);
        }
      }
    }
  }
  function entries(view: DirectoryView, depth = 0) {
    return view.entries
      .filter((entry) => showHidden || !entry.name.startsWith("."))
      .map((entry) => {
        const directory = entry.kind === "directory";
        const isExpanded = expanded.includes(entry.path);
        return (
          <div
            key={entry.path}
            role="treeitem"
            aria-expanded={directory ? isExpanded : undefined}
          >
            <button
              className={`directory-row ${selected === entry.path ? "selected" : ""} ${drop.dragging && drop.targetPath === entry.path && directory ? "drop-target" : ""}`}
              {...drop.rowProps(
                directory ? entry.path : view.path,
                directory && !isExpanded ? () => void toggle(entry) : undefined,
              )}
              style={{ paddingLeft: 10 + depth * 14 }}
              title={entry.path}
              draggable={entry.kind === "file"}
              onDragStart={(event) => {
                if (entry.kind !== "file" || !hostId) {
                  event.preventDefault();
                  return;
                }
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData(
                  "application/x-harbor-file",
                  JSON.stringify({ hostId, path: entry.path, kind: "file" }),
                );
                event.dataTransfer.setData("text/plain", entry.path);
              }}
              onClick={() => {
                setSelected(entry.path);
                if (directory) void toggle(entry);
                else preview(entry.path, { hostId: hostId!, cwd: root!.path });
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setSelected(entry.path);
                setMenu({
                  entry,
                  parent: view.path,
                  x: Math.min(event.clientX, window.innerWidth - 230),
                  y: Math.min(event.clientY, window.innerHeight - 240),
                });
              }}
              onKeyDown={(event) => {
                if (event.key === "Delete") {
                  event.preventDefault();
                  confirmRemove(entry, view.path);
                }
              }}
            >
              {directory ? (
                isExpanded ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )
              ) : (
                <span className="directory-indent" />
              )}
              {directory ? (
                isExpanded ? (
                  <FolderOpen size={15} />
                ) : (
                  <Folder size={15} />
                )
              ) : (
                <FileIcon size={14} />
              )}
              <span>{entry.name}</span>
            </button>
            {directory && isExpanded && nodes[entry.path] && depth < 20 && (
              <div role="group">{entries(nodes[entry.path], depth + 1)}</div>
            )}
          </div>
        );
      });
  }
  return (
    <section
      className={`directory-explorer ${drop.dragging ? "dragging" : ""}`}
      aria-label="서버 파일 탐색기"
      {...drop.containerProps}
    >
      <header className="explorer-header">
        <b>파일 탐색기</b>
        <span title={host?.name}>{host?.name || "서버 선택"}</span>
        <button
          className="icon-button compact"
          title="파일 업로드"
          aria-label="탐색기 파일 업로드"
          disabled={!root || uploading || drop.collecting}
          onClick={() => uploadInput.current?.click()}
        >
          <Upload size={14} />
        </button>
        <button
          className="icon-button compact"
          title="폴더 업로드"
          aria-label="탐색기 폴더 업로드"
          disabled={!root || uploading || drop.collecting}
          onClick={() => folderInput.current?.click()}
        >
          <Folder size={14} />
        </button>
        <button
          className="icon-button compact"
          aria-label="탐색기 새로고침"
          disabled={busy || !host}
          onClick={() => void load(root?.path || address)}
        >
          <RefreshCw size={14} className={busy ? "spin" : ""} />
        </button>
      </header>
      <form
        className="explorer-path"
        onSubmit={(event) => {
          event.preventDefault();
          void load(address);
        }}
      >
        <button
          type="button"
          className="icon-button compact"
          title="상위 폴더"
          disabled={!root || root.parent === root.path}
          onClick={() => void load(root!.parent)}
        >
          <ArrowUp size={14} />
        </button>
        <PathSuggestInput
          value={address}
          onChange={setAddress}
          base={root?.path}
          scope={hostId || ""}
          list={(dir, signal) =>
            api<DirectoryView>(
              `/hosts/${hostId}/files?${new URLSearchParams({ path: dir })}`,
              undefined,
              "GET",
              signal,
            ).then((view) => view.entries)
          }
          onPick={(entry, dir) => void reveal(entry, dir)}
          inputProps={{
            "aria-label": "탐색기 폴더 경로",
            placeholder: "경로나 이름 입력",
          }}
        />
        <button className="icon-button compact" aria-label="폴더로 이동">
          <ChevronRight size={14} />
        </button>
      </form>
      {error && (
        <div className="explorer-error" role="alert">
          <p>{error}</p>
          {host?.kind === "ssh" && authRequired && (
            <button
              className="button secondary small"
              onClick={() => onConnect(host)}
            >
              서버 인증
            </button>
          )}
          <button
            className="icon-button compact"
            aria-label="탐색기 오류 닫기"
            onClick={() => setError("")}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div
        className="directory-tree"
        role="tree"
        aria-label={`${host?.name || "서버"} 디렉터리`}
      >
        {busy && !root ? (
          <div className="explorer-placeholder">
            <LoaderCircle size={18} className="spin" />
            폴더를 불러오는 중
          </div>
        ) : root ? (
          entries(root)
        ) : (
          <div className="explorer-placeholder">
            <Folder size={22} />
            <p>서버의 작업 폴더를 선택하세요.</p>
          </div>
        )}
        {root &&
          !root.entries.some(
            (entry) => showHidden || !entry.name.startsWith("."),
          ) && (
            <p className="explorer-placeholder">
              {root.entries.length
                ? "숨김 항목만 있습니다. ‘숨김 파일’을 켜서 확인하세요."
                : "빈 폴더입니다."}
            </p>
          )}
        {root?.truncated && (
          <p className="explorer-placeholder">
            처음 5,000개 항목만 표시합니다.
          </p>
        )}
      </div>
      {drop.dragging && (
        <div className="explorer-drop-overlay">
          <Upload size={24} />
          <b>{host?.name}에 업로드</b>
          <span>{drop.targetPath || "먼저 폴더를 여세요."}</span>
        </div>
      )}
      <footer className="explorer-footer">
        <label>
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) => setShowHidden(event.target.checked)}
          />
          숨김 파일
        </label>
        <button
          title="넓은 파일 탐색 화면"
          onClick={() => hostId && onBrowse(hostId, root?.path || address)}
        >
          <FolderOpen size={13} />
          크게 보기
        </button>
      </footer>
      {uploadState && (
        <div className="explorer-upload" role="status">
          {uploading && <LoaderCircle size={12} className="spin" />}
          {uploadState}
          {uploading && (
            <button
              className="button ghost small"
              onClick={() => uploadAbort.current?.abort()}
            >
              취소
            </button>
          )}
        </div>
      )}
      {drop.collecting && (
        <p className="explorer-upload" role="status">
          <LoaderCircle size={12} className="spin" />
          폴더와 파일 목록을 읽는 중…
        </p>
      )}
      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        aria-label="탐색기 업로드 파일"
        onChange={(event) => {
          try {
            void upload(selectionFromFiles(event.target.files || []));
          } catch (err) {
            reportError(err);
          }
          event.target.value = "";
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        aria-label="탐색기 업로드 폴더"
        onChange={(event) => {
          try {
            void upload(selectionFromFiles(event.target.files || []));
          } catch (err) {
            reportError(err);
          }
          event.target.value = "";
        }}
      />
      {menu && (
        <>
          <button
            className="directory-menu-scrim"
            aria-label="파일 메뉴 닫기"
            onClick={() => setMenu(null)}
          />
          <div
            className="directory-context-menu"
            role="menu"
            style={{ left: menu.x, top: menu.y }}
          >
            {menu.entry.kind === "directory" ? (
              <button
                role="menuitem"
                onClick={() => {
                  downloadHostEntry(hostId!, menu.entry);
                  setMenu(null);
                }}
              >
                <ArrowDownToLine size={14} />
                폴더 압축 다운로드
              </button>
            ) : (
              <a
                role="menuitem"
                href={fileUrl(hostId!, menu.entry.path)}
                download
                onClick={() => setMenu(null)}
              >
                <ArrowDownToLine size={14} />
                다운로드
              </a>
            )}
            <button
              role="menuitem"
              onClick={() => {
                const path = menu.entry.path;
                onTerminal(
                  hostId!,
                  menu.entry.kind === "directory"
                    ? path
                    : path.slice(
                        0,
                        Math.max(
                          path.lastIndexOf("/"),
                          path.lastIndexOf("\\"),
                        ) + 1,
                      ),
                );
                setMenu(null);
              }}
            >
              <Terminal size={14} />
              여기서 터미널 열기
            </button>
            <button
              role="menuitem"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(menu.entry.path);
                  setMenu(null);
                } catch {
                  reportError("경로를 복사하지 못했습니다.");
                }
              }}
            >
              <FileIcon size={14} />
              경로 복사
            </button>
            <button
              role="menuitem"
              className="danger"
              onClick={() => confirmRemove(menu.entry, menu.parent)}
            >
              <Trash2 size={14} />
              삭제
            </button>
          </div>
        </>
      )}
      {removing && (
        <Modal
          title={removing.entry.kind === "directory" ? "폴더 삭제" : "삭제"}
          subtitle={`${host?.name || ""} · ${removing.entry.path}`}
          onClose={() => {
            if (!removeBusy) setRemoving(null);
          }}
        >
          <div className="modal-body">
            <p>
              <b>{removing.entry.name}</b>을(를) 삭제할까요?
            </p>
            {removing.entry.kind === "directory" && (
              <p>폴더 안의 모든 파일과 하위 폴더도 함께 삭제됩니다.</p>
            )}
            {removing.entry.kind === "symlink" && (
              <p>링크만 삭제하며 링크가 가리키는 대상은 그대로 둡니다.</p>
            )}
            <p>휴지통으로 옮기지 않으며 되돌릴 수 없습니다.</p>
            {removeError && <div className="form-error">{removeError}</div>}
          </div>
          <footer className="modal-footer">
            <button
              type="button"
              className="button ghost"
              disabled={removeBusy}
              onClick={() => setRemoving(null)}
            >
              취소
            </button>
            <button
              className="button danger"
              disabled={removeBusy}
              onClick={async () => {
                if (!hostId) return;
                setRemoveBusy(true);
                setRemoveError("");
                try {
                  await api(`/hosts/${hostId}/files/delete`, {
                    path: removing.entry.path,
                  });
                  const { entry, parent } = removing;
                  setRemoving(null);
                  setExpanded((prev) =>
                    prev.filter(
                      (path) =>
                        path !== entry.path &&
                        !path.startsWith(entry.path + "/") &&
                        !path.startsWith(entry.path + "\\"),
                    ),
                  );
                  void reread(parent);
                } catch (err) {
                  setRemoveError((err as Error).message);
                } finally {
                  setRemoveBusy(false);
                }
              }}
            >
              {removeBusy ? (
                <LoaderCircle size={14} className="spin" />
              ) : (
                <Trash2 size={14} />
              )}
              삭제
            </button>
          </footer>
        </Modal>
      )}
    </section>
  );
}
