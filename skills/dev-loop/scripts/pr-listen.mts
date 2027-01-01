// Wait for a PR's next event (merged, closed, a review, a conflict, checks done), then clean up: once the PR has
// merged or closed, delete its event subscriptions.
//
//   node pr-listen.mts <pr-url> [--until checks|merged] [--timeout <duration>]
//
// --until checks   keep listening until every check on the PR has finished, then say how they ended. Exits 0 only
//                  for "checks passed", and 3 for anything else on an open PR, so this is safe as one line:
//                    node pr-listen.mts <pr-url> --until checks && gh pr ready <pr-url>
//                  A session's own line marked five PRs ready the moment their checks finished, failed.
// --until merged   keep listening until the PR merges or closes, or something needs acting on: a check failed, a
//                  conflict, a review asking for changes
// Without it, the first event ends the wait. Sessions wrote the same shell loop round this script three times in a
// day to wait for "all the checks" or "merged": an event comes for each check suite, not once when the last ends.
//
// Why: each `gh event listen` creates a subscription that outlives the command by 24 hours, and the account has a
// limit. Sessions listening after every PR filled it ("HTTP 422: Subscription limit exceeded") with subscriptions
// for PRs long merged. Every listen uses the same events, so a PR's listens share one subscription; a merged or
// closed PR has no more events to wait for, so its subscriptions go. Exits with gh event listen's status.
//
// One event isn't worth waking for: the PR's state changed, and it is open and not a draft. That is "marked ready
// for review" (or reopened), usually by the session itself a moment ago, and there is nothing to do about it. The
// script says so and listens again.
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

/** A field of parsed JSON; undefined when the value has none. */
const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);

/** What `gh event subscription list --json id,resourceUrl` printed, as subscriptions. */
function subscriptions(out: string): { id: string; resourceUrl: string }[] {
  const list: unknown = JSON.parse(out || "[]");
  if (!Array.isArray(list)) throw new TypeError("gh event subscription list printed no list");
  return list.flatMap((s: unknown) => {
    const id = field(s, "id"), resourceUrl = field(s, "resourceUrl");
    return typeof id === "string" && typeof resourceUrl === "string" ? [{ id, resourceUrl }] : [];
  });
}

/** Merged or closed: no more events will come. */
export function done(state: string): boolean {
  return state === "MERGED" || state === "CLOSED";
}

/**
 * True when what `gh event listen` printed ends in a state change and the PR is now open and not a draft: it was
 * marked ready for review (or reopened). Merged, closed and "back to draft" are state changes worth waking for.
 */
export function onlyReady(listened: string, pr: { state: string; isDraft: boolean }): boolean {
  const last = listened.split("\n").filter((l) => l.startsWith("{")).at(-1);
  if (!last) return false;
  let type: unknown = "";
  try {
    type = field(JSON.parse(last), "type") ?? "";
  } catch {
    return false;
  }
  return type === "com.github.pull_request.state.changed.v1" && pr.state === "OPEN" && pr.isDraft === false;
}

export type Until = "event" | "checks" | "merged";
type Check = { name?: string; context?: string; status?: string; conclusion?: string; state?: string };
export type Pr = { state: string; mergeable?: string; reviewDecision?: string; statusCheckRollup?: Check[] };

/** --until's value and the arguments left for gh event listen; null when the value isn't one of the two. */
export function until(args: string[]): { until: Until; rest: string[] } | null {
  const i = args.indexOf("--until");
  if (i < 0) return { until: "event", rest: args };
  const value = args[i + 1];
  if (value !== "checks" && value !== "merged") return null;
  return { until: value, rest: [...args.slice(0, i), ...args.slice(i + 2)] };
}

// How a check ended: a check run has a status and, once finished, a conclusion ("" until then); a commit status has
// only a state.
const ended = (c: Check) => c.state ?? (c.conclusion ? c.conclusion : (c.status ?? ""));
const PASSED = ["SUCCESS", "SKIPPED", "NEUTRAL"];
const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED"];
const failed = (pr: Pr) => (pr.statusCheckRollup ?? []).filter((c) => FAILED.includes(ended(c)));
const running = (pr: Pr) => (pr.statusCheckRollup ?? []).filter((c) => !PASSED.includes(ended(c)) && !FAILED.includes(ended(c)));

/** Whether to listen again after an event, for this --until. */
export function again(until: Until, pr: Pr): boolean {
  if (until === "event" || pr.state !== "OPEN") return false;
  // No check reported yet is "not finished": a PR's checks take a moment to appear.
  if (until === "checks") return (pr.statusCheckRollup ?? []).length === 0 || running(pr).length > 0;
  return failed(pr).length === 0 && pr.mergeable !== "CONFLICTING" && pr.reviewDecision !== "CHANGES_REQUESTED";
}

/** One line on why the wait ended, for a PR that is still open. */
/** A PR as the user can press it: `[repo #N](url )`, the space ending the URL where the raw text is shown. */
export const named = (url: string) => url.replace(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)$/, "[$1 #$2]($& )");
/** Said last, whatever ended the listen: how to name the PR when telling the user about it. */
const tell = (url: string) => console.log(`Telling the user? Name it as a link they can press, never a bare number: ${named(url)}`);

