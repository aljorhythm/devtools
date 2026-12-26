// Wait for a PR's next event (merged, closed, a review, a conflict, checks done), then clean up: once the PR has
// merged or closed, delete its event subscriptions.
//
//   node pr-listen.mts <pr-url> [--timeout <duration>]
//
// Why: each `gh event listen` creates a subscription that outlives the command by 24 hours, and the account has a
// limit. Sessions listening after every PR filled it ("HTTP 422: Subscription limit exceeded") with subscriptions
// for PRs long merged. Every listen uses the same events, so a PR's listens share one subscription; a merged or
// closed PR has no more events to wait for, so its subscriptions go. Exits with gh event listen's status.
//
// A PR that has already merged or closed is said so at once, with no listening: events from before the listen
// starts are never delivered, so a listener started after the merge waited out its whole timeout.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const EVENTS = [
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
  "com.github.pull_request.merge_conflict.v1",
  "com.github.pull_request.review.submitted.v1",
].join(",");

/** The ids of the subscriptions on this PR. */
export function subscriptionsOn(subs: { id: string; resourceUrl: string }[], url: string): string[] {
  return subs.filter((s) => s.resourceUrl === url).map((s) => s.id);
}

/** A PR URL, without a trailing path such as /changes or /files. */
export function prUrl(arg: string): string | null {
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/.exec(arg)?.[0] ?? null;
}

function gh(args: string[]): { status: number; out: string } {
  const r = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { status: r.status ?? 1, out: (r.stdout ?? "").trim() };
}

/** Merged or closed: no more events will come. */
export function done(state: string): boolean {
  return state === "MERGED" || state === "CLOSED";
}

/** Delete this PR's subscriptions if it has merged or closed. Returns how many went. */
export function cleanUp(url: string): number {
  const state = gh(["pr", "view", url, "--json", "state", "-q", ".state"]).out;
  if (!done(state)) return 0;
  const list = gh(["event", "subscription", "list", "-L", "1000", "--json", "id,resourceUrl"]);
  if (list.status !== 0) return 0;
  const ids = subscriptionsOn(JSON.parse(list.out || "[]"), url);
  // `delete` can say "not found" for one it did delete, so count by listing again.
  for (const id of ids) gh(["event", "subscription", "delete", id]);
  const after = gh(["event", "subscription", "list", "-L", "1000", "--json", "id,resourceUrl"]);
  return ids.length - subscriptionsOn(JSON.parse(after.out || "[]"), url).length;
}

export function main(argv: string[]): number {
  const url = prUrl(argv[0] ?? "");
  if (!url) {
    console.error("usage: pr-listen.mts <pr-url> [--timeout <duration>]");
    return 2;
  }
  const state = gh(["pr", "view", url, "--json", "state", "-q", ".state"]).out;
  if (done(state)) {
    cleanUp(url);
    console.log(`${url} is already ${state.toLowerCase()}: nothing to listen for. Read it and act.`);
    return 0;
  }
  const rest = argv.slice(1);
  const listen = spawnSync("gh", ["event", "listen", "--resource", url, "--event", EVENTS, ...rest], { stdio: "inherit" });
  const gone = cleanUp(url);
  if (gone > 0) console.log(`${url} is done: deleted its ${gone} event subscription(s)`);
  return listen.status ?? 1;
}

// Run directly, not imported by its tests. Compared by real path: an installed skill is reached through a symlink
// (.claude/skills/<name> -> ../../.agents/skills/<name>), and Node resolves it in import.meta.url but not in argv[1].
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
