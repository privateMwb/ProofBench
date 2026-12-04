// Unit tests for the claim evaluators, using hand-made measurements. No WebAssembly needed.
import assert from 'node:assert/strict';
import {
  evaluateGrowth, evaluateAlias, evaluateEvents, evaluateAlloc, evaluateIter, evaluateExc,
  GROWTH_CASES, GROWTH_FIELDS, ALLOC_CHECKS,
} from '../site/js/vectorpro-claims.js';

const status = (r) => r.status;

// ---- growth: [pushes, badModel, reallocs, finalCap, copied, early, contentBad] per case
const growth = (over = {}) => {
  const v = [];
  GROWTH_CASES.forEach((c, i) => {
    const row = [100000, 0, 20, 131072, 100000 * 0.9, 0, 0];
    (over[i] ?? []).forEach(([k, x]) => { row[k] = x; });
    v.push(...row);
  });
  return { ok: true, v };
};
assert.equal(status(evaluateGrowth(growth())), 'pass');
assert.equal(status(evaluateGrowth(growth({ 1: [[1, 3]] }))), 'fail', 'wrong capacity step');
assert.equal(status(evaluateGrowth(growth({ 0: [[5, 1]] }))), 'fail', 'grew with room');
assert.equal(status(evaluateGrowth(growth({ 2: [[6, 9]] }))), 'fail', 'lost values');
assert.equal(status(evaluateGrowth(growth({ 0: [[4, 500000]] }))), 'fail', 'copies per push above 2/1 bound');
assert.match(evaluateGrowth(growth({ 1: [[1, 3]] })).headline, /3\/2/);
assert.equal(status(evaluateGrowth({ ok: false, v: [] })), 'error');
assert.equal(GROWTH_FIELDS, 7);

// ---- aliasing: [full, room, wrong] per operation
const alias = (over = []) => {
  const v = [126, 126, 0, 126, 126, 0, 360, 360, 0, 360, 360, 0];
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateAlias(alias())), 'pass');
assert.equal(status(evaluateAlias(alias([[8, 2]]))), 'fail');
assert.match(evaluateAlias(alias([[2, 1]])).headline, /push_back\(v\[i\]\)/);
assert.equal(status(evaluateAlias(alias(Array(12).fill(0).map((_, i) => [i, 0])))), 'error', 'no cases ran');

// ---- events: see the order in the C++ module
const events = (over = []) => {
  const v = [12, 24, 12, 12, 0, 1, 0, 1, 8, 8, 8, 12, 0, 0, 0, 1, 1, 1];
  over.forEach(([i, x]) => { v[i] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateEvents(events())), 'pass');
assert.equal(status(evaluateEvents(events([[0, 24]]))), 'fail', 'plain vector carries listener storage');
assert.equal(status(evaluateEvents(events([[4, 1]]))), 'fail', 'plain vector can subscribe');
assert.equal(status(evaluateEvents(events([[8, 9]]))), 'fail', 'extra allocation in a plain vector');
assert.equal(status(evaluateEvents(events([[9, 9]]))), 'fail', 'extra allocation without listeners');
assert.equal(status(evaluateEvents(events([[12, 2]]))), 'fail', 'wrong events');
assert.equal(status(evaluateEvents(events([[13, 1]]))), 'fail', 'listener got another object');
assert.equal(status(evaluateEvents(events([[16, 0]]))), 'fail', 'unsubscribe');

// ---- allocators: observed/expected pairs
const allocPairs = () => ALLOC_CHECKS.flatMap((c) => (c.kind === 'id' ? [0, 0] : c.kind === 'bool' ? [1, 1] : [0, 0]));
const alloc = (over = {}) => {
  const v = allocPairs();
  const expected = [101, 1, 1, 2, 1, 1, 2, 1, 1, 2, 1, 0, 0];
  expected.forEach((e, i) => { v[2 * i] = e; v[2 * i + 1] = e; });
  Object.entries(over).forEach(([i, x]) => { v[2 * Number(i)] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateAlloc(alloc())), 'pass');
const partial = evaluateAlloc(alloc({ 1: 101 }));
assert.equal(status(partial), 'partial');
assert.match(partial.headline, /select_on_container_copy_construction\(\)/);
assert.equal(status(evaluateAlloc(alloc({ 1: 101, 11: 2 }))), 'fail', 'wrong-allocator frees are never partial');
assert.equal(status(evaluateAlloc(alloc({ 12: 3 }))), 'fail', 'leaks');
assert.equal(status(evaluateAlloc(alloc({ 5: 0 }))), 'fail', 'buffer not stolen');
assert.equal(status(evaluateAlloc(alloc({ 3: 1 }))), 'fail', 'non-propagating assignment changed the allocator');

// ---- iterator: [propsOk, propsTotal, checks, bad, emptyOk]
assert.equal(status(evaluateIter({ ok: true, v: [8, 8, 661, 0, 1] })), 'pass');
assert.equal(status(evaluateIter({ ok: true, v: [7, 8, 661, 0, 1] })), 'fail');
assert.equal(status(evaluateIter({ ok: true, v: [8, 8, 661, 3, 1] })), 'fail');
assert.equal(status(evaluateIter({ ok: true, v: [8, 8, 661, 0, 0] })), 'fail');
assert.equal(status(evaluateIter({ ok: true, v: [8, 8, 0, 0, 1] })), 'error');

// ---- exceptions: per mode [points, thrown, leaks, sizeChanged, contentChanged, srcChanged, usable, capChanged]
const row = (mode, over = {}) => ({
  name: `mode ${mode}`, where: ['reallocate()', 'copyBufferFrom()', 'copy-and-swap', 'in-place'][mode], claimed: mode < 3, ok: true,
  points: 24, thrown: 24, leaks: 0, sizeChanged: 0, contentChanged: 0, srcChanged: 0, usable: 24, capChanged: 0, ...over,
});
const exc = (over = {}) => ({ rows: [0, 1, 2, 3].map((m) => row(m, over[m] ?? (m === 3 ? { contentChanged: 15 } : {}))) });
assert.equal(status(evaluateExc(exc())), 'pass');
assert.match(evaluateExc(exc()).notes.join(' '), /basic guarantee/);
assert.equal(status(evaluateExc(exc({ 0: { leaks: 1 } }))), 'fail');
assert.equal(status(evaluateExc(exc({ 2: { contentChanged: 3 } }))), 'fail', 'copy-and-swap must be strong');
assert.equal(status(evaluateExc(exc({ 1: { srcChanged: 1 } }))), 'fail');
assert.equal(status(evaluateExc(exc({ 2: { usable: 23 } }))), 'fail');
assert.equal(status(evaluateExc(exc({ 3: { leaks: 2 } }))), 'fail', 'the unlisted path must still not leak');
assert.equal(status(evaluateExc(exc({ 3: { contentChanged: 24 } }))), 'pass', 'in-place content change is the documented basic guarantee');
assert.equal(status(evaluateExc(exc({ 0: { thrown: 23 } }))), 'error');

console.log('vectorpro claims test passed');
