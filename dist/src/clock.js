const UNKNOWN = {
    state: 'UNKNOWN',
    secondsLeft: 0,
    expiresAt: null,
    ttlSeconds: null,
    ttlConfirmed: false,
    unpaint: true,
};
function parseIso(value) {
    if (!value)
        return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}
/**
 * The whole product, as one pure function: session state + config + now -> what to display.
 *
 * `now` is always injected. Nothing here reads the clock, which is what makes a 1h TTL
 * testable in milliseconds.
 */
export function evaluate(s, cfg, now) {
    const lastRequestAt = parseIso(s.lastRequestAt);
    const ttlSeconds = s.ttlSeconds;
    // A request is in flight, so the cache is being rewritten continuously. No countdown.
    // `active` is advisory: if the transcript has not grown in stuckHotSeconds we assume a
    // missed Stop hook and fall through to the countdown rather than showing HOT forever.
    if (s.active) {
        const lastGrowth = parseIso(s.lastGrowthAt) ?? lastRequestAt;
        const stuck = lastGrowth !== null && now - lastGrowth > cfg.stuckHotSeconds * 1000;
        if (!stuck) {
            return {
                state: 'HOT',
                secondsLeft: 0,
                expiresAt: null,
                ttlSeconds,
                ttlConfirmed: s.ttlConfirmed,
                unpaint: false,
            };
        }
    }
    // No observed request yet: nothing to count down from, so paint nothing.
    if (lastRequestAt === null || ttlSeconds === null)
        return UNKNOWN;
    const expiresAt = lastRequestAt + ttlSeconds * 1000;
    const msLeft = expiresAt - now;
    let state;
    let unpaint = false;
    if (msLeft <= 0) {
        state = 'COLD';
        unpaint = now > expiresAt + cfg.coldRetentionSeconds * 1000;
    }
    else {
        const secondsLeft = msLeft / 1000;
        if (secondsLeft <= cfg.urgentSeconds)
            state = 'URGENT';
        else if (secondsLeft <= cfg.agingSeconds)
            state = 'AGING';
        else
            state = 'WARM';
    }
    return {
        state,
        secondsLeft: msLeft <= 0 ? 0 : Math.ceil(msLeft / 1000),
        expiresAt,
        ttlSeconds,
        ttlConfirmed: s.ttlConfirmed,
        unpaint,
    };
}
/** 222 -> "3:42". Used by the HUD label and the E2E harness. */
export function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    if (s >= 3600) {
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/**
 * Local wall-clock HH:MM:SS. Built by hand rather than via toLocaleTimeString so the
 * output does not shift with the runner's locale.
 */
export function formatClockTime(epochMs) {
    const d = new Date(epochMs);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
//# sourceMappingURL=clock.js.map