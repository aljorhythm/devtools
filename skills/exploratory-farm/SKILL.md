---
name: exploratory-farm
description: "Exploratory testing as a farm of simulated users: ONE agent drives several real browser sessions with playwright-cli, plays every user itself, improvises what people would do from live accessibility snapshots, and fires cross-user actions at the same instant to surface multiplayer and race-condition bugs in a deployed web app. Use when asked to exploratory-test, QA, fuzz or stress a deployed environment with simulated concurrent users, or to hunt emergent multiplayer bugs."
allowed-tools: Bash(playwright-cli:*) Bash(curl:*)
---

# Exploratory farm (the "QA farm")

> **Skill home / raising changes.** This skill lives in
> [`aljorhythm/devtools` → `skills/exploratory-farm`](https://github.com/aljorhythm/devtools/tree/master/skills/exploratory-farm)
> and each repo installs it from there with `npx skills`, pinned in its `skills-lock.json`. **Raise any change as a PR
> to that repo.**

**One agent, many users.** Don't spawn a sub-agent per user: play every user yourself, one
`playwright-cli -s=<name>` session each, so you hold the whole room's state and can stage **simultaneous**
cross-user actions, the bugs a fan-out of agents can't reach. Unscripted and judgement-driven: the action
library below is guidance; prefer what the live snapshot offers. *(Source: a private multiplayer app's
exploratory-testing ADR; its sub-agent-per-user version was folded into one orchestrating agent,
2026-06-21.)*

## Where to point it

A **deployed** environment, never a local stack you'd have to build: the PR's own preview environment (its URL
is on the PR), else staging, else production with demo data only. Local stacks need a database, and Docker
can't be assumed on any VM. *(Source: the remote dev VM has no Docker and no passwordless sudo, 2026-12-23.)*

`U=<base url>`; check it's up first: `curl -sf "$U/health"` (or the app's health route).

## The loop: `snapshot` is how you see

Refs (`e12`, `e33`…) are per-snapshot and change every time: target by role or test id
(`getByRole(...)`, `getByTestId(...)`) instead. For a bounded session (~15 to 40 actions across all users):

1. **Observe:** `playwright-cli -s=<who> snapshot`. What screen, what's possible?
2. **Decide:** who acts next, and what would a real person do? Now and then, stage a race or a weird input.
3. **Act:** the matching command, on a locator from the latest snapshot.
4. **Check:** the oracle (`console`, `requests`), and a glance at the new snapshot.

**Act like a person, not a click-bot:** `hover`, `press` (Tab, Enter, Escape, arrows), `select`, `check`,
`drag`, `reload`, `go-back`, `dialog-accept` / `dialog-dismiss`. Keyboard, back button and dismissed prompts hide
bugs that click-and-fill never reaches.

There is no assert command: verify by reading state (`snapshot`, `console`, `requests`,
`--raw eval "<js>"`).

## Several users at once (the reason it's one agent)

```bash
# turn-taking: act as one user, then check another's view
playwright-cli -s=alice click "getByRole('button',{name:/start/i})"
playwright-cli -s=bob   snapshot

# simultaneity: near-instant, the race sub-agents can't stage
playwright-cli -s=alice click "getByRole('button',{name:/start/i})" &
playwright-cli -s=bob   click "getByRole('button',{name:/start/i})" &
wait
```

Race: two people starting at once, two votes in the same instant, a join or reconnect mid-reveal, two locking
together, the host leaving mid-round.

## Setup

Use the repo's pinned `playwright-cli` where it has one; else `npm install -g @playwright/cli@latest` and
`playwright-cli install-browser chrome-for-testing`. Only a session's first `open` reads `--config`:

```json
{
  "browser": {
    "browserName": "chromium",
    "launchOptions": { "chromiumSandbox": false, "args": ["--no-sandbox", "--disable-http2"] }
  },
  "outputDir": "./out"
}
```

`--disable-http2` matters behind a TLS-intercepting proxy: a realtime app over `wss://` stuck on
"Reconnecting…" with console `WebSocket … 502` is Chromium trying WebSocket over HTTP/2, not a server bug.
*(Source: a private app, 4 browsers ran a full round once forced to HTTP/1.1, 2026-06-20.)* A Claude Code on the web
sandbox's agent proxy can't load external HTTPS or WebSockets in Chromium at all (its MITM CA isn't trusted
and can't be imported): run the farm from a VM or a laptop instead, not from there.

## Actions (adapt to the app)

```bash
playwright-cli -s=$S open --config=cli.config.json "$U"      # a new isolated user
playwright-cli -s=$S snapshot                                # then act on what's there
playwright-cli -s=$S fill "getByRole('textbox',{name:/name/i})" "Alice"
playwright-cli -s=$S click "getByRole('button',{name:/join|enter|host/i})"
playwright-cli -s=bob open --config=cli.config.json "$U/<room path>"   # a second user by URL or code
playwright-cli -s=$S reload                                  # reconnect
playwright-cli -s=$S close                                   # leave; re-open to rejoin mid-game
```

Weird inputs: empty, one emoji, very long, trailing spaces, a name already taken. Dead links: a room id that
doesn't exist or expired should show a clear state, never a blank page. Permissions: as a guest or spectator,
try the host's actions and check they're refused, not silently applied.

## Oracle: what counts as a bug

```bash
playwright-cli -s=$S console     # uncaught errors, error boundaries
playwright-cli -s=$S requests    # 5xx, failed API fetches, failed WebSocket frames
```

- **Views agree:** every session shows the same roster, phase and scores; nobody stuck on "your turn".
- **Rules hold:** a non-player never changes game state; a reveal waits for everyone it should.
- **Failures show:** a 4xx or 5xx the UI never surfaces, or a near-empty snapshot after navigation, is a bug.

Before flagging a WebSocket `502`, probe the upstream directly; `101 Switching Protocols` means the server is
fine and the browser's `502` is the proxy (add `--disable-http2`):

```bash
curl -sS -i --http1.1 -m 8 -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" "$U/<ws path>" | head
```

## On a bug

`playwright-cli` keeps snapshots, console and screenshots under `outputDir`. Also `screenshot` the state and
write down the **action sequence** (which sessions, in what order and timing) with the console and requests
evidence. Report each as a work item in the app's tracker, and turn it into a deterministic test (the app's
scenario or e2e suite) when fixing it.

## Pacing and cleanup

Small random pauses, occasional backtracking, occasional weird input; don't hammer one button unless racing on
purpose. When done: `playwright-cli close-all`.
