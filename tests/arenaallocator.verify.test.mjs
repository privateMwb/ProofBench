// Runs every claim check against the built WebAssembly module in Node.
// EXPECTED holds the status each claim has today. If a claim changes status (a regression, or the
// library changes) this test fails, so the table is updated on purpose.
import assert from 'node:assert/strict';
import create from '../site/wasm/arenaallocator/arenaallocator_verify.js';
import { CLAIMS, VERIFY_SIGS } from '../site/js/arenaallocator-claims.js';

const EXPECTED = {
  heap: 'pass',
  bounds: 'pass',
  const: 'pass',
  frames: 'pass',
  stats: 'pass',
  // 'partial' with the library as pinned: create<T>() reserves the storage before the constructor runs and does not
  // give it back when the constructor throws, so used() and the statistics change although the README says the
  // arena is "left unaffected". It becomes 'pass' when Arena::create() restores its cursor and statistics.
  typed: 'partial',
  align: 'pass',
  move: 'pass',
};

const m = await create();
const fns = {};
for (const [name, [ret, args]] of Object.entries(VERIFY_SIGS)) fns[name] = m.cwrap(name, ret, args);
assert.equal(fns.verify_alloc_selftest(), 3, 'the allocation counter sees plain and aligned new and delete');
const worker = {
  batch: async (calls) => ({ results: calls.map(([name, args]) => fns[name](...args)), ms: 0 }),
  call: async (name, ...args) => fns[name](...args),
};

assert.deepEqual(CLAIMS.map((c) => c.id).sort(), Object.keys(EXPECTED).sort());
for (const claim of CLAIMS) {
  const result = await claim.run(worker);
  console.log(`${claim.id.padEnd(8)} ${result.status.padEnd(8)} ${result.headline}`);
  assert.notEqual(result.status, 'error', `${claim.id}: ${result.headline}`);
  assert.equal(result.status, EXPECTED[claim.id], `${claim.id} changed status: ${result.headline}`);
  assert.ok(result.headline.length > 0 && Array.isArray(result.tables) && Array.isArray(result.notes));
}
console.log('arenaallocator verify test passed');
