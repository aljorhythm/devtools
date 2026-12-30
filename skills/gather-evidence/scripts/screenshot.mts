// Desktop and phone screenshots of a running app: each path, full page, with reduced motion.
//
//   node screenshot.mts <url> [path ...] [--out <dir>] [--setup <module>]
//
// Defaults: the path "/", into .screenshots/. Writes <dir>/<page>-desktop.png and <page>-phone.png and prints each
// file, one per line, for evidence-markdown.mts. Exits 1 when a page doesn't answer 2xx: a shot of an error page
// isn't evidence. Run it from the app's folder: Playwright is the app's own (@playwright/test, else playwright).
//
// Reduced motion, because a full-page shot never scrolls: anything that animates in as it scrolls into view comes
// out blank without it.
//
// What only one app needs goes in its --setup module, which exports either or both of:
//   context(context, { url, size })            before any page opens: sign in, block a host, seed storage
//   page(page, { url, size, path, shot })      after the page loads: wait for something before its shot, or take
//                                              the pictures itself with shot("name"), one per state of the page;
//                                              then the page gets no other
import { mkdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BrowserContext, Page } from "playwright";

export const sizes = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } } as const;
export type Size = keyof typeof sizes;
const order: Size[] = ["desktop", "phone"];
export type Setup = {
  context?: (context: BrowserContext, at: { url: string; size: Size }) => Promise<void>;
  page?: (page: Page, at: { url: string; size: Size; path: string; shot: (name: string) => Promise<void> }) => Promise<void>;
};
export type Args = { url: string; paths: string[]; out: string; setup: string | null };

export const usage = "usage: node screenshot.mts <url> [path ...] [--out <dir>] [--setup <module>]";

/** The command line as what to shoot, or null when it names no http(s) URL or an option has no value. */
export function parseArgs(argv: string[]): Args | null {
  const rest: string[] = [];
  let out = ".screenshots";
  let setup: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--out" || arg === "--setup") {
      const value = argv[++i];
      if (value === undefined) return null;
      if (arg === "--out") out = value;
      else setup = value;
    } else if (arg.startsWith("--")) return null;
    else rest.push(arg);
  }
  const [url, ...paths] = rest;
  if (url === undefined || !/^https?:\/\//.test(url)) return null;
  return { url, paths: paths.length > 0 ? paths : ["/"], out, setup };
}

/** A page's file name: its path with everything but letters and digits as "-", or "home" for "/". */
export function pageName(path: string): string {
  return path.replace(/[?#].*$/, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "home";
}

export function fileFor(out: string, name: string, size: Size): string {
  return join(out, `${name}-${size}.png`);
}

function isPlaywright(loaded: unknown): loaded is typeof import("playwright") {
  // @playwright/test exports its test function, with the browsers on it; playwright exports an object
  return (typeof loaded === "object" || typeof loaded === "function") && loaded !== null && "chromium" in loaded;
}

/** A --setup module: each of its two exports is a function, or left out. */
export function isSetup(loaded: unknown): loaded is Setup {
  if (typeof loaded !== "object" || loaded === null) return false;
  const exported = (name: string): unknown => (name in loaded ? Reflect.get(loaded, name) : undefined);
  return ["context", "page"].every((name) => exported(name) === undefined || typeof exported(name) === "function");
}

/** The app's own Playwright, found from the folder the command runs in, not from this file's. */
function playwright(): typeof import("playwright") {
  const require = createRequire(join(process.cwd(), "package.json"));
  for (const name of ["@playwright/test", "playwright"]) {
    let loaded: unknown;
    try {
      loaded = require(name); // CommonJS on purpose: imported by path, the package's named exports aren't seen
    } catch {
      continue;
    }
    if (isPlaywright(loaded)) return loaded;
  }
  throw new Error(`No Playwright in ${process.cwd()}: run this from the app's folder, after its install.`);
}

export async function screenshot(args: Args, setup: Setup = {}): Promise<string[]> {
  const { chromium } = playwright();
  mkdirSync(args.out, { recursive: true });
  const files: string[] = [];
  const browser = await chromium.launch();
  try {
    for (const size of order) {
      const context = await browser.newContext({ viewport: sizes[size], reducedMotion: "reduce" });
      await setup.context?.(context, { url: args.url, size });
      for (const path of args.paths) {
        const page = await context.newPage();
        const before = files.length;
        const shot = async (name: string) => {
          const file = fileFor(args.out, name, size);
          await page.screenshot({ path: file, fullPage: true });
          files.push(file);
          console.log(file);
        };
        const target = new URL(path, args.url).href;
        const response = await page.goto(target, { waitUntil: "load" });
        if (!response?.ok()) throw new Error(`${target} answered ${response?.status() ?? "nothing"}: is the app running?`);
        if (setup.page) await setup.page(page, { url: args.url, size, path, shot });
        else await page.waitForLoadState("networkidle");
        if (files.length === before) await shot(pageName(path)); // a setup that took its own pictures named them
        await page.close();
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return files;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error(usage);
    process.exit(2);
  }
  const setup: unknown = args.setup === null ? {} : await import(pathToFileURL(resolve(args.setup)).href);
  if (!isSetup(setup)) {
    console.error(`${args.setup ?? ""}: "context" and "page" must be functions.`);
    process.exit(2);
  }
  try {
    await screenshot(args, setup);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
