---
description: Remove the cache-countdown segment from the claude-hud statusline
allowed-tools: Bash, Read
---

Remove this plugin's statusline segment and any hooks it registered in `settings.json`.

This reverses `/claude-cache-countdown-iterm:install`. It does **not** uninstall the plugin itself —
tell the user to run `/plugin uninstall claude-cache-countdown-iterm` for that, which is what removes
the hooks when they came from the manifest.

## Step 1: Locate the installed CLI

Same resolution as the install command:

```bash
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CLI=$(ls -d "$CLAUDE_DIR"/plugins/cache/*/claude-cache-countdown-iterm/*/dist/src/cli.js 2>/dev/null \
  | awk -F/ '{ n = split($0, a, "/"); print a[n-3] "\t" $0 }' \
  | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 | cut -f2-)
echo "${CLI:-not found}"
```

Fall back to `./dist/src/cli.js` in the current directory. If neither exists, the plugin cache may
already be gone — say so, and note that the leftover `--extra-cmd` in `settings.json` is harmless
(the launcher exits silently when it can't resolve a CLI) but can be removed by hand.

## Step 2: Run the uninstaller

```bash
node "$CLI" uninstall
```

It removes two things, each reported on its own line:

1. any hook groups carrying the `CACHE_COUNTDOWN_HOOK=1` marker — matched by marker, not by path, so
   a moved checkout doesn't orphan them. Only present if the user installed with `--with-hooks`;
   plugin installs have no hooks in `settings.json` at all, so `· no cache-countdown hooks found` is
   the expected and correct output there.
2. the `--extra-cmd '<launcher>'` from `statusLine.command`, in either the inside-quotes or
   appended form

## Step 3: Confirm and clean up

Show the user the result, then:

- Point out that `~/.claude/settings.json.cache-countdown.bak` holds the pre-install version if they
  want to diff or restore it.
- Note that `~/.claude/cache-countdown.json` (their config) and `~/.claude/cache-countdown-hud.sh`
  (the launcher) are left in place deliberately — the config may hold their customised thresholds and
  colours. Offer to delete both if they want a clean slate.
- If a daemon is still running it will exit on its own about a minute after the last session ends,
  clearing every tab it painted. `node "$CLI" doctor` shows whether one is live.
- A restart of Claude Code picks up the statusline change.
