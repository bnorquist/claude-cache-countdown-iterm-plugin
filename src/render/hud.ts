import { formatClockTime } from '../clock.js';
import { TTL_1H, TTL_5M } from '../transcript.js';
import type { Reading } from '../types.js';

/** claude-hud truncates the label at 50 characters. */
export const MAX_LABEL = 50;

function ttlFlavor(reading: Reading): string {
  const base =
    reading.ttlSeconds === TTL_1H ? '1h' : reading.ttlSeconds === TTL_5M ? '5m' : '?';
  // A trailing ? marks a TTL we assumed rather than read from usage.cache_creation.
  return reading.ttlConfirmed ? base : `${base}?`;
}

/**
 * The statusline label.
 *
 * Shows an **absolute** expiry time, never a countdown, and carries no state emoji.
 *
 * Measured on claude-hud 0.1.0: it repaints only while Claude Code is active — 4
 * invocations in a 26-second burst of activity, then zero across the next 2 minutes of
 * idle. So everything on this line is frozen between turns, precisely when the cache is
 * draining. Anything that implies liveness is therefore a lie: "3:42 left" is wrong within
 * seconds, and a 🔴 asserts urgency that may have passed or not yet arrived. An absolute
 * expiry time is the one thing that stays true however stale the render is.
 *
 * Contains no ANSI or OSC: claude-hud strips escapes from this output.
 *
 * We cannot colour this segment at all. claude-hud routes --extra-cmd output through its
 * label() helper, which uses colors.label (default DIM) — not colors.custom, which belongs
 * to its separate custom-line feature. colors.label restyles every label in the HUD, so
 * there is no per-segment colour available. State is therefore carried by the leading
 * emoji, and the tab colour remains the real urgency signal.
 */
export function hudLabel(reading: Reading): string | null {
  let label: string;
  switch (reading.state) {
    case 'UNKNOWN':
      return null;
    case 'HOT':
      label = 'cache hot';
      break;
    case 'COLD':
      label = 'cache cold';
      break;
    // WARM, AGING and URGENT deliberately render identically. The threshold a session sits
    // in is live information, and this line is not live — measured: zero repaints across
    // 2 minutes of idle. A frozen "urgent" marker would assert something false, whereas the
    // expiry time is true no matter how stale the render is. The tab colour carries urgency.
    case 'WARM':
    case 'AGING':
    case 'URGENT':
      label = `cache → ${formatClockTime(reading.expiresAt as number)} (${ttlFlavor(reading)})`;
      break;
  }
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

/** stdout payload claude-hud's --extra-cmd expects. */
export function hudPayload(reading: Reading): string | null {
  const label = hudLabel(reading);
  return label === null ? null : JSON.stringify({ label });
}
