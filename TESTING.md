# Testing

```bash
npm test        # L1 + L2 + claude-hud contract + hook wrapper: 103 tests, no GUI, no tokens
npm run e2e     # L3: real iTerm2 — macOS + GUI only, opens and closes its own windows
```

## Layers

| Layer | Command | Runs in CI | What only it can catch |
|---|---|---|---|
| L1 unit (pure) | `npm test` | ✅ | Deadline and TTL logic, threshold boundaries, escape-sequence bytes, HUD label rules |
| L2 integration | `npm test` | ✅ macOS/Linux | Engine over a real filesystem, state merging, pidfile races, installer idempotence |
| L2b claude-hud contract | `npm test` (skips if claude-hud absent) | ⚠️ only where claude-hud is installed | That claude-hud *actually renders* our segment — emoji intact, no cross-session leakage, and that `colors.custom` cannot style it |
| L3 E2E | `npm run e2e` | ❌ needs GUI iTerm2 | Bytes reaching a real pty; a closed pane unbinding rather than crashing |
| L4 visual | blocked, see below | ❌ | Whether the colour is actually *legible* |
| L5 soak | manual, pre-release | ❌ | Fd/memory leaks; a 70-minute idle session reading COLD, not a negative countdown |

Time is injected everywhere, so a 1h TTL is tested in milliseconds. No test sleeps waiting for a
cache to expire; `lastRequestAt` is data, so the tests time-travel by writing it.

## Thresholds are read from config, never hardcoded

`agingSeconds` / `urgentSeconds` are tunable, and threshold tests that hardcoded the shipped
defaults broke the moment those defaults changed. Boundary tests now derive their offsets from
`DEFAULT_CONFIG`, so retuning the thresholds cannot silently invalidate them.

## Four properties worth knowing about

**Sidechain exclusion.** Subagent requests are logged into the same transcript but run against their
own cache prefixes, so counting one reports a warm cache that does not exist. Asserted in both
`transcript.test.ts` (record selection by uuid) and `engine.test.ts` (ten subagent responses must not
move the main deadline).

**Owner liveness.** A terminal that is quit or crashes fires no `SessionEnd`, so its state file
outlives the session — and macOS hands the abandoned tty to the next pane it opens. State therefore
records the pid of the `claude` process owning the pane, and the engine reaps a session whose owner
is gone *without* writing to the tty, which by then may belong to someone else. Asserted in
`engine.test.ts`, including the case that motivated it: iTerm reuses `wNtM` indices, so a dead
session collides with a live one over the same tab key and could shadow it.

**Hand-off on update.** `claude plugin update` unpacks a new version and rewrites the manifest, but
cannot touch a running process — so hooks and slash commands jump to the new version while the daemon
keeps serving the old one, with nothing to indicate the split. The daemon therefore looks for a newer
sibling in the plugin cache and hands over. `version.test.ts` pins the two properties that keep this
safe: the target must be strictly newer (so control cannot bounce back and loop), and its `cli.js`
must already exist (so a mid-unpack directory cannot win and leave no daemon at all). A plain
checkout has a repo name rather than a version, so it never hands over.

**Diff-and-skip.** An unchanged state must write *zero* bytes. Without it, six live sessions would
mean six tty writes every second, forever. Asserted at both the painter and engine level.

## The claude-hud contract test

`tests/hud-contract.test.ts` spawns the real claude-hud binary with `--extra-cmd` pointed at our `hud`
command and asserts our label appears in its rendered output. Unit tests can only prove the label is
well-formed; this proves the user actually sees it.

It found the thing unit tests structurally could not: `--extra-cmd` output is styled by claude-hud's
`label()` helper (`colors.label`, default dim), **not** `colors.custom` as its README implies. One test
pins that finding, so if a future claude-hud version routes the label through `custom()` the test fails
and the docs get corrected with it.

Skips automatically when claude-hud is not installed, so CI stays green. Point `CLAUDE_HUD_PATH` at a
specific `dist/index.js` to test against a particular version.

