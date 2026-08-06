import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, statSync } from 'node:fs';
import {
  createCursor,
  newestQualifying,
  qualifies,
  readNew,
  TTL_1H,
  TTL_5M,
  ttlFromUsage,
} from '../src/transcript.js';
import { assistantRecord, tmpHome, userRecord, writeTranscript } from './helpers.js';

const home = tmpHome();

async function load(name: string, contents: string) {
  const path = writeTranscript(home, name, contents);
  const cursor = createCursor();
  const result = await readNew(path, cursor);
  return { path, cursor, result, newest: newestQualifying(result.records) };
}

test('reads the 1h TTL tier from cache_creation', async () => {
  const { newest } = await load('1h.jsonl', assistantRecord({ timestamp: '2026-08-06T18:02:39.269Z', ttl: '1h' }));
  assert.equal(ttlFromUsage(newest?.message?.usage), TTL_1H);
});

test('reads the 5m TTL tier from cache_creation', async () => {
  const { newest } = await load('5m.jsonl', assistantRecord({ timestamp: '2026-08-06T18:02:39.269Z', ttl: '5m' }));
  assert.equal(ttlFromUsage(newest?.message?.usage), TTL_5M);
});

test('a cache-read-only request reports no TTL, so the caller carries the old one forward', async () => {
  const { newest } = await load(
    'read-only.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:02:39.269Z', ttl: 'read-only' }),
  );
  assert.equal(ttlFromUsage(newest?.message?.usage), null);
});

test('a record with no usage does not qualify at all', async () => {
  const { newest } = await load(
    'no-usage.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:02:39.269Z', ttl: 'none' }),
  );
  assert.equal(newest, null);
});

/**
 * The load-bearing case. Subagent requests are logged into the same transcript but run
 * against their own cache prefixes, so counting one reports a warm main-session cache
 * that does not exist.
 */
test('a newer sidechain record is ignored in favour of the older main-chain record', async () => {
  const { newest } = await load(
    'sidechain.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '1h', uuid: 'main' }) +
      assistantRecord({ timestamp: '2026-08-06T18:05:00.000Z', ttl: '5m', uuid: 'sub', sidechain: true }),
  );
  assert.equal(newest?.uuid, 'main');
  assert.equal(newest?.timestamp, '2026-08-06T18:00:00.000Z');
  assert.equal(ttlFromUsage(newest?.message?.usage), TTL_1H, 'must not adopt the subagent TTL');
});

test('follows a mid-session TTL switch from 5m to 1h', async () => {
  const { newest } = await load(
    'switch.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '5m' }) +
      assistantRecord({ timestamp: '2026-08-06T18:01:00.000Z', ttl: '1h' }),
  );
  assert.equal(ttlFromUsage(newest?.message?.usage), TTL_1H);
});

test('a truncated final line is buffered, not parsed, and completes on the next read', async () => {
  const full = assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '1h', uuid: 'first' });
  const partialText = '{"type":"assistant","timestamp":"2026-08-06T18:09:00.000Z","isSid';
  const { path, cursor, result } = await load('truncated.jsonl', full + partialText);
  assert.equal(result.records.length, 1, 'only the complete record is returned');
  assert.equal(newestQualifying(result.records)?.uuid, 'first');

  // Flush the rest of the line.
  appendFileSync(
    path,
    'echain":false,"uuid":"second","message":{"usage":{"cache_creation":{"ephemeral_1h_input_tokens":10}}}}\n',
  );
  const second = await readNew(path, cursor);
  assert.equal(newestQualifying(second.records)?.uuid, 'second');
});

test('an unparseable line is skipped and later records still count', async () => {
  const { result } = await load(
    'garbage.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '1h', uuid: 'a' }) +
      'not json at all\n' +
      assistantRecord({ timestamp: '2026-08-06T18:01:00.000Z', ttl: '1h', uuid: 'b' }),
  );
  assert.equal(result.records.length, 2);
  assert.equal(newestQualifying(result.records)?.uuid, 'b');
});

test('an empty file and a missing file both yield nothing, without throwing', async () => {
  const { result } = await load('empty.jsonl', '');
  assert.deepEqual(result.records, []);
  const missing = await readNew('/nonexistent/nope.jsonl', createCursor());
  assert.deepEqual(missing.records, []);
  assert.equal(missing.grew, false);
});

test('only appended bytes are read on the second call', async () => {
  const first = assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '1h', uuid: 'a' });
  const { path, cursor } = await load('incremental.jsonl', first);
  assert.equal(cursor.offset, statSync(path).size);

  appendFileSync(path, assistantRecord({ timestamp: '2026-08-06T18:01:00.000Z', ttl: '1h', uuid: 'b' }));
  const second = await readNew(path, cursor);
  assert.equal(second.records.length, 1, 'the already-consumed record is not re-read');
  assert.equal(second.records[0]?.uuid, 'b');
  assert.equal(second.grew, true);
});

test('a shrunken file triggers a reseek instead of reading from a stale offset', async () => {
  const { path, cursor } = await load(
    'rotated.jsonl',
    assistantRecord({ timestamp: '2026-08-06T18:00:00.000Z', ttl: '1h', uuid: 'old' }).repeat(3),
  );
  writeTranscript(home, 'rotated.jsonl', assistantRecord({ timestamp: '2026-08-06T19:00:00.000Z', ttl: '5m', uuid: 'new' }));
  const after = await readNew(path, cursor);
  assert.equal(after.reseeked, true);
  assert.equal(newestQualifying(after.records)?.uuid, 'new');
});

test('non-assistant records never qualify', async () => {
  const { newest } = await load('user.jsonl', userRecord('2026-08-06T18:00:00.000Z'));
  assert.equal(newest, null);
  assert.equal(qualifies({ type: 'user', timestamp: 'x', message: { usage: {} } }), false);
});
