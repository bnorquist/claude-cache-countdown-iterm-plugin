import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock, releaseLock } from '../src/daemon.js';
import { parseHookInput, ttyFromAncestors } from '../src/hooks.js';
import {
  hudLauncherScript,
  withHudAllowEnv,
  withHudFlag,
  writeHudLauncher,
  installHooks,
  installStatusline,
  uninstallHooks,
  uninstallStatusline,
  writeDefaultConfig,
} from '../src/install.js';
import { patchState, readState } from '../src/state.js';
import { pidFile } from '../src/paths.js';
import { tmpHome } from './helpers.js';

// --- hook input -------------------------------------------------------------

test('hook input parsing survives anything Claude Code might hand us', () => {
  assert.deepEqual(parseHookInput('{"session_id":"abc"}'), { session_id: 'abc' });
  // A hook that throws on bad stdin becomes visible noise inside the user's session.
  assert.deepEqual(parseHookInput(''), {});
  assert.deepEqual(parseHookInput('not json'), {});
  assert.deepEqual(parseHookInput('null'), {});
  assert.deepEqual(parseHookInput('[1,2]'), [1, 2] as never);
});

test('tty detection returns a real device or null, never a guess', () => {
  const tty = ttyFromAncestors();
  if (tty !== null) {
    assert.match(tty, /^\/dev\/(tty|pts)/);
  }
  // A pid that cannot have a tty must not produce one.
  assert.equal(ttyFromAncestors(1, 1), null);
});

// --- state ------------------------------------------------------------------

test('state round-trips and patches merge', () => {
  tmpHome();
  patchState('s1', { tty: '/dev/ttys1', projectLabel: 'proj' });
  patchState('s1', { active: true });
  const state = readState('s1');
  assert.equal(state?.tty, '/dev/ttys1', 'earlier fields survive a later patch');
  assert.equal(state?.active, true);
  assert.equal(state?.projectLabel, 'proj');
});

test('a state file written by an older version still loads', () => {
  const home = tmpHome();
  writeFileSync(
    join(home, 'state', 'cache-timer-old.json'),
    JSON.stringify({ sessionId: 'old', tty: '/dev/ttys2' }),
  );
  const state = readState('old');
  assert.equal(state?.tty, '/dev/ttys2');
  assert.equal(state?.ttlSeconds, null, 'missing fields fall back to defaults');
});

// --- daemon lock ------------------------------------------------------------

test('the pidfile admits one daemon and reclaims a stale one', () => {
  tmpHome();
  assert.equal(acquireLock(), true, 'first acquire wins');

  // A live holder blocks a second daemon.
  writeFileSync(pidFile(), String(process.pid === 1 ? 2 : process.pid));
  // Our own pid is treated as reclaimable (same process re-acquiring), so simulate a
  // *different* live process using pid 1, which always exists.
  writeFileSync(pidFile(), '1');
  assert.equal(acquireLock(), false, 'a live holder blocks');

  // A dead pid must not block forever — this is the SIGKILL-leftover case.
  writeFileSync(pidFile(), '999999');
  assert.equal(acquireLock(), true, 'stale pidfile is reclaimed');
  releaseLock();
});

// --- installer --------------------------------------------------------------

const HUD_COMMAND =
  'bash -c \'cols=$(stty size </dev/tty); exec "/opt/homebrew/bin/node" "${plugin_dir}dist/index.js"\' # claude-hud';

function settingsAt(home: string, body: unknown): string {
  const path = join(home, 'settings.json');
  writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
  return path;
}

/**
 * The bug this pins: claude-hud's installer produces `bash -c '…'`, and appending the flag
 * after the closing quote hands it to bash as $0 instead of to claude-hud. The segment then
 * never appears, with no error anywhere. Verified against the real statusline before the fix.
 */
