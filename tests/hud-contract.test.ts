import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { patchState } from '../src/state.js';
import { hudLabel } from '../src/render/hud.js';
import { evaluate } from '../src/clock.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { tmpHome, writeTranscript } from './helpers.js';

/**
 * Contract test against the *real* claude-hud binary.
 *
 * Unit tests can prove our label is well-formed; only this can prove claude-hud actually
 * renders it. It is the difference between "we emit valid JSON" and "the user sees the
 * segment" — and it is what caught that --extra-cmd output is styled by colors.label
 * rather than colors.custom.
 *
 * Skips when claude-hud is not installed, so CI stays green without it.
 */
function findClaudeHud(): string | null {
  const roots = [
    process.env.CLAUDE_HUD_PATH,
    ...globSync(join(homedir(), '.claude/plugins/cache/*/claude-hud/*/dist/index.js')),
  ].filter((p): p is string => !!p);
  // Highest version last: the glob sorts lexically, which is close enough for x.y.z here.
  const found = roots.filter((p) => existsSync(p)).pop();
  return found ?? null;
}

const HUD = findClaudeHud();
const CLI = new URL('../src/cli.js', import.meta.url).pathname;
const ITERM_ID = 'w7t7p0:HUD-CONTRACT-TEST';
const skip = HUD ? false : 'claude-hud is not installed';

/** Run claude-hud with our segment wired in, and return its rendered output. */
function renderHud(home: string, extraEnv: Record<string, string> = {}): string {
  const transcript = writeTranscript(home, 'hud.jsonl', '');
  const stdin = JSON.stringify({
    model: { display_name: 'Opus 5' },
    context_window: { current_usage: { input_tokens: 52_000 }, context_window_size: 200_000 },
    transcript_path: transcript,
    session_id: 'hud-contract',
    cwd: process.cwd(),
  });
  return execFileSync(process.execPath, [HUD as string, '--extra-cmd', `${process.execPath} ${CLI} hud`], {
    input: stdin,
    encoding: 'utf8',
    env: {
      ...process.env,
      CLAUDE_CONFIG_DIR: home,
      ITERM_SESSION_ID: ITERM_ID,
      COLUMNS: '200',
      ...extraEnv,
    },
  });
}

const stripAnsi = (s: string) =>
  s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, '');

/** Seed a session whose cache opened `secondsAgo` ago, and return the label we expect. */
function seed(secondsAgo: number, over: Record<string, unknown> = {}): { home: string; expected: string } {
  const home = tmpHome();
  const lastRequestAt = new Date(Date.now() - secondsAgo * 1000).toISOString();
  const state = patchState('hud-contract', {
    itermSessionId: ITERM_ID,
    tty: '/dev/null',
    ttlSeconds: 3600,
    ttlConfirmed: true,
    lastRequestAt,
    lastGrowthAt: lastRequestAt,
    ...over,
  });
  const expected = hudLabel(evaluate(state, DEFAULT_CONFIG, Date.now())) as string;
  return { home, expected };
}

test('claude-hud renders our segment', { skip }, () => {
  const { home, expected } = seed(60);
  const out = stripAnsi(renderHud(home));
  assert.match(out, /cache →/, 'the segment is present in the rendered statusline');
  assert.ok(out.includes(expected), `expected ${JSON.stringify(expected)} in:\n${out}`);
});

test('every state survives the round trip through claude-hud', { skip }, () => {
  const cases: Array<[string, number, Record<string, unknown>]> = [
    ['WARM', 60, {}],
    ['AGING', 3600 - 100, {}],
    ['URGENT', 3600 - 30, {}],
    ['COLD', 7200, {}],
    ['HOT', 10, { active: true }],
  ];
  for (const [name, secondsAgo, over] of cases) {
    const { home, expected } = seed(secondsAgo, over);
    const out = stripAnsi(renderHud(home));
    // Emoji (including ❄️ with its variation selector) must survive claude-hud's sanitizer.
    assert.ok(out.includes(expected), `${name}: expected ${JSON.stringify(expected)} in:\n${out}`);
  }
});

test('a session with no observed request renders no segment at all', { skip }, () => {
  const home = tmpHome();
  patchState('hud-contract', { itermSessionId: ITERM_ID, tty: '/dev/null' });
  const out = stripAnsi(renderHud(home));
  // Deliberately narrow: claude-hud prints the project name, and this repo's directory is
  // "claude-cache-countdown-iterm-plugin" — matching bare /cache/ tests the folder name.
  assert.doesNotMatch(out, /cache →/, 'UNKNOWN must add nothing rather than an empty segment');
  for (const emoji of ['🟢', '🟡', '🔴', '🔥', '❄️']) {
    assert.doesNotMatch(out, new RegExp(emoji), `UNKNOWN leaked a ${emoji} marker`);
  }
});

test('an unrelated pane gets no segment, so sessions never cross-talk', { skip }, () => {
  const { home } = seed(60);
  const out = stripAnsi(renderHud(home, { ITERM_SESSION_ID: 'w9t9p9:SOMEONE-ELSE' }));
  assert.doesNotMatch(out, /cache →/);
});

/**
 * Pins the finding that cost a documentation correction: --extra-cmd output is styled by
 * claude-hud's label() (colors.label, default dim), NOT colors.custom. If a future version
 * routes it through custom() instead, this test fails and the docs get fixed with it.
 */
test('colors.custom does not affect our segment', { skip }, () => {
  const { home, expected } = seed(60);
  const withoutCustom = renderHud(home);

  mkdirSync(join(home, 'plugins', 'claude-hud'), { recursive: true });
  writeFileSync(join(home, 'plugins', 'claude-hud', 'config.json'), '{"colors":{"custom":"#FF6600"}}');
  const withCustom = renderHud(home);

  const styledLabel = (out: string) => {
    const idx = out.indexOf(expected);
    assert.notEqual(idx, -1, `label missing from output:\n${out}`);
    return out.slice(Math.max(0, idx - 12), idx); // the escape run immediately before it
  };
  assert.equal(
    styledLabel(withCustom),
    styledLabel(withoutCustom),
    'colors.custom changed our segment; the docs claim it cannot',
  );
});
