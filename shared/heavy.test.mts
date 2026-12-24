import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holders, take } from "./heavy.mts";

const SCRIPT = join(import.meta.dirname, "heavy.mts");
const made: string[] = [];
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "heavy-"));
  made.push(dir);
  return dir;
};
// Each test gets its own folder; none is left behind in the temp directory.
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test("takes free slots until all are held", () => {
  const dir = fresh();
  const everyoneAlive = () => true;
  assert.equal(take(dir, 2, 101, everyoneAlive), join(dir, "slot-1"));
  assert.equal(take(dir, 2, 102, everyoneAlive), join(dir, "slot-2"));
  assert.equal(take(dir, 2, 103, everyoneAlive), undefined);
  assert.deepEqual(holders(dir, 2), [101, 102]);
});

test("takes over a slot whose holder has died", () => {
  const dir = fresh();
  take(dir, 1, 101, () => true);
  assert.equal(take(dir, 1, 102, (pid) => pid !== 101), join(dir, "slot-1"));
  assert.equal(readFileSync(join(dir, "slot-1", "pid"), "utf8"), "102");
});

test("runs the command, exits with its status, and gives the slot back", () => {
  const dir = fresh();
  const env = { ...process.env, HEAVY_DIR: dir, HEAVY_SLOTS: "1" };
  assert.equal(spawnSync("node", [SCRIPT, "sh", "-c", "exit 3"], { env }).status, 3);
  assert.equal(existsSync(join(dir, "slot-1")), false);
  assert.equal(spawnSync("node", [SCRIPT, "true"], { env }).status, 0);
});

test("a second command waits for the first one's slot", async () => {
  const dir = fresh();
  const env = { ...process.env, HEAVY_DIR: dir, HEAVY_SLOTS: "1" };
  const order: string[] = [];
  const run = (name: string, secs: string) =>
    new Promise<string>((resolve) => {
      let err = "";
      const p = spawn("node", [SCRIPT, "sh", "-c", `sleep ${secs}; echo ${name}`], { env });
      p.stdout.on("data", (d) => order.push(String(d).trim()));
      p.stderr.on("data", (d) => (err += d));
      p.on("exit", () => resolve(err));
    });
  const first = run("first", "1");
  await new Promise((r) => setTimeout(r, 300));
  const waited = await Promise.all([first, run("second", "0")]);
  assert.deepEqual(order, ["first", "second"]);
  assert.match(waited[1], /waiting for a heavy-command slot/);
});

test("a command inside a held slot runs at once, in its parent's slot, and leaves it held", () => {
  const dir = fresh();
  const env = { ...process.env, HEAVY_DIR: dir, HEAVY_SLOTS: "1" };
  const inner = `node ${SCRIPT} sh -c 'echo "$HEAVY_SLOT"; test -d "$HEAVY_SLOT"'`;
  const r = spawnSync("node", [SCRIPT, "sh", "-c", `${inner} && test -d "$HEAVY_SLOT"`], { env, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(dir, "slot-1"));
  assert.equal(existsSync(join(dir, "slot-1")), false);
});

test("without a command it says how to use it", () => {
  const r = spawnSync("node", [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
