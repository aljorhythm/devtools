// A Claude Code PreToolUse hook on Bash that refuses the commands this skill says never to run, before
// they run, and says what to run instead:
//
//   git push --force (or -f) with no lease      -> --force-with-lease
//   git push to main, master or develop          -> a branch and a PR
//   git reset --soft origin/<branch>             -> reset to the merge base, then rebase
//   gh pr create                                 -> this skill's scripts/open-pr.sh (a draft, assigned, body checked)
//
// Wire it in a repo's .claude/settings.json (see this skill's SKILL.md). Reads the hook's JSON on stdin and prints
// a "deny" answer, or nothing. When the user has asked for one of these in so many words, put SHIP_GUARD=off in
// front of the command: the hook lets it through, and the transcript shows it was on purpose.
//
// --no-verify is not refused: pushing past a failing pre-push hook is allowed where the conditions allow it (the
// one-commit flow on the remote dev server), and whether they do is a judgement, not something a hook can tell.
//
// Why a hook: the rules were a list at the end of a 460-line skill, and a rule an agent has to remember is one
// it sometimes doesn't.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TRUNKS = ["main", "master", "develop"];

/** The command without here-document bodies and quoted text: a commit message may say "--force" without being one. */
export function code(command: string): string {
  return command
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "")
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

/** Why this command is refused, or null. `branch` is the checked-out branch where the command runs, if known. */
export function refusal(command: string, branch = ""): string | null {
  if (/(^|\s)SHIP_GUARD=off(\s|$)/.test(command)) return null;
  for (const part of code(command).split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/);
    // gh pr create, with gh's own options (-R <repo>) skipped
    const gh = words.indexOf("gh");
    if (gh >= 0) {
      let j = gh + 1;
      while (j < words.length && words[j]?.startsWith("-")) j += words[j] === "-R" || words[j] === "--repo" ? 2 : 1;
      if (words[j] === "pr" && words[j + 1] === "create")
        return "Open a PR with ship-changes' scripts/open-pr.sh <title> <body-file> [--base <branch>], not gh pr create: it checks the description, opens a draft assigned to you, and says what to listen to.";
    }
    const at = words.indexOf("git");
    if (at < 0) continue;
    // skip git's own options (-C <dir>, -c <k=v>) to find the subcommand
    let i = at + 1;
    while (i < words.length && words[i]?.startsWith("-")) i += words[i] === "-C" || words[i] === "-c" ? 2 : 1;
    const sub = words[i];
    const args = words.slice(i + 1);
    const elsewhere = words.slice(at + 1, i).includes("-C");
    if (sub === "push") {
      if (args.some((a) => a === "--force" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a)))
        return "git push --force overwrites whatever is on the remote. Use --force-with-lease (in a shallow clone: --force-with-lease=<branch>:<sha from git ls-remote>).";
      const refs = args.filter((a) => !a.startsWith("-")).slice(1); // after the remote
      const target = refs.map((r) => (r.split(":").at(-1) ?? r).replace(/^refs\/heads\//, "")).find((r) => TRUNKS.includes(r));
      if (target) return `That pushes to ${target}. Work goes on a branch and lands through a PR.`;
      if (refs.length === 0 && !elsewhere && TRUNKS.includes(branch) && !/(^|\s)cd\s/.test(code(command)))
        return `That pushes ${branch}. Work goes on a branch and lands through a PR.`;
    }
    if (sub === "reset" && args.includes("--soft") && args.some((a) => /^(origin|upstream)\//.test(a)))
      return 'git reset --soft origin/<branch> makes your commit undo whatever landed there since you branched. Squash on the merge base instead: git reset --soft "$(git merge-base origin/<branch> HEAD)", commit, then git rebase origin/<branch>.';
  }
  return null;
}

/** A field of parsed JSON; undefined when the value has none. */
const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);
/** The field when it is a string. */
const text = (o: unknown, key: string): string | undefined => {
  const v = field(o, key);
  return typeof v === "string" ? v : undefined;
};

export function main(stdin: string): string {
  let input: unknown;
  try {
    input = JSON.parse(stdin);
  } catch {
    return "";
  }
  const command = text(field(input, "tool_input"), "command") ?? "";
  if (!/\b(git|gh)\b/.test(command)) return "";
  let branch = "";
  try {
    branch = execFileSync("git", ["-C", text(input, "cwd") || ".", "branch", "--show-current"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    // not a repo: only the rules that need no branch apply
  }
  const why = refusal(command, branch);
  if (!why) return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `${why} (ship-changes. If the user asked for exactly this, put SHIP_GUARD=off in front of the command.)`,
    },
  });
}

// Run directly, not imported by its tests; compared by real path, since an installed skill is reached by a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = main(readFileSync(0, "utf8"));
  if (out) console.log(out);
}
