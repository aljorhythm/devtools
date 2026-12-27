// Copied from aljorhythm/devtools shared/todo.mts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
// The work items in todo/ (one file each, `status: now|next|later` in its front matter), read from the files, so
// no list is kept by hand. An app's `<app>-todo` runs it from the repo's root.
//   node scripts/todo.mts          the items by status, each with its title
//   node scripts/todo.mts owner    what waits on the owner: every item with an `owner:` line, most urgent first,
//                                  as Markdown links. `--base <url>` makes the links absolute (a repo's
//                                  https://github.com/<owner>/<repo>/blob/<branch>), `--app <name>` names the app
//                                  in each, for a list across repos.
//   node scripts/todo.mts done     finished items, from git history: the commit that deleted each
// An item that holds a step only the owner can take, or a decision that's theirs, says so in its front matter:
//   owner: Approve the privacy page's wording, then publish the sign-in app
// One line, the ask itself. It goes when the step is done, and with the file when the item is.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STATUSES = ["now", "next", "later"];

export interface Item {
  name: string;
  status: string | undefined;
  owner: string | undefined;
  title: string | undefined;
}

/** A work item read from its text: front matter's status and owner lines, and the first `# ` title after it. */
export function item(name: string, text: string): Item {
  const lines = text.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const front = end < 0 ? [] : lines.slice(1, end);
  const field = (key: string) => front.find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1);
  const owner = field("owner")?.trim().replace(/^(["'])(.*)\1$/, "$2");
  return {
    name,
    status: field("status")?.trim().split(/\s/)[0] || undefined,
    owner: owner || undefined,
    title: lines.slice(end + 1).find((l) => l.startsWith("# "))?.slice(2),
  };
}

/** The items under now, next and later, each with its title. */
export function byStatus(items: Item[]): string {
  return STATUSES.flatMap((s) => [`${s}:`, ...items.filter((i) => i.status === s).map((i) => `  ${i.name.padEnd(36)} ${i.title ?? ""}`)]).join("\n");
}

/** What waits on the owner: a Markdown bullet per item with an owner line, now before next before later. */
export function waiting(items: Item[], { base, app }: { base?: string | undefined; app?: string | undefined } = {}): string {
  return STATUSES.flatMap((s) => items.filter((i) => i.status === s && i.owner !== undefined))
    .map((i) => `- [${app ? `${app}: ` : ""}${i.name}](${base ? `${base}/` : ""}todo/${i.name}.md ) (${i.status}): ${i.owner}`)
    .join("\n");
}

/** Finished items, from `git log --diff-filter=D --date=short --format='%ad %h %s' --name-only -- 'todo/*.md'`. */
export function finished(log: string): string {
  const out: string[] = [];
  let commit = "";
  for (const line of log.split("\n")) {
    if (/^\d{4}-/.test(line)) commit = line;
    else if (line.startsWith("todo/")) out.push(`${commit}  (${line.slice(5).replace(/\.md$/, "")})`);
  }
  return out.join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mode, ...rest] = process.argv.slice(2);
  const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const items = () =>
    readdirSync("todo")
      .filter((f) => f.endsWith(".md") && f !== "README.md")
      .sort()
      .map((f) => item(f.slice(0, -3), readFileSync(join("todo", f), "utf8")));
  if (mode === undefined) console.log(byStatus(items()));
  else if (mode === "owner") console.log(waiting(items(), { base: flag("--base"), app: flag("--app") }) || "Nothing waits on the owner.");
  else if (mode === "done") console.log(finished(execFileSync("git", ["log", "--diff-filter=D", "--date=short", "--format=%ad %h %s", "--name-only", "--", "todo/*.md"], { encoding: "utf8" })));
  else {
    console.error("usage: node scripts/todo.mts [owner [--base <url>] [--app <name>] | done]");
    process.exit(2);
  }
}
