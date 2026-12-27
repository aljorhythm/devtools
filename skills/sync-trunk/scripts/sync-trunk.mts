// Bring this repo up to date with its trunk (the remote's default branch), and report what landed since its
// common ancestor with it: commits, dependency and skill changes, what needs action, overlap with your branch.
// Then install only what changed: the app's dependencies if they moved, its skills if the lock moved.
//
//   node sync-trunk.mts [--no-install] [--trunk <branch>]
//
// It works on the repo it's run in, the session's own checkout, and nothing else. It never stashes, resets,
// discards, rebases or pushes. It moves the checkout only when that's a fast-forward of the trunk, or a switch
// away from a branch whose PR merged or closed, and only with no uncommitted changes. Output: Markdown in a
// fixed order; the same state gives the same report. Exits 1 if the sync failed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

// ---- pure helpers (tested) ----

/** A field of parsed JSON; undefined when the value has none. */
const field = (o: unknown, key: string): unknown => (typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined);

/**
 * Skills the repo pins that also have a copy in the user's own skills folder with different text: typing /<name>
 * can load that old copy instead of the repo's. `read` gives a file's text, or null when there's none.
 */
export function shadowed(lockText: string, repoSkills: string, userSkills: string, read: (path: string) => string | null): string[] {
  let names: string[];
  try {
    names = Object.keys(field(JSON.parse(lockText), "skills") ?? {});
  } catch {
    return [];
  }
  return names.sort().filter((name) => {
    const mine = read(join(repoSkills, name, "SKILL.md")), theirs = read(join(userSkills, name, "SKILL.md"));
    return mine !== null && theirs !== null && mine !== theirs;
  });
}

/** Join items with ", ", capped at max, with "+N more". */
export function list(items: string[], max: number): string {
  const kept = items.filter(Boolean);
  const head = kept.slice(0, max).join(", ");
  return kept.length > max ? `${head}, +${kept.length - max} more` : head;
}

export type Bucket = "deps" | "skills" | "migrations" | "ci" | "agent" | "secrets";

const DEPS = /^(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|pnpm-workspace\.yaml|\.?mise\.toml|\.tool-versions|\.nvmrc|\.node-version|go\.(mod|sum)|requirements.*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|Gemfile(\.lock)?|Cargo\.(toml|lock))$/;
const SKILLS = /^(skills-lock\.json|(.*\/)?skills\/.*|\.claude\/skills\/.*|\.agents\/.*)$/;
const MIGRATIONS = /(^|\/)(migrations|drizzle)\/|\.sql$/;
const CI = /^\.github\/(workflows|actions)\/|(^|\/)(Dockerfile|railway\.[^/]+|vercel\.json)$|^(docker-compose[^/]*\.yml|compose[^/]*\.yml|fly\.toml|netlify\.toml|render\.yaml|Procfile|nixpacks\.toml)$/;
const AGENT = /^(CLAUDE\.md|AGENTS\.md|development\.md|commands\.sh|agents\.sh)$/;
const AGENT_PATH = /^\.claude\/(settings\.json|hooks\/)/;
const SECRETS = /^(doppler\.yaml|\.env\.(example|sample)|.*\.env\.example|.*secrets.*)$/;

/** The buckets a changed file belongs to, by fixed path patterns. */
export function buckets(path: string): Bucket[] {
  const base = basename(path);
  const out: Bucket[] = [];
  if (DEPS.test(base)) out.push("deps");
  if (SKILLS.test(path)) out.push("skills");
  if (MIGRATIONS.test(path)) out.push("migrations");
  if (CI.test(path)) out.push("ci");
  if (AGENT.test(base) || AGENT_PATH.test(path)) out.push("agent");
  if (SECRETS.test(base)) out.push("secrets");
  return out;
}

const major = (v: string) => /(\d+)/.exec(v)?.[1] ?? "?";

