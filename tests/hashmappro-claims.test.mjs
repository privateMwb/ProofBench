// Unit tests for the claim evaluators, using hand-made measurements. No WebAssembly needed.
import assert from 'node:assert/strict';
import { evaluatePow2, evaluateGrow, evaluateMove, evaluateWrite, evaluateClone } from '../site/js/hashmappro-claims.js';

const status = (r) => r.status;

// ---- power of two + bitmask
const pow2 = (over = []) => {
  const v = [20016, 0, 1000, 0, 799, 2048, 1, 1, 1, 1, 1, 1, 1, 1];
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, selftest: 3, v };
};
assert.equal(status(evaluatePow2(pow2())), 'pass');
assert.equal(status(evaluatePow2(pow2([[1, 3]]))), 'fail');
assert.equal(status(evaluatePow2(pow2([[3, 1]]))), 'fail');
assert.equal(status(evaluatePow2(pow2([[8, 2]]))), 'fail', 'a second hash call on find() miss');
assert.match(evaluatePow2(pow2([[8, 2]])).headline, /find\(\) miss made 2\.00 hash calls/);
assert.equal(status(evaluatePow2({ ok: false, v: [] })), 'error');

// ---- growth
const grow = (over = []) => {
  const v = [100000, 0, 100000, 0, 14, 100000, 100014, 100014, 1000, 0, 262144, 100000];
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateGrow(grow())), 'pass');
assert.equal(status(evaluateGrow(grow([[1, 5]]))), 'fail');
assert.equal(status(evaluateGrow(grow([[3, 5]]))), 'fail');
assert.equal(status(evaluateGrow(grow([[5, 200000]]))), 'fail', 'rehash copied elements');
assert.equal(status(evaluateGrow(grow([[6, 200000]]))), 'fail', 'rehash allocated nodes');
assert.equal(status(evaluateGrow(grow([[9, 12]]))), 'fail', 'nodes moved in memory');
assert.equal(status(evaluateGrow(grow([[9, 1e9]]))), 'error', 'no growth, no conclusion');

// ---- moved-from
const move = (over = []) => {
  const v = [0, 0, 0, 1, 1, 3, 1, 1, 1, 0, 0, 0, 0, 0]; // a correct copy of a moved-from map allocates nothing
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateMove(move())), 'pass');
const partial = evaluateMove(move([[12, 1]]));
assert.equal(status(partial), 'partial');
assert.match(partial.headline, /copying a moved-from map allocates a zero-length bucket array/);
assert.equal(status(evaluateMove(move([[13, 1]]))), 'partial', 'copy assignment alone is enough');
assert.equal(status(evaluateMove(move([[0, 2]]))), 'fail', 'move allocated');
assert.equal(status(evaluateMove(move([[1, 8]]))), 'fail', 'moved-from still has buckets');
assert.equal(status(evaluateMove(move([[4, 0]]))), 'fail', 'moved-from not reusable');

// ---- write paths
const write = (over = []) => {
  const v = [100, 100, 100, 100, 0, 0, 0, 0, 0, 1, 61];
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateWrite(write())), 'pass');
assert.equal(status(evaluateWrite(write([[6, 4]]))), 'fail');
assert.match(evaluateWrite(write([[6, 4]])).headline, /update\(\) disagreed 4 times/);
assert.equal(status(evaluateWrite(write([[8, 1]]))), 'fail');
assert.equal(status(evaluateWrite(write([[9, 0]]))), 'fail', 'at() must throw');

// ---- cloning
const row = (mode, over = {}) => ({ mode, ok: true, points: 40, thrown: 40, leaks: 0, srcChanged: 0, usable: 40, kept: 0, ...over });
assert.equal(status(evaluateClone({ rows: [row('copy construction'), row('copy assignment')] })), 'pass');
assert.match(evaluateClone({ rows: [row('copy construction'), row('copy assignment')] }).headline, /basic guarantee/);
assert.doesNotMatch(evaluateClone({ rows: [row('copy construction'), row('copy assignment', { kept: 40 })] }).headline, /basic guarantee/);
assert.equal(status(evaluateClone({ rows: [row('copy construction', { leaks: 2 }), row('copy assignment')] })), 'fail');
assert.equal(status(evaluateClone({ rows: [row('copy construction'), row('copy assignment', { srcChanged: 1 })] })), 'fail');
assert.equal(status(evaluateClone({ rows: [row('copy construction'), row('copy assignment', { usable: 39 })] })), 'fail');
assert.equal(status(evaluateClone({ rows: [row('copy construction', { thrown: 39 }), row('copy assignment')] })), 'error');

console.log('hashmappro claims test passed');
