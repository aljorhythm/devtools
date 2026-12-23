// Screenshot paths in, the PR's evidence out: one Markdown image line per file, with a path relative to the repo root,
// and the gh command that attaches them.
//
//   <app>-screenshot | node evidence-markdown.mts "<caption, {name} for the file's name>" [--root <dir>]
//
// stdout: ![tack home (demo data)](./.screenshots/home.png), one per file, a blank line between them.
// stderr: gh pr edit <n> --body-file <body.md> --attach ./.screenshots/home.png ...
// Put the lines in the body's ## Evidence, then run that command from the repo root: gh uploads each file and rewrites
// its path to a link that renders inline and is private to the repo (see SKILL.md). --root defaults to the working
// directory. Why one script: every app had its own copy of this loop.
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function evidenceMarkdown(paths: string[], caption: string, root: string) {
  const files = paths.map((p) => p.trim()).filter(Boolean).map((p) => {
    const rel = relative(root, isAbsolute(p) ? p : resolve(root, p));
    if (rel.startsWith("..")) throw new Error(`${p} is outside ${root}`);
    return `./${rel}`;
  });
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
  return {
    markdown: files.map((f) => `![${caption.replaceAll("{name}", name(f))}](${f})`).join("\n\n"),
    command: `gh pr edit <n> --body-file <body.md> ${files.map((f) => `--attach ${f}`).join(" ")}`,
  };
}

function main(args: string[]): number {
  const i = args.indexOf("--root");
  const root = i >= 0 ? resolve(args[i + 1] ?? ".") : process.cwd();
  const caption = (i >= 0 ? [...args.slice(0, i), ...args.slice(i + 2)] : args)[0];
  if (!caption) {
    console.error('usage: <paths on stdin> | node evidence-markdown.mts "<caption with {name}>" [--root <dir>]');
    return 2;
  }
  const paths = readFileSync(0, "utf8").split("\n").filter((l) => l.trim());
  if (!paths.length) {
    console.error("no screenshot paths on stdin");
    return 1;
  }
  const { markdown, command } = evidenceMarkdown(paths, caption, root);
  console.log(markdown);
  console.error(`From the repo root: ${command}`);
  return 0;
}

// Installed skills are symlinks; compare real paths so running it through the link still counts as main.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
