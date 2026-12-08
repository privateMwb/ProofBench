// Loads the built benchmark module in Node and checks the harness contract.
import assert from 'node:assert/strict';
import create from '../site/wasm/arenaallocator/arenaallocator_bench.js';

const m = await create();
const run = m.cwrap('bench_run', 'number', ['number', 'number', 'number', 'number', 'number', 'number']);
const sample = m.cwrap('bench_sample', 'number', ['number', 'number']);
const checksum = m.cwrap('bench_checksum', 'number', ['number']);
const consistent = m.cwrap('bench_consistent', 'number', []);
const resolution = m.cwrap('bench_resolution_ns', 'number', []);

// invalid parameters are rejected
assert.equal(run(4, 1000, 10000, 3, 100, 1), -1);
assert.equal(run(-1, 1000, 10000, 3, 100, 1), -1);
assert.equal(run(0, 10, 10000, 3, 100, 1), -1);
assert.equal(run(0, 1000, 10, 3, 100, 1), -1);
assert.equal(run(0, 1000, 10000, 2, 100, 1), -1);
assert.equal(run(0, 5_000_000, 10000, 3, 100, 1), -1);
assert.equal(run(0, 1000, 10000, 3, 999, 1), -1);

for (const [workload, size] of [[0, 1000], [1, 1000], [2, 2000], [3, 500]]) {
  assert.equal(run(workload, size, 40000, 5, 100, 42), 5, `workload ${workload}`);
  for (const impl of [0, 1]) {
    for (let i = 0; i < 5; i++) {
      const s = sample(impl, i);
      assert.ok(Number.isFinite(s) && s > 0, `workload ${workload} impl ${impl} sample ${i}: ${s}`);
    }
  }
  assert.ok(sample(0, 5) < 0 && sample(2, 0) < 0 && sample(0, -1) < 0);
  assert.equal(consistent(), 1, `workload ${workload}: ArenaAllocator and the baseline disagree`);
  assert.equal(checksum(0), checksum(1));
  assert.ok(checksum(0) > 0);
}
// the checksum depends on the input (a different seed gives different mixed sizes, but the same count of blocks)
assert.equal(run(1, 1000, 40000, 3, 100, 1), 3);
assert.equal(consistent(), 1);
assert.ok(resolution() > 0);
assert.equal(checksum(2), -1);
console.log('arenaallocator bench module test passed');
