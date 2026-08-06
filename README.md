# claude-cache-countdown-iterm-plugin

A live countdown to Claude Code's **prompt-cache expiry**, surfaced in the iTerm2 tab and in the
[`claude-hud`](https://github.com/jarrodwatts/claude-hud) statusline.

When the prompt cache expires, the next request rewrites the whole cached prefix at cache-*write*
price instead of reading it at a tenth of base input. On Opus 5 ($5/MTok input) that's:

| | Price/MTok | vs. a warm read |
|---|---|---|
| Cache read | $0.50 | — |
| Rewrite after a 5m-TTL lapse | $6.25 | **12.5×** |
| Rewrite after a 1h-TTL lapse | $10.00 | **20×** |

So the penalty for going cold is not the ~10x figure usually quoted — that's a warm read against
*uncached* input. Measured against the read you would otherwise have got, a lapse costs 12.5× or
20×. On a 50k-token prefix at the 1h tier, about **$0.48 each time**.

Note which way that cuts: the 1-hour tier charges 2× to write instead of 1.25×, so it is the
*more* expensive one to recover from. Long-lived caches are exactly where an indicator pays off.

If you know the cache is about to go cold, you can fire off the next turn while it's still warm —
or knowingly let it lapse. Right now Claude Code gives you no indication either way.

macOS + iTerm2. Inspired by [KatsuJinCode/claude-cache-countdown](https://github.com/KatsuJinCode/claude-cache-countdown)
(Windows Terminal), but with a different clock source and render path.

> **Status: 0.2.1, in use.** 87 tests pass — unit, integration, a contract test against the real
> claude-hud binary, and an E2E suite driving real iTerm2. Confirmed working on iTerm2 3.6.10.

## What it looks like

Tab color per session, so you can see which of your sessions is going cold without switching to it —
driven by a background daemon writing straight to each pane's tty:

```
╭──────────╮╭──────────╮╭──────────╮
│  green   ││  yellow  ││   red    │   ← tab color = cache state
╰──────────╯╰──────────╯╰──────────╯
```

The exact expiry time lives in the claude-hud statusline, as an extra segment:

```
[Opus 5] │ my-project │ cache → 11:07:42 (1h)
```

That line carries a wall-clock time and nothing else — no countdown, no state marker.
**Measured:** claude-hud repaints only while Claude Code is active (4 invocations during a
26-second burst, then zero across the next 2 minutes of idle). So everything here is frozen
between turns, exactly when the cache is draining. A "3:42 left" would be wrong within
seconds and a red dot would assert urgency that may have passed — an absolute expiry time
stays true however stale the render is. Urgency is the tab colour's job, because that
repaints every second regardless.

The tab *name* is deliberately not used: Claude Code sets it itself and rewrites it several times a
second for its spinner, so there's no winning that fight. Tab colour (OSC 6) is the one piece of
terminal chrome nothing else touches.

## How it works, briefly

- **Clock source is the transcript, not a hook.** The cache is rewritten on *every* API request,
  so the real deadline is `last assistant message timestamp + TTL`, read by tailing
  `~/.claude/projects/<slug>/<session>.jsonl`.
- **TTL is detected, never guessed.** The same transcript record carries
  `cache_creation.ephemeral_1h_input_tokens` vs `ephemeral_5m_input_tokens`, so a session that
  switches TTL mid-run is followed correctly.
- **Hooks handle binding and state**, not timing: `SessionStart` binds a session to its iTerm2 pane
  via `$ITERM_SESSION_ID`, `UserPromptSubmit` flips instantly to `HOT`, `SessionEnd` unpaints the tab.
- **The statusline shows an absolute deadline, not a countdown**, and no state marker. Measured:
  claude-hud does not repaint at all while idle, so anything implying liveness there would be false.
  The tab colour is what updates every second.

One daemon covers every live session across all tabs and windows.

## Install

**Prerequisite: iTerm2 must be showing its tab bar.** iTerm2 hides the tab bar when a window has only
one tab, and a hidden tab bar means the colour is applied but invisible. Enable
*Settings → Appearance → Tabs → Show tab bar even when there is only one tab*, or keep your sessions
as tabs within a window rather than as separate windows.

### Install as a plugin (recommended)

```
/plugin marketplace add bnorquist/claude-cache-countdown-iterm-plugin
/plugin install claude-cache-countdown-iterm
```

Then wire the statusline segment, which is the one thing a plugin cannot do for itself:

```bash
node "$(ls -d ~/.claude/plugins/cache/*/claude-cache-countdown-iterm/*/dist/src/cli.js | tail -1)" install
```

Restart Claude Code and it runs from then on.

All four hooks come from `.claude-plugin/plugin.json`, so **nothing edits your `hooks` config**.
`/plugin uninstall` removes them completely. The only `settings.json` change is the claude-hud
`--extra-cmd` append, and that is backed up first and reversible with `uninstall`.

`dist/` is committed on purpose: Claude Code does not build plugins on install, so the compiled
output has to ship (claude-hud does the same).

### Install from a checkout

Without the plugin system, the hooks have to live in `settings.json` instead:

```bash
npm install && npm run build
node dist/src/cli.js install --with-hooks
```

Hook registration is strictly additive. Hook events usually already have entries — a security hook on
`UserPromptSubmit`, telemetry on `SessionStart` — so it appends one group per event and never replaces,
reorders, or removes anything, backing up `settings.json` first. `uninstall` removes only its own
entries, matched by a `CACHE_COUNTDOWN_HOOK=1` marker rather than by path, so moving the checkout
doesn't orphan them.

## How it starts automatically

There is no launchd agent, login item, or background service to manage.

- `SessionStart` fires when you open a session. It records the pane binding and lazily spawns the
  daemon if one isn't already running — guarded by a pidfile that reclaims itself after a crash, so
  six concurrent sessions still produce exactly one daemon.
- The daemon ticks once a second, painting only tabs whose state actually changed.
- When the last session ends, it clears every tab it painted and exits after ~60s idle.

So it's running exactly when you have Claude Code open, and gone when you don't.

```bash
node dist/src/cli.js doctor     # detected tty, iTerm session id, daemon status, effective config
node dist/src/cli.js status     # computed cache state for every live session
```

## License

MIT