One assertion is deliberately narrow: the "no segment when UNKNOWN" case matches `/cache →/` rather
than `/cache/`, because claude-hud prints the project name and this repo's own directory is
`claude-cache-countdown-iterm-plugin`. The broad version failed for that reason alone.

## A measurement that changed the design

Instrumenting the installed statusline launcher to log every invocation showed claude-hud
repainting **only during activity**: 4 calls inside a 26-second burst, then zero across the next
2 minutes of idle. The emoji state markers were removed as a direct result — on a line that
cannot repaint, a 🔴 asserts urgency that may have passed or not yet arrived, while a wall-clock
expiry time stays true however stale the render is.

Hence `WARM`, `AGING` and `URGENT` all render identically in the HUD, and a test asserts they
remain indistinguishable. Threshold state is live information and belongs solely to the tab colour.

## Two bugs these layers caught

Worth recording, because both were silent:

- **`bin/hook.sh` under a hostile PATH.** Hooks are not given an interactive shell's PATH. The first
  version used `dirname` and `command -v`, which are themselves unavailable when PATH lacks `/usr/bin`
  — so the hook exited 0 while doing nothing at all. There is now a test running it with
  `PATH=/nonexistent`, `/usr/bin:/bin`, and empty, asserting a state file appears each time.
- **A version-pinned statusline command.** Installed as a plugin, the CLI lives under a versioned
  directory, so a hardcoded path would break on the next plugin update. The generated command resolves
  the version at render time, and a test executes that generated shell against a tree containing
  0.1.0 / 0.2.0 / 0.10.0 to prove it picks 0.10.0 — a lexical sort would wrongly choose 0.2.0.

## L3 conventions

E2E synthesizes sessions — a state file plus a transcript with chosen timestamps — rather than
driving real Claude Code. No token cost, no dependence on Claude's behaviour, and instant time
travel through every threshold.

Two rules the harness must keep:

- **Match sessions on tty, never `current session`/`current window`.** Those follow keyboard focus.
  During the design probes a command aimed at "the current window" silently retargeted when focus
  moved to another window mid-run.
- **Only ever close a window the harness created**, identified by the tty it captured at creation. A
  test that closes the developer's working sessions is worse than no test.

## The false negative worth remembering

The first manual colour check reported "no colour at all" and nearly killed the render path. The
cause was the probe, not the mechanism: it created a *single-tab* window, and iTerm2 hides the tab bar
in that case, so there was no tab to colour. Re-probing with a three-tab window showed all three
colours immediately.

Any manual or visual check of tab colour must therefore use a window with **at least two tabs**. The
E2E harness creates single-tab windows deliberately — it asserts that bytes are accepted by a real
pty, which is unaffected — but it can never be the check for *visible* colour.

## L4 is currently blocked

`screencapture` fails with `could not create image from rect` — Screen Recording permission is not
granted to the terminal running the tests. To enable:

**System Settings → Privacy & Security → Screen & System Audio Recording → enable iTerm2**, then
restart it.

Until then there is no automated check that the tab is the colour we intended; iTerm2 exposes tab
colour to neither AppleScript (`Can't get "tab.color" ... Access not allowed`) nor a queryable
property, so a screenshot is the only route. Once permission is granted:

- `screencapture -x -o -l <windowID> out.png` — window-scoped, so unrelated work is never captured
  into repo artifacts. Artifacts stay gitignored unless deliberately promoted to `docs/`.
- Deterministic assertion: sample the tab-strip pixel and compare RGB against the expected threshold
  colour within a tolerance. Needs ~25 lines of stdlib Python (`zlib` plus an IHDR/IDAT walk) for
  non-interlaced 8-bit PNG — the only test-only machinery worth building here.
- Golden screenshots for the README regenerate from the same harness, so the docs cannot drift from
  behaviour.

Pixel comparison is the test. A human (or a model) reading the screenshot is the backstop for what
pixel math cannot describe: colour technically correct but indistinguishable from the neighbouring
tab, or unreadable against a light theme.
