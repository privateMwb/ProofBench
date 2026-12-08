// Runs every claim check against the built WebAssembly module in Node.
// EXPECTED holds the status each claim has today. If a claim changes status (a regression, or the
// library changes) this test fails, so the table is updated on purpose.
import assert from 'node:assert/strict';
import create from '../site/wasm/jsonparser/jsonparser_verify.js';
import { CLAIMS, VERIFY_SIGS } from '../site/js/jsonparser-claims.js';

const EXPECTED = {
  rfc: 'pass', // 'partial' with a library older than the fix for a NUL byte after the value
  depth: 'pass', // 'partial' with a library whose limit is a private constant: the guard works but is not configurable
  object: 'pass',
  value: 'pass',
  round: 'pass',
  errors: 'pass',
  access: 'pass',
};

const m = await create();
const fns = {};
for (const [name, [ret, args]] of Object.entries(VERIFY_SIGS)) fns[name] = m.cwrap(name, ret, args);
assert.equal(fns.verify_selftest(), 1, 'the library parses and dumps at all');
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
}
console.log('jsonparser verify test passed');
