import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/clock.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { parseHexColor, tabColorResetSeq, tabColorSeq } from '../src/render/iterm.js';
import { hudLabel, hudPayload, MAX_LABEL } from '../src/render/hud.js';
import { Painter, tabKey } from '../src/render/painter.js';
import { MemorySink } from '../src/render/sink.js';
import type { Reading } from '../src/types.js';
import { claudeHudSanitize, sessionState } from './helpers.js';

const cfg = DEFAULT_CONFIG;

// --- escape sequences -------------------------------------------------------

test('tab colour sequences are exact', () => {
  // Snapshotted as escaped literals so a stray control character shows up as a text diff
  // rather than as mysterious terminal behaviour.
  assert.equal(
    JSON.stringify(tabColorSeq({ r: 63, g: 163, b: 77 })),
    JSON.stringify(
      '\x1b]6;1;bg;red;brightness;63\x07' +
        '\x1b]6;1;bg;green;brightness;163\x07' +
        '\x1b]6;1;bg;blue;brightness;77\x07',
    ),
  );
  assert.equal(JSON.stringify(tabColorResetSeq()), JSON.stringify('\x1b]6;1;bg;*;default\x07'));
});

test('channel values are clamped into 0..255', () => {
  const seq = tabColorSeq({ r: -20, g: 999, b: 12.6 });
  assert.match(seq, /red;brightness;0\x07/);
  assert.match(seq, /green;brightness;255\x07/);
  assert.match(seq, /blue;brightness;13\x07/);
});

test('parseHexColor accepts both #rrggbb and rrggbb, rejects junk', () => {
  assert.deepEqual(parseHexColor('#3FA34D'), { r: 63, g: 163, b: 77 });
  assert.deepEqual(parseHexColor('3fa34d'), { r: 63, g: 163, b: 77 });
  assert.equal(parseHexColor('#fff'), null);
  assert.equal(parseHexColor('red'), null);
});

// --- HUD label --------------------------------------------------------------

function reading(over: Partial<Reading> = {}): Reading {
  return {
    state: 'WARM',
    secondsLeft: 222,
    expiresAt: new Date(2026, 7, 6, 11, 7, 42).getTime(),
    ttlSeconds: 3600,
    ttlConfirmed: true,
    unpaint: false,
    ...over,
  };
}

test('the label shows an absolute expiry, never a countdown', () => {
  const label = hudLabel(reading()) as string;
  assert.equal(label, 'cache → 11:07:42 (1h)');
  // A relative duration here would freeze and become a lie while the session is idle.
  assert.doesNotMatch(label, /3:42|left|remaining/);
});

test('label per state', () => {
  assert.equal(hudLabel(reading({ state: 'HOT' })), 'cache hot');
  assert.equal(hudLabel(reading({ state: 'COLD' })), 'cache cold');
  assert.equal(hudLabel(reading({ state: 'UNKNOWN' })), null, 'render no segment at all');
});

/**
 * The line does not repaint while idle (measured: zero invocations across 2 minutes), so any
 * marker implying live urgency would assert something false. The three draining states must
 * therefore be indistinguishable here; the tab colour is what carries urgency.
 */
test('warm, aging and urgent are indistinguishable, and carry no state marker', () => {
  const labels = (['WARM', 'AGING', 'URGENT'] as const).map((state) =>
    hudLabel(reading({ state })),
  );
  assert.equal(new Set(labels).size, 1, 'all three must render identically');
  assert.equal(labels[0], 'cache → 11:07:42 (1h)');
});

test('no emoji anywhere in any label', () => {
  const states: Array<Reading['state']> = ['HOT', 'WARM', 'AGING', 'URGENT', 'COLD'];
  for (const state of states) {
    const label = hudLabel(reading({ state })) as string;
    // Emoji and variation selectors: stale decoration is worse than none on a frozen line.
    assert.doesNotMatch(label, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u, `${state}: ${label}`);
  }
});

