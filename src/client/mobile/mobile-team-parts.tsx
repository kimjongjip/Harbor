import { memo, useState, type CSSProperties, type ReactNode } from "react";

export type RenderText = (text: string) => ReactNode;

/** Does one thing at a time and keeps why it did not work. */
export function useDoing() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      await work();
    } catch (error) {
      const { status, message } = error as Error & { status?: number };
      setFailure(status ? message : "PC와 연결되지 않았습니다. 잠시 뒤 다시 해 보세요.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run };
}

/** About as many lines as a text takes on a phone, where a Korean letter is as
 * wide as two others. */
const linesIn = (text: string) =>
  text.split("\n").reduce((sum, line) => {
    const width = line.length + (line.match(/[\u1100-\uffdc]/g)?.length || 0);
    return sum + Math.max(1, Math.ceil(width / 46));
  }, 0);
/** What somebody wrote. A long text shows its first `lines` until a tap. */
export const Words = memo(function Words({
  text,
  lines,
  renderText,
}: {
  text: string;
  lines: number;
  renderText: RenderText;
}) {
  const [open, setOpen] = useState(false);
  const cut = !open && linesIn(text) > lines * 1.3;
  return (
    <>
      <div
        className="team-words"
        data-cut={cut || undefined}
        style={{ "--lines": lines } as CSSProperties}
      >
        {renderText(text)}
      </div>
      {cut && (
        <button className="team-more" onClick={() => setOpen(true)}>
          더 보기
        </button>
      )}
    </>
  );
});
