// Loads the built ArenaAllocator demo module in Node and checks the binding end to end.
import assert from 'node:assert/strict';
import create from '../site/wasm/arenaallocator/arenaallocator.js';

const m = await create();
const f = (name, args = []) => m.cwrap(name, 'number', args.map(() => 'number'));
const make = f('aa_create', [0, 0]);
const alloc = f('aa_alloc', [0, 0]);
const huge = f('aa_alloc_huge', [0]);
const hugeSize = f('aa_huge_size', [0]);
const obj = f('aa_create_obj', [0]);
const begin = f('aa_begin_frame');
const end = f('aa_end_frame');
const scope = f('aa_scope', [0]);
const reset = f('aa_reset');
const move = f('aa_move');
const moveRes = f('aa_move_result', [0]);
const info = f('aa_info', [0]);
const stat = f('aa_stat', [0]);
const block = f('aa_block', [0, 0]);
const [CAP, USED, REMAINING, DEPTH, BLOCKS, BASE] = [0, 1, 2, 3, 4, 5];

// no arena yet
assert.equal(alloc(8, 8), -2);
assert.equal(info(CAP), -1);

// arguments the demo does not accept
assert.equal(make(8, 16), 0, 'capacity below 16');
assert.equal(make(100000, 16), 0, 'capacity above 65536');
assert.equal(make(1024, 24), 0, 'base alignment not a power of two');
assert.equal(make(1024, 8), 0, 'base alignment below 16');
assert.equal(make(1024, 8192), 0, 'base alignment above 4096');
assert.equal(make(1024, 16), 1);
assert.deepEqual([CAP, USED, REMAINING, DEPTH, BLOCKS, BASE].map(info), [1024, 0, 1024, 0, 0, 16]);

// allocate: offsets, padding, refusal
assert.equal(alloc(100, 8), 0);
assert.equal(alloc(10, 16), 112, 'aligned up from 100 to 112');
assert.equal(info(USED), 122);
assert.equal(alloc(2000, 1), -1, 'out of space is a plain nullptr');
assert.equal(info(USED), 122, 'a refused request changes nothing');
assert.equal(alloc(8, 32), -3, 'alignment above the base is refused before the library can assert');
assert.equal(alloc(8, 3), -3, 'alignment that is not a power of two');
assert.equal(alloc(-1, 8), -3);
assert.equal(alloc(0, 1), 122, 'a zero-size block is allowed');
assert.equal(info(BLOCKS), 3);
assert.deepEqual([0, 1, 2, 3, 4].map((fld) => block(1, fld)), [112, 10, 16, 0, 0]);
assert.equal(block(99, 0), -1);

// near-SIZE_MAX requests are refused and change nothing
assert.equal(huge(0), 1);
assert.equal(huge(15), 1);
assert.equal(info(USED), 122);
assert.ok(hugeSize(0) > 2 ** 31, 'SIZE_MAX is huge');
assert.ok(hugeSize(0) >= hugeSize(15));
if (hugeSize(0) === 4294967295) assert.equal(hugeSize(0) - hugeSize(15), 15, 'a 32-bit WebAssembly size_t');

// typed storage lands where its alignment says
assert.equal(obj(1), 124, 'Particle: 8 bytes at alignment 4');
assert.equal(info(USED), 132);
assert.equal(obj(2), 144, 'Vec4: alignas(16)');
assert.equal(obj(3), -3, 'CacheLine needs base alignment 64');
assert.equal(obj(9), -3, 'unknown kind');
assert.deepEqual([0, 1, 2, 3].map(stat), [100 + 10 + 0 + 8 + 16, 160, 160, 5], 'total, current, peak, allocations');