test('an assumed TTL is marked with a trailing question mark', () => {
  assert.match(hudLabel(reading({ ttlSeconds: 300, ttlConfirmed: false })) as string, /\(5m\?\)$/);
  assert.match(hudLabel(reading({ ttlSeconds: 300, ttlConfirmed: true })) as string, /\(5m\)$/);
  assert.match(hudLabel(reading({ ttlSeconds: null, ttlConfirmed: false })) as string, /\(\?\?\)$/);
});

test('every label fits claude-hud limits and survives its sanitizer unchanged', () => {
  const states: Array<Reading['state']> = ['HOT', 'WARM', 'AGING', 'URGENT', 'COLD'];
  for (const state of states) {
    const label = hudLabel(reading({ state })) as string;
    assert.ok(label.length <= MAX_LABEL, `${state} label too long: ${label.length}`);
    assert.doesNotMatch(label, /\x1b/, `${state} label contains an escape`);
    // claude-hud strips ANSI/OSC from --extra-cmd output; if a future change adds colour
    // here it would be silently removed, so pin the round-trip.
    assert.equal(claudeHudSanitize(label), label, `${state} label is altered by sanitize()`);
  }
});

test('hudPayload is the JSON claude-hud expects', () => {
  const payload = hudPayload(reading()) as string;
  assert.deepEqual(JSON.parse(payload), { label: 'cache → 11:07:42 (1h)' });
  assert.equal(hudPayload(reading({ state: 'UNKNOWN' })), null);
});

// --- painter ----------------------------------------------------------------

const T0 = Date.parse('2026-08-06T18:00:00.000Z');

function target(over = {}, now = T0 + 10_000) {
  const state = sessionState({
    lastRequestAt: new Date(T0).toISOString(),
    ttlSeconds: 300,
    ttlConfirmed: true,
    ...over,
  });
  return { state, reading: evaluate(state, cfg, now) };
}

test('unchanged state writes nothing on the second tick', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  const t = target();
  assert.equal(painter.paint([t]), 1, 'first tick paints');
  assert.equal(painter.paint([t]), 0, 'second tick is silent');
  assert.equal(painter.paint([t]), 0);
  // Without this, six live sessions would mean six tty writes every second, forever.
  assert.equal(sink.writes.length, 1);
});

test('a state change repaints', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  painter.paint([target({}, T0 + 10_000)]); // WARM
  const urgent = target({}, T0 + 290_000); // URGENT
  assert.equal(painter.paint([urgent]), 1);
  assert.match(sink.dataFor('/dev/ttys999'), /brightness;196/); // #C4463C red channel
});

test('splits in one tab collapse to a single key, and the most urgent one wins', () => {
  assert.equal(tabKey(sessionState({ itermSessionId: 'w1t2p0:AAA' })), 'w1t2');
  assert.equal(tabKey(sessionState({ itermSessionId: 'w1t2p3:BBB' })), 'w1t2');

  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  const warm = target({ sessionId: 'a', itermSessionId: 'w1t2p0:AAA', tty: '/dev/ttys100' }, T0 + 1000);
  const urgent = target({ sessionId: 'b', itermSessionId: 'w1t2p1:BBB', tty: '/dev/ttys101' }, T0 + 290_000);
  assert.equal(painter.paint([warm, urgent]), 1, 'one tab, one write');
  assert.equal(sink.writes[0]?.tty, '/dev/ttys101', 'the urgent session owns the tab colour');
});

test('a dead pane in a tab does not swallow the tab colour', () => {
  // The most urgent session's device has gone away. Its colour still belongs to the tab,
  // so a surviving pane in the same tab carries it — rather than the tab going unpainted.
  const sink = new MemorySink();
  const dead = '/dev/ttys101';
  sink.dead.add(dead);

  const painter = new Painter(sink, cfg);
  const warm = target({ sessionId: 'a', itermSessionId: 'w1t2p0:AAA', tty: '/dev/ttys100' }, T0 + 1000);
  const urgent = target({ sessionId: 'b', itermSessionId: 'w1t2p1:BBB', tty: dead }, T0 + 290_000);

  assert.equal(painter.paint([warm, urgent]), 1);
  assert.equal(sink.writes.at(-1)?.tty, '/dev/ttys100', 'the live pane is written to instead');
  // #D6A21B — the surviving pane's own reading, not the dead one's.
  assert.match(sink.dataFor('/dev/ttys100'), /brightness;214/);
});

