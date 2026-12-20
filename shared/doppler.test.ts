import { test } from "node:test";
import assert from "node:assert/strict";
import { plan } from "./doppler.ts";

const env = { PATH: "/bin", DOPPLER_PROJECT: "yat6", DOPPLER_CONFIG: "prod", DOPPLER_ENVIRONMENT: "x", DOPPLER_TOKEN: "t" };

test("names the app's project and the config, and ignores the machine's defaults", () => {
  assert.deepEqual(plan(["--app", "tack", "dev", "secrets", "--only-names"], env), {
    args: ["secrets", "--only-names", "--project", "tack", "--config", "dev", "--no-read-env"],
    env: { PATH: "/bin" },
  });
});

test("the flags go before --, the command after it, unchanged", () => {
  const p = plan(["--app", "yat6", "prod", "run", "--", "bash", "-c", "a b; $(x)"], env);
  assert.ok(!("error" in p));
  assert.deepEqual(p.args, ["run", "--project", "yat6", "--config", "prod", "--no-read-env", "--", "bash", "-c", "a b; $(x)"]);
});

test("refuses a call without --app, or without a config", () => {
  assert.ok("error" in plan(["dev", "secrets"], env));
  assert.ok("error" in plan(["--app", "tack"], env));
  assert.ok("error" in plan(["--app", "--config", "dev"], env));
  assert.ok("error" in plan(["--app", "tack", "--project"], env));
});
