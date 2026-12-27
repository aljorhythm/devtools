// A Claude Code PreToolUse hook on Bash that refuses a formatter or linter run that would use the latest release
// rather than the version the repo pins, and says how to run the pinned one.
//
//   <tool>@latest, by any runner                          -> the pinned version
//   pnpm dlx / bunx / yarn dlx <tool> with no version     -> always downloads the latest
//   npx <tool> with no version, and none installed here   -> downloads the latest: install first
//
// Why: a newer formatter formats differently. Run on a whole repo it rewrites files the change never touched, and
// the PR's CI, which uses the pinned one, then fails on formatting. Wire it in a repo's .claude/settings.json (see
// this skill's SKILL.md). Reads the hook's JSON on stdin; prints a "deny" answer, or nothing.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS = ["prettier", "eslint", "oxlint", "dprint", "@biomejs/biome", "biome"];

/** The command without here-document bodies and quoted text. */
function code(command: string): string {
  return command
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "")
    .replace(/'[^']*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

/** Why this command is refused, or null. `installed(tool)` says whether the tool is in node_modules where it runs. */
export function refusal(command: string, installed: (tool: string) => boolean): string | null {
  for (const part of code(command).split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/);
    const at = words.findIndex((w, i) => w === "npx" || w === "bunx" || ((w === "pnpm" || w === "yarn") && words[i + 1] === "dlx"));
    if (at < 0) continue;
    const runner = words[at] === "npx" || words[at] === "bunx" ? words[at] : `${words[at]} dlx`;
    const spec = words.slice(at + (runner.endsWith("dlx") ? 2 : 1)).find((w) => !w.startsWith("-"));
    if (!spec) continue;
    const cut = spec.lastIndexOf("@");
    const tool = cut > 0 ? spec.slice(0, cut) : spec;
    const version = cut > 0 ? spec.slice(cut + 1) : "";
    if (!TOOLS.includes(tool)) continue;
    const name = tool.split("/").at(-1) ?? tool;
    const pinned = `Use the version this repo pins: its check or format command, or ${runner} ${tool}@<the version in package.json>.`;
    if (version === "latest" || version === "next") return `${spec} runs the newest ${name}, which can format differently from the pinned one CI uses. ${pinned}`;
    if (version) continue;
    if (runner !== "npx") return `${runner} ${tool} downloads the newest ${name} every time. ${pinned}`;
    if (!installed(name)) return `npx ${tool} would download the newest ${name}: it isn't installed here. Install the repo's dependencies first (its <app>-install), or name the version. ${pinned}`;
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
  // a command that changes folder runs its formatter somewhere this hook can't see: only the version rules apply
  const moved = /(^|\s)cd\s/.test(code(command));
  const cwd = text(input, "cwd") || process.cwd();
  const why = refusal(command, (tool) => moved || existsSync(join(cwd, "node_modules", ".bin", tool)));
  if (!why) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${why} (dev-loop, step 4.)` } });
}

// Run directly, not imported by its tests; compared by real path, since an installed skill is reached by a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = main(readFileSync(0, "utf8"));
  if (out) console.log(out);
}
