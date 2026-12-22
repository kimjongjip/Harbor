import { useEffect, useRef, useState, type ReactNode } from "react";

/** A button that tells for a moment that it worked. */
export function Act({
  icon,
  label,
  done,
  title,
  disabled,
  main,
  act,
  onError,
}: {
  icon: ReactNode;
  label: string;
  done?: string;
  title?: string;
  disabled?: boolean;
  main?: boolean;
  act(): Promise<unknown> | void;
  onError(message: string): void;
}) {
  const [state, setState] = useState<"" | "busy" | "done">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={main ? "main" : undefined}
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
      {icon} {state === "done" ? done : label}
    </button>
  );
}