// frames: rewound exactly, at most eight, blocks dropped with them
assert.equal(end(), 0, 'no frame is open');
assert.equal(begin(), 1);
assert.equal(alloc(50, 1), 160);
assert.equal(info(USED), 210);
assert.equal(info(BLOCKS), 6);
assert.equal(end(), 1);
assert.equal(info(USED), 160);
assert.equal(info(BLOCKS), 5);
assert.equal(info(DEPTH), 0);
assert.equal(stat(1), 160, 'currentUsed_ follows the rewind');
assert.equal(stat(2), 210, 'peakUsed_ does not');
assert.equal(stat(3), 6, 'allocations_ does not');
for (let i = 0; i < 8; i++) assert.equal(begin(), 1);
assert.equal(begin(), 0, 'a ninth frame is refused by the binding, not asserted by the library');
assert.equal(info(DEPTH), 8);
for (let i = 0; i < 8; i++) assert.equal(end(), 1);

// a zero-size block made just before a frame is not dropped by that frame's rewind
assert.equal(alloc(0, 1), 160);
assert.equal(begin(), 1);
assert.equal(alloc(8, 8), 160);
assert.equal(end(), 1);
assert.deepEqual([info(USED), info(BLOCKS)], [160, 6]);

// ArenaScope, normal exit and exception
assert.equal(scope(0), 160);
assert.equal(scope(1), 160);
assert.equal(info(DEPTH), 0);
assert.equal(info(BLOCKS), 6);
assert.equal(stat(3), 6 + 1 + 1 + 6, 'six allocations went through the scopes');

// a constructor that throws: the exception reaches the caller, no object exists, and create() gives the storage back,
// so the arena is exactly as it was (cursor, statistics and block log)
const usedBefore = info(USED);
const allocsBefore = stat(3);
const totalBefore = stat(0);
const blocksBefore = info(BLOCKS);
assert.equal(obj(4), -4);
assert.equal(info(USED), usedBefore, 'the reserved bytes are given back');
assert.equal(stat(3), allocsBefore, 'allocations_ is restored');
assert.equal(stat(0), totalBefore, 'totalAllocated_ is restored');
assert.equal(info(BLOCKS), blocksBefore, 'nothing is logged for an object that was never built');
assert.equal(alloc(16, 16) >= 0, true, 'the arena is still usable');

// move out and back: source empty, destination has everything, same buffer
const usedNow = info(USED);
assert.equal(begin(), 1);
assert.equal(move(), 1);
assert.deepEqual([0, 1, 2, 3].map(moveRes), [0, 0, 0, 1], 'moved-from: capacity, used, frames, allocate() is nullptr');
assert.deepEqual([4, 5, 6, 7].map(moveRes), [1024, usedNow, 1, 1], 'new arena: capacity, used, frames, same buffer');
assert.equal(moveRes(8), -1);
assert.equal(info(USED), usedNow, 'moved back');
assert.equal(info(DEPTH), 1);
assert.equal(end(), 1);

// reset
assert.equal(reset(), 1);
assert.deepEqual([USED, DEPTH, BLOCKS].map(info), [0, 0, 0]);
assert.deepEqual([0, 1, 2, 3].map(stat), [0, 0, 0, 0], 'reset clears the statistics');

// a larger base alignment allows a CacheLine, and a page-aligned block
assert.equal(make(4096, 4096), 1);
assert.equal(alloc(1, 1), 0);
assert.equal(obj(3), 64);
assert.equal(alloc(100, 4096), -1, 'the next 4096 boundary is outside a 4096-byte arena');
assert.equal(make(65536, 4096), 1);
assert.equal(alloc(1, 1), 0);
assert.equal(alloc(100, 4096), 4096);

// a full arena says so for every kind of request
assert.equal(make(64, 16), 1);
assert.equal(alloc(64, 1), 0);
assert.equal(alloc(1, 1), -1);
assert.equal(obj(1), -1);
assert.equal(obj(2), -1);
assert.equal(obj(4), -1, 'the constructor is not reached when the arena is full');
assert.equal(scope(0), -1);
console.log('arenaallocator test passed');
