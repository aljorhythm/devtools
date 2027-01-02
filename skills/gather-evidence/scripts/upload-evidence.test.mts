import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "upload-evidence.sh");
const tmp = mkdtempSync(join(tmpdir(), "upload-evidence-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const shot = join(tmp, "lobby.png"), calls = join(tmp, "calls");
writeFileSync(shot, "png");

// A stand-in curl, so nothing is uploaded: it logs its arguments, answers the upload with $UPLOAD (failing with
// $UPLOAD_EXIT), and answers the look at the uploaded URL (the call with -o /dev/null) with $FETCHED.
writeFileSync(join(tmp, "curl"), `#!/usr/bin/env bash
echo "$*" >> "${calls}"
case " $* " in *" -o /dev/null "*) echo "$FETCHED" ;; *) printf '%s' "$UPLOAD"; exit "\${UPLOAD_EXIT:-0}" ;; esac
`, { mode: 0o755 });

const URL = "https://res.cloudinary.com/demo/image/upload/v1/pr-evidence/lobby.png";
const CLOUDINARY = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_UPLOAD_PRESET", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "EVIDENCE_FOLDER"];
function upload(args: string[], env: Record<string, string> = {}) {
  rmSync(calls, { force: true });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !CLOUDINARY.includes(name)));
  const out = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: {
    ...clean, PATH: `${tmp}:${process.env.PATH}`, UPLOAD: JSON.stringify({ secure_url: URL }), FETCHED: "200 image/png", ...env } });
  // No file: curl was never called.
  const sent = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
  return { ...out, sent };
}
const unsigned = { CLOUDINARY_CLOUD_NAME: "demo", CLOUDINARY_UPLOAD_PRESET: "evidence" };

test("refuses, before any upload: no file, a missing file, no cloud name, no credentials", () => {
  const cases: [string[], Record<string, string>, RegExp][] = [
    [[], unsigned, /^Usage: .*upload-evidence\.sh <file> \[caption\] \[folder\]\n$/],
    [[join(tmp, "nope.png")], unsigned, /^Error: file not found: .*nope\.png\n$/],
    [[shot], {}, /^Error: set CLOUDINARY_CLOUD_NAME in the env\.\n$/],
    [[shot], { CLOUDINARY_CLOUD_NAME: "demo", CLOUDINARY_API_KEY: "key" }, /^Error: set CLOUDINARY_UPLOAD_PRESET \(unsigned\) OR CLOUDINARY_API_KEY \+ CLOUDINARY_API_SECRET \(signed\)\.\n$/],
  ];
  for (const [args, env, message] of cases) {
    const out = upload(args, env);
    assert.equal(out.status, 1);
    assert.equal(out.stdout, "");
    assert.match(out.stderr, message);
    assert.deepEqual(out.sent, []);
  }
});

test("unsigned: uploads with the preset, checks the URL is public, prints one Markdown image", () => {
  const out = upload([shot, "Lobby hub"], unsigned);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, `![Lobby hub](${URL})\n`);
  assert.equal(out.sent.length, 2);
  assert.match(out.sent[0] ?? "", new RegExp(` https://api\\.cloudinary\\.com/v1_1/demo/auto/upload -F file=@${shot} -F folder=pr-evidence -F upload_preset=evidence$`));
  assert.ok(out.sent[1]?.endsWith(` ${URL}`));
  assert.equal(upload([shot], unsigned).stdout, `![screenshot](${URL})\n`); // the default caption
});

test("signed: sends the key and a signature of folder and timestamp, never the secret", () => {
  const out = upload([shot, "Lobby", "shots"], { CLOUDINARY_CLOUD_NAME: "demo", CLOUDINARY_API_KEY: "key123", CLOUDINARY_API_SECRET: "s3cret", EVIDENCE_FOLDER: "ignored" });
  assert.equal(out.stdout, `![Lobby](${URL})\n`);
  const [, timestamp, signature] = / -F folder=shots -F timestamp=(\d+) -F api_key=key123 -F signature=([0-9a-f]{40})$/.exec(out.sent[0] ?? "") ?? [];
  assert.equal(signature, createHash("sha1").update(`folder=shots&timestamp=${timestamp}s3cret`).digest("hex"));
  assert.doesNotMatch(out.sent.join("\n"), /s3cret/);
});

test("the folder: the third argument, else EVIDENCE_FOLDER, else pr-evidence", () => {
  assert.match(upload([shot, "x"], { ...unsigned, EVIDENCE_FOLDER: "from-env" }).sent[0] ?? "", / -F folder=from-env /);
  assert.match(upload([shot, "x", "from-arg"], { ...unsigned, EVIDENCE_FOLDER: "from-env" }).sent[0] ?? "", / -F folder=from-arg /);
});

test("an upload that fails, or answers without a URL: an error and no Markdown", () => {
  const failed = upload([shot], { ...unsigned, UPLOAD: "", UPLOAD_EXIT: "22" });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.equal(failed.stderr, "Error: unsigned upload failed (network/policy or bad preset).\n");
  const noUrl = upload([shot], { ...unsigned, UPLOAD: '{"error":{"message":"nope"}}' });
  assert.equal(noUrl.status, 1);
  assert.equal(noUrl.stdout, "");
  assert.equal(noUrl.stderr, 'Error: no secure_url in response: {"error":{"message":"nope"}}\n');
});

test("an asset that isn't a public image: an error naming the URL, and no Markdown", () => {
  for (const [fetched, said] of [["401 text/html", "HTTP 401, type text/html"], ["200 application/json", "HTTP 200, type application/json"]] as const) {
    const out = upload([shot], { ...unsigned, FETCHED: fetched });
    assert.equal(out.status, 1);
    assert.equal(out.stdout, "");
    assert.ok(out.stderr.startsWith(`Error: uploaded asset is not publicly renderable (${said}).\n  URL: ${URL}\n`), out.stderr);
  }
});
