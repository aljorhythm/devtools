// Copied from aljorhythm/devtools shared/doc-check.mts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
// Documentation checks on the given files (CI passes the PR's changed files):
//   - a work item (todo/*.md, not todo/README.md) has `status: now|next|later` frontmatter and a `# ` title;
//     an `owner:` line there, if any, says the ask on that line (scripts/todo.mts lists them);
//   - every relative Markdown link in a .md file resolves to a file or folder, relative to the file;
//   - no line in a ```mermaid block has a `;`: Mermaid reads it as the end of a statement, so the rest of the line
//     breaks the diagram. Write `,` instead, or `#59;` for a real semicolon.
// A PR description is checked the same way: write it to a file and run this on the file before creating the PR.
//   node scripts/doc-check.mts <file>…
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export function workItemProblems(text: string): string[] {
  const lines = text.split("\n");
  const problems: string[] = [];
  if (lines[0] !== "---") problems.push("work item must start with --- frontmatter");
  else {
    const end = lines.indexOf("---", 1);
    const front = lines.slice(1, end < 0 ? undefined : end);
    if (!front.some((l) => /^status:\s*(now|next|later)\s*(#.*)?$/.test(l))) problems.push("frontmatter needs status: now, next or later");
    if (front.some((l) => /^owner:\s*$/.test(l))) problems.push("owner: says in one line what only the owner can do or decide, or isn't there");
  }
  if (!lines.some((l) => l.startsWith("# "))) problems.push("work item needs a '# ' title line");
  return problems;
}

// The links outside fenced code blocks and <!-- comments -->; a link's target is what's inside ](...), up to a space
// (a title follows).
export function relativeLinks(text: string): string[] {
  const kept: string[] = [];
  let fenced = false;
  let comment = false;
  for (let line of text.split("\n")) {
    if (!comment && /^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    line = line.replace(/<!--.*-->/g, "");
    if (comment) {
      if (!line.includes("-->")) continue;
      line = line.replace(/.*-->/, "");
      comment = false;
    }
    if (line.includes("<!--")) {
      line = line.replace(/<!--.*/, "");
      comment = true;
    }
    kept.push(line);
  }
  const links = [...kept.join("\n").matchAll(/\]\(([^) \n]+)/g)].map((m) => m[1] ?? "");
  return links.filter((l) => !/^(https?:|mailto:|#)/.test(l));
}

// Lines in ```mermaid blocks with a `;` outside an entity code (`#59;`, `#quot;`) and outside a `%%` comment.
export function mermaidProblems(text: string): string[] {
  const problems: string[] = [];
  let mermaid = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      mermaid = !mermaid && /^\s*(```|~~~)\s*mermaid\b/.test(line);
      return;
    }
    if (!mermaid || /^\s*%%/.test(line)) return;
    if (line.replace(/#\w+;/g, "").includes(";"))
      problems.push(`line ${i + 1}: ';' ends a Mermaid statement and breaks the diagram: write ',' (or #59;)`);
  });
  return problems;
}

export function check(
  files: string[],
  exists: (path: string) => boolean = existsSync,
  isFile = (f: string) => existsSync(f) && statSync(f).isFile(),
  read = (f: string) => readFileSync(f, "utf8"),
) {
  const errors: { file: string; message: string }[] = [];
  let checked = 0;
  for (const f of files) {
    if (!f.endsWith(".md") || !isFile(f)) continue;
    checked++;
    const text = read(f);
    if (f.startsWith("todo/") && f !== "todo/README.md") for (const m of workItemProblems(text)) errors.push({ file: f, message: m });
    for (const m of mermaidProblems(text)) errors.push({ file: f, message: m });
    for (const link of relativeLinks(text)) {
      const target = (link.split("#")[0] ?? "").split("?")[0];
      if (target && !exists(join(dirname(f), target))) errors.push({ file: f, message: `broken link: ${link}` });
    }
  }
  return { checked, errors };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  // No files is a pass (a PR that only deletes files gives none), but say so: "0 files ok" read like a real check.
  if (!files.length) {
    console.log("doc-check: no files given, nothing checked (usage: node scripts/doc-check.mts <file>…)");
    process.exit(0);
  }
  const { checked, errors } = check(files);
  for (const e of errors) console.log(`::error file=${e.file}::${e.message}`);
  if (errors.length) {
    console.log(`doc-check: ${errors.length} problem(s)`);
    process.exit(1);
  }
  console.log(`doc-check: ${checked} files ok`);
}
