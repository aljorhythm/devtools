// A Claude Code PreToolUse hook that refuses an edit to an installed copy of a skill, and says where the source is.
//
// An installed copy is a file under .claude/skills/ or .agents/skills/ that git ignores, or that is in no repo at
// all (the user-level ~/.claude/skills). The next install overwrites it, so a lesson written there is lost, and
// until then the copy disagrees with its source. A skill a repo keeps under .claude/skills/ and tracks in git is
// a source, and passes.
//
// Wire it in a repo's .claude/settings.json on Edit, Write and Bash (see this skill's SKILL.md). Reads the hook's
// JSON on stdin; prints a "deny" answer, or nothing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const INSTALLED = /(^|\/)\.(claude|agents)\/skills\/([^/\s'"]+)\/[^\s'"]*/;

/** The skill's name when this path is inside an installed-skills folder, else null. */
export function skillOf(path: string): string | null {
  return INSTALLED.exec(path)?.[3] ?? null;
}

/** The paths a shell command writes to under an installed-skills folder: a redirect, tee, or sed -i. */
export function writesIn(command: string): string[] {
  const body = command.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, "");
  const found: string[] = [];
  for (const m of body.matchAll(/(?:>>?|\btee\b(?:\s+-a)?)\s*["']?([^\s"'|;&]+)/g)) if (m[1] !== undefined && skillOf(m[1])) found.push(m[1]);
  for (const part of body.split(/&&|\|\||[;|\n]/)) {
    if (!/\bsed\b[^|;&]*\s-i/.test(part)) continue;
    for (const w of part.trim().split(/\s+/)) {
      const p = w.replace(/^["']|["']$/g, "");
      if (skillOf(p)) found.push(p);
    }
  }
  return found;
}

/** True when git ignores the path, or it's in no repo: a copy, not a source. */
function isCopy(path: string): boolean {
  let dir = dirname(path);
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir); // a new file's folder may not exist yet
  const r = spawnSync("git", ["-C", dir, "check-ignore", "-q", path], { stdio: "ignore" });
  return r.status !== 1; // 0: ignored. 1: in a repo and not ignored. Anything else: no repo here.
}

/** A field of parsed JSON; undefined when the value has none. */
const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);
/** The field when it is a string. */
const text = (o: unknown, key: string): string | undefined => {
  const v = field(o, key);
  return typeof v === "string" ? v : undefined;
};

export function main(stdin: string, copy: (path: string) => boolean = isCopy): string {
  let input: unknown;
  try {
    input = JSON.parse(stdin);
  } catch {
    return "";
  }
  const cwd = text(input, "cwd") || process.cwd();
  const t = field(input, "tool_input");
  const command = text(t, "command");
  const paths = command !== undefined ? writesIn(command) : [text(t, "file_path") ?? text(t, "notebook_path") ?? ""];
  for (const p of paths) {
    const skill = skillOf(p);
    if (!skill) continue;
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    if (!copy(abs)) continue;
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${p} is an installed copy of the ${skill} skill: the next install overwrites it. Edit its source instead, in a PR to the repo that owns it: the "Skill home" note at the top of its SKILL.md says where, and so does the "source" field for ${skill} in skills-lock.json. (capture-learnings, rule 2.)`,
      },
    });
  }
  return "";
}

// Run directly, not imported by its tests; compared by real path, since an installed skill is reached by a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = main(readFileSync(0, "utf8"));
  if (out) console.log(out);
}
