import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionIdFromStateFilename, stateDir, stateFile } from './paths.js';
import type { SessionState } from './types.js';

export function emptyState(sessionId: string): SessionState {
  return {
    sessionId,
    itermSessionId: null,
    tty: null,
    transcriptPath: null,
    projectLabel: '',
    ownerPid: null,
    active: false,
    lastRequestAt: null,
    ttlSeconds: null,
    ttlConfirmed: false,
    lastGrowthAt: null,
    updatedAt: new Date(0).toISOString(),
  };
}

export function readState(sessionId: string): SessionState | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(stateFile(sessionId), 'utf8'));
    if (typeof raw !== 'object' || raw === null) return null;
    // Merge over defaults so a state file written by an older version stays usable.
    return { ...emptyState(sessionId), ...(raw as Partial<SessionState>), sessionId };
  } catch {
    return null;
  }
}

/**
 * Atomic write: temp file then rename, so a reader (the HUD command runs on every
 * statusline repaint) never observes a half-written file.
 */
export function writeState(state: SessionState): void {
  mkdirSync(stateDir(), { recursive: true });
  const target = stateFile(state.sessionId);
  const tmp = `${target}.${process.pid}.tmp`;
  const payload = JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2);
  writeFileSync(tmp, payload, { mode: 0o600 });
  renameSync(tmp, target);
}

/** Read-modify-write. Creates the state if absent. */
export function patchState(sessionId: string, patch: Partial<SessionState>): SessionState {
  const current = readState(sessionId) ?? emptyState(sessionId);
  const next = { ...current, ...patch, sessionId };
  writeState(next);
  return next;
}

export function deleteState(sessionId: string): void {
  try {
    unlinkSync(stateFile(sessionId));
  } catch {
    /* already gone */
  }
}

export function listStates(): SessionState[] {
  let names: string[];
  try {
    names = readdirSync(stateDir());
  } catch {
    return [];
  }
  const out: SessionState[] = [];
  for (const name of names) {
    if (name.endsWith('.tmp')) continue;
    const id = sessionIdFromStateFilename(name);
    if (!id) continue;
    const s = readState(id);
    if (s) out.push(s);
  }
  return out;
}

/** Only used by tests and `doctor`, to show where state lives. */
export function stateDirPath(): string {
  return join(stateDir());
}