test('the flag is spliced inside a bash -c wrapper, not appended after it', () => {
  const wrapped = `bash -c 'exec "/opt/homebrew/bin/node" "\${plugin_dir}dist/index.js"'`;
  const result = withHudFlag(wrapped, '/home/me/.claude/cache-countdown-hud.sh');
  assert.match(result, /index\.js" --extra-cmd "\/home\/me\/\.claude\/cache-countdown-hud\.sh"'$/);
  assert.doesNotMatch(result, /'\s+--extra-cmd/, 'must not sit outside the quoted script');
  // Single quotes cannot nest inside a single-quoted shell string.
  assert.doesNotMatch(result, /--extra-cmd '/);
});

test('an unwrapped command just gets the flag appended', () => {
  const result = withHudFlag('node /opt/hud/index.js', '/home/me/.claude/cache-countdown-hud.sh');
  assert.equal(result, "node /opt/hud/index.js --extra-cmd '/home/me/.claude/cache-countdown-hud.sh'");
});

test('trailing whitespace after the closing quote is preserved', () => {
  assert.match(withHudFlag("bash -c 'x' ", '/l.sh'), /--extra-cmd "\/l\.sh"' $/);
});

test('installing appends --extra-cmd and preserves the existing command verbatim', () => {
  const home = tmpHome();
  const path = settingsAt(home, { statusLine: { type: 'command', command: HUD_COMMAND } });

  const result = installStatusline(path);
  assert.equal(result.changed, true);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { statusLine: { command: string } };
  assert.match(after.statusLine.command, /--extra-cmd/);
  assert.match(after.statusLine.command, /CLAUDE_HUD_ALLOW_EXTRA_CMD=1/);
  // A hand-tuned statusline is the user's; we only add to it. The two things we add are the
  // flag and the gate that makes the flag do anything — stripping both must give it back whole.
  assert.equal(uninstallStatusline(path).changed, true);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).statusLine.command, HUD_COMMAND);
  assert.ok(readFileSync(`${path}.cache-countdown.bak`, 'utf8').includes('claude-hud'));
});

/**
 * The bug this pins: claude-hud 0.7.0 put --extra-cmd behind CLAUDE_HUD_ALLOW_EXTRA_CMD, so an
 * install done before that upgrade leaves a flag claude-hud parses and then discards. Nothing
 * errors — the statusline just renders without our segment — so install has to repair it rather
 * than report "already wired" and skip.
 */
test('an install predating the env gate gets the gate added, not skipped', () => {
  const home = tmpHome();
  const stale = withHudFlag(HUD_COMMAND, '/home/me/.claude/cache-countdown-hud.sh');
  assert.doesNotMatch(stale, /CLAUDE_HUD_ALLOW_EXTRA_CMD/, 'precondition: gate is absent');
  const path = settingsAt(home, { statusLine: { type: 'command', command: stale } });

  const result = installStatusline(path);
  assert.equal(result.changed, true);
  assert.match(result.message, /CLAUDE_HUD_ALLOW_EXTRA_CMD/);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { statusLine: { command: string } };
  // The gate must land inside the bash -c script, where the flag is — a leading assignment
  // outside the wrapper would set it for nothing.
  assert.match(after.statusLine.command, /bash -c 'export CLAUDE_HUD_ALLOW_EXTRA_CMD=1; /);
  assert.equal(after.statusLine.command.match(/--extra-cmd/g)?.length, 1, 'flag not duplicated');
});

test('the gate is set once, inside the bash -c wrapper', () => {
  assert.equal(
    withHudAllowEnv("bash -c 'exec node hud.js'"),
    "bash -c 'export CLAUDE_HUD_ALLOW_EXTRA_CMD=1; exec node hud.js'"
  );
  // Idempotent: a second pass must not stack a second export.
  const once = withHudAllowEnv("bash -c 'exec node hud.js'");
  assert.equal(withHudAllowEnv(once), once);
  // Outside a bash -c wrapper an assignment prefix does the same job.
  assert.equal(withHudAllowEnv('node hud.js'), 'CLAUDE_HUD_ALLOW_EXTRA_CMD=1 node hud.js');
});

test('installing twice changes nothing the second time', () => {
  const home = tmpHome();
  const path = settingsAt(home, { statusLine: { type: 'command', command: HUD_COMMAND } });
  installStatusline(path);
  const afterFirst = readFileSync(path, 'utf8');
  const second = installStatusline(path);
  assert.equal(second.changed, false);
  assert.equal(readFileSync(path, 'utf8'), afterFirst);
});

test('uninstall restores the original command exactly', () => {
  const home = tmpHome();
  const path = settingsAt(home, { statusLine: { type: 'command', command: HUD_COMMAND } });
  installStatusline(path);
  const result = uninstallStatusline(path);
  assert.equal(result.changed, true);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { statusLine: { command: string } };
  assert.equal(after.statusLine.command, HUD_COMMAND);
});

test('a non-claude-hud statusline is left alone', () => {
  const home = tmpHome();
  const path = settingsAt(home, { statusLine: { type: 'command', command: 'my-own-statusline' } });
  const result = installStatusline(path);
  assert.equal(result.changed, false);
  assert.match(result.message, /claude-hud/);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).statusLine.command, 'my-own-statusline');
});

test('missing settings, no statusline, and invalid JSON are all skipped safely', () => {
  const home = tmpHome();
  assert.equal(installStatusline(join(home, 'nope.json')).changed, false);

  const noStatus = settingsAt(home, { model: 'opus' });
  assert.equal(installStatusline(noStatus).changed, false);

  const broken = join(home, 'broken.json');
  writeFileSync(broken, '{ nope');
  const result = installStatusline(broken);
  assert.equal(result.changed, false);
  assert.match(result.message, /refusing/);
  assert.equal(readFileSync(broken, 'utf8'), '{ nope', 'left byte-identical');
});

// --- hook registration ------------------------------------------------------

/**
 * Shaped after a real settings.json: three of the four events we register already have
 * entries, one of them a security hook. Clobbering that would be far worse than having no
 * cache indicator.
 */
const REAL_WORLD_HOOKS = {
  SessionStart: [
    { hooks: [{ type: 'command', command: 'CLAUDE_HOOK_TYPE=SessionStart /usr/bin/python3 ~/.claude/hooks/stream.py', timeout: 3, async: true }] },
  ],
  UserPromptSubmit: [
    { matcher: '.*', hooks: [{ type: 'command', command: '/usr/local/bin/genai-protect-claudecode-hook.sh', timeout: 5 }] },
  ],
  SessionEnd: [
    { hooks: [{ type: 'command', command: 'CLAUDE_HOOK_TYPE=SessionEnd /usr/bin/python3 ~/.claude/hooks/stream.py', timeout: 3, async: true }] },
  ],
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'audit.sh' }] }],
};

