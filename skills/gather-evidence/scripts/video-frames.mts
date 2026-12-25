// A contact sheet of a video: six frames in one image, to look at before uploading.
// Usage: node video-frames.mts <video.webm> [sheet.png] [seconds ...]   (default: 0.5 1.5 2.5 3.5 4.5 5.5)
// Prints the sheet's path and the video's length.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const [video, out = "sheet.png", ...at] = process.argv.slice(2);
const times = at.length ? at.map(Number) : [0.5, 1.5, 2.5, 3.5, 4.5, 5.5];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1260, height: 740 } });
await page.setContent(
  `<body style="margin:0"><canvas id="c" width="1260" height="740"></canvas>
   <video id="v" muted src="data:video/webm;base64,${readFileSync(video).toString("base64")}"></video>`,
);
const seconds = await page.evaluate(async (times) => {
  const v = document.getElementById("v"), c = document.getElementById("c").getContext("2d");
  await new Promise((r) => (v.readyState > 1 ? r() : (v.onloadeddata = r)));
  const seek = (t) => new Promise((r) => { v.onseeked = r; v.currentTime = t; });
  await seek(1e6); // a recording has no duration until it's seeked to the end
  const duration = v.currentTime;
  for (const [i, t] of times.entries()) {
    await seek(Math.min(t, duration));
    c.drawImage(v, (i % 3) * 420, Math.floor(i / 3) * 370, 420, 365);
  }
  return duration;
}, times);
await page.locator("#c").screenshot({ path: out });
await browser.close();
console.log(out, `${seconds.toFixed(2)} seconds`);
