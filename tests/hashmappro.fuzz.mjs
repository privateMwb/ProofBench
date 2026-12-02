// Differential test: random operations on the WebAssembly HashMap and on a JS Map must agree
// after every step, and the snapshot must always list exactly the entries the model holds.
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
const size = f('hm_size', 'number', []);
const capacity = f('hm_capacity', 'number', []);
const snapshot = f('hm_snapshot', 'number', []);
const keyAt = f('hm_key_at', 'number', ['number']);
const valueAt = f('hm_value_at', 'number', ['number']);
const bucketAt = f('hm_bucket_at', 'number', ['number']);

let seed = 12345;
const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };

function checkAll(model, label) {
  assert.equal(size(), model.size, `${label}: size`);
  const cap = capacity();
  assert.ok(cap >= 1 && (cap & (cap - 1)) === 0, `${label}: capacity ${cap} is not a power of two`);
  assert.ok(model.size <= 0.75 * cap, `${label}: load factor above 0.75`);
  const n = snapshot();
  assert.equal(n, model.size, `${label}: snapshot count`);
  const seen = new Set();
  let prev = -1;
  for (let i = 0; i < n; i++) {
    const k = keyAt(i);
    assert.ok(!seen.has(k), `${label}: key ${k} listed twice`);
    seen.add(k);
    assert.equal(valueAt(i), model.get(k), `${label}: value of ${k}`);
    assert.equal(bucketAt(i), k & (cap - 1), `${label}: bucket of ${k}`);
    assert.ok(bucketAt(i) >= prev, `${label}: buckets out of order`);
    prev = bucketAt(i);
  }
}

for (const startBuckets of [1, 2, 7, 64]) {
  assert.equal(create(startBuckets), 1);
  const model = new Map();
  for (let step = 0; step < 6000; step++) {
    const key = rand(4) === 0 ? rand(2000) - 1000 : rand(120); // small universe, some negatives
    const val = rand(100000);
    const op = rand(5);
    const label = `buckets ${startBuckets} step ${step} op ${op} key ${key}`;
    if (op === 0) {
      assert.equal(insert(key, val), model.has(key) ? 0 : 1, label);
      if (!model.has(key)) model.set(key, val);
    } else if (op === 1) {
      assert.equal(set(key, val), model.has(key) ? 0 : 1, label);
      model.set(key, val);
    } else if (op === 2) {
      assert.equal(update(key, val), model.has(key) ? 1 : 0, label);
      if (model.has(key)) model.set(key, val);
    } else if (op === 3) {
      assert.equal(erase(key), model.has(key) ? 1 : 0, label);
      model.delete(key);
    } else {
      assert.equal(get(key), model.has(key) ? 1 : 0, label);
      if (model.has(key)) assert.equal(lastValue(), model.get(key), label);
    }
    if (step % 250 === 0) checkAll(model, label);
    if (step === 3000) { clear(); model.clear(); checkAll(model, 'after clear'); }
  }
  checkAll(model, `buckets ${startBuckets} final`);
}
console.log('hashmappro fuzz test passed');
