import { useEffect, useId, useRef, useState } from "react";
import { File as FileGlyph, Folder, LoaderCircle } from "lucide-react";
import type { FileEntry } from "../shared/types";
import { completion, pathQuery, rankEntries } from "./path-suggest";
import "./path-suggest.css";

/** A path input that lists matching files and folders while typing. A click
 * (or Enter on a highlighted row) picks the entry; Tab completes the text;
 * Enter with nothing highlighted keeps the surrounding form's own submit. */
export function PathSuggestInput({
  value,
  onChange,
  base,
  scope,
  list,
  onPick,
  inputProps,
}: {
  value: string;
  onChange(value: string): void;
  /** Folder for bare names and relative paths. */
  base?: string;
  /** Changing it (another host or workspace) drops cached listings. */
  scope: string;
  list(dir: string, signal: AbortSignal): Promise<readonly FileEntry[]>;
  /** `dir` is the folder the entry was listed from. Return true to keep the
   * list open, e.g. after completing into a folder. */
  onPick(entry: FileEntry, dir: string): boolean | void;
  inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(-1);
  const cache = useRef(new Map<string, readonly FileEntry[]>());
  const listbox = useId();
  useEffect(() => cache.current.clear(), [scope]);
  useEffect(() => {
    const query = open ? pathQuery(value, base) : null;
    setActive(-1);
    if (!query) {
      setItems([]);
      setLoading(false);
      setFailed(false);
      return;
    }
    const key = `${scope}\n${query.dir}`;
    const cached = cache.current.get(key);
    if (cached) {
      setItems(rankEntries(cached, query.prefix));
      setLoading(false);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      list(query.dir, controller.signal)
        .then((entries) => {
          if (controller.signal.aborted) return;
          cache.current.set(key, entries);
          if (cache.current.size > 24)
            cache.current.delete(cache.current.keys().next().value!);
          setItems(rankEntries(entries, query.prefix));
          setFailed(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setItems([]);
          setFailed(true);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, value, base, scope]);
  const pick = (entry: FileEntry) => {
    const dir = pathQuery(value, base)?.dir ?? "";
    if (!onPick(entry, dir)) setOpen(false);
  };
  const shown = open && !!pathQuery(value, base);
  return (
    <div className="path-suggest">
      <input
        {...inputProps}
        value={value}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listbox}
        aria-autocomplete="list"
        aria-activedescendant={
          shown && active >= 0 ? `${listbox}-${active}` : undefined
        }
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && shown) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            if (!items.length) return;
            event.preventDefault();
            setOpen(true);
            setActive((index) =>
              event.key === "ArrowDown"
                ? Math.min(items.length - 1, index + 1)
                : Math.max(-1, index - 1),
            );
          } else if (event.key === "Enter" && shown && active >= 0) {
            event.preventDefault();
            pick(items[active]);
          } else if (event.key === "Tab" && shown && items.length) {
            event.preventDefault();
            onChange(completion(items[Math.max(active, 0)]));
          }
        }}
      />
      {shown && (
        <ul className="path-suggest-list" id={listbox} role="listbox">
          {items.map((entry, index) => (
            <li
              key={entry.path}
              id={`${listbox}-${index}`}
              role="option"
              aria-selected={index === active}
              className="path-suggest-item"
              title={entry.path}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(entry)}
            >
              {entry.kind === "directory" ? (
                <Folder size={14} />
              ) : (
                <FileGlyph size={14} />
              )}
              <span>{entry.name}</span>
            </li>
          ))}
          {!items.length && (
            <li className="path-suggest-empty" aria-disabled="true">
              {loading ? (
                <>
                  <LoaderCircle size={13} className="spin" /> 찾는 중…
                </>
              ) : failed ? (
                "이 경로의 폴더를 읽을 수 없습니다."
              ) : (
                "일치하는 항목이 없습니다."
              )}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
