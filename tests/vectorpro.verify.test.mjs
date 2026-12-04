// Runs every claim check against the built WebAssembly module in Node.
// EXPECTED holds the status each claim has today. libs/VectorPro must be at a commit that
// includes the allocator fix, or alloc comes out 'partial'. If a claim changes status (a
// regression, or the library changes) this test fails so the table gets updated on purpose.
import assert from 'node:assert/strict';
import create_verify from '../site/wasm/vectorpro/vectorpro_verify.js';
import { CLAIMS, VERIFY_SIGS } from '../site/js/vectorpro-claims.js';

const EXPECTED = {
  growth: 'pass',
  alias: 'pass',
  events: 'pass',
  alloc: 'pass', // was 'partial' until VectorPro fixed copy assignment under POCCA (see CHANGELOG)
  iter: 'pass',
  exceptions: 'pass',
};

const m = await create_verify();
const fns = {};
for (const [name, [ret, args]] of Object.entries(VERIFY_SIGS)) fns[name] = m.cwrap(name, ret, args);
assert.equal(fns.verify_selftest(), 3, 'allocation counter self-test');
const worker = { batch: async (calls) => ({ results: calls.map(([name, args]) => fns[name](...args)), ms: 0 }) };

assert.deepEqual(CLAIMS.map((c) => c.id).sort(), Object.keys(EXPECTED).sort());
for (const claim of CLAIMS) {
  const result = await claim.run(worker);
  console.log(`${claim.id.padEnd(10)} ${result.status.padEnd(8)} ${result.headline}`);
  assert.notEqual(result.status, 'error', `${claim.id}: ${result.headline}`);
  assert.equal(result.status, EXPECTED[claim.id], `${claim.id} changed status: ${result.headline}`);
}
console.log('vectorpro verify test passed');
