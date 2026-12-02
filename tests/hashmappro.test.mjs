// Loads the built HashMapPro demo module in Node and checks the binding end to end.
import assert from 'node:assert/strict';
import create_hashmappro from '../site/wasm/hashmappro/hashmappro.js';

const m = await create_hashmappro();
const f = (name, ret, args) => m.cwrap(name, ret, args);
const create = f('hm_create', 'number', ['number']);
const insert = f('hm_insert', 'number', ['number', 'number']);
const set = f('hm_set', 'number', ['number', 'number']);
const update = f('hm_update', 'number', ['number', 'number']);
const get = f('hm_get', 'number', ['number']);
const lastValue = f('hm_last_value', 'number', []);
const erase = f('hm_erase', 'number', ['number']);
const clear = f('hm_clear', null, []);
const reserve = f('hm_reserve', null, ['number']);
const lastGrew = f('hm_last_grew', 'number', []);
const snapshot = f('hm_snapshot', 'number', []);
const keyAt = f('hm_key_at', 'number', ['number']);
const valueAt = f('hm_value_at', 'number', ['number']);
const bucketAt = f('hm_bucket_at', 'number', ['number']);
const size = f('hm_size', 'number', []);
const capacity = f('hm_capacity', 'number', []);
const loadFactor = f('hm_load_factor', 'number', []);
const maxLoad = f('hm_max_load_factor', 'number', []);
const moveDemo = f('hm_move_demo', 'number', []);
const moveResult = f('hm_move_result', 'number', ['number']);
const runChains = f('hm_run_chains', 'number', ['number', 'number', 'number', 'number', 'number']);
const chain = f('hm_chain_result', 'number', ['number']);
const hist = f('hm_chain_hist', 'number', ['number']);

// invalid arguments are rejected, not thrown
assert.equal(create(0), 0);
assert.equal(create(-1), 0);
assert.equal(create(2_000_000), 0);
assert.equal(insert(1, 1), 0, 'no map yet');

// sizing: the bucket count is always a power of two
assert.equal(create(5), 1);
assert.equal(capacity(), 8);
assert.equal(maxLoad(), 0.75);

// the three write paths
assert.equal(insert(1, 10), 1);
assert.equal(insert(1, 99), 0, 'insert on an existing key does nothing');
assert.equal(get(1), 1);
assert.equal(lastValue(), 10);
assert.equal(update(7, 70), 0, 'update on an absent key does nothing');
assert.equal(size(), 1);
assert.equal(set(7, 70), 1, 'operator[] inserts');
assert.equal(set(7, 71), 0, 'operator[] overwrites');
assert.equal(update(7, 72), 1);
assert.equal(get(7), 1);
assert.equal(lastValue(), 72);
assert.equal(get(404), 0);
assert.equal(erase(1), 1);
assert.equal(erase(1), 0);

// growth: 8 buckets hold 6 entries, the 7th doubles the table
clear();
assert.equal(size(), 0);
assert.equal(capacity(), 8);
for (let k = 1; k <= 6; k++) { insert(k, k); assert.equal(lastGrew(), 0, `insert ${k}`); }
assert.equal(capacity(), 8);
insert(7, 7);
assert.equal(lastGrew(), 1);
assert.equal(capacity(), 16);
assert.ok(loadFactor() <= 0.75);

// reserve rounds up to a power of two
create(1);
reserve(100);
assert.equal(capacity(), 256);
assert.equal(lastGrew(), 1);

// snapshot: entries come out bucket by bucket, and the bucket is key & (capacity - 1)
create(8);
for (const k of [1, 9, 17, 2, 3]) insert(k, k * 10);
const n = snapshot();
assert.equal(n, 5);
let prev = -1;
const seen = new Map();
for (let i = 0; i < n; i++) {
  const b = bucketAt(i);
  assert.equal(b, keyAt(i) & (capacity() - 1));
  assert.ok(b >= prev, 'iteration visits buckets in order');
  prev = b;
  seen.set(keyAt(i), valueAt(i));
}
assert.deepEqual([...seen.entries()].sort((a, b) => a[0] - b[0]), [[1, 10], [2, 20], [3, 30], [9, 90], [17, 170]]);

// moving: the moved-from map owns no storage but can be reused
create(8);
for (let k = 1; k <= 5; k++) insert(k, k);
assert.equal(moveDemo(), 1);
assert.equal(moveResult(0), 0, 'moved-from capacity');
assert.equal(moveResult(1), 0, 'moved-from size');
assert.equal(moveResult(2), 5, 'new owner size');
assert.equal(moveResult(4), 1, 'reuse worked');
assert.equal(size(), 5, 'the demo map itself is untouched');
assert.equal(moveResult(9), -1);

// chain experiment: argument checks, determinism, and the effect of the hash
assert.equal(runChains(0, 16, 0, 0, 1), 0);
assert.equal(runChains(100, 16, 4, 0, 1), 0);
assert.equal(runChains(100, 16, 0, 2, 1), 0);
assert.equal(runChains(20000, 16, 2, 0, 42), 1);
const identity = { longest: chain(3), search: chain(7), cap: chain(0) };
assert.equal(runChains(20000, 16, 2, 1, 42), 1);
const mixed = { longest: chain(3), search: chain(7), cap: chain(0) };
assert.ok(identity.longest > 100, `multiples of 1024 should pile up under std::hash (longest ${identity.longest})`);
assert.ok(mixed.longest < 20, `a mixing hash should spread them (longest ${mixed.longest})`);
assert.ok(identity.search > 20 * mixed.search);
let total = 0;
for (let i = 0; i < 11; i++) total += hist(i);
assert.equal(total, mixed.cap, 'histogram covers every bucket');
runChains(5000, 16, 1, 0, 9);
const first = [chain(0), chain(3), chain(7)];
runChains(5000, 16, 1, 0, 9);
assert.deepEqual([chain(0), chain(3), chain(7)], first);

console.log('hashmappro test passed');
