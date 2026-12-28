import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** The reader's place in a chat that grows at its end.
 *
 * The scroller is column-reverse: scrollTop 0 is the newest line and older
 * pages grow above without moving anything, so following the bottom and
 * loading history need no script (iOS Safari has no scroll anchoring, and
 * scripted scrolling fights its momentum). Only growth below a reader who
 * scrolled up, such as an answer that is still arriving, is offset here.
 * Every message carries `data-message-key`. */
export function useChatPlace() {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const anchor = useRef<{ key: string; top: number } | undefined>(undefined);
  // For the step of a DOM change (a layout effect), so that no frame is
  // painted with the text shifted; the ResizeObserver covers other size
  // changes such as fonts and images.
  const keepPlace = useRef(() => {});
  // Offsetting a page that a finger or its momentum still moves would stop it.
  const moved = useRef(-Infinity),
    held = useRef(false);
  const moving = useCallback(
    () => !following.current && (held.current || performance.now() - moved.current < 200),
    [],
  );
  useLayoutEffect(() => {
    const node = scroller.current,
      body = content.current;
    if (!node || !body) return;
    const record = () => {
      const box = node.getBoundingClientRect();
      const first = [...node.querySelectorAll<HTMLElement>("[data-message-key]")].find(
        (el) => el.getBoundingClientRect().bottom > box.top + 1,
      );
      anchor.current = first && {
        key: first.dataset.messageKey!,
        top: first.getBoundingClientRect().top - box.top,
      };
    };
    const scroll = () => {
      moved.current = performance.now();
      const bottom = -node.scrollTop < 32;
      following.current = bottom;
      setAtBottom(bottom);
      record();
    };
    const keep = () => {
      const saved = anchor.current;
      if (!following.current && saved) {
        const box = node.getBoundingClientRect();
        const same = [...node.querySelectorAll<HTMLElement>("[data-message-key]")].find(
          (el) => el.dataset.messageKey === saved.key,
        );
        const moved = same ? same.getBoundingClientRect().top - box.top - saved.top : 0;
        if (Math.abs(moved) >= 1) node.scrollTop += moved;
      }
      record();
    };
    keepPlace.current = keep;
    node.addEventListener("scroll", scroll, { passive: true });
    // The end of a touch is told to the element it began on, and to nobody else
    // when a new text has replaced that element meanwhile.
    const touch = (event: TouchEvent) => {
      held.current = event.touches.length > 0;
      if (event.type !== "touchstart") return;
      for (const name of ["touchend", "touchcancel"] as const)
        event.target?.addEventListener(name, touch as EventListener, { once: true, passive: true });
    };
    const touches = ["touchstart", "touchend", "touchcancel"] as const;
    for (const name of touches) node.addEventListener(name, touch, { passive: true });
    const observer = new ResizeObserver(keep);
    observer.observe(node);
    observer.observe(body);
    return () => {
      keepPlace.current = () => {};
      node.removeEventListener("scroll", scroll);
      for (const name of touches) node.removeEventListener(name, touch);
      observer.disconnect();
    };
  }, []);
  const toNewest = useCallback(() => {
    if (!scroller.current) return;
    following.current = true;
    setAtBottom(true);
    scroller.current.scrollTop = 0;
  }, []);
  return { scroller, content, following, atBottom, keepPlace, moving, toNewest };
}
