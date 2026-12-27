// Records two versions of a page side by side, each in a phone-sized frame, scrolled to the bottom at the same moment.
// Usage: node record-before-after.mts <before-url> <after-url> [out.webm]
// The URLs are http(s): two running builds, or two folders served locally. A file:// page doesn't load in a frame.
// Prints the video's path and how many times each page's <body> class changed in the five seconds after the scroll.
// A different action or measure: copy this file and change the function passed to evaluate.
import { chromium } from "playwright";
import { renameSync } from "node:fs";

const [before, after, out = "before-after.webm"] = process.argv.slice(2); // two URLs (or file:// paths) and the video
if (before === undefined || after === undefined) throw new Error("usage: node record-before-after.mts <before-url> <after-url> [out.webm]");
const frame = (label: string, src: string) =>
  `<div><p style="margin:12px 0;text-align:center">${label}</p>
   <iframe src="${src}" style="width:390px;height:664px;border:0;background:#fff"></iframe></div>`;
const size = { width: 840, height: 730 };

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: size, recordVideo: { dir: ".", size } });
const page = await context.newPage();
await page.setContent(
  `<body style="margin:0;background:#ddd;font:600 20px sans-serif;display:flex;gap:20px;padding:0 20px">
   ${frame("Before", before)}${frame("After", after)}</body>`,
  { waitUntil: "load" },
);
const frames = page.frames().slice(1);
await page.waitForTimeout(1200); // a still second first, so the viewer sees where it starts
// The same action in both frames at once; count what the video shows, so the PR can quote a number.
const counts = await Promise.all(
  frames.map((f) =>
    f.evaluate(
      () =>
        new Promise<number>((done) => {
          let changes = 0, last = document.body.className;
          const start = performance.now();
          const tick = () => {
            if (document.body.className !== last) { changes++; last = document.body.className; }
            if (performance.now() - start < 5000) requestAnimationFrame(tick);
            else done(changes);
          };
          scrollTo({ top: 9999, behavior: "smooth" });
          tick();
        }),
    ),
  ),
);
await context.close(); // the video is written when the context closes
const recording = page.video();
if (!recording) throw new Error("no video was recorded");
renameSync(await recording.path(), out);
await browser.close();
console.log(out, JSON.stringify({ before: counts[0], after: counts[1] }));
