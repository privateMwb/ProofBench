// Loads the built VectorPro demo module in Node and checks the binding end to end.
import assert from 'node:assert/strict';
import create_vectorpro from '../site/wasm/vectorpro/vectorpro.js';

const m = await create_vectorpro();
const f = (name, ret, args) => m.cwrap(name, ret, args);
const create = f('vp_create', 'number', ['number', 'number']);
const push = f('vp_push', 'number', ['number']);
const pop = f('vp_pop', 'number', []);
const insert = f('vp_insert', 'number', ['number', 'number']);
const erase = f('vp_erase', 'number', ['number']);
const clear = f('vp_clear', 'number', []);
const reserve = f('vp_reserve', 'number', ['number']);
const shrink = f('vp_shrink', 'number', []);
const pushAlias = f('vp_push_alias', 'number', ['number']);
const insertAlias = f('vp_insert_alias', 'number', ['number', 'number']);
const size = f('vp_size', 'number', []);
const capacity = f('vp_capacity', 'number', []);
const at = f('vp_at', 'number', ['number']);
const lastRealloc = f('vp_last_realloc', 'number', []);
const capBefore = f('vp_cap_before', 'number', []);
const capAfter = f('vp_cap_after', 'number', []);
const spanSum = f('vp_span_sum', 'number', []);
const iterSum = f('vp_iter_sum', 'number', []);
const evCount = f('vp_event_count', 'number', []);
const evType = f('vp_event_type', 'number', ['number']);
const evOld = f('vp_event_old', 'number', ['number']);
const evNew = f('vp_event_new', 'number', ['number']);
const aliasRun = f('vp_alias_run', 'number', []);
const aliasResult = f('vp_alias_result', 'number', ['number']);
const growthRun = f('vp_growth_run', 'number', ['number', 'number']);
const growth = f('vp_growth_result', 'number', ['number']);
const stepCount = f('vp_growth_step_count', 'number', []);
const stepCap = f('vp_growth_step_cap', 'number', ['number']);

// invalid arguments are rejected, not thrown
assert.equal(create(3, 0), 0);
assert.equal(create(-1, 0), 0);
assert.equal(create(0, 5000), 0);

// nothing works before a vector exists is covered by the page; here: an empty vector owns no memory
assert.equal(create(0, 0), 1);
assert.equal(size(), 0);
assert.equal(capacity(), 0);
assert.equal(pop(), 0, 'pop on empty does nothing');

// first push allocates 8 slots, the ninth push doubles
assert.equal(push(1), 1);
assert.equal(capacity(), 8);
assert.equal(lastRealloc(), 1);
assert.equal(capBefore(), 0);
assert.equal(capAfter(), 8);
for (let i = 2; i <= 8; i++) { push(i); assert.equal(lastRealloc(), 0, `push ${i} has room`); }
push(9);
assert.equal(lastRealloc(), 1);
assert.equal(capBefore(), 8);
assert.equal(capAfter(), 16);
assert.equal(size(), 9);

// events: the last write produced exactly one PUSHBACK event
assert.equal(evCount(), 1);
assert.equal(evType(0), 0);
assert.equal(evOld(0), 8);
assert.equal(evNew(0), 9);

// insert / erase shift the elements
assert.equal(insert(0, 100), 1);
assert.equal(at(0), 100);
assert.equal(at(1), 1);
assert.equal(size(), 10);
assert.equal(erase(0), 1);
assert.equal(at(0), 1);
assert.equal(insert(99, 1), 0, 'index past the end is rejected');
assert.equal(erase(99), 0);

// span and iterators agree with each other
assert.equal(spanSum(), 45);
assert.equal(iterSum(), 45);

// aliasing through the binding
assert.equal(pushAlias(2), 1);
assert.equal(at(size() - 1), 3);
assert.equal(insertAlias(0, 4), 1);
assert.equal(at(0), 5);

// reserve / shrink / clear
assert.equal(reserve(100), 1);
assert.equal(capacity(), 100);
assert.equal(evType(0), 8);
assert.equal(shrink(), 1);
assert.equal(capacity(), size());
assert.equal(clear(), 1);
assert.equal(size(), 0);
assert.equal(evType(0), 6);

// the three growth ratios take different paths
create(1, 0);
for (let i = 0; i < 9; i++) push(i);
assert.equal(capacity(), 12, '3/2 of 8');
create(2, 0);
for (let i = 0; i < 9; i++) push(i);
assert.equal(capacity(), 10, '5/4 of 8');

// built-in aliasing probe
assert.equal(aliasRun(), 1);
assert.deepEqual([0, 1, 2, 3, 4, 5].map(aliasResult), [8, 16, 30, 30, 80, 80]);

// growth experiment
assert.equal(growthRun(3, 10), 0);
assert.equal(growthRun(0, 0), 0);
assert.equal(growthRun(0, 1000), 1);
assert.equal(growth(0), 8, 'reallocations: 8,16,...,1024 is 8 allocations');
assert.equal(growth(2), 1024);
assert.equal(growth(6), 2);
assert.equal(growth(7), 1);
assert.equal(stepCap(0), 8);
assert.equal(stepCap(1), 16);
assert.ok(stepCount() >= 8);
growthRun(1, 1000);
assert.equal(growth(0), 13, '3/2 from 8: 8,12,18,27,40,60,90,135,202,303,454,681,1021');

console.log('vectorpro test passed');