/** Packages added, removed and changed between two package.json texts, with major bumps marked. */
export function depsDiff(oldText: string, newText: string, file: string): string[] {
  const deps = (text: string) => {
    const all: Record<string, string> = {};
    try {
      const p: unknown = JSON.parse(text);
      for (const group of [field(p, "peerDependencies"), field(p, "optionalDependencies"), field(p, "devDependencies"), field(p, "dependencies")])
        for (const name of Object.keys(group ?? {})) all[name] = String(field(group, name));
    } catch {
      return {};
    }
    return all;
  };
  const o = deps(oldText), n = deps(newText);
  const where = file === "package.json" ? "" : ` (${file})`;
  const names = (r: Record<string, string>) => Object.keys(r).sort();
  return [
    ...names(n).filter((k) => !(k in o)).map((k) => `+ ${k} ${n[k]}`),
    ...names(o).filter((k) => !(k in n)).map((k) => `- ${k}`),
    ...names(n)
      .filter((k) => k in o && o[k] !== n[k])
      .map((k) => `${k} ${o[k]} → ${n[k]}${major(o[k] ?? "") !== major(n[k] ?? "") ? " (major)" : ""}`),
  ].map((line) => line + where);
}

/** Skills added, removed, updated (content changed) and pin-only moves, between two skills-lock.json texts. */
export function skillsDiff(oldText: string, newText: string): string {
  const skills = (text: string): Record<string, unknown> => {
    try {
      const all = field(JSON.parse(text), "skills") ?? {};
      return Object.fromEntries(Object.keys(all).map((name): [string, unknown] => [name, field(all, name)]));
    } catch {
      return {};
    }
  };
  const hash = (skill: unknown) => field(skill, "computedHash");
  const o = skills(oldText), n = skills(newText);
  const both = Object.keys(n).filter((k) => k in o).sort();
  const parts: [string, string[]][] = [
    ["added", Object.keys(n).filter((k) => !(k in o)).sort()],
    ["removed", Object.keys(o).filter((k) => !(k in n)).sort()],
    ["updated", both.filter((k) => hash(o[k]) !== hash(n[k]))],
    ["pin moved only", both.filter((k) => hash(o[k]) === hash(n[k]) && JSON.stringify(o[k]) !== JSON.stringify(n[k]))],
  ];
  return parts.filter(([, ks]) => ks.length > 0).map(([label, ks]) => `${label} ${ks.join(", ")}`).join("; ");
}

const CONVENTIONAL = /^([a-z]+)(\([^)]*\))?!?:/;

/** Commits counted by Conventional Commits type, most first; non-conventional ones as "other". */
export function commitTypes(subjects: string[]): string {
  const counts = new Map<string, number>();
  let other = 0;
  for (const s of subjects) {
    const type = CONVENTIONAL.exec(s)?.[1];
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
    else other++;
  }
  const typed = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, c]) => `${t} ${c}`);
  return list(typed, 10) + (other > 0 ? `${typed.length ? ", " : ""}other ${other}` : "");
}

/** "<hash> <subject>" lines, newest first, with identical subjects collapsed into the newest and a count. */
export function collapse(lines: { hash: string; subject: string }[]): string[] {
  const seen = new Map<string, { hash: string; n: number }>();
  for (const { hash, subject } of lines) {
    const s = seen.get(subject);
    if (s) s.n++;
    else seen.set(subject, { hash, n: 1 });
  }
  return [...seen].map(([subject, { hash, n }]) => `${hash} ${subject}${n > 1 ? ` (×${n})` : ""}`);
}

export type State = {
  trunk: string;
  branch: string; // "" when detached
  head: string;
  tip: string; // origin/<trunk>
  base: string; // merge-base of HEAD and the tip
  dirty: number; // uncommitted changes to tracked files
  headOnTip: boolean; // HEAD is an ancestor of the tip
  pr: string; // "MERGED #12", "OPEN #3", or ""
  trunkInOtherWorktree: boolean;
};

export type Move =
  | { kind: "current" }
  | { kind: "skip"; why: string }
  | { kind: "ff" }
  | { kind: "leave"; detached: boolean; why: string };

