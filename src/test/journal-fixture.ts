import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { JournalDay, JournalProject, JournalWeek } from "../shared/journal";

/** A small grey picture of its own size. */
export function samplePng(width: number, height: number, shade = 200) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const at = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();
const project = (name: string, more: Partial<JournalProject>): JournalProject => ({
  name,
  projectId: name === "쇼핑몰" ? "shop" : "translate",
  summary: "",
  works: [],
  numbers: [],
  figures: [],
  left: [],
  spans: [],
  ...more,
});
const day = (date: string, headline: string[], projects: JournalProject[], decide: string[] = []): JournalDay => ({
  date,
  from: at(date, "00:00"),
  to: at(date, "23:50"),
  writtenAt: at(date, "23:53"),
  provider: "claude",
  headline,
  projects,
  decide,
  counts: { conversations: 3, files: 5, checks: 4, failed: 1 },
});

/** Three weeks of made-up pages, the newest with its page of the week. */
export function sampleJournal(directory: string) {
  for (const name of ["days", "weeks", "images"]) mkdirSync(join(directory, name), { recursive: true });
  const shop = project("쇼핑몰", {
    headline: "상품 검색이 0.82초에서 0.14초로 빨라졌습니다",
    about: "옷을 파는 쇼핑몰을 더 빠르고 안전하게 고치는 일",
    now: ["주문 버튼을 두 번 눌러도 한 번만 처리되게 고치고 있습니다"],
    decide: ["주문 중복 안내 문구를 무엇으로 할지"],
    talks: [
      {
        title: "검색이 느린 이유", tab: "주문 오류", provider: "codex", host: "GPU 서버", hostId: "gpu", sessionId: "shop-1",
        from: at("2026-12-22", "09:10"), to: at("2026-12-22", "10:20"),
        said: ["사용자: 상품이 많으면 검색이 왜 느린지 물었습니다", "AI: 상품 이름을 매번 처음부터 끝까지 읽고 있습니다", "AI: 색인을 만들면 읽을 양이 줄어듭니다"],
        decided: ["상품 이름 색인을 새로 만들기로 했습니다"], open: ["상품이 열 배가 되어도 빠른지는 재지 않았습니다"],
      },
      {
        title: "주문이 두 번 들어가는 문제", tab: "주문 오류", provider: "codex", host: "GPU 서버", hostId: "gpu", sessionId: "shop-1",
        from: at("2026-12-22", "09:10"), to: at("2026-12-22", "11:40"),
        said: ["사용자: 버튼을 두 번 누르면 주문이 두 개가 된다고 했습니다", "AI: 주문 번호를 먼저 만들어 같은 번호를 걸러 낼 수 있습니다"],
        decided: [], open: [],
      },
    ],
    summary: "검색은 끝났고, 주문 중복은 안내 문구만 남았습니다",
    works: [
      { title: "상품 검색 속도", outcome: "done", result: "검색 시간이 820 ms에서 140 ms로 줄었습니다", did: "상품 이름 색인을 새로 만들었습니다" },
      { title: "검색 결과 미리 저장", outcome: "failed", result: "재고가 늦게 바뀌어 되돌렸습니다", why: "저장해 둔 결과가 재고 변경을 늦게 따라갔습니다" },
    ],
    numbers: [{ name: "검색 시간", value: 140, from: 820, unit: "ms", evidence: "bench/result.json" }],
    figures: [
      {
        kind: "bars", title: "방법마다 검색 시간", unit: "ms", evidence: "bench/result.json",
        items: [{ label: "전", value: 820 }, { label: "색인", value: 140 }],
      },
      {
        kind: "flow", title: "주문이 처리되는 순서",
        nodes: ["주문 버튼", "중복 확인", "결제", "재고 줄이기"].map((label, n) => ({ id: `n${n}`, label })),
        edges: [{ from: "n0", to: "n1" }, { from: "n1", to: "n2", label: "처음이면" }, { from: "n2", to: "n3" }, { from: "n1", to: "n0", label: "이미 있음" }],
      },
    ],
    left: ["안내 문구 정하기"],
    spans: [[at("2026-12-22", "09:10"), at("2026-12-22", "11:40")]],
  });
  const translate = project("번역 앱", {
    summary: "긴 문장도 끝까지 번역됩니다",
    works: [{ title: "새 모델 학습", outcome: "ongoing", result: "밤새 돌고 있습니다" }],
    figures: [{ kind: "image", title: "학습 손실 곡선", file: "curve.png", path: "runs/loss.png", width: 640, height: 360 }],
    spans: [[at("2026-12-22", "20:00"), at("2026-12-22", "23:40")]],
  });
  const days = [
    day("2026-12-22", ["상품 검색이 0.82초에서 0.14초로 빨라졌습니다", "새 모델을 학습하고 있습니다"], [shop, translate], ["주문 중복 안내 문구를 무엇으로 할지"]),
    day("2026-12-23", ["새 모델이 기존보다 정확합니다"], [
      project("번역 앱", { summary: "새 모델을 쓰기로 했습니다", works: [{ title: "새 모델 평가", outcome: "done", result: "점수가 올랐습니다" }], spans: [[at("2026-12-23", "09:00"), at("2026-12-23", "10:30")]] }),
    ]),
    day("2026-12-16", ["쇼핑몰 문서를 하나로 합쳤습니다"], [project("쇼핑몰", { works: [{ title: "문서 정리", outcome: "done", result: "세 문서를 하나로 합쳤습니다" }], spans: [[at("2026-12-16", "13:00"), at("2026-12-16", "15:00")]] })]),
    day("2026-12-08", ["번역 앱을 시작했습니다"], [project("번역 앱", { works: [{ title: "첫 화면", outcome: "done", result: "첫 화면이 열립니다" }], spans: [[at("2026-12-08", "13:00"), at("2026-12-08", "15:00")]] })]),
  ];
  const week: JournalWeek = {
    monday: "2026-12-21",
    days: ["2026-12-22", "2026-12-23"],
    writtenAt: at("2026-12-27", "23:55"),
    provider: "claude",
    headline: ["상품 검색을 0.14초로 줄였습니다"],
    projects: [
      { name: "쇼핑몰", projectId: "shop", did: ["상품 검색을 820 ms에서 140 ms로 줄였습니다"], numbers: shop.numbers, figures: shop.figures.slice(0, 1), failed: [{ what: "검색 결과 미리 저장", why: "재고 변경을 늦게 따라갔습니다" }], left: shop.left },
    ],
  };
  for (const one of days) writeFileSync(join(directory, "days", `${one.date}.json`), JSON.stringify(one));
  writeFileSync(join(directory, "weeks", `${week.monday}.json`), JSON.stringify(week));
  writeFileSync(join(directory, "images", "curve.png"), samplePng(640, 360));
  return { days, week };
}
