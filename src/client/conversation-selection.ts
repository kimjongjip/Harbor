/** Browser text selection across the entire transcript, including held-drag wheel/edge scroll. */
export function conversationSelection(
  body: HTMLElement,
  onReachStart?: () => void,
) {
  const doc = body.ownerDocument;
  const win = doc.defaultView!;
  let dragging = false;
  let point = { x: 0, y: 0 };
  let edge: ReturnType<typeof setInterval> | undefined;
  /** The part that is read. The input of the CLI can stand below it. */
  const view = () => {
    const { left, right, top, bottom } = body.getBoundingClientRect();
    const input =
      body.dataset.selecting === "text" &&
      body.closest("[data-following=false]") &&
      body.querySelector(".terminal-flow-input[data-pinned]");
    return { left, right, top, bottom: input ? Math.min(bottom, input.getBoundingClientRect().top) : bottom };
  };
  const extend = () => {
    const selection = doc.getSelection();
    if (
      !dragging ||
      !selection?.anchorNode ||
      !body.contains(selection.anchorNode)
    )
      return;
    const box = view();
    const caret = doc.caretRangeFromPoint(
      Math.max(box.left + 3, Math.min(box.right - 16, point.x)),
      Math.max(box.top + 3, Math.min(box.bottom - 3, point.y)),
    );
    if (caret && body.contains(caret.startContainer))
      selection.setBaseAndExtent(
        selection.anchorNode,
        selection.anchorOffset,
        caret.startContainer,
        caret.startOffset,
      );
  };
  const finish = () => {
    dragging = false;
    delete body.dataset.selecting;
    clearInterval(edge);
    edge = undefined;
  };
  const down = (event: MouseEvent) => {
    if (
      event.button ||
      !(event.target instanceof Element) ||
      event.target.closest("button,summary,a,input,textarea")
    )
      return;
    dragging = true;
    body.dataset.selecting = event.target.closest(".terminal-flow-input[data-pinned]") ? "input" : "text";
    point = { x: event.clientX, y: event.clientY };
    clearInterval(edge);
    edge = setInterval(() => {
      if (!dragging) return;
      const box = view();
      const delta =
        point.y < box.top + 24 ? -16 : point.y > box.bottom - 24 ? 16 : 0;
      if (delta) {
        body.scrollTop += delta;
        extend();
        if (delta < 0 && body.scrollTop < 24) onReachStart?.();
      }
    }, 30);
  };
  const move = (event: MouseEvent) => {
    if (!dragging) return;
    if (!(event.buttons & 1)) return finish();
    point = { x: event.clientX, y: event.clientY };
  };
  const wheel = (event: WheelEvent) => {
    if (!dragging || event.ctrlKey || event.metaKey || !event.deltaY) return;
    event.preventDefault();
    event.stopPropagation();
    body.scrollTop +=
      event.deltaY *
      (event.deltaMode === 1
        ? 24
        : event.deltaMode === 2
          ? body.clientHeight
          : 1);
    extend();
    if (event.deltaY < 0 && body.scrollTop < 24) onReachStart?.();
  };
  body.addEventListener("mousedown", down);
  doc.addEventListener("mousemove", move, true);
  doc.addEventListener("mouseup", finish, true);
  body.addEventListener("wheel", wheel, { passive: false });
  win.addEventListener("blur", finish);
  return () => {
    finish();
    body.removeEventListener("mousedown", down);
    doc.removeEventListener("mousemove", move, true);
    doc.removeEventListener("mouseup", finish, true);
    body.removeEventListener("wheel", wheel);
    win.removeEventListener("blur", finish);
  };
}