/** Whether and how to move the checkout. Never with uncommitted changes, never a rebase. */
export function decide(s: State): Move {
  const onTrunk = s.branch === s.trunk;
  if (s.base === s.tip && s.head === s.tip && (onTrunk || s.branch === "")) return { kind: "current" };
  if (s.dirty > 0) return { kind: "skip", why: `skipped (${s.dirty} uncommitted change(s); commit them yourself, then rerun)` };
  if (s.branch === "") return { kind: "skip", why: `not moved (detached HEAD at ${s.head.slice(0, 7)})` };
  if (onTrunk) {
    return s.headOnTip
      ? { kind: "ff" }
      : { kind: "skip", why: `not moved (${s.trunk} has local commits not on origin; push them through a PR)` };
  }
  if (/^(MERGED|CLOSED) /.test(s.pr)) {
    const [state, num] = s.pr.split(" ");
    return { kind: "leave", detached: s.trunkInOtherWorktree, why: `PR ${num} ${(state ?? "").toLowerCase()}` };
  }
  return { kind: "skip", why: `not moved (on ${s.branch}${s.pr ? `, PR ${s.pr.split(" ")[1]} open` : ""})` };
}

/** The app's install command: its `<prefix>-install` in commands.sh, else by lockfile. */
export function installCommand(commandsSh: string | null, has: (f: string) => boolean): string | null {
  const fn = commandsSh && /^([a-z0-9][a-z0-9_-]*-install)\(\)/m.exec(commandsSh)?.[1];
  if (fn) return `source commands.sh && ${fn}`;
  if (has("pnpm-lock.yaml")) return "pnpm install --frozen-lockfile";
  if (has("package-lock.json")) return "npm ci";
  if (has("yarn.lock")) return "yarn install --frozen-lockfile";
  if (has("bun.lock") || has("bun.lockb")) return "bun install --frozen-lockfile";
  return null;
}

/** Upper-case variable names on added lines of a diff: names only, never values. */
export function envNames(diff: string): string[] {
  const names = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    for (const m of line.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)) names.add(m[0]);
  }
  return [...names].sort();
}

// ---- running it ----

function git(args: string[], opts: { allowFail?: boolean } = {}): string {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim().split("\n")[0]}`);
  return r.status === 0 ? r.stdout.trim() : "";
}
const ok = (args: string[]) => spawnSync("git", args, { stdio: "ignore" }).status === 0;
const show = (rev: string, file: string) => {
  const r = spawnSync("git", ["show", `${rev}:${file}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : "";
};
const lines = (s: string) => s.split("\n").filter(Boolean);

/** Run a command quietly in the repo, stdin closed (npx reads it otherwise), under mise when the repo uses it. */
function run(cmd: string, args: string[]): { ok: boolean; last: string } {
  const mise = ["mise.toml", ".mise.toml", ".tool-versions"].some(existsSync) && spawnSync("mise", ["--version"], { stdio: "ignore" }).status === 0;
  if (mise) spawnSync("mise", ["trust", "-q", "."], { stdio: "ignore" });
  const [c, a] = mise ? ["mise", ["exec", "--", cmd, ...args]] : [cmd, args];
  const r = spawnSync(c, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n");
  return { ok: r.status === 0, last: out[out.length - 1] ?? "" };
}

/** Installs the pinned skills when the installed ones aren't those; returns report lines, and adds to `actions`. */
function skillsCurrent(install: boolean, actions: string[]): string[] {
  // Installed skills that aren't the ones the lock pins, whether or not anything landed: .claude/skills/ is ignored, so
  // a new worktree, or a pull made without this script, leaves old copies. The last lock installed is remembered in the
  // git dir (its SHA-256), the same file dev-loop's session-start hook reads, so a current checkout costs one hash.
  const out: string[] = [];
  if (install && existsSync("skills-lock.json")) {
    const lock = readFileSync("skills-lock.json", "utf8");
    const want = createHash("sha256").update(lock).digest("hex");
    const stamp = join(git(["rev-parse", "--absolute-git-dir"]), "skills-lock.installed");
    const last = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";
    if (actions.includes("reinstalled skills from skills-lock.json")) writeFileSync(stamp, `${want}\n`);
    else if (last !== want && !actions.some((a) => a.startsWith("skills install FAILED"))) {
      const r = run("npx", ["-y", "skills", "install", "--frozen-lockfile", "--force"]);
      actions.push(r.ok ? "installed the skills skills-lock.json pins (the installed copies weren't those)" : `skills install FAILED: ${r.last}`);
      if (r.ok) writeFileSync(stamp, `${want}\n`);
      if (ok(["ls-files", "--error-unmatch", "skills-lock.json"]) && !ok(["diff", "--quiet", "--", "skills-lock.json"])) ok(["checkout", "-q", "--", "skills-lock.json"]);
    }
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
    const old = shadowed(lock, join(".claude", "skills"), join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "skills"), read);
    if (old.length)
      out.push(
        `- **Old copies outside the repo:** ${list(old, 8)} in the user's own skills folder differ from this repo's, and /<name> can load the old one. The user's to remove: npx skills remove ${old.join(" ")} -g -y`,
      );
  }
  return out;
}

