import { test } from "node:test";
import assert from "node:assert/strict";
import { fileFor, isSetup, pageName, parseArgs } from "./screenshot.mts";

test("parseArgs: a URL alone shoots the home page into .screenshots", () => {
  assert.deepEqual(parseArgs(["http://localhost:3000"]), { url: "http://localhost:3000", paths: ["/"], out: ".screenshots", setup: null });
});

test("parseArgs: paths, and the options wherever they are", () => {
  assert.deepEqual(parseArgs(["--out", "shots", "https://a.example", "/explore", "--setup", "e2e/setup.mts", "/profile/demo"]), {
    url: "https://a.example",
    paths: ["/explore", "/profile/demo"],
    out: "shots",
    setup: "e2e/setup.mts",
  });
});

test("parseArgs: no URL, a path first, an option without its value or an unknown option is a usage error", () => {
  assert.equal(parseArgs([]), null);
  assert.equal(parseArgs(["/explore", "http://localhost:3000"]), null);
  assert.equal(parseArgs(["http://localhost:3000", "--out"]), null);
  assert.equal(parseArgs(["http://localhost:3000", "--full"]), null);
});

test("pageName: the path as a file name, home for the root, the query left out", () => {
  assert.equal(pageName("/"), "home");
  assert.equal(pageName("/profile/demo/"), "profile-demo");
  assert.equal(pageName("/rooms?tab=open#top"), "rooms");
  assert.equal(pageName("my-list"), "my-list");
});

test("fileFor: one file per page and size", () => {
  assert.equal(fileFor(".screenshots", "home", "phone"), ".screenshots/home-phone.png");
});

test("isSetup: either function, both or neither; not something else under those names", () => {
  assert.equal(isSetup({}), true);
  assert.equal(isSetup({ context: async () => {}, page: async () => {} }), true);
  assert.equal(isSetup({ page: "/explore" }), false);
  assert.equal(isSetup(null), false);
});
