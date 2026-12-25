import test from "node:test";
import assert from "node:assert/strict";
import { onPhone } from "../test/on-phone";

const answer = String.raw`손실은 \(L(\theta)\)이고 확률은 \(P(A|B)=\frac{P(A \cap B)}{P(B)}\)입니다. 비용은 $5에서 $10 사이입니다.

\[
\begin{aligned}
\mathcal{L}(\theta) &= -\frac{1}{N}\sum_{i=1}^{N} \log p_\theta(y_i \mid x_i) \\[4pt]
&= \int_0^\infty e^{-\lambda t}\,dt
\end{aligned}
\]

1. 어텐션:
   \[
   \mathrm{Attention}(Q,K,V)=\mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V+\mathrm{softmax}\left(\frac{QK^\top}{\sqrt{d_k}}\right)V
   \]
2. 다음 단계

한 줄 안의 긴 수식 \(\left(\frac{a_1+a_2+a_3+a_4+a_5+a_6+a_7+a_8+a_9+a_{10}+a_{11}+a_{12}+a_{13}+a_{14}}{b}\right)\)입니다.

| 기호 | 뜻 |
| --- | --- |
| \(P(A|B)\) | 조건부 확률 |

코드 ${"`\\(x\\)`"}는 그대로입니다.`;

test(
  "formulas as Codex writes them are typeset on the phone and none is cut off",
  { skip: process.platform !== "win32", timeout: 90000 },
  () =>
    onPhone(
      (f) => {
        f.operations.answers = () => [
          { id: "answer", requestId: "answer", sessionId: "native-fixture", text: answer, createdAt: 1, state: "ready" },
        ];
      },
      async (page) => {
        const reply = page.locator(".chat-scroll .message-assistant").last();
        await reply.locator(".katex-display").first().waitFor();
        await page.waitForTimeout(300);
        const seen = await reply.evaluate((root) => {
          const copy = root.cloneNode(true) as HTMLElement;
          copy.querySelectorAll(".katex, code").forEach((node) => node.remove());
          return {
            formulas: root.querySelectorAll(".katex").length,
            blocks: root.querySelectorAll(".katex-display").length,
            errors: root.querySelectorAll(".katex-error").length,
            raw: /\\|\$\$|\\\$/.test(copy.textContent!),
            price: copy.textContent!.includes("$5에서 $10"),
            code: root.querySelector("code")!.textContent,
            cells: [...root.querySelectorAll("tr")].map((row) => row.children.length),
            items: [...root.querySelectorAll("ol")].map((list) => list.children.length),
            fonts: [...document.fonts].filter((font) => /KaTeX/.test(font.family) && font.status === "loaded").length,
            // A block may be wider than the phone, never taller than its place.
            tall: [...root.querySelectorAll(".katex-display")].map((node) => node.scrollHeight - node.clientHeight),
            wide: [...root.querySelectorAll<HTMLElement>(".katex-display")].map((node) => node.scrollWidth > node.clientWidth),
            // What sticks out of the page cannot be read.
            lost: [...root.querySelectorAll<HTMLElement>(".katex .base")].filter((node) => {
              let place: HTMLElement | null = node.parentElement;
              while (place && !(place.scrollWidth > place.clientWidth && getComputedStyle(place).overflowX === "auto"))
                place = place.classList.contains("chat-scroll") ? null : place.parentElement;
              return !place && node.getBoundingClientRect().right > innerWidth;
            }).length,
          };
        });
        assert.deepEqual(
          { ...seen, fonts: seen.fonts > 2 },
          {
            formulas: 6,
            blocks: 2,
            errors: 0,
            raw: false,
            price: true,
            code: "\\(x\\)",
            cells: [2, 2],
            items: [2],
            fonts: true,
            tall: [0, 0],
            wide: [false, true],
            lost: 0,
          },
        );
      },
    ),
);

