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
 * Shows an **absolute** expiry time, never a countdown. claude-hud only repaints while
 * Claude Code is active, so sitting idle at the prompt — exactly when the cache is
 * draining — the line freezes. A frozen "3:42 left" is a lie within seconds; a frozen
 * "→ 11:07:42" stays true indefinitely.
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
      label = '🔥 hot';
      break;
    case 'COLD':
      label = '❄️ cold';
      break;
    case 'WARM':
      label = `🟢 cache → ${formatClockTime(reading.expiresAt as number)} (${ttlFlavor(reading)})`;
      break;
    case 'AGING':
      label = `🟡 cache → ${formatClockTime(reading.expiresAt as number)} (${ttlFlavor(reading)})`;
      break;
    case 'URGENT':
      label = `🔴 cache → ${formatClockTime(reading.expiresAt as number)} (${ttlFlavor(reading)})`;
      break;
  }
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

/** stdout payload claude-hud's --extra-cmd expects. */
export function hudPayload(reading: Reading): string | null {
  const label = hudLabel(reading);
  return label === null ? null : JSON.stringify({ label });
}
