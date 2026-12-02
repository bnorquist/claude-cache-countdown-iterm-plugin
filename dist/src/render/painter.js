import { parseHexColor, tabColorResetSeq, tabColorSeq } from './iterm.js';
/**
 * How to arbitrate when several sessions share one tab (split panes). Tab colour is a
 * tab-level property, so exactly one session can own it.
 *
 * URGENT first because imminent loss is the actionable case; COLD last because nothing
 * can be saved once it has expired.
 */
const URGENCY = {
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
export function tabKey(state) {
    const m = /^(w\d+t\d+)p\d+:/.exec(state.itermSessionId ?? '');
    if (m && m[1])
        return m[1];
    return `tty:${state.tty ?? 'unknown'}`;
}
/** Which session held a tty. A different binding on the same device means a new pane. */
function bindingKey(state) {
    return `${state.sessionId}:${state.ownerPid ?? '-'}`;
}
export class Painter {
    sink;
    cfg;
    /** tabKey -> the exact sequence last written, so unchanged state writes nothing. */
    painted = new Map();
    /** tty -> the binding whose write failed on it. */
    diedUnder = new Map();
    constructor(sink, cfg) {
        this.sink = sink;
        this.cfg = cfg;
    }
    /**
     * Paint one tick. Returns the number of ttys actually written to — zero when nothing
     * changed, which is the property the integration test pins down.
     */
    paint(targets) {
        if (!this.cfg.renderTabColor)
            return 0;
        // Group by tab, dropping ttys the sink has already given up on. A dead device that
        // stayed in the running would win the tab on urgency and then silently paint nothing,
        // leaving its live neighbours in the same tab unpainted for the rest of the session.
        //
        // A device that failed under one binding and is now claimed by another is a new pane
        // that macOS gave the freed name to. Give it a fresh chance before grouping.
        for (const t of targets) {
            const tty = t.state.tty;
            if (!tty || !this.sink.isDead(tty))
                continue;
            const died = this.diedUnder.get(tty);
            if (died !== undefined && died !== bindingKey(t.state)) {
                this.sink.revive(tty);
                this.diedUnder.delete(tty);
            }
        }
        const groups = new Map();
        for (const t of targets) {
            if (!t.state.tty || this.sink.isDead(t.state.tty))
                continue;
            const key = tabKey(t.state);
            const group = groups.get(key);
            if (group)
                group.push(t);
            else
                groups.set(key, [t]);
        }
        let written = 0;
        for (const [key, group] of groups) {
            // Most urgent first; sessionId only to keep the order stable between ticks.
            group.sort((a, b) => URGENCY[b.reading.state] - URGENCY[a.reading.state] ||
                a.state.sessionId.localeCompare(b.state.sessionId));
            const seq = this.sequenceFor(group[0].reading);
            if (this.painted.get(key) === seq)
                continue;
            // Colour is a property of the tab, not the pane, so any pane in it can carry the
            // winner's colour. Fall through the group until a write lands.
            for (const candidate of group) {
                const tty = candidate.state.tty;
                if (this.sink.write(tty, seq)) {
                    this.painted.set(key, seq);
                    written++;
                    break;
                }
                this.diedUnder.set(tty, bindingKey(candidate.state));
            }
        }
        return written;
    }
    sequenceFor(reading) {
        if (reading.unpaint || reading.state === 'UNKNOWN')
            return tabColorResetSeq();
        const hex = this.cfg.colors[reading.state];
        const rgb = parseHexColor(hex ?? '');
        return rgb ? tabColorSeq(rgb) : tabColorResetSeq();
    }
    /** Clear a tab's colour and forget it. Used on SessionEnd, reaping, and shutdown. */
    clear(state) {
        const key = tabKey(state);
        if (state.tty)
            this.sink.write(state.tty, tabColorResetSeq());
        this.painted.delete(key);
    }
    /**
     * Drop what was last painted for a tab, so the next paint writes again. Needed whenever
     * something else may have changed the tab: the SessionEnd hook writes its own reset, and
     * a new session in the same tab whose first state matches the old one would otherwise be
     * skipped as "unchanged" and left unpainted.
     */
    forget(state) {
        this.painted.delete(tabKey(state));
    }
}
//# sourceMappingURL=painter.js.map