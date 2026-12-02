// Runs every claim check against the built WebAssembly module in Node.
// EXPECTED holds the status each claim has today. If a claim changes status (a
// regression, or the library changes) this test fails so the table gets updated on purpose.
import assert from 'node:assert/strict';
import create_verify from '../site/wasm/hashmappro/hashmappro_verify.js';
import { CLAIMS, VERIFY_SIGS } from '../site/js/hashmappro-claims.js';

const EXPECTED = {
  pow2: 'pass',
  growth: 'pass',
  moved: 'pass', // was 'partial' until HashMapPro PR #30 fixed copying a moved-from map
  writes: 'pass',
  clone: 'pass',
};

const m = await create_verify();
const fns = {};
for (const [name, [ret, args]] of Object.entries(VERIFY_SIGS)) fns[name] = m.cwrap(name, ret, args);
assert.equal(fns.verify_selftest(), 3, 'allocation counter self-test');
const worker = { batch: async (calls) => ({ results: calls.map(([name, args]) => fns[name](...args)), ms: 0 }) };

for (const claim of CLAIMS) {
  const result = await claim.run(worker);
  console.log(`${claim.id.padEnd(8)} ${result.status.padEnd(8)} ${result.headline}`);
  assert.notEqual(result.status, 'error', `${claim.id}: ${result.headline}`);
  assert.equal(result.status, EXPECTED[claim.id], `${claim.id} changed status: ${result.headline}`);
}
console.log('hashmappro verify test passed');
