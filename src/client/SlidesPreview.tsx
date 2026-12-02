import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { openDeck, type Deck } from "./pptx/render";
import "./pptx/slides.css";

/** Larger decks are offered for download instead of being read into memory. */
const SLIDES_LIMIT = 150 * 1024 * 1024;

async function readDeck(url: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(body?.error || `파일을 받지 못했습니다 (${response.status}).`);
  }
  return response.arrayBuffer();
}

export default function SlidesPreview({
  url,
  name,
  size,
}: {
  url: string;
  name: string;
  size: number;
}) {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState(0);
  const [view, setView] = useState({ width: 0, height: 0 });
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setDeck(null);
    setError("");
    setCurrent(0);
    if (size > SLIDES_LIMIT) {
      setError(
        "150MB가 넘는 발표 자료는 미리보지 않습니다. 다운로드해서 열어 주세요.",
      );
      return;
    }
    const controller = new AbortController();
    let opened: Deck | undefined;
    void readDeck(url, controller.signal)
      .then((bytes) => openDeck(bytes))
      .then((value) => {
        opened = value;
        if (controller.signal.aborted) value.dispose();
        else setDeck(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error
              ? `발표 자료를 열지 못했습니다. ${e.message}`
              : "발표 자료를 열지 못했습니다.",
          );
      });
    return () => {
      controller.abort();
      opened?.dispose();
    };
  }, [url, size]);
  useEffect(() => {
    const element = list.current;
    if (!element || !deck) return;
    const measure = () =>
      setView({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [deck]);
  // One whole slide fits the list, like a slide show in a window.
  const scale = deck
    ? Math.max(
        0.05,
        Math.min(
          (view.width - 32) / deck.width,
          view.height > 120 ? (view.height - 40) / deck.height : Infinity,
          2,
        ),
      )
    : 1;
  const go = (index: number) => {
    if (!deck) return;
    const target = Math.max(0, Math.min(deck.slides.length - 1, index));
    list.current
      ?.querySelector(`[data-slide="${target}"]`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  if (error)
    return (
      <div className="inline-error" role="alert">
        {error}
      </div>
    );
  if (!deck)
    return (
      <div className="preview-placeholder" role="status">
        <LoaderCircle size={25} className="spin" />
        <p>슬라이드를 불러오고 있습니다…</p>
      </div>
    );
  const hidden = deck.slides.filter((s) => s.hidden).length;
  return (
    <section
      className="slides-file-preview"
      aria-label={`발표 자료 · ${name}`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget && event.target !== list.current)
          return;
        if (["PageDown", "ArrowRight", "ArrowDown"].includes(event.key)) {
          event.preventDefault();
          go(current + 1);
        } else if (["PageUp", "ArrowLeft", "ArrowUp"].includes(event.key)) {
          event.preventDefault();
          go(current - 1);
        } else if (event.key === "Home") {
          event.preventDefault();
          go(0);
        } else if (event.key === "End") {
          event.preventDefault();
          go(deck.slides.length - 1);
        }
      }}
    >
      <div className="slides-toolbar">
        <span role="status">
          슬라이드 {current + 1} / {deck.slides.length}
          {hidden ? ` · 숨김 ${hidden}장` : ""}
        </span>
        <button
          className="icon-button"
          aria-label="이전 슬라이드"
          disabled={current === 0}
          onClick={() => go(current - 1)}
        >
          <ChevronUp size={16} />
        </button>
        <button
          className="icon-button"
          aria-label="다음 슬라이드"
          disabled={current >= deck.slides.length - 1}
          onClick={() => go(current + 1)}
        >
          <ChevronDown size={16} />
        </button>
        <span className="slides-note">
          미리보기는 PowerPoint와 글꼴·차트·효과가 다를 수 있습니다.
        </span>
      </div>
      <div className="slides-list" ref={list} tabIndex={0}>
        {deck.slides.length === 0 ? (
          <p className="preview-placeholder">슬라이드가 없는 문서입니다.</p>
        ) : (
          deck.slides.map((slide, index) => (
            <Slide
              key={index}
              deck={deck}
              index={index}
              hidden={slide.hidden}
              scale={scale}
              root={list}
              onVisible={setCurrent}
            />
          ))
        )}
      </div>
    </section>
  );
}

function Slide({
  deck,
  index,
  hidden,
  scale,
  root,
  onVisible,
}: {
  deck: Deck;
  index: number;
  hidden: boolean;
  scale: number;
  root: RefObject<HTMLDivElement | null>;
  onVisible: (index: number) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(index < 2);
  const [state, setState] = useState<"waiting" | "ready" | "failed">("waiting");
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    // Draw slides as they approach the view; the current one is the topmost
    // slide that covers the middle of the list.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) setNear(true);
      },
      { root: root.current, rootMargin: "800px 0px" },
    );
    const current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) onVisible(index);
      },
      { root: root.current, rootMargin: "-50% 0px -50% 0px" },
    );
    observer.observe(element);
    current.observe(element);
    return () => {
      observer.disconnect();
      current.disconnect();
    };
  }, [root, index, onVisible]);
  useEffect(() => {
    const element = frame.current;
    if (!near || !element) return;
    let cancelled = false;
    void deck
      .render(index, element.ownerDocument)
      .then((page) => {
        if (cancelled) return;
        element.replaceChildren(page);
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [near, deck, index]);
  return (
    <figure
      className={`slides-item${hidden ? " hidden-slide" : ""}`}
      data-slide={index}
    >
      <figcaption>
        {index + 1}
        {hidden ? " · 숨김 슬라이드" : ""}
      </figcaption>
      <div
        className="slides-frame"
        style={{ width: deck.width * scale, height: deck.height * scale }}
      >
        <div
          ref={frame}
          className="slides-canvas"
          style={{ transform: `scale(${scale})` }}
          aria-label={`슬라이드 ${index + 1}`}
        />
        {state !== "ready" && (
          <div className="slides-status">
            {state === "failed"
              ? "이 슬라이드를 그리지 못했습니다."
              : "그리는 중…"}
          </div>
        )}
      </div>
    </figure>
  );
}