function ending(url: string, pr: Pr): string {
  const bad = failed(pr).map((c) => c.name ?? c.context ?? "a check");
  if (bad.length) return `${url}: checks failed: ${[...new Set(bad)].join(", ")}`;
  if (pr.mergeable === "CONFLICTING") return `${url}: has a conflict`;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return `${url}: a review asks for changes`;
  return running(pr).length ? `${url}: checks running` : `${url}: checks passed`;
}

/** Exit status for an open PR once the wait is over: 3 when --until checks ended on anything but passed checks. */
export const NOT_PASSED = 3;
export function status(until: Until, pr: Pr, url = ""): number {
  return until === "checks" && pr.state === "OPEN" && !ending(url, pr).endsWith(": checks passed") ? NOT_PASSED : 0;
}

const VIEW = "state,isDraft,mergeable,reviewDecision,statusCheckRollup";
/** One entry of statusCheckRollup, as `gh pr view --json` printed it. */
function check(json: unknown): Check {
  const c: Check = {};
  for (const key of ["name", "context", "status", "conclusion", "state"] as const) {
    const v = field(json, key);
    if (typeof v === "string") c[key] = v;
  }
  return c;
}
function view(url: string, fields: string): Pr & { isDraft: boolean } {
  try {
    const json: unknown = JSON.parse(gh(["pr", "view", url, "--json", fields]).out);
    const state = field(json, "state"), checks = field(json, "statusCheckRollup");
    const pr: Pr & { isDraft: boolean } = { state: typeof state === "string" ? state : "", isDraft: field(json, "isDraft") !== false };
    for (const key of ["mergeable", "reviewDecision"] as const) {
      const v = field(json, key);
      if (typeof v === "string") pr[key] = v;
    }
    if (Array.isArray(checks)) pr.statusCheckRollup = checks.map(check);
    return pr;
  } catch {
    return { state: "", isDraft: true }; // gh couldn't say: treat the event as one to wake for
  }
}

/** Delete this PR's subscriptions if it has merged or closed. Returns how many went. */
export function cleanUp(url: string): number {
  const state = gh(["pr", "view", url, "--json", "state", "-q", ".state"]).out;
  if (!done(state)) return 0;
  const list = gh(["event", "subscription", "list", "-L", "1000", "--json", "id,resourceUrl"]);
  if (list.status !== 0) return 0;
  const ids = subscriptionsOn(subscriptions(list.out), url);
  // `delete` can say "not found" for one it did delete, so count by listing again.
  for (const id of ids) gh(["event", "subscription", "delete", id]);
  const after = gh(["event", "subscription", "list", "-L", "1000", "--json", "id,resourceUrl"]);
  return ids.length - subscriptionsOn(subscriptions(after.out), url).length;
}

export function main(argv: string[]): number {
  const url = prUrl(argv[0] ?? "");
  if (!url) {
    console.error("usage: pr-listen.mts <pr-url> [--until checks|merged] [--timeout <duration>]");
    return 2;
  }
  const flags = until(argv.slice(1));
  if (!flags) {
    console.error("usage: pr-listen.mts <pr-url> [--until checks|merged] [--timeout <duration>]");
    return 2;
  }
  const state = gh(["pr", "view", url, "--json", "state", "-q", ".state"]).out;
  if (done(state)) {
    cleanUp(url);
    console.log(`${url} is already ${state.toLowerCase()}: nothing to listen for. Read it and act.`);
    tell(url);
    return 0;
  }
  const { rest } = flags;
  const fields = flags.until === "event" ? "state,isDraft" : VIEW;
  // What --until waits for may already be so: events from before the listen starts are never delivered.
  if (flags.until !== "event") {
    const pr = view(url, fields);
    if (pr.state === "OPEN" && !again(flags.until, pr)) {
      console.log(ending(url, pr));
      tell(url);
      return status(flags.until, pr, url);
    }
  }
  let listen;
  let last: (Pr & { isDraft: boolean }) | undefined;
  for (;;) {
    listen = spawnSync("gh", ["event", "listen", "--resource", url, "--event", EVENTS, ...rest], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (listen.status !== 0) break;
    const pr = view(url, fields);
    last = pr;
    if (again(flags.until, pr)) continue;
    if (flags.until !== "event" || !onlyReady(listen.stdout ?? "", pr)) break;
    console.log(`${url} was marked ready for review: nothing to act on, listening again`);
  }
  process.stdout.write(listen.stdout ?? "");
  if (flags.until !== "event" && listen.status === 0 && last?.state === "OPEN") console.log(ending(url, last));
  const gone = cleanUp(url);
  if (gone > 0) console.log(`${url} is done: deleted its ${gone} event subscription(s)`);
  if (listen.status === 0) tell(url);
  if (listen.status === 0 && last) return status(flags.until, last, url);
  return listen.status ?? 1;
}

// Run directly, not imported by its tests. Compared by real path: an installed skill is reached through a symlink
// (.claude/skills/<name> -> ../../.agents/skills/<name>), and Node resolves it in import.meta.url but not in argv[1].
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
