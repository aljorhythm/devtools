import { test } from "node:test";
import assert from "node:assert/strict";
import { plan } from "./doppler.mts";

const env = { PATH: "/bin", DOPPLER_PROJECT: "myapp", DOPPLER_CONFIG: "prod", DOPPLER_ENVIRONMENT: "x", DOPPLER_TOKEN: "t" };

test("names the app's project and the config, and ignores the machine's defaults", () => {
  assert.deepEqual(plan(["--app", "tack", "dev", "secrets", "--only-names"], env), {
    args: ["secrets", "--only-names", "--project", "tack", "--config", "dev", "--no-read-env"],
    env: { PATH: "/bin" },
  });
});

test("the flags go before --, the command after it, unchanged", () => {
  const p = plan(["--app", "myapp", "prod", "run", "--", "bash", "-c", "a b; $(x)"], env);
  assert.ok(!("error" in p));
  assert.deepEqual(p.args, ["run", "--project", "myapp", "--config", "prod", "--no-read-env", "--", "bash", "-c", "a b; $(x)"]);
});

test("refuses a call without --app, or without a config", () => {
  assert.ok("error" in plan(["dev", "secrets"], env));
  assert.ok("error" in plan(["--app", "tack"], env));
  assert.ok("error" in plan(["--app", "--config", "dev"], env));
  assert.ok("error" in plan(["--app", "tack", "--project"], env));
});

test("with --configs, only those configs; any other is refused before doppler runs", () => {
  const p = plan(["--app", "myapp", "--configs", "dev,stg,prod", "prod", "secrets"], env);
  assert.ok(!("error" in p));
  assert.deepEqual(p.args, ["secrets", "--project", "myapp", "--config", "prod", "--no-read-env"]);
  const refused = plan(["--app", "myapp", "--configs", "dev,stg,prod", "qa", "secrets"], env);
  assert.ok("error" in refused && refused.error.includes("use dev, stg, prod"));
  assert.ok("error" in plan(["--app", "myapp", "--configs", "", "dev"], env));
  assert.ok("error" in plan(["--app", "myapp", "--configs"], env));
});
