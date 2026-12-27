// The facts for a read-through of a folder of skills: what each one holds, and where to look first.
//
//   node skill-audit.mts [skills-folder ...]     (default: ./skills)
//
// Read-only. Output: Markdown, a block per skill in name order; the same files give the same report. It decides
// nothing: each line is something to read, and the skill's SKILL.md says what to make of it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

// ---- pure helpers (tested) ----

/** The text outside the front matter and fenced code blocks, line numbers kept (those lines become empty). */
export function prose(text: string): string[] {
  let fenced = false;
  const front = /^---\n[\s\S]*?\n---/.exec(text)?.[0].split("\n").length ?? 0;
  return text.split("\n").map((line, i) => {
    if (i < front) return "";
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return "";
    }
    return fenced ? "" : line;
  });
}

const TELLS = /\b(always|never|must|make sure|remember to|don't forget|every time|each time|before (every|each|any)|after (every|each|any)|by hand|manually)\b/i;

/** Lines that tell the reader to do something every time: candidates for a script, a check or a hook. */
export function standingInstructions(text: string): { line: number; text: string }[] {
  return prose(text).flatMap((line, i) => (TELLS.test(line) ? [{ line: i + 1, text: line.trim().slice(0, 140) }] : []));
}

/** Paths under scripts/ that the text names. */
export function scriptsNamed(text: string): string[] {
  return [...new Set([...text.matchAll(/scripts\/([A-Za-z0-9._-]+\.(?:sh|mts|ts|mjs|js|py))/g)].map((m) => m[1] ?? ""))].sort();
}

/** Other skills the text names: a link into ../<name>/ or skills/<name>/, or `<name>` in backticks where <name> is a known skill. */
export function skillsNamed(text: string, known: string[], self: string): string[] {
  const linked = [...text.matchAll(/(?:\.\.|skills)\/([a-z0-9][a-z0-9-]*)\/SKILL\.md/g)].map((m) => m[1] ?? "");
  const ticked = [...text.matchAll(/`([a-z0-9][a-z0-9-]*)`/g)].map((m) => m[1] ?? "").filter((name) => known.includes(name));
  return [...new Set([...linked, ...ticked])].filter((name) => name !== self).sort();
}

/** A script's test file name: x.sh and x.mts are both tested by x.test.mts. */
export const testFor = (script: string) => script.replace(/\.[^.]+$/, ".test.mts");

/** The description from a SKILL.md's front matter. */
export function description(text: string): string {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  const line = m?.[1]?.split("\n").find((l) => l.startsWith("description:")) ?? "";
  return line.replace(/^description:\s*/, "").replace(/^"(.*)"$/, "$1");
}

export type Skill = { name: string; text: string; scripts: string[] };

/** One skill's block of the report. `elsewhere`: every script of the other skills, which a skill may name too. */
export function report(skill: Skill, known: string[], elsewhere: string[] = []): string[] {
  const { name, text, scripts } = skill;
  const lines = text.split("\n").length;
  const sources = (text.match(/\(Source:/g) ?? []).length;
  const out = [`## ${name}`, `- **Size:** ${lines} lines, ${sources} sources cited, description ${description(text).length} characters`];
  const real = scripts.filter((s) => /\.(sh|mts|ts|mjs|js|py)$/.test(s) && !s.endsWith(".test.mts"));
  const untested = real.filter((s) => !scripts.includes(testFor(s)));
  out.push(`- **Scripts:** ${real.length ? real.join(", ") : "none"}${untested.length ? `; no test: ${untested.join(", ")}` : ""}`);
  const named = scriptsNamed(text);
  const missing = named.filter((s) => !scripts.includes(s) && !elsewhere.includes(s));
  const unnamed = real.filter((s) => !named.includes(s));
  if (missing.length) out.push(`- **Names a script that isn't there:** ${missing.join(", ")}`);
  if (unnamed.length) out.push(`- **Has a script it never names:** ${unnamed.join(", ")}`);
  const others = skillsNamed(text, known, name);
  const gone = [...text.matchAll(/(?:\.\.|skills)\/([a-z0-9][a-z0-9-]*)\/SKILL\.md/g)].map((m) => m[1] ?? "").filter((n) => !known.includes(n));
  if (others.length) out.push(`- **Names other skills:** ${others.filter((n) => known.includes(n)).join(", ") || "none here"}`);
  if (gone.length) out.push(`- **Links a skill that isn't here:** ${[...new Set(gone)].sort().join(", ")}`);
  const tells = standingInstructions(text);
  out.push(`- **Standing instructions (${tells.length}), each to ask "could a script, a check or a hook do this?":**`);
  for (const t of tells) out.push(`  - ${t.line}: ${t.text}`);
  return out;
}

// ---- the command ----

function main(argv: string[]): number {
  const folders = argv.length ? argv : ["skills"];
  const skills: Skill[] = [];
  for (const folder of folders) {
    if (!existsSync(folder)) {
      console.error(`no folder ${folder}`);
      return 1;
    }
    for (const name of readdirSync(folder).sort()) {
      const file = join(folder, name, "SKILL.md");
      if (!existsSync(file)) continue;
      const dir = join(folder, name, "scripts");
      const scripts = existsSync(dir) ? readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile()).sort() : [];
      skills.push({ name: basename(name), text: readFileSync(file, "utf8"), scripts });
    }
  }
  const known = skills.map((s) => s.name);
  console.log(skills.map((s) => report(s, known, skills.filter((o) => o !== s).flatMap((o) => o.scripts)).join("\n")).join("\n\n"));
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
