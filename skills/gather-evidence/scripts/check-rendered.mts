// Check that a PR's evidence renders: fetch the PR's rendered description and request each image and video as
// GitHub serves it (attachments through short-lived signed links, external URLs through its camo proxy).
//
//   node check-rendered.mts <pr-url | owner/repo#number>
//
// Prints one line per image or video and exits 0 when every one answers 200 with an image or video type; exits 1
// when one doesn't, or when the description embeds none at all (the Markdown didn't become an image: a link
// without its leading "!", a tag in a table cell, or the image proxy is off). Why a script: an upload that
// succeeded doesn't prove the image renders, and "confirm it rendered" by eye got skipped.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** owner/repo and number from a PR URL or owner/repo#number. */
export function prRef(arg: string): { repo: string; number: string } | null {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(arg) ?? /^([^/\s]+\/[^/#\s]+)#(\d+)$/.exec(arg);
  return m && m[1] !== undefined && m[2] !== undefined ? { repo: m[1], number: m[2] } : null;
}

/** The URLs the rendered description embeds as images or videos, as GitHub serves them. */
export function sources(html: string): string[] {
  const found = [...html.matchAll(/<(?:img|video|source)\b[^>]*?\ssrc="([^"]+)"/g)].map((m) => (m[1] ?? "").replaceAll("&amp;", "&"));
  return [...new Set(found)].filter((u) => /^https:\/\/(camo\.githubusercontent\.com|private-user-images\.githubusercontent\.com|github\.com\/user-attachments)\//.test(u));
}

/** A line for one answer, and whether it's fine. */
export function verdict(status: number, type: string): { ok: boolean; line: string } {
  const ok = status === 200 && /^(image|video)\//.test(type);
  return { ok, line: `${ok ? "ok  " : "FAIL"} ${status} ${type || "no content type"}` };
}

export async function main(argv: string[]): Promise<number> {
  const pr = prRef(argv[0] ?? "");
  if (!pr) {
    console.error("usage: check-rendered.mts <pr-url | owner/repo#number>");
    return 2;
  }
  const r = spawnSync("gh", ["api", `repos/${pr.repo}/pulls/${pr.number}`, "-H", "Accept: application/vnd.github.html+json", "--jq", ".body_html"], { encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`couldn't read ${pr.repo}#${pr.number}: ${(r.stderr ?? "").trim()}`);
    return 2;
  }
  const urls = sources(r.stdout ?? "");
  if (urls.length === 0) {
    console.log(`${pr.repo}#${pr.number}: the description embeds no image or video. If it should: each image is ![alt](url) on its own line, not in a table or a list, and not a raw <img> tag.`);
    return 1;
  }
  let bad = 0;
  for (const u of urls) {
    let v = verdict(0, "");
    try {
      const res = await fetch(u, { headers: { range: "bytes=0-0" } });
      await res.body?.cancel();
      v = verdict(res.status === 206 ? 200 : res.status, res.headers.get("content-type") ?? "");
    } catch (e) {
      v = { ok: false, line: `FAIL ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!v.ok) bad++;
    console.log(`${v.line}  ${(u.split("?")[0] ?? u).slice(0, 90)}`);
  }
  console.log(`${pr.repo}#${pr.number}: ${urls.length - bad} of ${urls.length} render`);
  return bad === 0 ? 0 : 1;
}

// Run directly, not imported by its tests; compared by real path, since an installed skill is reached by a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