test('a failed write falls through to another pane in the same tab', () => {
  // Not pre-marked dead: the sink only learns the device is gone when the write fails.
  const sink = new MemorySink();
  const failing = '/dev/ttys101';
  sink.dead.add(failing);
  sink.isDead = () => false;

  const painter = new Painter(sink, cfg);
  const warm = target({ sessionId: 'a', itermSessionId: 'w1t2p0:AAA', tty: '/dev/ttys100' }, T0 + 1000);
  const urgent = target({ sessionId: 'b', itermSessionId: 'w1t2p1:BBB', tty: failing }, T0 + 290_000);

  assert.equal(painter.paint([warm, urgent]), 1);
  assert.equal(sink.writes.at(-1)?.tty, '/dev/ttys100');
  assert.match(sink.dataFor('/dev/ttys100'), /brightness;196/, 'carrying the URGENT colour');
});

test('sessions without a tty are skipped rather than guessed at', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  assert.equal(painter.paint([target({ tty: null })]), 0);
  assert.equal(sink.writes.length, 0);
});

test('UNKNOWN and long-cold sessions emit a reset, not a colour', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  painter.paint([target({ lastRequestAt: null, ttlSeconds: null })]);
  assert.equal(sink.dataFor('/dev/ttys999'), tabColorResetSeq());
});

test('renderTabColor false disables painting entirely', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, { ...cfg, renderTabColor: false });
  assert.equal(painter.paint([target()]), 0);
});

test('clear resets the tab and forgets it, so the next paint writes again', () => {
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  const t = target();
  painter.paint([t]);
  painter.clear(t.state);
  assert.equal(sink.writes.at(-1)?.data, tabColorResetSeq());
  assert.equal(painter.paint([t]), 1);
});

test('a tty that died under one session is painted again when a new session binds it', () => {
  // macOS frees a tty name once its last fd closes and hands it to the next pane it opens.
  // A permanent "dead" mark would leave that new pane unpainted for the life of the daemon.
  // This sink behaves like TtySink: a device is only known dead after a write to it fails.
  const broken = new Set<string>();
  const sink = new MemorySink();
  const write = sink.write.bind(sink);
  sink.write = (tty, data) => {
    if (broken.has(tty)) {
      sink.dead.add(tty);
      return false;
    }
    return write(tty, data);
  };
  const painter = new Painter(sink, cfg);
  const tty = '/dev/ttys300';

  const old = target({ sessionId: 'old', ownerPid: 111, itermSessionId: 'w1t0p0:OLD', tty });
  broken.add(tty); // the old pane closed
  assert.equal(painter.paint([old]), 0);
  assert.equal(sink.isDead(tty), true);

  // Same binding again: still dead, nothing tried.
  assert.equal(painter.paint([old]), 0);
  assert.equal(sink.isDead(tty), true);

  // A new pane got the freed name, and a new session bound it.
  broken.delete(tty);
  const fresh = target({ sessionId: 'new', ownerPid: 222, itermSessionId: 'w1t3p0:NEW', tty });
  assert.equal(painter.paint([fresh]), 1, 'the new pane is painted');
  assert.equal(sink.writes.at(-1)?.tty, tty);
  assert.equal(sink.isDead(tty), false);
});

test('forget makes the next paint write the same colour again', () => {
  // The SessionEnd hook resets the tab behind the painter's back. A new session in that tab
  // whose first state matches the old one must still be written.
  const sink = new MemorySink();
  const painter = new Painter(sink, cfg);
  const first = target({ sessionId: 'a' });
  assert.equal(painter.paint([first]), 1);
  painter.forget(first.state);
  const second = target({ sessionId: 'b' });
  assert.equal(painter.paint([second]), 1);
});
