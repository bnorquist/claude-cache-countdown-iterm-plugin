import { mkdtempSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionState } from '../src/types.js';

/**
 * Transcript records are built in code rather than checked in as .jsonl fixtures.
 * Real transcripts contain source code and customer data, and the interesting cases
 * (a sidechain record newest, a TTL switch) read more clearly as builders than as
 * opaque files.
 */
export interface RecordOpts {
  timestamp: string;
  ttl?: '1h' | '5m' | 'read-only' | 'none';
  sidechain?: boolean;
  type?: string;
  uuid?: string;
}

export function assistantRecord(opts: RecordOpts): string {
  const usage: Record<string, unknown> = { cache_read_input_tokens: 49853 };
  if (opts.ttl === '1h') {
    usage.cache_creation = { ephemeral_1h_input_tokens: 1128, ephemeral_5m_input_tokens: 0 };
  } else if (opts.ttl === '5m') {
    usage.cache_creation = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 2048 };
  } else if (opts.ttl === 'read-only') {
    usage.cache_creation = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 };
  }
  const record: Record<string, unknown> = {
    type: opts.type ?? 'assistant',
    timestamp: opts.timestamp,
    uuid: opts.uuid ?? `uuid-${opts.timestamp}`,
    isSidechain: opts.sidechain ?? false,
  };
  if (opts.ttl !== 'none') record.message = { usage };
  else record.message = {};
  return `${JSON.stringify(record)}\n`;
}

export function userRecord(timestamp: string): string {
  return `${JSON.stringify({ type: 'user', timestamp, message: { role: 'user' } })}\n`;
}

export function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cache-countdown-test-'));
  process.env.CLAUDE_CONFIG_DIR = dir;
  mkdirSync(join(dir, 'state'), { recursive: true });
  return dir;
}

export function writeTranscript(dir: string, name: string, contents: string): string {
  const path = join(dir, name);
  writeFileSync(path, contents);
  return path;
}

export function appendTranscript(path: string, contents: string): void {
  appendFileSync(path, contents);
}

export function sessionState(over: Partial<SessionState> = {}): SessionState {
  return {
    sessionId: 'sess-1',
    itermSessionId: 'w0t0p0:AAAA',
    tty: '/dev/ttys999',
    transcriptPath: null,
    projectLabel: 'proj',
    ownerPid: null,
    active: false,
    lastRequestAt: null,
    ttlSeconds: null,
    ttlConfirmed: false,
    lastGrowthAt: null,
    updatedAt: new Date(0).toISOString(),
    ...over,
  };
}

/**
 * A copy of claude-hud's own sanitize(), from src/extra-cmd.ts. Our HUD label must survive
 * it byte-for-byte — otherwise a future "let's add colour" change is silently stripped.
 */
export function claudeHudSanitize(input: string): string {
  return input
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B[@-Z\\-_]/g, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '') // C0/C1 controls
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u206A-\u206F]/g, ''); // bidi
}
