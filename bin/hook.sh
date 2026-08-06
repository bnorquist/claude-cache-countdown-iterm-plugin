#!/bin/sh
# Hook entry point for the plugin route.
#
# Hooks do not inherit an interactive shell's PATH, so `node` is frequently absent — which
# is why the hand-written hooks in real settings.json files use absolute interpreter paths.
# Resolve node from the usual places instead of assuming it is on PATH.
#
# Always exits 0: a cache indicator must never be able to fail a session start.

set -u

# Guarantee the coreutils this script needs. A hook can be invoked with a PATH that lacks
# even /usr/bin, in which case `command -v` and `dirname` are themselves unavailable.
PATH="${PATH:-}:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH

resolve_node() {
  if [ -n "${CACHE_COUNTDOWN_NODE:-}" ] && [ -x "${CACHE_COUNTDOWN_NODE}" ]; then
    printf '%s' "${CACHE_COUNTDOWN_NODE}"
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node"; do
    if [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN=$(resolve_node) || exit 0

# Shell parameter expansion rather than dirname, so this works even if PATH repair failed.
SCRIPT_DIR="${0%/*}"
[ "$SCRIPT_DIR" = "$0" ] && SCRIPT_DIR="."
CLI="$SCRIPT_DIR/../dist/src/cli.js"
[ -f "$CLI" ] || exit 0

CACHE_COUNTDOWN_HOOK=1 "$NODE_BIN" "$CLI" hook "${1:-}" >/dev/null 2>&1 || true
exit 0