test('registering hooks appends and never disturbs existing entries', () => {
  const home = tmpHome();
  const path = settingsAt(home, { hooks: structuredClone(REAL_WORLD_HOOKS), model: 'opus' });

  const result = installHooks(path);
  assert.equal(result.changed, true);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { hooks: Record<string, unknown[]> };

  // Every pre-existing group survives, byte-identical, and still comes first.
  for (const [event, groups] of Object.entries(REAL_WORLD_HOOKS)) {
    assert.deepEqual(after.hooks[event]?.[0], groups[0], `${event}: existing hook was altered`);
  }
  assert.deepEqual(after.hooks.PreToolUse, REAL_WORLD_HOOKS.PreToolUse, 'unrelated events untouched');

  // The security hook on UserPromptSubmit specifically must still be there.
  assert.equal(
    JSON.stringify(after.hooks.UserPromptSubmit).includes('genai-protect'),
    true,
    'the security hook was clobbered',
  );

  // And all four of ours are registered.
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']) {
    assert.match(JSON.stringify(after.hooks[event]), /CACHE_COUNTDOWN_HOOK=1/, `${event} not registered`);
    assert.match(JSON.stringify(after.hooks[event]), new RegExp(`hook ${event}`), `${event} wrong command`);
  }
  assert.equal(after.hooks.SessionStart?.length, 2, 'appended, not replaced');
});

test('registering hooks twice is a no-op', () => {
  const home = tmpHome();
  const path = settingsAt(home, { hooks: structuredClone(REAL_WORLD_HOOKS) });
  installHooks(path);
  const afterFirst = readFileSync(path, 'utf8');
  assert.equal(installHooks(path).changed, false);
  assert.equal(readFileSync(path, 'utf8'), afterFirst);
});

