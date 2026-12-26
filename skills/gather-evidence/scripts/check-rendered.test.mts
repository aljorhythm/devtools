import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { prRef, sources, verdict } from "./check-rendered.mts";

test("prRef reads a PR URL, with or without a trailing path, and owner/repo#n", () => {
  assert.deepEqual(prRef("https://github.com/o/r/pull/12/changes"), { repo: "o/r", number: "12" });
  assert.deepEqual(prRef("o/r#12"), { repo: "o/r", number: "12" });
  assert.equal(prRef("https://github.com/o/r/issues/3"), null);
  assert.equal(prRef("12"), null);
});

test("sources: images and videos GitHub serves, entities decoded, each once", () => {
  const html = `<p><a href="https://private-user-images.githubusercontent.com/1/a.png?jwt=x&amp;y=1"><img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=x&amp;y=1" alt="Home" style="max-width: 100%;"></a></p>
<img alt="b" src="https://camo.githubusercontent.com/abc/68747470">
<video src="https://github.com/user-attachments/assets/1234" controls="controls"></video>
<img src="https://camo.githubusercontent.com/abc/68747470">`;
  assert.deepEqual(sources(html), [
    "https://private-user-images.githubusercontent.com/1/a.png?jwt=x&y=1",
    "https://camo.githubusercontent.com/abc/68747470",
    "https://github.com/user-attachments/assets/1234",
  ]);
});

test("sources: a plain link, an escaped tag and an emoji image are not evidence", () => {
  assert.deepEqual(sources(`<a href="https://res.cloudinary.com/x/a.png">Home</a>`), []);
  assert.deepEqual(sources(`<p>&lt;img src="https://res.cloudinary.com/x/a.png"&gt;</p>`), []);
  assert.deepEqual(sources(`<img class="emoji" src="https://github.githubassets.com/images/icons/emoji/unicode/1f916.png">`), []);
});

test("verdict: 200 with an image or video type is fine; anything else fails", () => {
  assert.equal(verdict(200, "image/png").ok, true);
  assert.equal(verdict(200, "video/webm").ok, true);
  assert.equal(verdict(404, "text/html").ok, false);
  assert.equal(verdict(200, "text/html").ok, false);
  assert.match(verdict(403, "").line, /FAIL 403 no content type/);
});

// A stand-in gh that prints BODY as the rendered description.
const run = (arg: string, body: string, fail = false) => {
  const dir = mkdtempSync(join(tmpdir(), "check-rendered-"));
  writeFileSync(join(dir, "gh"), fail ? `#!/usr/bin/env bash\necho "HTTP 404: Not Found" >&2; exit 1\n` : `#!/usr/bin/env bash\nprintf '%s' "$BODY"\n`, { mode: 0o755 });
  try {
    const script = fileURLToPath(new URL("./check-rendered.mts", import.meta.url));
    return spawnSync(process.execPath, [script, arg], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BODY: body } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("a description with no embedded image: exit 1 and why", () => {
  const r = run("o/r#3", `<p><a href="https://res.cloudinary.com/x/a.png">Home</a></p>`);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /o\/r#3: the description embeds no image or video/);
});

test("no PR named, or a PR gh can't read: exit 2", () => {
  assert.equal(run("nope", "").status, 2);
  const r = run("o/r#3", "", true);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /couldn't read o\/r#3: HTTP 404/);
});
