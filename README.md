# claude-cache-countdown-iterm-plugin

A live countdown to Claude Code's **prompt-cache expiry**, surfaced in the iTerm2 tab and in the
[`claude-hud`](https://github.com/jarrodwatts/claude-hud) statusline.

## Why use it?

Opus 5 ($5/MTok input), standard 1h TTL:

| Your next message | What the 200k context costs |
| :--- | ---: |
| Cache still **warm** (read at 0.1×) | **$0.10** |
| Cache went **cold** (rewrite at 2×) | **$2.00** |

Same context, 20× the price. One lapse costs $1.90 — about what 19 warm turns would have cost.

## What it looks like

Tab color per session, so you can see which of your sessions is going cold without switching to it.
<img width="572" height="64" alt="Screenshot 2026-08-06 at 2 50 42 PM" src="https://github.com/user-attachments/assets/6888270f-ec5b-4eec-8ca4-ff381da2f405" />

The exact expiry time lives in the claude-hud statusline, as an extra segment:

```
[Opus 5] │ my-project │ cache → 11:07:42 (1h)
```

## Install

#### Prerequisites: 

- [Claude-hud](https://github.com/jarrodwatts/claude-hud)
- iTerm2 must be showing its tab bar.** iTerm2 hides the tab bar when a window has only
one tab, and a hidden tab bar means the colour is applied but invisible. 
- Enable *Settings → Appearance → Tabs → Show tab bar even when there is only one tab*, or keep your sessions
as tabs within a window rather than as separate windows.


Then

```
/plugin marketplace add bnorquist/claude-cache-countdown-iterm-plugin
/plugin install claude-cache-countdown-iterm
```

Restart Claude Code — the tab colouring works from here, with nothing else to configure.

Then, **only if you also want the expiry time in your statusline**:

```
/claude-cache-countdown-iterm:install
```

Re-run that after a claude-hud upgrade. It is idempotent, and it repairs the wiring rather than
just reporting it — claude-hud 0.7.0 put `--extra-cmd` behind `CLAUDE_HUD_ALLOW_EXTRA_CMD`, which
made the segment disappear from otherwise-working installs with no error anywhere.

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
- **Abandoned sessions are reaped.** A terminal that is quit or crashes never fires `SessionEnd`,
  so the daemon also tracks the pid owning each pane and drops the session when it exits.
- **Updates take effect without a restart.** A plugin update cannot restart a running process, so
  the daemon watches for a newer version in the plugin cache and hands over to it.

One daemon covers every live session across all tabs and windows.

```bash
node dist/src/cli.js doctor     # detected tty, iTerm session id, daemon status, effective config
node dist/src/cli.js status     # computed cache state for every live session
```

## License

MIT