test('hooks register into a settings.json with no hooks key at all', () => {
  const home = tmpHome();
  const path = settingsAt(home, { model: 'opus' });
  assert.equal(installHooks(path).changed, true);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { hooks: Record<string, unknown[]> };
  assert.equal(Object.keys(after.hooks).length, 4);
});

test('uninstalling hooks removes only ours and leaves no empty arrays', () => {
  const home = tmpHome();
  const path = settingsAt(home, { hooks: structuredClone(REAL_WORLD_HOOKS) });
  installHooks(path);

  const result = uninstallHooks(path);
  assert.equal(result.changed, true);
  const after = JSON.parse(readFileSync(path, 'utf8')) as { hooks: Record<string, unknown[]> };
  assert.deepEqual(after.hooks, REAL_WORLD_HOOKS, 'settings restored to exactly its prior state');
  assert.equal('Stop' in after.hooks, false, 'the Stop key we created is removed, not left empty');
});

test('hooks are async with a timeout, so they can never stall or fail a turn', () => {
  const home = tmpHome();
  const path = settingsAt(home, {});
  installHooks(path);
  const after = JSON.parse(readFileSync(path, 'utf8')) as {
    hooks: Record<string, Array<{ hooks: Array<{ async?: boolean; timeout?: number }> }>>;
  };
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']) {
    const entry = after.hooks[event]?.[0]?.hooks?.[0];
    assert.equal(entry?.async, true, `${event} must be async`);
    assert.ok((entry?.timeout ?? 0) > 0, `${event} must have a timeout`);
  }
});

test('invalid or missing settings are refused rather than half-written', () => {
  const home = tmpHome();
  const broken = join(home, 'broken.json');
  writeFileSync(broken, '{ nope');
  assert.equal(installHooks(broken).changed, false);
  assert.equal(readFileSync(broken, 'utf8'), '{ nope');
  assert.equal(installHooks(join(home, 'absent.json')).changed, false);
});

test('default config is written once and never overwritten', () => {
  const home = tmpHome();
  const path = join(home, 'cache-countdown.json');
  assert.equal(writeDefaultConfig(path).changed, true);
  writeFileSync(path, '{"tickSeconds": 5}');
  assert.equal(writeDefaultConfig(path).changed, false);
  assert.equal(readFileSync(path, 'utf8'), '{"tickSeconds": 5}', 'user edits survive');
});

// --- statusline launcher ----------------------------------------------------

test('a plain checkout bakes in the absolute CLI path', () => {
  const script = hudLauncherScript('/Users/me/code/thing/dist/src/cli.js');
  assert.match(script, /^CLI="\/Users\/me\/code\/thing\/dist\/src\/cli\.js"$/m);
  assert.doesNotMatch(script, /ls -d/, 'no version globbing needed for a checkout');
});

/**
 * The plugin route puts the CLI under a versioned directory, so a baked-in path breaks on
 * the next plugin update. The launcher must resolve the version when it runs.
 */
test('a plugin install resolves its version at run time, not install time', () => {
  const script = hudLauncherScript(
    '/Users/me/.claude/plugins/cache/ccci/claude-cache-countdown-iterm/0.1.0/dist/src/cli.js',
  );
  assert.doesNotMatch(script, /0\.1\.0/, 'must not pin the installed version');
  assert.match(script, /plugins\/cache\/ccci\/claude-cache-countdown-iterm\/\*\/dist\/src\/cli\.js/);
  assert.match(script, /sort -t\. -k1,1n/, 'numeric version sort, not the non-portable sort -V');
});

test('a doubled slash in the plugin path does not silently pin the version', () => {
  // Found against a real install: the path was assembled from a root with a trailing
  // slash, producing …/0.1.0//dist/src/cli.js, which the OS accepts but the matcher missed.
  const script = hudLauncherScript('/Users/me/.claude/plugins/cache/mkt/ccci/0.1.0//dist/src/cli.js');
  assert.match(script, /ls -d/, 'must still take the version-resolving path');
  assert.doesNotMatch(script, /0\.1\.0/);
});

