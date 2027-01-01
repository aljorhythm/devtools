// Copied from aljorhythm/devtools shared/change-scope.mts. Don't edit a copy: change it in devtools, then copy it to
// each app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
// What a change needs from the pipeline, decided in one place for every workflow:
//   docs_only   every changed file is documentation or the skills lock (scripts/docs-only.mts' rule): the
//               documentation checks, not the code checks
//   deploy      something the app serves may have changed: deploy it
//
//   node scripts/change-scope.mts --files              stdin: the changed files, one per line (a PR's)
//   node scripts/change-scope.mts --since-live <url>   the files changed since the commit <url> reports: JSON with
//                                                      a `commit` or `sha` (the app's /health or /version)
// Prints `docs_only=…`, `deploy=…` and the `files` as GitHub step outputs (append them to $GITHUB_OUTPUT), and says
// what it decided on stderr. --since-live needs the history back to that commit (checkout with fetch-depth: 0).
//
// A push to main is compared with the commit production RUNS, not with the push before it: runs on main queue, and a
// waiting run is replaced by a newer one, so the push before may never have been deployed.
//
// It fails towards deploying: a file no list names deploys, and so does any doubt.
//
// Never deployed, in every app: documentation, and the list below. An app adds its own in scripts/not-deployed.txt,
// one regular expression a line, matched against the path from the repo's root (`#` starts a comment), each with why.
// A change to that file, to this script or to a workflow deploys, to prove it.
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { docsOnly } from "./docs-only.mts";

const NOT_DEPLOYED = [
  // Agent tooling. A skill update is the most frequent PR.
  /^skills-lock\.json$/,
  /^skills\//,
  /^\.claude\//,
  // Run by git on a developer's machine.
  /^\.githooks\//,
  // Copies of devtools' shared files that only a developer or a check runs, never a deploy.
  /^scripts\/(doc-check|heavy|post-merge|todo)\.mts$/,
];

export type Scope = { docsOnly: boolean; deploy: boolean };

/** An app's own list, from the text of scripts/not-deployed.txt. A line that isn't a regular expression throws. */
export function ownList(text: string): RegExp[] {
  return text
    .split("\n")
    .map((l) => l.replace(/(^|\s)#.*$/, "").trim())
    .filter(Boolean)
    .map((l) => new RegExp(l));
}

/** What these changed files need. No files at all is a doubt, so it deploys. */
export function scopeOf(files: string[], own: RegExp[] = []): Scope {
  if (files.length === 0) return { docsOnly: false, deploy: true };
  const never = [...NOT_DEPLOYED, ...own];
  const served = files.filter((f) => !docsOnly([f]) && !never.some((r) => r.test(f)));
  return { docsOnly: docsOnly(files), deploy: served.length > 0 };
}

/** Runs git; undefined when it fails. */
export type Git = (...args: string[]) => string | undefined;

const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);

/** The files changed between the commit production runs and HEAD; none, and why, when that can't be told. */
export async function sinceLive(live: () => Promise<unknown>, git: Git): Promise<{ files: string[]; why?: string | undefined }> {
  const doubt = (why: string) => ({ files: [], why });
  let body: unknown;
  try {
    body = await live();
  } catch (e) {
    return doubt(`production didn't answer: ${e instanceof Error ? e.message : String(e)}`);
  }
  const sha = typeof body !== "object" || body === null ? undefined : "commit" in body ? body.commit : "sha" in body ? body.sha : undefined;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) return doubt("production reports no commit");
  if (git("merge-base", "--is-ancestor", sha, "HEAD") === undefined) return doubt(`production runs ${sha.slice(0, 7)}, not an ancestor of this commit`);
  const diff = git("diff", "--name-only", "--no-renames", sha, "HEAD");
  if (diff === undefined) return doubt(`git can't compare with ${sha.slice(0, 7)}`);
  return { files: lines(diff), why: undefined };
}

async function main(argv: string[]) {
  let files: string[];
  let why: string | undefined;
  if (argv[0] === "--files") files = lines(readFileSync(0, "utf8"));
  else if (argv[0] === "--since-live" && argv[1]) {
    const url = argv[1];
    const live = async (): Promise<unknown> => {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`${url} answered ${res.status}`);
      return res.json();
    };
    const git: Git = (...args) => {
      const r = spawnSync("git", args, { encoding: "utf8" });
      return r.status === 0 ? r.stdout.trim() : undefined;
    };
    ({ files, why } = await sinceLive(live, git));
  } else throw new Error("usage: change-scope.mts --files | --since-live <url>");

  const list = new URL("./not-deployed.txt", import.meta.url);
  const scope = scopeOf(files, existsSync(list) ? ownList(readFileSync(list, "utf8")) : []);
  console.log(`docs_only=${scope.docsOnly}\ndeploy=${scope.deploy}`);
  // A random end marker: a PR's file named like a fixed one could otherwise write outputs of its own.
  const end = randomUUID();
  console.log([`files<<${end}`, ...files, end].join("\n"));
  const said = scope.docsOnly
    ? "Only documentation or the skills lock changed: documentation checks, no code checks, no deploy."
    : scope.deploy
      ? `Deploys${why ? `: ${why}` : ""}.`
      : "Only documentation, agent or developer tooling changed: nothing to deploy.";
  console.error(`${files.length} changed file(s). ${said}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(`change-scope: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
