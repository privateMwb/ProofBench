// Loads the built PoolAllocator demo module in Node and checks the binding end to end.
import assert from 'node:assert/strict';
import create from '../site/wasm/poolallocator/poolallocator.js';

const m = await create();
const f = (name, n = 0) => m.cwrap(name, 'number', Array(n).fill('number'));
const make = f('pa_create', 3), alloc = f('pa_alloc'), batch = f('pa_alloc_batch', 1), batchAt = f('pa_batch', 1), last = f('pa_last_value', 1);
const free = f('pa_free', 1), freeBatch = f('pa_free_batch'), obj = f('pa_create_obj', 1), probe = f('pa_probe', 1), foreign = f('pa_free_foreign', 1);
const reset = f('pa_reset'), move = f('pa_move'), moveRes = f('pa_move_result', 1), info = f('pa_info', 1), stat = f('pa_stat', 1), block = f('pa_block', 1);
const [TOTAL, USED, FREE, CAP, STRIDE, BSIZE, ALIGN, VIRGIN, ONLIST, DTORS] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const [ALLOCS_TOTAL, PEAK, ALLOCS, DEALLOCS] = [0, 1, 2, 3];
const states = (n) => Array.from({ length: n }, (_, i) => block(i));

// no pool yet
assert.equal(alloc(), -2);
assert.equal(info(TOTAL), -1);
assert.equal(obj(1), -2);

// arguments the demo does not accept
assert.equal(make(8, 16, 8), 0, 'block size below 16');
assert.equal(make(512, 16, 8), 0, 'block size above 256');
assert.equal(make(32, 3, 8), 0, 'fewer than 4 blocks');
assert.equal(make(32, 1000, 8), 0, 'more than 256 blocks');
assert.equal(make(32, 16, 12), 0, 'alignment not a power of two');
assert.equal(make(32, 16, 4), 0, 'alignment below 8');
assert.equal(make(32, 16, 8192), 0, 'alignment above 4096');
assert.equal(make(32, 16, 8), 1);
assert.deepEqual([TOTAL, USED, FREE, CAP, STRIDE, BSIZE, ALIGN, VIRGIN, ONLIST, DTORS].map(info), [16, 0, 16, 512, 32, 32, 8, 16, 0, 0]);
assert.deepEqual([0, 1, 2, 3].map(stat), [0, 0, 0, 0], 'finding the buffer address left no trace in the statistics');
assert.deepEqual(states(16), Array(16).fill(0));
assert.equal(block(16), -1);

// virgin blocks come out in order; the free list is used first, most recently freed first
assert.equal(alloc(), 0);
assert.equal(last(1), 0, 'block 0 was virgin memory');
assert.equal(alloc(), 1);
assert.equal(alloc(), 2);
assert.equal(info(USED), 3);
assert.equal(free(0), 1);
assert.equal(free(2), 1);
assert.equal(free(2), 0, 'freeing a block that is not allocated does nothing');
assert.deepEqual([info(USED), info(ONLIST), info(VIRGIN)], [1, 2, 13]);
assert.equal(alloc(), 2, 'the most recently freed block comes back first');
assert.deepEqual([last(0), last(1), last(2)], [2, 1, 1]);
assert.equal(alloc(), 0);
assert.equal(last(2), 1);
assert.equal(alloc(), 3, 'only now does the watermark move');
assert.equal(last(1), 0);
assert.deepEqual([0, 1, 2, 3].map(stat), [6, 4, 6, 2]);

// batch: free list first, then virgin memory, fewer than asked when short
assert.equal(batch(0), -3);
assert.equal(batch(300), -3);
assert.equal(free(1), 1);
assert.equal(batch(3), 3);
assert.deepEqual([0, 1, 2].map(batchAt), [1, 4, 5]);
const left = info(FREE);
assert.equal(batch(100), left, 'returns what is left, not what was asked for');
assert.equal(info(FREE), 0);
assert.equal(alloc(), -1, 'exhausted: a plain nullptr');
assert.equal(batch(5), 0);
assert.equal(info(USED), 16);
assert.equal(freeBatch(), 8, 'every second raw block: 8 of 16');
assert.equal(info(FREE), 8);
assert.equal(freeBatch(), 4);

// pointers that are not the pool's
reset();
assert.equal(alloc(), 0);
assert.deepEqual([0, 1, 2, 3, 4, 5].map(probe), [1, 1, 0, 0, 0, 0]);
for (const k of [2, 3, 4, 5]) assert.equal(foreign(k), 1, `deallocate of a foreign pointer, kind ${k}, changes nothing`);
assert.equal(foreign(0), -3);
assert.equal(probe(9), -3);
assert.equal(info(USED), 1);

// typed storage
make(32, 8, 16);
assert.equal(obj(1), 0);
assert.equal(block(0), 3);
assert.equal(obj(2), 1);
assert.equal(block(1), 4);
assert.equal(free(0), 1);
assert.equal(info(DTORS), 1, 'destroy() ran the Particle destructor');
assert.equal(free(1), 1);
assert.equal(info(DTORS), 1, 'Vec4 has no destructor to run');
make(32, 8, 8);
assert.equal(obj(2), -3, 'an alignment above the pool is refused before the library can assert');
assert.equal(obj(9), -3);

// a constructor that throws gives its block back
make(32, 4, 8);
assert.equal(obj(1), 0);
assert.deepEqual([info(USED), info(FREE), info(VIRGIN), info(ONLIST)], [1, 3, 3, 0]);
const before = [0, 1, 2, 3].map(stat);
assert.equal(obj(3), -4, 'the constructor threw and the exception reached the caller');
assert.deepEqual([info(USED), info(FREE)], [1, 3], 'no block was lost');
assert.deepEqual([info(VIRGIN), info(ONLIST)], [2, 1], 'the block that was virgin is now on the free list');
assert.equal(block(1), 1);
assert.deepEqual([0, 1, 2, 3].map(stat), [before[0] + 1, before[1] + 1, before[2] + 1, before[3] + 1], 'the counters see one allocation and one deallocation');
assert.equal(alloc(), 1, 'and it is the next block handed out');
for (let i = 0; i < 50; i++) { if (alloc() < 0) break; }
assert.equal(obj(3), -1, 'a full pool never reaches the constructor');
assert.equal(info(DTORS), 0);

// reset
assert.equal(reset(), 1);
assert.deepEqual([info(USED), info(FREE), info(VIRGIN), info(ONLIST)], [0, 4, 4, 0]);
assert.deepEqual([0, 1, 2, 3].map(stat), [0, 0, 0, 0]);

// move out and back
make(64, 10, 16);
for (let i = 0; i < 4; i++) alloc();
assert.equal(move(), 1);
const r = Array.from({ length: 9 }, (_, i) => moveRes(i));
assert.deepEqual(r, [0, 0, 0, 1, 0, 640, 10, 4, 1]);
assert.equal(moveRes(9), -1);
assert.deepEqual([info(TOTAL), info(USED), info(CAP)], [10, 4, 640], 'moved back, nothing lost');
assert.equal(alloc(), 4);
console.log('poolallocator demo test passed');
