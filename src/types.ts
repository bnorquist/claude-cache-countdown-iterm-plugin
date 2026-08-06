/** Cache lifecycle state for one session. UNKNOWN means "we have no deadline yet" — never painted. */
export type CacheState = 'UNKNOWN' | 'HOT' | 'WARM' | 'AGING' | 'URGENT' | 'COLD';

/**
 * Persisted per-session state, at ~/.claude/state/cache-timer-<sessionId>.json
 *
 * Hooks own: itermSessionId, tty, projectLabel, active.
 * The daemon owns: lastRequestAt, ttlSeconds, ttlConfirmed, lastGrowthAt.
 */
export interface SessionState {
  sessionId: string;
  itermSessionId: string | null;
  tty: string | null;
  transcriptPath: string | null;
  projectLabel: string;
  /** A request is in flight (set by UserPromptSubmit, cleared by Stop). Advisory — see stuckHotSeconds. */
  active: boolean;
  /** ISO timestamp of the newest qualifying assistant record. The cache-write moment. */
  lastRequestAt: string | null;
  ttlSeconds: number | null;
  /** False when the TTL was assumed rather than read from usage.cache_creation. */
  ttlConfirmed: boolean;
  /** ISO timestamp of when the daemon last saw the transcript grow. Backs the stuck-HOT guard. */
  lastGrowthAt: string | null;
  updatedAt: string;
}

export interface Config {
  tickSeconds: number;
  agingSeconds: number;
  urgentSeconds: number;
  coldRetentionSeconds: number;
  stuckHotSeconds: number;
  idleExitSeconds: number;
  renderTabColor: boolean;
  colors: Record<Exclude<CacheState, 'UNKNOWN'>, string>;
}

export interface Reading {
  state: CacheState;
  /** Seconds until expiry; 0 once expired. Meaningless for HOT and UNKNOWN. */
  secondsLeft: number;
  /** Epoch ms of expiry, or null when unknown. */
  expiresAt: number | null;
  ttlSeconds: number | null;
  ttlConfirmed: boolean;
  /** True when this session should have its tab colour cleared (unknown, or cold past retention). */
  unpaint: boolean;
}
