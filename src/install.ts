import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { configFile, settingsFile, claudeDir } from './paths.js';
import { DEFAULT_CONFIG } from './config.js';

/** Absolute path to this CLI, for embedding in the statusline command. */
export function cliPath(): string {
  return new URL('./cli.js', import.meta.url).pathname;
}

/**
 * The command claude-hud should run for our segment.
 *
 * When installed as a plugin, the CLI lives under a *versioned* directory
 * (…/plugins/cache/<marketplace>/<plugin>/<version>/dist/src/cli.js). Hardcoding that path
 * means the next plugin update silently breaks the statusline segment — which is precisely
 * why claude-hud's own statusline command resolves its version with a glob. Do the same:
 * pick the highest installed version at render time.
 *
 * From a plain checkout there is no version directory, so use the absolute path directly.
 */
export function hudCommand(cli: string = cliPath(), node: string = process.execPath): string {
  // Collapse duplicate slashes first: a path assembled from a root with a trailing slash
  // (…/0.1.0//dist/src/cli.js) is still valid to the OS but silently defeats the match,
  // which would pin the version without any visible error.
  cli = cli.replace(/\/{2,}/g, '/');
  const plugin = /^(.*\/plugins\/cache\/[^/]+\/[^/]+)\/[^/]+\/(dist\/src\/cli\.js)$/.exec(cli);
  if (!plugin) return `${node} ${cli} hud`;
  const [, root, tail] = plugin;
  // Numeric sort by version component, matching claude-hud's approach (`sort -V` is not
  // portable to older macOS).
  return (
    `sh -c 'p=$(ls -d ${root}/*/${tail} 2>/dev/null ` +
    `| awk -F/ "{ n=split(\\$0,a,\\"/\\"); print a[n-3] \\"\\t\\" \\$0 }" ` +
    `| sort -t. -k1,1n -k2,2n -k3,3n | tail -1 | cut -f2-); ` +
    `[ -n "$p" ] && exec ${node} "$p" hud'`
  );
}

export function hudFlag(): string {
  return `--extra-cmd '${hudCommand()}'`;
}

export interface InstallResult {
  changed: boolean;
  message: string;
}

/**
 * Marker env var carried in every hook command we write, so uninstall can find exactly our
 * entries and nothing else. Matching on paths would break the moment the checkout moves.
 */
const HOOK_MARKER = 'CACHE_COUNTDOWN_HOOK=1';

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'] as const;

interface HookEntry {
  type: string;
  command: string;
  timeout?: number;
  async?: boolean;
}
interface HookGroup {
  matcher?: string;
  hooks: HookEntry[];
}

function hookGroupFor(event: string): HookGroup {
  return {
    hooks: [
      {
        type: 'command',
        command: `${HOOK_MARKER} ${process.execPath} ${cliPath()} hook ${event}`,
        timeout: 5,
        // Fire-and-forget: a cache indicator must never add latency to a turn, and must
        // never be able to fail a session start.
        async: true,
      },
    ],
  };
}

function isOurs(group: HookGroup): boolean {
  return (group.hooks ?? []).some((h) => typeof h.command === 'string' && h.command.includes(HOOK_MARKER));
}

/**
 * Register the four hooks that make this start automatically, once per session.
 *
 * Strictly additive per event. Real settings.json files already have entries on
 * SessionStart / UserPromptSubmit / SessionEnd — including security hooks — so we append a
 * new group to each array and never touch, reorder, or replace what is already there.
 */
