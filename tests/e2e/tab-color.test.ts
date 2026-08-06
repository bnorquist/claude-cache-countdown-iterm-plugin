import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DEFAULT_CONFIG } from '../../src/config.js';
import { Engine } from '../../src/engine.js';
import { parseHexColor, tabColorResetSeq, tabColorSeq } from '../../src/render/iterm.js';
import { TtySink } from '../../src/render/sink.js';
import { patchState } from '../../src/state.js';
import { assistantRecord, tmpHome, writeTranscript } from '../helpers.js';

/**
 * End-to-end against a real iTerm2. Skipped unless ITERM_E2E=1, and impossible in CI:
 * there is no GUI iTerm2 on a runner.
 *
 * Deliberately does NOT drive real Claude Code. Sessions are synthesized by writing a
 * state file and a transcript with chosen timestamps, which costs no tokens and allows
 * instant time travel — to test URGENT, backdate lastRequestAt by 3540s.
 */
const enabled = process.env.ITERM_E2E === '1' && process.platform === 'darwin';

function osa(script: string): string {
  return execFileSync('osascript', ['-e', script], { encoding: 'utf8' }).trim();
}

/** Sessions enumerated with their ttys. Never `current session` — that follows focus. */
function enumerateSessions(): Array<{ tty: string; name: string }> {
  const raw = osa(`
    set out to ""
    tell application "iTerm2"
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            set out to out & (tty of s) & "\\t" & (name of s) & linefeed
          end repeat
        end repeat
      end repeat
    end tell
    return out`);
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [tty = '', name = ''] = line.split('\t');
      return { tty, name };
    });
}

function createWindow(): { tty: string } {
  // `exec cat` holds the pane open without a shell prompt redrawing over anything.
  const tty = osa(`
    tell application "iTerm2"
      set w to (create window with default profile)
      tell current session of current tab of w to write text "exec cat"
      delay 0.4
      return tty of current session of current tab of w
    end tell`);
  return { tty };
}

/** Close only the window we created, identified by its tty. */
function closeWindowByTty(tty: string): void {
  osa(`
    tell application "iTerm2"
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            if (tty of s) is "${tty}" then
              close w
              return "closed"
            end if
          end repeat
        end repeat
      end repeat
    end tell
    return "not found"`);
}

test('a synthesized session paints and unpaints a real pane', { skip: !enabled }, async () => {
  const { tty } = createWindow();
  try {
    assert.ok(
      enumerateSessions().some((s) => s.tty === tty),
      'the new pane is addressable by tty',
    );

    const sink = new TtySink();
    const warm = parseHexColor(DEFAULT_CONFIG.colors.WARM);
    assert.ok(sink.write(tty, tabColorSeq(warm!)), 'escape sequence accepted by a real pty');
    assert.equal(sink.isDead(tty), false);

    assert.ok(sink.write(tty, tabColorResetSeq()), 'reset accepted');
    sink.closeAll();
  } finally {
    closeWindowByTty(tty);
  }
});

test('the engine drives a real pane through every threshold', { skip: !enabled }, async () => {
  const { tty } = createWindow();
  try {
    const home = tmpHome();
    const now = Date.now();
    const path = writeTranscript(
      home,
      'e2e.jsonl',
      assistantRecord({ timestamp: new Date(now).toISOString(), ttl: '5m' }),
    );
    patchState('e2e', { transcriptPath: path, itermSessionId: 'w9t9p0:E2E', tty });

    const sink = new TtySink();
    const engine = new Engine(DEFAULT_CONFIG, sink);

    // Time travel rather than waiting five minutes.
    const warm = await engine.tick(now + 10_000);
    const aging = await engine.tick(now + 200_000);
    const urgent = await engine.tick(now + 280_000);
    const cold = await engine.tick(now + 400_000);

    assert.equal(warm.written, 1, 'WARM painted');
    assert.equal(aging.written, 1, 'AGING repainted');
    assert.equal(urgent.written, 1, 'URGENT repainted');
    assert.equal(cold.written, 1, 'COLD repainted');

    // Idle tick after a state change must be silent even against a real device.
    assert.equal((await engine.tick(now + 401_000)).written, 0);

    engine.clearAll();
    sink.closeAll();
  } finally {
    closeWindowByTty(tty);
  }
});

test('a closed pane unbinds instead of killing the daemon', { skip: !enabled }, async () => {
  const { tty } = createWindow();
  const home = tmpHome();
  const now = Date.now();
  const path = writeTranscript(
    home,
    'gone.jsonl',
    assistantRecord({ timestamp: new Date(now).toISOString(), ttl: '1h' }),
  );
  patchState('gone', { transcriptPath: path, itermSessionId: 'w9t8p0:GONE', tty });

  const sink = new TtySink();
  const engine = new Engine(DEFAULT_CONFIG, sink);
  await engine.tick(now + 1_000);

  closeWindowByTty(tty);
  await new Promise((r) => setTimeout(r, 800));

  // The tick must complete; the write may fail, and that is the point.
  const after = await engine.tick(now + 2_000);
  assert.equal(after.sessions, 1, 'still tracked, just unpaintable');
  sink.closeAll();
});
