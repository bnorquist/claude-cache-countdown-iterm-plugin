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

/**
 * "w1t0p0:2C35EA6B-..." -> "w1t0". Splits within one tab collapse to the same key.
 *
 * The pane UUID has to be dropped, because splits in one tab each carry their own — the
 * indices are the only part that identifies the tab. iTerm reuses those indices across
 * restarts, so a state file that outlives its terminal collides with a live session and
 * can shadow it here. The engine's reaping is what keeps such files out of the arbitration.
 */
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

    // Group by tab, dropping ttys the sink has already given up on. A dead device that
    // stayed in the running would win the tab on urgency and then silently paint nothing,
    // leaving its live neighbours in the same tab unpainted for the rest of the session.
    const groups = new Map<string, PaintTarget[]>();
    for (const t of targets) {
      if (!t.state.tty || this.sink.isDead(t.state.tty)) continue;
      const key = tabKey(t.state);
      const group = groups.get(key);
      if (group) group.push(t);
      else groups.set(key, [t]);
    }

    let written = 0;
    for (const [key, group] of groups) {
      // Most urgent first; sessionId only to keep the order stable between ticks.
      group.sort(
        (a, b) =>
          URGENCY[b.reading.state] - URGENCY[a.reading.state] ||
          a.state.sessionId.localeCompare(b.state.sessionId),
      );
      const seq = this.sequenceFor((group[0] as PaintTarget).reading);
      if (this.painted.get(key) === seq) continue;
      // Colour is a property of the tab, not the pane, so any pane in it can carry the
      // winner's colour. Fall through the group until a write lands.
      for (const candidate of group) {
        if (this.sink.write(candidate.state.tty as string, seq)) {
          this.painted.set(key, seq);
          written++;
          break;
        }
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
