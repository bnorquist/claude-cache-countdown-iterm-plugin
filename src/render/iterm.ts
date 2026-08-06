const BEL = '\x07';
const OSC = '\x1b]';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHexColor(hex: string): Rgb | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!m || !m[1]) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff };
}

/**
 * iTerm2 tab colour, one OSC 6 sequence per channel:
 *   ESC ] 6 ; 1 ; bg ; <channel> ; brightness ; <0-255> BEL
 *
 * OSC 6 is the one piece of terminal chrome nothing else in the stack writes. The tab
 * *name* belongs to Claude Code, which rewrites it several times a second for its spinner.
 */
export function tabColorSeq(color: Rgb): string {
  const chan = (name: string, value: number) =>
    `${OSC}6;1;bg;${name};brightness;${Math.max(0, Math.min(255, Math.round(value)))}${BEL}`;
  return chan('red', color.r) + chan('green', color.g) + chan('blue', color.b);
}

/** Restore the profile's default tab colour. */
export function tabColorResetSeq(): string {
  return `${OSC}6;1;bg;*;default${BEL}`;
}
