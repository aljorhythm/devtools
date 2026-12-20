// Copied from aljorhythm/devtools shared/doppler.ts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
//
// The one way an app runs the Doppler CLI:
//   node scripts/doppler.ts --app <doppler-project> <config> <doppler args…> [-- <command…>]
//   e.g. node scripts/doppler.ts --app tack dev secrets --only-names
// An app's commands.sh wraps it: tack-doppler() { node "$TACK_ROOT/scripts/doppler.ts" --app tack "$@"; }
//
// Every call names --project and --config, and nothing on the machine can change which secrets it reaches: the
// DOPPLER_* variables are removed from its environment (so a `doppler run` child doesn't inherit them either),
// --no-read-env makes the CLI ignore any others, and the explicit flags beat a `doppler setup` for any folder. A
// session worktree is a new folder no `doppler setup` linked, so a bare `doppler run` there reached the machine's
// default. (Source: yat6-me 093c1a6, after a session defaulted to another project and keys that were there looked
// missing, 2026-12-13; generalised with --app, 2026-12-20.)
import { spawnSync } from "node:child_process";

const AMBIENT = ["DOPPLER_PROJECT", "DOPPLER_CONFIG", "DOPPLER_ENVIRONMENT", "DOPPLER_TOKEN"];
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export type Call = { args: string[]; env: Record<string, string | undefined> };

/** The doppler arguments and environment for one call, or an error message. Pure, so it can be tested. */
export function plan(argv: string[], env: Record<string, string | undefined>): Call | { error: string } {
  const [flag, app, config, ...rest] = argv;
  if (flag !== "--app" || !app || !NAME.test(app)) return { error: "usage: doppler.ts --app <doppler-project> <config> <doppler args…> [-- <command…>]" };
  if (!config || !NAME.test(config)) return { error: `no Doppler config given for ${app}: e.g. --app ${app} dev secrets --only-names` };
  // The flags go before a `--`, if any: what follows it is the command `doppler run` starts.
  const cut = rest.indexOf("--");
  const before = cut < 0 ? rest : rest.slice(0, cut);
  const after = cut < 0 ? [] : rest.slice(cut);
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !AMBIENT.includes(k)));
  return { args: [...before, "--project", app, "--config", config, "--no-read-env", ...after], env: clean };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const p = plan(process.argv.slice(2), process.env);
  if ("error" in p) {
    console.error(p.error);
    process.exit(2);
  }
  const r = spawnSync("doppler", p.args, { env: p.env, stdio: "inherit" });
  if (r.error) {
    console.error("Needs the Doppler CLI: brew install dopplerhq/cli/doppler && doppler login");
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}
