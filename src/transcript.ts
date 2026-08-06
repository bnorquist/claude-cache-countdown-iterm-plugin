import { open, stat } from 'node:fs/promises';

export const TTL_1H = 3600;
export const TTL_5M = 300;
/** Used only when a session has never shown a cache_creation we can read. */
export const TTL_ASSUMED = 300;

export interface TailCursor {
  offset: number;
  /** A trailing incomplete line, held until the rest of it is appended. */
  partial: string;
}

export interface TailResult {
  /** Parsed objects from newly appended complete lines, in file order. */
  records: TranscriptRecord[];
  /** True when the file grew since the last read. Backs the stuck-HOT guard. */
  grew: boolean;
  /** True when the file shrank/rotated and the cursor was reset. */
  reseeked: boolean;
}

export interface TranscriptRecord {
  type?: string;
  timestamp?: string;
  isSidechain?: boolean;
  uuid?: string;
  message?: { usage?: Usage };
}

export interface Usage {
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: {
    ephemeral_1h_input_tokens?: number;
    ephemeral_5m_input_tokens?: number;
  };
}

export function createCursor(): TailCursor {
  return { offset: 0, partial: '' };
}

/**
 * Read only the bytes appended since the last call. Transcripts reach tens of megabytes,
 * so a full re-read per tick is not viable.
 *
 * Never throws: a missing file, a truncated final line, or an unparseable line all degrade
 * quietly. A daemon that dies on a half-flushed JSON line is worse than one that waits a tick.
 */
export async function readNew(path: string, cursor: TailCursor): Promise<TailResult> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    return { records: [], grew: false, reseeked: false };
  }

  let reseeked = false;
  if (size < cursor.offset) {
    // Rotated or truncated: start over rather than reading from a stale offset.
    cursor.offset = 0;
    cursor.partial = '';
    reseeked = true;
  }
  if (size === cursor.offset) return { records: [], grew: false, reseeked };

  const length = size - cursor.offset;
  const buf = Buffer.allocUnsafe(length);
  let bytesRead = 0;
  try {
    const fh = await open(path, 'r');
    try {
      ({ bytesRead } = await fh.read(buf, 0, length, cursor.offset));
    } finally {
      await fh.close();
    }
  } catch {
    return { records: [], grew: false, reseeked };
  }

  cursor.offset += bytesRead;
  const text = cursor.partial + buf.subarray(0, bytesRead).toString('utf8');
  const lines = text.split('\n');
  // The final element is either '' (the chunk ended on a newline) or an incomplete line.
  cursor.partial = lines.pop() ?? '';

  const records: TranscriptRecord[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'object' && parsed !== null) records.push(parsed as TranscriptRecord);
    } catch {
      // A partially flushed or corrupt line. Skip it; later records still count.
    }
  }

  return { records, grew: bytesRead > 0, reseeked };
}

/**
 * A record refreshes the main session's cache only if it is an assistant response on the
 * main chain with usage attached.
 *
 * The isSidechain exclusion is load-bearing: subagent requests are logged into the same
 * file but run against their own cache prefixes, so counting them reports a warm cache
 * that does not exist.
 */
export function qualifies(r: TranscriptRecord): boolean {
  return r.type === 'assistant' && r.isSidechain !== true && !!r.message?.usage && !!r.timestamp;
}

/** Newest qualifying record by timestamp, not by file position. */
export function newestQualifying(records: TranscriptRecord[]): TranscriptRecord | null {
  let best: TranscriptRecord | null = null;
  let bestMs = -Infinity;
  for (const r of records) {
    if (!qualifies(r)) continue;
    const ms = Date.parse(r.timestamp as string);
    if (!Number.isFinite(ms)) continue;
    if (ms >= bestMs) {
      bestMs = ms;
      best = r;
    }
  }
  return best;
}

export interface TtlReading {
  ttlSeconds: number | null;
  /**
   * False when the tier is ambiguous. Surfaces as a trailing `?` in the HUD rather than
   * silently presenting a guess as fact.
   */
  confirmed: boolean;
}

/**
 * Read the TTL tier straight from the request that wrote the cache.
 *
 * The tier is a per-request policy — measured across 11,530 assistant records in 88 local
 * transcripts, exactly one counter is ever nonzero (all 1h here; 5m appears under usage
 * overage). 12 of those records had neither counter set: pure cache reads, which return
 * null so the caller carries the session's previous tier forward.
 *
 * Mixed is nonetheless representable — a request may carry up to 4 cache breakpoints, and
 * nothing forbids different TTLs among them. It was never observed, so handling it costs
 * nothing; we take the **shortest** tier (the earliest thing to lapse) and mark the reading
 * unconfirmed. No single deadline is truthful when a prefix expires in pieces: the shortest
 * warns early rather than late, and the flag admits the imprecision.
 */
export function ttlFromUsage(usage: Usage | undefined): TtlReading {
  const c = usage?.cache_creation;
  if (!c) return { ttlSeconds: null, confirmed: false };
  const has1h = (c.ephemeral_1h_input_tokens ?? 0) > 0;
  const has5m = (c.ephemeral_5m_input_tokens ?? 0) > 0;
  if (has1h && has5m) return { ttlSeconds: TTL_5M, confirmed: false };
  if (has1h) return { ttlSeconds: TTL_1H, confirmed: true };
  if (has5m) return { ttlSeconds: TTL_5M, confirmed: true };
  return { ttlSeconds: null, confirmed: false };
}
