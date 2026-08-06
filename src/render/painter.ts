import { parseHexColor, tabColorResetSeq, tabColorSeq } from './iterm.js';
import type { Sink } from './sink.js';
import type { CacheState, Config, Reading, SessionState } from '../types.js';

/**
 * How to arbitrate when several sessions share one tab (split panes). Tab colour is a
 * tab-level property, so exactly one session can own it.
 *
 * URGENT first because imminent loss is the actionable case; COLD last because nothing
 * can be saved once it has expired.
 */
const URGENCY: Record<CacheState, number> = {
  URGENT: 5,
  AGING: 4,
  WARM: 3,
  HOT: 2,
  COLD: 1,
  UNKNOWN: 0,
};

/** "w1t0p0:2C35EA6B-..." -> "w1t0". Splits within one tab collapse to the same key. */
export function tabKey(state: SessionState): string {
  const m = /^(w\d+t\d+)p\d+:/.exec(state.itermSessionId ?? '');
  if (m && m[1]) return m[1];
  return `tty:${state.tty ?? 'unknown'}`;
}

export interface PaintTarget {
  state: SessionState;
  reading: Reading;
}

export class Painter {
  /** tabKey -> the exact sequence last written, so unchanged state writes nothing. */
  private painted = new Map<string, string>();

  constructor(
    private sink: Sink,
    private cfg: Config,
  ) {}

  /**
   * Paint one tick. Returns the number of ttys actually written to — zero when nothing
   * changed, which is the property the integration test pins down.
   */
  paint(targets: PaintTarget[]): number {
    if (!this.cfg.renderTabColor) return 0;

    // Pick one winner per tab.
    const winners = new Map<string, PaintTarget>();
    for (const t of targets) {
      if (!t.state.tty) continue;
      const key = tabKey(t.state);
      const current = winners.get(key);
      if (!current || URGENCY[t.reading.state] > URGENCY[current.reading.state]) {
        winners.set(key, t);
      }
    }

    let written = 0;
    for (const [key, target] of winners) {
      const seq = this.sequenceFor(target.reading);
      if (this.painted.get(key) === seq) continue;
      const tty = target.state.tty as string;
      if (this.sink.write(tty, seq)) {
        this.painted.set(key, seq);
        written++;
      }
    }
    return written;
  }

  private sequenceFor(reading: Reading): string {
    if (reading.unpaint || reading.state === 'UNKNOWN') return tabColorResetSeq();
    const hex = this.cfg.colors[reading.state as Exclude<CacheState, 'UNKNOWN'>];
    const rgb = parseHexColor(hex ?? '');
    return rgb ? tabColorSeq(rgb) : tabColorResetSeq();
  }

  /** Clear a tab's colour and forget it. Used on SessionEnd, reaping, and shutdown. */
  clear(state: SessionState): void {
    const key = tabKey(state);
    if (state.tty) this.sink.write(state.tty, tabColorResetSeq());
    this.painted.delete(key);
  }

  forget(state: SessionState): void {
    this.painted.delete(tabKey(state));
  }
}
