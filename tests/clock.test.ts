import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, formatClockTime, formatDuration } from '../src/clock.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { sessionState } from './helpers.js';

const cfg = DEFAULT_CONFIG;
const T0 = Date.parse('2026-08-06T18:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

/** now = T0 + offsetSeconds into a 300s window that opened at T0. */
function at(offsetSeconds: number, over = {}) {
  const state = sessionState({
    lastRequestAt: iso(T0),
    ttlSeconds: 300,
    ttlConfirmed: true,
    ...over,
  });
  return evaluate(state, cfg, T0 + offsetSeconds * 1000);
}

test('thresholds are absolute, and exact at each boundary', () => {
  // WARM above agingSeconds (120), AGING in 45..120, URGENT at or below 45.
  assert.equal(at(300 - 121).state, 'WARM', '121s left');
  assert.equal(at(300 - 120).state, 'AGING', '120s left is already AGING');
  assert.equal(at(300 - 119).state, 'AGING');
  assert.equal(at(300 - 46).state, 'AGING', '46s left');
  assert.equal(at(300 - 45).state, 'URGENT', '45s left is already URGENT');
  assert.equal(at(300 - 1).state, 'URGENT');
});

test('expiry is COLD, and stays painted until the retention window elapses', () => {
  const justExpired = at(300);
  assert.equal(justExpired.state, 'COLD');
  assert.equal(justExpired.secondsLeft, 0);
  assert.equal(justExpired.unpaint, false);

  const wellPast = at(300 + cfg.coldRetentionSeconds + 1);
  assert.equal(wellPast.state, 'COLD');
  assert.equal(wellPast.unpaint, true, 'stop painting a long-dead session');
});

test('secondsLeft never goes negative on a long-idle session', () => {
  // The 70-minutes-idle-on-a-1h-TTL case.
  const r = evaluate(
    sessionState({ lastRequestAt: iso(T0), ttlSeconds: 3600, ttlConfirmed: true }),
    cfg,
    T0 + 70 * 60 * 1000,
  );
  assert.equal(r.state, 'COLD');
  assert.equal(r.secondsLeft, 0);
});

test('an in-flight request is HOT regardless of the deadline', () => {
  const r = at(299, { active: true, lastGrowthAt: iso(T0 + 299_000) });
  assert.equal(r.state, 'HOT');
  assert.equal(r.unpaint, false);
});

test('a missed Stop hook does not leave a session HOT forever', () => {
  // active, but the transcript has not grown in stuckHotSeconds -> resume the countdown.
  const stuck = evaluate(
    sessionState({
      lastRequestAt: iso(T0),
      ttlSeconds: 300,
      ttlConfirmed: true,
      active: true,
      lastGrowthAt: iso(T0),
    }),
    cfg,
    T0 + (cfg.stuckHotSeconds + 1) * 1000,
  );
  assert.notEqual(stuck.state, 'HOT');
  assert.equal(stuck.state, 'WARM', '209s left of a 300s window');
  assert.equal(stuck.secondsLeft, 209);
});

test('no observed request means UNKNOWN and nothing painted', () => {
  const r = evaluate(sessionState(), cfg, T0);
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.unpaint, true);
  assert.equal(r.expiresAt, null);
});

test('a session with a timestamp but no TTL is UNKNOWN rather than guessed at', () => {
  const r = evaluate(sessionState({ lastRequestAt: iso(T0) }), cfg, T0 + 1000);
  assert.equal(r.state, 'UNKNOWN');
});

test('a garbage timestamp degrades to UNKNOWN instead of throwing', () => {
  const r = evaluate(sessionState({ lastRequestAt: 'not-a-date', ttlSeconds: 300 }), cfg, T0);
  assert.equal(r.state, 'UNKNOWN');
});

test('expiresAt is lastRequest + ttl', () => {
  assert.equal(at(10).expiresAt, T0 + 300_000);
});

test('formatDuration', () => {
  assert.equal(formatDuration(222), '3:42');
  assert.equal(formatDuration(5), '0:05');
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(-5), '0:00');
  assert.equal(formatDuration(3661), '1:01:01');
});

test('formatClockTime is locale-independent zero-padded local time', () => {
  const d = new Date(2026, 7, 6, 9, 7, 2);
  assert.equal(formatClockTime(d.getTime()), '09:07:02');
});
