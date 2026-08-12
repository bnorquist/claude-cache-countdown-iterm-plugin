---
description: Wire the cache-countdown segment into the claude-hud statusline
allowed-tools: Bash, Read
---

Wire this plugin's expiry-time segment into the user's claude-hud statusline.

Background: a plugin manifest can declare hooks, commands, and skills, but it cannot set
`statusLine.command` — that is a single user setting, and our segment has to be *appended* to
whatever claude-hud already put there. That append is the only reason this command exists. The tab
colouring needs nothing from it: hooks come from the manifest and the daemon starts itself.

## Step 1: Locate the installed CLI

Prefer the installed plugin. Numeric version sort, so 0.10.0 beats 0.2.0:

```bash
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CLI=$(ls -d "$CLAUDE_DIR"/plugins/cache/*/claude-cache-countdown-iterm/*/dist/src/cli.js 2>/dev/null \
  | awk -F/ '{ n = split($0, a, "/"); print a[n-3] "\t" $0 }' \
  | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 | cut -f2-)
echo "${CLI:-not found}"
```

If that prints `not found`, the plugin is not installed from a marketplace. Fall back to a checkout
in the current directory (`./dist/src/cli.js`), building first if it is absent (`npm install && npm
run build`). If neither exists, stop and tell the user the plugin isn't installed.

## Step 2: Run the installer

```bash
node "$CLI" install
```

It is additive and idempotent — safe to re-run. It performs three steps and prints one line each,
prefixed `✓` when something changed and `·` when it was already in place:

1. writes `~/.claude/cache-countdown.json` (defaults; skipped if the file exists — never overwritten)
2. writes `~/.claude/cache-countdown-hud.sh`, the launcher the statusline points at
3. appends `--extra-cmd '<launcher>'` **inside** claude-hud's `bash -c '…'` command, plus the
   `export CLAUDE_HUD_ALLOW_EXTRA_CMD=1` that claude-hud 0.7.0+ requires before it will honour the
   flag, after backing up `settings.json` to `settings.json.cache-countdown.bak`

## Step 3: Report what happened

Read the output and tell the user plainly:

- **All three succeeded** → say the segment is wired and they should restart Claude Code. It appears
  as `cache → HH:MM:SS (1h)` once a session has made a request.
- **"statusline does not appear to be claude-hud" or "no statusLine.command configured"** → the
  installer deliberately left their statusline alone. Explain that this segment is a claude-hud
  feature (`--extra-cmd`), so it needs claude-hud as the statusline; tab colouring works regardless.
- **"already has --extra-cmd"** → already wired; nothing to do.
- **"set CLAUDE_HUD_ALLOW_EXTRA_CMD=1 on the existing --extra-cmd statusline"** → the wiring
  predated claude-hud 0.7.0, which put `--extra-cmd` behind that env gate. claude-hud was parsing
  the flag and discarding it, so the segment vanished with no error anywhere. Now repaired; tell
  them to restart Claude Code.
- **"settings.json is not valid JSON"** → it refused to touch the file. Ask them to fix the JSON.

Do not hand-edit `settings.json` yourself — the installer handles the splice, including the quoting
rule that the flag must sit *inside* the `bash -c '…'` string (appending it after the closing quote
passes it to bash instead of claude-hud, and the segment silently never renders).

Finally, mention that `/claude-cache-countdown-iterm:uninstall` reverses this.
