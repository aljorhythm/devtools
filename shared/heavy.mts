// Copied from aljorhythm/devtools shared/heavy.mts. Don't edit a copy: change it in devtools, then copy it to each
// app. The playbook's agent-conform checks each copy's SHA-256 against devtools' at the playbook's pinned commit.
// Runs a heavy command (an app's check, its browser tests, a build) once it holds one of a few slots shared by every
// session and app on the machine, so several sessions' checks wait their turn instead of running the machine out of
// memory. (Source: one app's unit tests peaked at 6 GB, and a second session's checks restarted an 8 GB dev VM,
// 2026-12-23.)
//   node scripts/heavy.mts <command> [args ...]
// HEAVY_SLOTS: how many heavy commands at once (default 2). HEAVY_DIR: where the slots are (default /tmp/heavy-slots).
// A slot is a directory holding its holder's pid (mkdir is atomic). A slot whose holder has died is taken over, so a
// killed run never blocks the others. A command run inside a held slot (HEAVY_SLOT is set) runs at once, in its parent's
// slot: an app's check that calls another wrapped command doesn't wait on itself. Exits with the command's own status.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Error && "code" in e && e.code === "EPERM"; // alive, but not ours to signal
  }
};

/** Takes a free slot (or one whose holder has died) for pid; its path, or undefined when all are held. */
export function take(dir: string, slots: number, pid: number, isAlive: (pid: number) => boolean = alive): string | undefined {
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= slots; i++) {
    const slot = join(dir, `slot-${i}`);
    try {
      mkdirSync(slot);
      writeFileSync(join(slot, "pid"), String(pid));
      return slot;
    } catch {
      let holder = NaN;
      try {
        holder = Number(readFileSync(join(slot, "pid"), "utf8"));
      } catch {
        continue; // just taken, its pid not written yet: held
      }
      if (Number.isInteger(holder) && holder > 0 && !isAlive(holder)) {
        rmSync(slot, { recursive: true, force: true });
        i--; // try this slot again
      }
    }
  }
  return undefined;
}

/** The pids holding a slot now. */
export function holders(dir: string, slots: number): number[] {
  const pids: number[] = [];
  for (let i = 1; i <= slots; i++) {
    try {
      pids.push(Number(readFileSync(join(dir, `slot-${i}`, "pid"), "utf8")));
    } catch {}
  }
  return pids;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) {
    console.error("usage: node scripts/heavy.mts <command> [args ...]");
    process.exit(2);
  }
  const dir = process.env.HEAVY_DIR || "/tmp/heavy-slots";
  const slots = Math.max(1, Number(process.env.HEAVY_SLOTS) || 2);
  const nested = Boolean(process.env.HEAVY_SLOT);
  let slot = nested ? process.env.HEAVY_SLOT : take(dir, slots, process.pid);
  if (!slot) {
    console.error(`waiting for a heavy-command slot (${slots} in ${dir}, held by pids ${holders(dir, slots).join(", ")})`);
    while (!(slot = take(dir, slots, process.pid))) await new Promise((r) => setTimeout(r, 2000));
  }
  const held = slot;
  if (!nested) process.on("exit", () => rmSync(held, { recursive: true, force: true }));
  const child = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, HEAVY_SLOT: held } });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => child.kill(sig));
  child.on("error", (e) => {
    console.error(`${cmd}: ${e.message}`);
    process.exit(127);
  });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 : 1)));
}
