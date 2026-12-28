import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

test("only the reader leaves the end of the phone's terminal, not output that gets shorter for a moment", { timeout: 60000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `import { mobileTerminalViewport } from "./src/client/mobile/terminal-viewport"; Object.assign(window, { mobileTerminalViewport });`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "iife",
    logLevel: "silent",
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    await page.setContent(
      `<style>#scroller{position:relative;height:300px;overflow:auto}#host{position:absolute;visibility:hidden}.xterm-screen{width:300px;height:200px}</style>
      <div id="scroller"><div id="host"><div id="term"><div class="xterm-screen"></div></div></div><div id="flow"></div></div>`,
    );
    // tsx names the functions of the scene below with this helper.
    await page.addScriptTag({ content: `window.__name = (value) => value;${bundle.outputFiles[0].text}` });
    const seen = await page.evaluate(async () => {
      const [scroller, host, flow] = ["scroller", "host", "flow"].map((id) => document.getElementById(id)!);
      const none = () => ({ dispose() {} });
      const active = { baseY: 0, cursorY: 0, length: 10, viewportY: 0, getLine: () => undefined };
      const term = { element: document.getElementById("term"), rows: 10, buffer: { active }, scrollToLine() {}, onRender: none, onResize: none };
      let following = true;
      const view = (window as any).mobileTerminalViewport(term, scroller, host, (now: boolean) => (following = now));
      const frames = async (count: number) => {
        for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
      };
      const tall = (height: number) => (flow.style.height = `${height}px`);
      const result: Record<string, [boolean, number]> = {};
      const note = async (name: string) => {
        await frames(4);
        result[name] = [following, Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)];
      };
      const finger = (type: string, clientY: number) =>
        scroller.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: [new Touch({ identifier: 1, target: scroller, clientY })] }));
      tall(1000);
      view.setFlow(flow);
      await note("start");
      // The CLI draws its last rows anew: the page draws and measures twice before the next frame.
      for (const [name, after] of [["as tall again", 1000], ["taller", 1200]] as const) {
        tall(400);
        view.drawn();
        void scroller.scrollHeight;
        tall(after);
        view.drawn();
        await note(name);
      }
      // A picture or a font, which no drawing tells of: shorter for one frame.
      tall(400);
      await frames(1);
      await new Promise((done) => setTimeout(done));
      tall(1200);
      await note("over frames");
      // The reader, by a key or a screen reader: only the scroll tells of it.
      scroller.scrollTop -= 200;
      await note("moved up");
      tall(1400);
      view.output();
      view.drawn();
      await note("output meanwhile");
      scroller.scrollTop = 5000;
      await note("back at the end");
      for (let step = 0; step < 40; step++) {
        scroller.scrollTop -= 1;
        await frames(1);
      }
      await note("moved up slowly");
      view.latest();
      await note("to the end");
      finger("touchstart", 100);
      for (const y of [101, 102, 103, 104]) finger("touchmove", y);
      await note("a slow finger");
      return result;
    });
    assert.deepEqual(seen, {
      start: [true, 0],
      "as tall again": [true, 0],
      taller: [true, 0],
      "over frames": [true, 0],
      "moved up": [false, 200],
      "output meanwhile": [false, 400],
      "back at the end": [true, 0],
      "moved up slowly": [false, 40],
      "to the end": [true, 0],
      "a slow finger": [false, 0],
    });
  } finally {
    await browser.close();
  }
});
