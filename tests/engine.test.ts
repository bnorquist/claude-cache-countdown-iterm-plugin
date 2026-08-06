import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../src/config.js';
import { Engine } from '../src/engine.js';
import { MemorySink } from '../src/render/sink.js';
import { patchState, readState, listStates, deleteState } from '../src/state.js';
import { stateFile } from '../src/paths.js';
import { evaluate } from '../src/clock.js';
import { appendTranscript, assistantRecord, tmpHome, writeTranscript } from './helpers.js';

const cfg = DEFAULT_CONFIG;
const T0 = Date.parse('2026-08-06T18:00:00.000Z');

/** Fresh throwaway CLAUDE_CONFIG_DIR per test, so state files never leak between them. */
function freshSession(id: string, transcript: string, itermId = 'w0t0p0:AAA', tty = '/dev/ttys900') {
  const home = tmpHome();
  const path = writeTranscript(home, `${id}.jsonl`, transcript);
  patchState(id, { transcriptPath: path, itermSessionId: itermId, tty, projectLabel: 'proj' });
  return { home, path };
}

test('a tick pulls the deadline and TTL out of the transcript into the state file', async () => {
  const id = 'sess-a';
  freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h' }));
  const engine = new Engine(cfg, new MemorySink());

  await engine.tick(T0 + 5_000);

  const state = readState(id);
  assert.equal(state?.lastRequestAt, new Date(T0).toISOString());
  assert.equal(state?.ttlSeconds, 3600);
  assert.equal(state?.ttlConfirmed, true);
  assert.equal(evaluate(state!, cfg, T0 + 5_000).state, 'WARM');
});

test('a cache-read-only request carries the previous TTL forward instead of downgrading it', async () => {
  const id = 'sess-b';
  const { path } = freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h' }));
  const engine = new Engine(cfg, new MemorySink());
  await engine.tick(T0 + 1_000);

  appendTranscript(path, assistantRecord({ timestamp: new Date(T0 + 60_000).toISOString(), ttl: 'read-only' }));
  await engine.tick(T0 + 61_000);

  const state = readState(id);
  assert.equal(state?.ttlSeconds, 3600, 'still the 1h tier');
  assert.equal(state?.ttlConfirmed, true);
  assert.equal(state?.lastRequestAt, new Date(T0 + 60_000).toISOString(), 'deadline moved forward');
});

test('a session that has never shown a cache write assumes 5m and says so', async () => {
  const id = 'sess-c';
  freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: 'read-only' }));
  const engine = new Engine(cfg, new MemorySink());
  await engine.tick(T0 + 1_000);

  const state = readState(id);
  assert.equal(state?.ttlSeconds, 300);
  assert.equal(state?.ttlConfirmed, false, 'must be flagged as an assumption');
});

test('a subagent burst does not refresh the main session deadline', async () => {
  const id = 'sess-d';
  const { path } = freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '5m' }));
  const engine = new Engine(cfg, new MemorySink());
  await engine.tick(T0 + 1_000);

  // Ten subagent responses, all newer than the main-chain record.
  for (let i = 1; i <= 10; i++) {
    appendTranscript(
      path,
      assistantRecord({ timestamp: new Date(T0 + i * 10_000).toISOString(), ttl: '5m', sidechain: true }),
    );
  }
  await engine.tick(T0 + 200_000);

  const state = readState(id);
  assert.equal(state?.lastRequestAt, new Date(T0).toISOString(), 'deadline unmoved by sidechain work');
  assert.equal(evaluate(state!, cfg, T0 + 290_000).state, 'URGENT', 'so it correctly goes urgent');
});

test('an idle tick writes zero bytes to the tty', async () => {
  const id = 'sess-e';
  freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h' }));
  const sink = new MemorySink();
  const engine = new Engine(cfg, sink);

  const first = await engine.tick(T0 + 1_000);
  assert.equal(first.written, 1);
  const second = await engine.tick(T0 + 2_000);
  const third = await engine.tick(T0 + 3_000);
  assert.equal(second.written, 0);
  assert.equal(third.written, 0);
  assert.equal(sink.writes.length, 1, 'six sessions must not mean six writes a second');
});