function findTrunk(given: string | undefined): string | null {
  const candidates = [
    given,
    // What the remote says now; a local origin/HEAD can be stale.
    /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(git(["ls-remote", "--symref", "origin", "HEAD"], { allowFail: true }))?.[1],
    git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { allowFail: true }).replace(/^origin\//, ""),
  ];
  if (given) return ok(["rev-parse", "-q", "--verify", `origin/${given}`]) ? given : null;
  for (const c of [...candidates, "main", "master"]) {
    if (c && ok(["rev-parse", "-q", "--verify", `origin/${c}`])) return c;
  }
  return null;
}

export function main(argv: string[]): number {
  let install = true;
  let given: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-install") install = false;
    else if (a === "--trunk" && argv[i + 1]) given = argv[++i];
    else if (a === "-h" || a === "--help") {
      console.log("usage: sync-trunk.mts [--no-install] [--trunk <branch>]   (syncs the repo it's run in)");
      return 0;
    } else {
      console.error(`unknown argument: ${a}`);
      return 2;
    }
  }

  const top = git(["rev-parse", "--show-toplevel"], { allowFail: true });
  if (!top) {
    console.log(`## ${basename(process.cwd())}: failed (not a git repo)`);
    return 1;
  }
  process.chdir(top);
  const name = basename(top);
  const fetch = spawnSync("git", ["fetch", "-q", "--prune", "origin"], { encoding: "utf8" });
  if (fetch.status !== 0) {
    console.log(`## ${name}: failed (git fetch: ${(fetch.stderr || "").trim().split("\n")[0]})`);
    return 1;
  }
  const trunk = findTrunk(given);
  if (!trunk) {
    console.log(`## ${name}: failed (${given ? `no origin/${given}` : "no origin/main or origin/master"})`);
    return 1;
  }

  const tip = git(["rev-parse", `origin/${trunk}`]);
  const head = git(["rev-parse", "HEAD"]);
  const branch = git(["branch", "--show-current"], { allowFail: true });
  const base = git(["merge-base", "HEAD", tip], { allowFail: true }) || head;
  let pr = "";
  if (branch && branch !== trunk) {
    const r = spawnSync("gh", ["pr", "view", branch, "--json", "number,state", "-q", '"\\(.state) #\\(.number)"'], { encoding: "utf8" });
    if (r.status === 0) pr = r.stdout.trim();
  }
  const state: State = {
    trunk,
    branch,
    head,
    tip,
    base,
    dirty: lines(git(["status", "--porcelain", "--untracked-files=no"])).length,
    headOnTip: ok(["merge-base", "--is-ancestor", "HEAD", tip]),
    pr,
    trunkInOtherWorktree: lines(git(["worktree", "list", "--porcelain"])).includes(`branch refs/heads/${trunk}`),
  };

  const move = decide(state);
  const actions: string[] = [];
  let status: string;
  let moved = false;
  if (move.kind === "current") status = "already current";
  else if (move.kind === "skip") status = move.why;
  else if (move.kind === "ff") {
    moved = ok(["merge", "-q", "--ff-only", tip]);
    status = moved ? "synced" : `failed (could not fast-forward ${trunk})`;
    if (moved) actions.push(`fast-forwarded ${trunk}`);
  } else if (move.detached) {
    // The trunk is checked out in another worktree: move to its tip, detached, and branch from there.
    moved = ok(["switch", "-q", "--detach", tip]);
    status = moved ? "synced" : `failed (could not switch to origin/${trunk})`;
    if (moved) actions.push(`left ${branch} (${move.why}) for origin/${trunk}, detached: ${trunk} is checked out in another worktree; branch from here`);
  } else {
    moved = ok(["switch", "-q", trunk]) && ok(["merge", "-q", "--ff-only", tip]);
    status = moved ? "synced" : `failed (could not switch to ${trunk} and fast-forward)`;
    if (moved) actions.push(`left ${branch} (${move.why}) for ${trunk}`);
  }

  const out: string[] = [`## ${name}: ${status}`];
  if (base === tip) {
    out.push(...skillsCurrent(install, actions));
    if (actions.length) out.push(`- **Actions:** ${actions.join("; ")}`);
    console.log(out.join("\n"));
    return status.startsWith("failed") ? 1 : 0;
  }

  // What landed between the common ancestor and the trunk's tip.
  const range = `${base}..${tip}`;
  const log = lines(git(["log", "--format=%h %s", range])).map((l) => ({ hash: l.slice(0, l.indexOf(" ")), subject: l.slice(l.indexOf(" ") + 1) }));
  out.push(`- **Range:** ${base.slice(0, 7)}..${tip.slice(0, 7)} on ${trunk}, ${log.length} commit(s)`);
  out.push(`- **Commits:** ${commitTypes(log.map((l) => l.subject))}`);
  const collapsed = collapse(log);
  out.push(...collapsed.slice(0, 30).map((l) => `  - ${l}`));
  if (collapsed.length > 30) out.push(`  - … +${collapsed.length - 30} more`);

  const subs = lines(git(["diff", "--raw", base, tip]))
    .map((l) => l.split(/\s+/))
    .filter((f) => f[0] === ":160000" || f[1] === "160000")
    .map((f) => `${f[f.length - 1]} ${(f[2] ?? "").slice(0, 7)}→${(f[3] ?? "").slice(0, 7)}`);
  if (subs.length) out.push(`- **Submodules moved:** ${list(subs, 10)}`);

  const files = lines(git(["diff", "--name-only", base, tip]));
  const inBucket = (b: Bucket) => files.filter((f) => buckets(f).includes(b));

  const depFiles = inBucket("deps");
  if (depFiles.length) {
    out.push(`- **Dependencies:** changed (${list(depFiles, 6)})`);
    const diff = depFiles.flatMap((f) => {
      if (basename(f) === "package.json") return depsDiff(show(base, f) || "{}", show(tip, f) || "{}", f);
      if (/^(\.?mise\.toml|\.tool-versions|\.nvmrc|\.node-version)$/.test(basename(f))) {
        return lines(git(["diff", "-U0", base, tip, "--", f]))
          .filter((l) => /^[+-][^+-]/.test(l) && !/^[+-]\s*(#|$)/.test(l))
          .map((l) => `${l[0]} ${l.slice(1)} (${f})`);
      }
      return [];
    });
    out.push(...diff.slice(0, 25).map((l) => `  - ${l}`));
  } else out.push("- **Dependencies:** no change");

  const skillFiles = inBucket("skills");
  if (skillFiles.length) {
    const lock = skillFiles.includes("skills-lock.json") ? skillsDiff(show(base, "skills-lock.json"), show(tip, "skills-lock.json")) : "";
    const own = [...new Set(skillFiles.filter((f) => f !== "skills-lock.json").map((f) => /(?:^|\/)skills\/([^/]+)\//.exec(f)?.[1] ?? ""))].sort();
    const ownText = list(own, 8);
    out.push(`- **Skills:** ${lock || "lock unchanged"}${ownText ? `; files changed in: ${ownText}` : ""}`);
  } else out.push("- **Skills:** no change");

  const need: string[] = [];
  const migrations = inBucket("migrations");
  if (migrations.length) need.push(`migrations: ${list(migrations, 5)}`);
  const secrets = inBucket("secrets");
  if (secrets.length) {
    const names = [...new Set(secrets.flatMap((f) => envNames(git(["diff", "-U0", base, tip, "--", f]))))].sort();
    need.push(`secrets/env: ${list(secrets, 4)}${names.length ? ` (new names: ${list(names, 10)})` : ""}`);
  }
  const ci = inBucket("ci");
  if (ci.length) need.push(`CI/deploy: ${list(ci, 5)}`);
  const agent = inBucket("agent");
  if (agent.length) need.push(`agent docs/workflow (read them): ${list(agent, 6)}`);
  if (need.length) out.push("- **Needs action:**", ...need.map((n) => `  - ${n}`));
  else out.push("- **Needs action:** none");

  if (branch && branch !== trunk && !moved) {
    const mine = new Set(lines(git(["diff", "--name-only", base, "HEAD"])));
    const overlap = files.filter((f) => mine.has(f));
    out.push(
      overlap.length
        ? `- **Overlap with ${branch}:** ${list(overlap, 8)}. Before editing it again: ship-changes' pull-base.sh`
        : `- **Overlap with ${branch}:** none. Behind ${trunk} is fine; no need to pull it in`,
    );
  }

  // Installs, only for what changed, and only once the checkout moved.
  if (moved) {
    if (existsSync(".gitmodules") && ok(["submodule", "update", "-q", "--init"])) actions.push("updated submodules");
    if (install) {
      const cmd = depFiles.length ? installCommand(existsSync("commands.sh") ? readFileSync("commands.sh", "utf8") : null, existsSync) : null;
      if (cmd) {
        const r = run("bash", ["-lc", cmd]);
        if (r.ok) actions.push(`installed: ${cmd}`);
        else {
          actions.push(`install FAILED: ${cmd}: ${r.last}`);
          status = "failed";
          out[0] = `## ${name}: failed (install)`;
        }
      }
      if (skillFiles.length && existsSync("skills-lock.json")) {
        const r = run("npx", ["-y", "skills", "install", "--frozen-lockfile"]);
        actions.push(r.ok ? "reinstalled skills from skills-lock.json" : `skills install FAILED: ${r.last}`);
      }
      // Installs that rewrite tracked files shouldn't leave the checkout dirty.
      for (const f of ["skills-lock.json", "pnpm-workspace.yaml"]) {
        if (ok(["ls-files", "--error-unmatch", f]) && !ok(["diff", "--quiet", "--", f]) && ok(["checkout", "-q", "--", f])) actions.push(`restored ${f}`);
      }
      // A stray .agents/ (the skills CLI's copy) would dirty the checkout: remove it. An ignored one is where the installed
      // skills live (.claude/skills/<name> links into it), so it stays. (Source: a private app's checkout lost every
      // skill on each sync until it was reinstalled, 2026-12-21 to 2026-12-23.)
      if (existsSync(".agents") && !ok(["ls-files", "--error-unmatch", ".agents"]) && !ok(["check-ignore", "-q", ".agents"]))
        rmSync(".agents", { recursive: true, force: true });
    } else if (depFiles.length || skillFiles.length) {
      actions.push("installs skipped (--no-install): run the app's install and skills install");
    }
  }
  out.push(...skillsCurrent(install, actions));
  out.push(`- **Actions:** ${actions.length ? actions.join("; ") : "none"}`);
  console.log(out.join("\n"));
  return status.startsWith("failed") ? 1 : 0;
}

// Run directly, not imported by its tests. Compared by real path: an installed skill is reached through a symlink
// (.claude/skills/<name> -> ../../.agents/skills/<name>), and Node resolves it in import.meta.url but not in argv[1].
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