test('the launcher never pins a node version', () => {
  // process.execPath resolves through Homebrew's Cellar (…/Cellar/node/26.0.0/bin/node),
  // so embedding it would break on every node upgrade.
  const script = hudLauncherScript('/tmp/x/dist/src/cli.js');
  assert.doesNotMatch(script, /Cellar/);
  assert.match(script, /\/opt\/homebrew\/bin\/node/, 'prefers the stable symlink');
});

test('the generated launcher runs, and picks the newest version in a real tree', () => {
  const home = tmpHome();
  const base = join(home, 'plugins', 'cache', 'mkt', 'ccci');
  for (const version of ['0.1.0', '0.2.0', '0.10.0']) {
    mkdirSync(join(base, version, 'dist', 'src'), { recursive: true });
    // Stand-in for the CLI: prints its own version instead of a HUD label.
    writeFileSync(join(base, version, 'dist', 'src', 'cli.js'), `console.log('${version}')`);
  }
  const launcher = join(home, 'cache-countdown-hud.sh');
  writeFileSync(launcher, hudLauncherScript(join(base, '0.1.0', 'dist', 'src', 'cli.js')), {
    mode: 0o755,
  });

  const out = spawnSync(launcher, [], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
  assert.equal(out.status, 0, out.stderr);
  // 0.10.0 > 0.2.0 numerically; a lexical sort would wrongly pick 0.2.0.
  assert.equal(out.stdout.trim(), '0.10.0', `resolved the wrong version: ${out.stdout}`);
});

test('writing the launcher is idempotent and leaves it executable', () => {
  const home = tmpHome();
  const path = join(home, 'cache-countdown-hud.sh');
  assert.equal(writeHudLauncher(path).changed, true);
  assert.equal(statSync(path).mode & 0o111, 0o111, 'must be executable');
  assert.equal(writeHudLauncher(path).changed, false, 'unchanged content is not rewritten');
});

// --- plugin hook wrapper ----------------------------------------------------

/**
 * bin/hook.sh is what the plugin manifest invokes. Hooks are not given an interactive
 * shell's PATH, and an early version of this script failed outright with PATH=/nonexistent
 * because `dirname` and `command -v` were themselves unavailable — exiting 0 while doing
 * nothing, which is the worst kind of broken.
 */
test('the plugin hook wrapper works even with a hostile PATH', () => {
  const home = tmpHome();
  // A live pidfile holder (pid 1) stops ensureDaemon from spawning a real daemon here.
  writeFileSync(pidFile(), '1');
  const script = new URL('../../bin/hook.sh', import.meta.url).pathname;

  for (const PATH of ['/nonexistent', '/usr/bin:/bin', '']) {
    const sessionId = `wrapper-${PATH.replace(/\W/g, '') || 'empty'}`;
    const status = spawnSync(script, ['SessionStart'], {
      input: JSON.stringify({
        session_id: sessionId,
        transcript_path: join(home, 'nope.jsonl'),
        cwd: '/tmp/some-project',
        hook_event_name: 'SessionStart',
      }),
      env: { PATH, HOME: home, CLAUDE_CONFIG_DIR: home, ITERM_SESSION_ID: 'w0t0p0:WRAP' },
      encoding: 'utf8',
    });
    assert.equal(status.status, 0, `PATH=${PATH || '(empty)'} must exit 0: ${status.stderr}`);
    const state = readState(sessionId);
    assert.ok(state, `PATH=${PATH || '(empty)'} wrote no state file (silent no-op)`);
    assert.equal(state?.projectLabel, 'some-project');
  }
});

test('the wrapper never writes to stdout, which would corrupt hook output', () => {
  const home = tmpHome();
  writeFileSync(pidFile(), '1');
  const script = new URL('../../bin/hook.sh', import.meta.url).pathname;
  const status = spawnSync(script, ['Stop'], {
    input: JSON.stringify({ session_id: 'quiet', hook_event_name: 'Stop' }),
    env: { PATH: process.env.PATH ?? '', HOME: home, CLAUDE_CONFIG_DIR: home },
    encoding: 'utf8',
  });
  assert.equal(status.stdout, '');
  assert.equal(status.status, 0);
});
