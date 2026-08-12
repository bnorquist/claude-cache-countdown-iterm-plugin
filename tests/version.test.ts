import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareVersions, newerSibling, parseVersion, selfVersionDir } from '../src/version.js';

/** Build `<root>/<version>/dist/src/cli.js` for each version given. */
function cacheWith(versions: string[], opts: { emptyDirs?: string[] } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'cache-countdown-versions-'));
  for (const version of versions) {
    const dir = join(root, version, 'dist', 'src');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cli.js'), '');
  }
  // Present but not yet populated — mid-unpack, or a leftover shell.
  for (const version of opts.emptyDirs ?? []) {
    mkdirSync(join(root, version), { recursive: true });
  }
  return root;
}

test('versions compare component-wise, not as strings', () => {
  assert.equal(compareVersions([0, 10, 0], [0, 2, 0]) > 0, true, '0.10.0 beats 0.2.0');
  assert.equal(compareVersions([0, 2, 3], [0, 2, 3]), 0);
  assert.equal(compareVersions([1], [0, 9, 9]) > 0, true);
  // A shorter version is the same as one zero-padded to the same length.
  assert.equal(compareVersions([0, 2], [0, 2, 0]), 0);
});

test('only bare dotted numbers parse as versions', () => {
  assert.deepEqual(parseVersion('0.2.3'), [0, 2, 3]);
  assert.equal(parseVersion('claude-cache-countdown-iterm-plugin'), null);
  assert.equal(parseVersion('v0.2.3'), null, 'a v prefix is not the cache layout');
  assert.equal(parseVersion('0.2.3-beta.1'), null);
  assert.equal(parseVersion(''), null);
});

test('the newest installed version is found, however many are cached', () => {
  const root = cacheWith(['0.1.0', '0.1.2', '0.2.2', '0.2.3', '0.10.0']);
  assert.equal(newerSibling(join(root, '0.2.2')), join(root, '0.10.0'));
});

test('the newest version sees no successor', () => {
  const root = cacheWith(['0.2.2', '0.2.3']);
  assert.equal(newerSibling(join(root, '0.2.3')), null);
});

/**
 * The bug this pins: handing control to a version whose cli.js has not landed yet would
 * exit the running daemon in favour of a process that dies immediately, leaving nothing
 * painting any tab.
 */
test('a half-unpacked version is not a hand-off target', () => {
  const root = cacheWith(['0.2.2'], { emptyDirs: ['0.2.4'] });
  assert.equal(newerSibling(join(root, '0.2.2')), null);

  // Once its cli.js lands it becomes eligible.
  const complete = cacheWith(['0.2.2', '0.2.4']);
  assert.equal(newerSibling(join(complete, '0.2.2')), join(complete, '0.2.4'));
});

/**
 * A plain checkout must never hand over. Its directory is a repo name, and its siblings are
 * whatever else lives in the dev folder — no part of that is a version to upgrade to.
 */
test('a checkout outside the plugin cache reports no successor', () => {
  const root = cacheWith(['0.9.9']);
  const checkout = join(root, 'claude-cache-countdown-iterm-plugin');
  mkdirSync(join(checkout, 'dist', 'src'), { recursive: true });
  assert.equal(newerSibling(checkout), null);
});

test('a missing parent directory is not an error', () => {
  assert.equal(newerSibling('/nonexistent-cache-countdown/0.2.2'), null);
});

test('selfVersionDir climbs out of dist/src to the version directory', () => {
  const url = pathToFileURL('/plugins/cache/mk/plug/0.2.3/dist/src/daemon.js').href;
  assert.equal(selfVersionDir(url), '/plugins/cache/mk/plug/0.2.3');
});
