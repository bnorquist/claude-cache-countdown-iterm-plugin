import { stat } from 'node:fs/promises';
import { evaluate } from './clock.js';
import { Painter, type PaintTarget } from './render/painter.js';
import type { Sink } from './render/sink.js';
import { processAlive } from './proc.js';
import { deleteState, listStates, patchState } from './state.js';
import {
  createCursor,
  newestQualifying,
  readNew,
  TTL_ASSUMED,
  ttlFromUsage,
  type TailCursor,
} from './transcript.js';
import type { Config, SessionState } from './types.js';

/**
 * How far back to look when a session is first seen. Transcripts reach tens of megabytes,
 * so seeding from byte 0 every daemon start is wasteful; the newest assistant record is
 * almost always within the last few hundred KB.
 */
const SEED_WINDOW_BYTES = 256 * 1024;

interface Tracked {
  cursor: TailCursor;
  seeded: boolean;
}

export interface TickSummary {
  /** Live sessions after reaping. Drives the daemon's idle exit. */
  sessions: number;
  /** ttys actually written to this tick. Zero when nothing changed. */
  written: number;
  /** Abandoned state files deleted this tick. */
  reaped: number;
}

/**
 * One tick of work, extracted from the daemon so it can be driven directly by tests with
 * an injected clock and an in-memory sink — no timers, no pty.
 */
export class Engine {
  private tracked = new Map<string, Tracked>();
  private painter: Painter;
  private lastSeenIds = new Set<string>();

  constructor(
    private cfg: Config,
    sink: Sink,
  ) {
    this.painter = new Painter(sink, cfg);
  }

  async tick(now: number): Promise<TickSummary> {
    let reaped = 0;
    const states: SessionState[] = [];
    for (const state of listStates()) {
      if (this.abandoned(state, now)) {
        this.reap(state);
        reaped++;
      } else {
        states.push(state);
      }
    }
    const seen = new Set(states.map((s) => s.sessionId));

    // Sessions whose state file vanished without a SessionEnd: stop tracking them. We
    // cannot unpaint them (their tty may be gone) beyond a best-effort attempt.
    for (const id of this.lastSeenIds) {
      if (!seen.has(id)) this.tracked.delete(id);
    }
    this.lastSeenIds = seen;

    const targets: PaintTarget[] = [];
    for (const state of states) {
      const updated = await this.refresh(state, now);
      targets.push({ state: updated, reading: evaluate(updated, this.cfg, now) });
    }

    const written = this.painter.paint(targets);
    return { sessions: states.length, written, reaped };
  }

  /**
   * A state file whose session is gone. SessionEnd handles the ordinary exit; this covers
   * the terminal that was quit, crashed, or killed, which fires no hook at all.
   *
   * Left in place, such a file keeps the daemon alive forever (sessions never reaches zero),
   * collides with a live session over the reused iTerm tab index, and — worst — names a tty
   * that macOS has since handed to an unrelated pane.
   */
  private abandoned(state: SessionState, now: number): boolean {
    if (state.ownerPid !== null) return !processAlive(state.ownerPid);
    // Written before ownerPid existed, or by a hook that could not resolve the pane. Age is
    // all we have; the threshold is a day, well past any TTL we could be counting down.
    const age = now - Date.parse(state.updatedAt);
    return Number.isFinite(age) && age > this.cfg.staleStateSeconds * 1000;
  }

  /**
   * Delete the state without touching the tty. The device may now belong to another pane,
   * and a reset written there would clear a tab colour that is not ours to clear.
   */
  private reap(state: SessionState): void {
    this.painter.forget(state);
    this.tracked.delete(state.sessionId);
    this.lastSeenIds.delete(state.sessionId);
    deleteState(state.sessionId);
  }

  /** Pull any new transcript records into the session's persisted state. */
  private async refresh(state: SessionState, now: number): Promise<SessionState> {
    if (!state.transcriptPath) return state;

    let entry = this.tracked.get(state.sessionId);
    if (!entry) {
      entry = { cursor: createCursor(), seeded: false };
      this.tracked.set(state.sessionId, entry);
      await this.seek(state.transcriptPath, entry.cursor);
    }

    let result = await readNew(state.transcriptPath, entry.cursor);
    let newest = newestQualifying(result.records);

    // The seed window held no qualifying record (a long stretch of tool results, say).
    // Fall back to the whole file, once.
    if (!newest && !entry.seeded) {
      entry.cursor.offset = 0;
      entry.cursor.partial = '';
      result = await readNew(state.transcriptPath, entry.cursor);
      newest = newestQualifying(result.records);
    }
    entry.seeded = true;

    if (!newest) {
      if (result.grew && state.lastRequestAt) {
        // Growth without a qualifying record still counts as liveness for the stuck-HOT guard.
        return patchState(state.sessionId, { lastGrowthAt: new Date(now).toISOString() });
      }
      return state;
    }

    const { ttlSeconds: ttl, confirmed } = ttlFromUsage(newest.message?.usage);
    const patch: Partial<SessionState> = {
      lastRequestAt: newest.timestamp as string,
      lastGrowthAt: new Date(now).toISOString(),
    };

    if (ttl !== null) {
      patch.ttlSeconds = ttl;
      patch.ttlConfirmed = confirmed;
    } else if (state.ttlSeconds === null) {
      // Never seen a cache write for this session: assume the short tier and say so.
      patch.ttlSeconds = TTL_ASSUMED;
      patch.ttlConfirmed = false;
    }
    // else: a cache-read-only request. Carry the existing TTL forward untouched.

    if (
      patch.lastRequestAt === state.lastRequestAt &&
      patch.ttlSeconds === undefined &&
      state.lastGrowthAt !== null
    ) {
      return state;
    }
    return patchState(state.sessionId, patch);
  }

  /** Position the cursor near the end of the file before the first read. */
  private async seek(path: string, cursor: TailCursor): Promise<void> {
    try {
      const { size } = await stat(path);
      cursor.offset = Math.max(0, size - SEED_WINDOW_BYTES);
      cursor.partial = '';
    } catch {
      cursor.offset = 0;
    }
  }

  /** Clear a session's tab colour. Called on SessionEnd handling and shutdown. */
  clear(state: SessionState): void {
    this.painter.clear(state);
    this.tracked.delete(state.sessionId);
  }

  clearAll(): void {
    for (const state of listStates()) this.painter.clear(state);
  }
}
