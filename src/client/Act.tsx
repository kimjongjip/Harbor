import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** A button that tells for a moment that it worked. */
export function Act({
  icon,
  label,
  done,
  title,
  disabled,
  act,
  onError,
}: {
  icon?: ReactNode;
  label: string;
  done?: string;
  title?: string;
  disabled?: boolean;
  act(): Promise<unknown> | void;
  onError(message: string): void;
}) {
  const [state, setState] = useState<"" | "busy" | "done">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      title={title}
      disabled={disabled || state === "busy"}
      onClick={async () => {
        setState("busy");
        onError("");
        try {
          await act();
          setState(done ? "done" : "");
          timer.current = setTimeout(() => setState(""), 2500);
        } catch (e) {
          setState("");
          onError((e as Error).message);
        }
      }}
    >
      {icon}
      {state === "done" ? done : label}
    </button>
  );
}

/** Buttons that are seldom needed, behind one. */
export function More({ label = "더 보기", children }: { label?: string; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = box.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        menu.querySelector("summary")?.focus();
      } else if (menu.contains(event.target as Node)) return;
      menu.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="act-more" ref={box}>
      <summary>
        {label}
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div onClick={() => box.current && (box.current.open = false)}>{children}</div>
    </details>
  );
}
