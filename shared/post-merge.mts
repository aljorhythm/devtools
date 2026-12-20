// Copied from aljorhythm/devtools shared/post-merge.mts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
//   node scripts/post-merge.mts --app <prefix>
// An app's .githooks/post-merge runs it (a git hook can't be a .mts file, so that one line is shell):
//   exec node "$(git rev-parse --show-toplevel)/scripts/post-merge.mts" --app tack
// After a pull or merge that changed skills-lock.json, it runs <prefix>-skills-install from the app's commands.sh:
// .claude/skills/ is git-ignored, so a pull alone leaves the old skills in place. Only in the main checkout, since a
// linked worktree (a parallel agent's) uses the main checkout's skills. Quiet otherwise; a failed install only says so,
// because the merge is already done.
import { spawnSync } from "node:child_process";

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export function parseApp(argv: string[]): string | { error: string } {
  const [flag, app] = argv;
  if (flag !== "--app" || !app || !NAME.test(app)) return { error: "usage: post-merge.mts --app <prefix of the app's commands, e.g. tack>" };
  return app;
}

export function shouldInstall(f: { lockChanged: boolean; gitDir: string; commonDir: string }): boolean {
  return f.lockChanged && f.gitDir === f.commonDir;
}

// git's own variables (GIT_DIR and the rest) would point the installer's git commands at this repo
export function withoutGitVars(env: NodeJS.ProcessEnv, gitVars: string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !gitVars.includes(k))) as NodeJS.ProcessEnv;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = parseApp(process.argv.slice(2));
  if (typeof app !== "string") {
    console.error(app.error);
    process.exit(0); // a hook never fails the merge
  }
  const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
  const lockChanged = git("diff", "--name-only", "ORIG_HEAD", "HEAD", "--", "skills-lock.json") !== "";
  const gitDir = git("rev-parse", "--path-format=absolute", "--git-dir");
  const commonDir = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  if (!shouldInstall({ lockChanged, gitDir, commonDir })) process.exit(0);
  const root = git("rev-parse", "--show-toplevel");
  const env = withoutGitVars(process.env, git("rev-parse", "--local-env-vars").split("\n"));
  console.log("skills-lock.json changed: installing the skills it pins");
  // <app>-skills-install is a function in the app's sourced commands.sh, so it needs bash; app is checked against NAME
  const r = spawnSync("bash", ["-c", `. ./commands.sh >/dev/null 2>&1 && ${app}-skills-install`], { cwd: root, env, encoding: "utf8" });
  if (r.status !== 0) {
    console.log(`${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-5).join("\n"));
    console.log(`skills install failed: run ${app}-skills-install`);
  }
  process.exit(0);
}
