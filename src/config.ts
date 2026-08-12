import { readFileSync } from 'node:fs';
import { configFile } from './paths.js';
import type { Config } from './types.js';

export const DEFAULT_CONFIG: Config = {
  tickSeconds: 1,
  agingSeconds: 900,
  urgentSeconds: 60,
  coldRetentionSeconds: 600,
  stuckHotSeconds: 90,
  idleExitSeconds: 60,
  staleStateSeconds: 86400,
  renderTabColor: true,
  colors: {
    HOT: '#4C8FD8',
    WARM: '#3FA34D',
    AGING: '#D6A21B',
    URGENT: '#C4463C',
    COLD: '#6B6B6B',
  },
};

/**
 * Never throws. A malformed config falls back to defaults rather than taking down
 * the daemon or a hook.
 */
export function loadConfig(path: string = configFile()): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_CONFIG };
  const o = raw as Record<string, unknown>;

  const num = (key: keyof Config, min: number): number => {
    const v = o[key];
    return typeof v === 'number' && Number.isFinite(v) && v >= min
      ? v
      : (DEFAULT_CONFIG[key] as number);
  };
  const bool = (key: keyof Config): boolean => {
    const v = o[key];
    return typeof v === 'boolean' ? v : (DEFAULT_CONFIG[key] as boolean);
  };

  const colors = { ...DEFAULT_CONFIG.colors };
  if (typeof o.colors === 'object' && o.colors !== null) {
    for (const [k, v] of Object.entries(o.colors as Record<string, unknown>)) {
      if (k in colors && typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) {
        colors[k as keyof typeof colors] = v;
      }
    }
  }

  return {
    tickSeconds: num('tickSeconds', 0.1),
    agingSeconds: num('agingSeconds', 1),
    urgentSeconds: num('urgentSeconds', 1),
    coldRetentionSeconds: num('coldRetentionSeconds', 0),
    stuckHotSeconds: num('stuckHotSeconds', 1),
    idleExitSeconds: num('idleExitSeconds', 5),
    staleStateSeconds: num('staleStateSeconds', 60),
    renderTabColor: bool('renderTabColor'),
    colors,
  };
}
