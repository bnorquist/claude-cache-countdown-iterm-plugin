# claude-cache-countdown-iterm-plugin

A live countdown to Claude Code's **prompt-cache expiry**, surfaced in the iTerm2 tab and in the
[`claude-hud`](https://github.com/jarrodwatts/claude-hud) statusline.

> **Status: 0.2.2, in use.** 87 tests pass — unit, integration, a contract test against the real
> claude-hud binary, and an E2E suite driving real iTerm2. Confirmed working on iTerm2 3.6.10.

## What it looks like

Tab color per session, so you can see which of your sessions is going cold without switching to it —
driven by a background daemon writing straight to each pane's tty:

The exact expiry time lives in the claude-hud statusline, as an extra segment:

```
[Opus 5] │ my-project │ cache → 11:07:42 (1h)
```

## How it works, briefly

- **Clock source is the transcript, not a hook.** The cache is rewritten on *every* API request,
  so the real deadline is `last assistant message timestamp + TTL`, read by tailing
  `~/.claude/projects/<slug>/<session>.jsonl`.
- **TTL is detected** The same transcript record carries
  `cache_creation.ephemeral_1h_input_tokens` vs `ephemeral_5m_input_tokens`, so a session that
  switches TTL mid-run is followed correctly.
- **Hooks handle binding and state**: `SessionStart` binds a session to its iTerm2 pane
  via `$ITERM_SESSION_ID`, `UserPromptSubmit` flips instantly to `HOT`, `SessionEnd` unpaints the tab.
- **The statusline shows the expiration timestamp** 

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

Restart Claude Code — the tab colouring works from here, with nothing else to configure.

Then, **only if you also want the expiry time in your statusline**:

```
/claude-cache-countdown-iterm:install
```

That step exists because a plugin manifest cannot set `statusLine.command`. There is one statusline
per user, and our segment is not a statusline — it is an `--extra-cmd` flag appended *inside*
claude-hud's existing command. No manifest can express "append a flag to whatever another plugin put
in that setting", which is why claude-hud itself ships a `/claude-hud:setup` command rather than
declaring a statusline. Skip it and you lose only the `cache → 11:07:42 (1h)` text.

All four hooks come from `.claude-plugin/plugin.json`, so **nothing edits your `hooks` config**;
`/plugin uninstall` removes them completely. The single `settings.json` change is that
`--extra-cmd` append, backed up first and reversed by `/claude-cache-countdown-iterm:uninstall`.

`dist/` is committed on purpose: Claude Code does not build plugins on install, so the compiled
output has to ship (claude-hud does the same).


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