export function installHooks(settingsPath: string = settingsFile()): InstallResult {
  if (!existsSync(settingsPath)) {
    return { changed: false, message: `no settings.json at ${settingsPath}; cannot register hooks` };
  }
  const original = readFileSync(settingsPath, 'utf8');
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(original) as Record<string, unknown>;
  } catch {
    return { changed: false, message: 'settings.json is not valid JSON; refusing to touch it' };
  }

  const hooks = (settings.hooks ?? {}) as Record<string, HookGroup[]>;
  let added = 0;
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as HookGroup[]) : [];
    if (groups.some(isOurs)) continue; // already registered
    groups.push(hookGroupFor(event));
    hooks[event] = groups;
    added++;
  }
  if (added === 0) return { changed: false, message: 'hooks already registered; left as-is' };

  settings.hooks = hooks;
  copyFileSync(settingsPath, `${settingsPath}.cache-countdown.bak`);
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return {
    changed: true,
    message: `registered ${added} hook(s): ${HOOK_EVENTS.join(', ')} (backup at ${settingsPath}.cache-countdown.bak)`,
  };
}

export function uninstallHooks(settingsPath: string = settingsFile()): InstallResult {
  if (!existsSync(settingsPath)) return { changed: false, message: 'no settings.json' };
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  const hooks = (settings.hooks ?? {}) as Record<string, HookGroup[]>;
  let removed = 0;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((g) => !isOurs(g));
    removed += groups.length - kept.length;
    // Drop the key entirely if we were the only entry, so we leave no empty arrays behind.
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  if (removed === 0) return { changed: false, message: 'no cache-countdown hooks found' };
  settings.hooks = hooks;
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return { changed: true, message: `removed ${removed} hook(s)` };
}

/**
 * Append claude-hud's --extra-cmd flag to the existing statusline command.
 *
 * Deliberately additive and idempotent: users have hand-tuned statusline commands (the
 * one this was built against is a 400-character bash -c invocation), and rewriting it
 * would be a worse outcome than skipping the HUD integration entirely.
 */
export function installStatusline(settingsPath: string = settingsFile()): InstallResult {
  if (!existsSync(settingsPath)) {
    return { changed: false, message: `no settings.json at ${settingsPath}; skipped HUD wiring` };
  }

  const original = readFileSync(settingsPath, 'utf8');
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(original) as Record<string, unknown>;
  } catch {
    return { changed: false, message: 'settings.json is not valid JSON; refusing to touch it' };
  }

  const statusLine = settings.statusLine as { type?: string; command?: string } | undefined;
  if (!statusLine || typeof statusLine.command !== 'string') {
    return { changed: false, message: 'no statusLine.command configured; skipped HUD wiring' };
  }
  if (!statusLine.command.includes('claude-hud')) {
    return {
      changed: false,
      message: 'statusline does not appear to be claude-hud; skipped HUD wiring',
    };
  }
  if (statusLine.command.includes('--extra-cmd')) {
    return { changed: false, message: 'statusline already has --extra-cmd; left as-is' };
  }

  copyFileSync(settingsPath, `${settingsPath}.cache-countdown.bak`);
  statusLine.command = `${statusLine.command} ${hudFlag()}`;
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return {
    changed: true,
    message: `added --extra-cmd to statusline (backup at ${settingsPath}.cache-countdown.bak)`,
  };
}

export function uninstallStatusline(settingsPath: string = settingsFile()): InstallResult {
  if (!existsSync(settingsPath)) return { changed: false, message: 'no settings.json' };
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
  const statusLine = settings.statusLine as { command?: string } | undefined;
  if (!statusLine || typeof statusLine.command !== 'string') {
    return { changed: false, message: 'no statusLine.command' };
  }
  const stripped = statusLine.command
    .replace(/\s*--extra-cmd(=|\s+)'[^']*cli\.js hud'/g, '')
    .replace(/\s*--extra-cmd(=|\s+)\S*cli\.js hud/g, '');
  if (stripped === statusLine.command) {
    return { changed: false, message: 'no cache-countdown --extra-cmd found' };
  }
  statusLine.command = stripped;
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  return { changed: true, message: 'removed --extra-cmd from statusline' };
}

export function writeDefaultConfig(path: string = configFile()): InstallResult {
  if (existsSync(path)) return { changed: false, message: `config already exists at ${path}` };
  mkdirSync(claudeDir(), { recursive: true });
  writeFileSync(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  return { changed: true, message: `wrote default config to ${path}` };
}
