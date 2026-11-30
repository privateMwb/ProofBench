// Tests the CI status helper used by the home page (no network: fetch is injected).
import assert from 'node:assert/strict';
import { summarize, getMainStatus, timeAgo } from '../site/js/status.js';

const run = (status, conclusion) => ({ status, conclusion });

assert.deepEqual(summarize([]), { state: 'unknown', passed: 0, total: 0 });
assert.deepEqual(summarize(undefined), { state: 'unknown', passed: 0, total: 0 });
assert.equal(summarize([run('completed', 'success'), run('completed', 'success')]).state, 'passing');
assert.equal(summarize([run('completed', 'success'), run('in_progress', null)]).state, 'running');
assert.equal(summarize([run('in_progress', null), run('completed', 'failure')]).state, 'failing', 'failure beats running');
assert.equal(summarize([run('completed', 'success'), run('completed', 'skipped')]).total, 1, 'skipped checks are ignored');
assert.equal(summarize([run('completed', 'cancelled')]).state, 'unknown', 'a cancelled run alone says nothing');
assert.equal(summarize([run('completed', 'success'), run('completed', 'timed_out')]).passed, 1);

const ok = (check_runs) => async () => ({ ok: true, json: async () => ({ check_runs }) });
const t0 = 1_000_000_000;
let s = await getMainStatus('o/a', { fetchImpl: ok([run('completed', 'success')]), now: t0 });
assert.equal(s.state, 'passing');

// Rate limit / network failure with nothing cached degrades to unknown instead of throwing.
s = await getMainStatus('o/b', { fetchImpl: async () => ({ ok: false, status: 403 }), now: t0 });
assert.equal(s.state, 'unknown');
s = await getMainStatus('o/c', { fetchImpl: async () => { throw new Error('offline'); }, now: t0 });
assert.equal(s.state, 'unknown');

assert.equal(timeAgo(t0, t0 + 20_000), 'just now');
assert.equal(timeAgo(t0, t0 + 5 * 60_000), '5 min ago');
assert.equal(timeAgo(t0, t0 + 3 * 3_600_000), '3 h ago');
console.log('ci status test passed');