test(
  "a copied picture is attached on the phone by the button and by pasting into the input",
  { skip: process.platform !== "win32", timeout: 90000 },
  () =>
    onPhone(
      () => {},
      async (page, f) => {
        // tsx names functions with a helper that the page does not have.
        await page.evaluate("window.__name = (value) => value");
        // The real clipboard belongs to the user of this PC.
        await page.evaluate(() => {
          const w = window as any;
          w.items = [];
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              read: async () => {
                if (!w.items) throw new DOMException("denied", "NotAllowedError");
                return w.items;
              },
            },
          });
          w.picture = async (width: number, height: number, noise = false) => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d")!;
            if (noise) {
              const data = context.createImageData(width, height);
              for (let at = 0; at < data.data.length; at += 65536)
                crypto.getRandomValues(data.data.subarray(at, Math.min(at + 65536, data.data.length)));
              for (let at = 3; at < data.data.length; at += 4) data.data[at] = 255;
              context.putImageData(data, 0, 0);
            } else context.fillRect(0, 0, width, height);
            return new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!), "image/png"));
          };
        });
        const input = page.getByLabel("터미널에 보낼 입력"),
          button = page.getByRole("button", { name: "클립보드 붙여넣기" }),
          notice = page.locator(".notice[role=alert]");
        const holds = (value: RegExp) =>
          page.waitForFunction(
            (source) => new RegExp(source).test(document.querySelector<HTMLTextAreaElement>(".composer textarea")!.value),
            value.source,
          );
        // All of the row is within the screen, and the input has room.
        const row = await page.evaluate(() => {
          const parts = [...document.querySelector(".compose-row")!.children].map((node) => node.getBoundingClientRect());
          return { right: parts.at(-1)!.right, input: document.querySelector(".composer textarea")!.getBoundingClientRect().width };
        });
        assert.ok(row.right <= 390 && row.input > 220, JSON.stringify(row));

        await page.evaluate(async () => {
          const w = window as any;
          w.items = [new ClipboardItem({ "image/png": await w.picture(8, 8) })];
        });
        await input.fill("이 사진을 봐 줘");
        await button.click();
        await holds(/^이 사진을 봐 줘\n'[^']*clipboard\.png' $/);
        assert.equal(f.upload()!.subarray(1, 4).toString(), "PNG");
        assert.equal(f.writes.length, 0, "nothing is sent to the terminal by itself");

        // Text goes where the cursor is.
        await input.fill("앞뒤");
        await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(1, 1));
        await page.evaluate(() => {
          (window as any).items = [new ClipboardItem({ "text/plain": new Blob(["가운데"], { type: "text/plain" }) })];
        });
        await button.click();
        await holds(/^앞가운데뒤$/);

        // A photo comes as a PNG many times its size.
        await input.fill("");
        const size = await page.evaluate(async () => {
          const w = window as any,
            blob = await w.picture(1400, 1000, true);
          w.items = [new ClipboardItem({ "image/png": blob })];
          return blob.size;
        });
        await button.click();
        await holds(/clipboard\.jpg' $/);
        assert.ok(size > 3 * 1024 * 1024 && f.upload()!.length < size, `${size} → ${f.upload()!.length}`);
        assert.deepEqual([...f.upload()!.subarray(0, 2)], [0xff, 0xd8]);

        // The keyboard's or the long press's own paste.
        await input.fill("");
        await page.evaluate(async () => {
          const w = window as any,
            data = new DataTransfer();
          for (const name of ["first.png", "second.png"])
            data.items.add(new File([await w.picture(4, 4)], name, { type: "image/png" }));
          document
            .querySelector(".composer textarea")!
            .dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await holds(/first\.png' \n'[^']*second\.png' $/);

        // What cannot be pasted is said, and the draft stays.
        await input.fill("초안");
        await page.evaluate(() => void ((window as any).items = []));
        await button.click();
        await notice.getByText("클립보드에 사진이나 글이 없습니다.").waitFor();
        await page.evaluate(() => void ((window as any).items = undefined));
        await button.click();
        await notice.getByText(/클립보드를 읽지 못했습니다/).waitFor();
        await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }));
        await button.click();
        await notice.getByText(/이 브라우저는 클립보드를 읽을 수 없습니다/).waitFor();
        assert.equal(await input.inputValue(), "초안");
      },
    ),
);