test('crossing a threshold repaints exactly once', async () => {
  const id = 'sess-f';
  freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h' }));
  const sink = new MemorySink();
  const engine = new Engine(cfg, sink);

  // Offsets derived from config so tuning thresholds can't silently break this.
  const TTL = 3600;
  const atSecondsLeft = (secondsLeft: number) => T0 + (TTL - secondsLeft) * 1000;

  await engine.tick(atSecondsLeft(cfg.agingSeconds + 60)); // WARM
  await engine.tick(atSecondsLeft(cfg.agingSeconds - 1)); // AGING
  await engine.tick(atSecondsLeft(cfg.agingSeconds - 2)); // still AGING — no write
  await engine.tick(atSecondsLeft(cfg.urgentSeconds - 1)); // URGENT
  assert.equal(sink.writes.length, 3, 'WARM, AGING, URGENT — one write each');
});

test('six sessions across six tabs each get their own colour', async () => {
  const home = tmpHome();
  const sink = new MemorySink();
  for (let i = 0; i < 6; i++) {
    const id = `multi-${i}`;
    const path = writeTranscript(
      home,
      `${id}.jsonl`,
      // Staggered so they sit in different states at the same instant.
      assistantRecord({ timestamp: new Date(T0 - i * 60_000).toISOString(), ttl: '5m' }),
    );
    patchState(id, { transcriptPath: path, itermSessionId: `w0t${i}p0:S${i}`, tty: `/dev/ttys90${i}` });
  }
  const engine = new Engine(cfg, sink);
  const summary = await engine.tick(T0 + 30_000);
  assert.equal(summary.sessions, 6);
  assert.equal(new Set(sink.writes.map((w) => w.tty)).size, 6, 'one write per tab');
});

test('a vanished state file stops tracking without throwing', async () => {
  const id = 'sess-g';
  freshSession(id, assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h' }));
  const engine = new Engine(cfg, new MemorySink());
  await engine.tick(T0 + 1_000);

  deleteState(id);
  const after = await engine.tick(T0 + 2_000);
  assert.equal(after.sessions, 0);
  assert.equal(after.written, 0);
});

test('a corrupt state file is ignored rather than crashing the tick', async () => {
  tmpHome();
  writeFileSync(stateFile('broken'), '{ this is not json');
  const engine = new Engine(cfg, new MemorySink());
  const summary = await engine.tick(T0);
  assert.equal(summary.sessions, 0);
  assert.equal(listStates().length, 0);
});

test('a missing transcript leaves the session UNKNOWN and unpainted', async () => {
  const id = 'sess-h';
  const home = tmpHome();
  patchState(id, {
    transcriptPath: join(home, 'does-not-exist.jsonl'),
    itermSessionId: 'w0t0p0:X',
    tty: '/dev/ttys950',
  });
  const sink = new MemorySink();
  const engine = new Engine(cfg, sink);
  await engine.tick(T0);

  const state = readState(id);
  assert.equal(state?.lastRequestAt, null);
  assert.equal(evaluate(state!, cfg, T0).state, 'UNKNOWN');
});

test('seeding reads a large transcript from near the end and still finds the newest record', async () => {
  const id = 'sess-i';
  // ~400KB of filler ahead of the record we care about, so the 256KB seed window starts
  // mid-file and the first line it sees is a fragment.
  const filler = assistantRecord({ timestamp: new Date(T0 - 3_600_000).toISOString(), ttl: '5m' }).repeat(1500);
  freshSession(id, filler + assistantRecord({ timestamp: new Date(T0).toISOString(), ttl: '1h', uuid: 'newest' }));
  const engine = new Engine(cfg, new MemorySink());
  await engine.tick(T0 + 1_000);

  const state = readState(id);
  assert.equal(state?.lastRequestAt, new Date(T0).toISOString());
  assert.equal(state?.ttlSeconds, 3600);
});

test('cleanup', () => {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  if (dir) rmSync(dir, { recursive: true, force: true });
});
