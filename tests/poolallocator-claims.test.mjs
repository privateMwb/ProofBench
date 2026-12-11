// Unit tests for the claim evaluators, using hand-made measurements. No WebAssembly needed.
import assert from 'node:assert/strict';
import {
  evaluateHeap, evaluateModel, evaluateWrites, evaluateConst, evaluateStats, evaluateTyped, evaluateAlign, evaluateMove,
  CLAIMS, VERIFY_SIGS, MODEL_CONFIGS, CONST_BLOCKS, CONTROL_SCAN_BLOCKS, CONTROL_RELINK_BLOCKS, ALIGNMENTS,
} from '../site/js/poolallocator-claims.js';

const status = (r) => r.status;

// the claims and the signatures they need
assert.equal(CLAIMS.length, 8);
for (const c of CLAIMS) assert.ok(c.id && c.quote && c.title && c.how && typeof c.run === 'function', c.id);
assert.equal(new Set(CLAIMS.map((c) => c.id)).size, CLAIMS.length);
for (const name of ['verify_heap_run', 'verify_model_run', 'verify_writes_run', 'verify_const_run', 'verify_stats_run', 'verify_layout',
  'verify_typed_run', 'verify_throw_run', 'verify_align_run', 'verify_move_run']) assert.ok(VERIFY_SIGS[name], name);

// ---- heap
const phase = (over = {}) => ({ constructAllocs: 1, constructFrees: 0, duringAllocs: 0, duringFrees: 0, ops: 1000, refused: 5000, totalFrees: 1, totalAllocs: 1, ...over });
const heap = (over = {}, selftest = 3) => ({
  selftest,
  rows: [0, 1, 2].map((workload) => ({ workload, ok: true, plain: phase(), stats: phase(), base: phase({ constructAllocs: 0, duringAllocs: 1000, totalFrees: 1000 }) })),
  ...over,
});
assert.equal(status(evaluateHeap(heap())), 'pass');
assert.match(evaluateHeap(heap()).headline, /Exactly 1 allocation/);
assert.equal(status(evaluateHeap(heap({}, 0))), 'error', 'a counter that fails its self-test proves nothing');
{ const h = heap(); h.rows[1].plain = phase({ duringAllocs: 3 }); assert.equal(status(evaluateHeap(h)), 'fail'); assert.match(evaluateHeap(h).headline, /3 allocations/); }
{ const h = heap(); h.rows[0].stats = phase({ constructAllocs: 2 }); assert.equal(status(evaluateHeap(h)), 'fail'); assert.match(evaluateHeap(h).headline, /Pool<true>/); }
{ const h = heap(); h.rows[2].plain = phase({ totalFrees: 2 }); assert.equal(status(evaluateHeap(h)), 'fail'); }
{ const h = heap(); h.rows[0].base = phase({ duringAllocs: 0 }); assert.equal(status(evaluateHeap(h)), 'error', 'a baseline the counter never saw allocate'); }
{ const h = heap(); h.rows[0].ok = false; assert.equal(status(evaluateHeap(h)), 'error'); }

// ---- model
const model = (over = {}) => ({ runs: MODEL_CONFIGS.map(([blocks, size]) => ({ blocks, size, ok: true, steps: 100000, differences: 0, firstBad: -1, served: 50000, refused: 30000,
  reused: 20000, batches: 9000, shortBatches: 500, foreign: 8000, resets: 90, owns: 13000, maxLive: blocks, ...over })) });
assert.equal(status(evaluateModel(model())), 'pass');
assert.equal(status(evaluateModel(model({ differences: 1, firstBad: 77 }))), 'fail');
assert.match(evaluateModel(model({ differences: 1, firstBad: 77 })).headline, /step 77/);
assert.equal(status(evaluateModel(model({ reused: 0 }))), 'error', 'the free list was never reached');
assert.equal(status(evaluateModel(model({ refused: 0 }))), 'error', 'the pool was never full');
assert.equal(status(evaluateModel(model({ ok: false }))), 'error');

// ---- writes
const writes = (over = {}) => ({ ok: true, bytes: 2048, virgin: 0, inWord: 16, outside: 0, reuse: 0, reset: 0, afterReset: 0, word: 4, released: 4, fromVirgin: 40, ...over });
assert.equal(status(evaluateWrites(writes())), 'pass');
assert.equal(status(evaluateWrites(writes({ virgin: 12 }))), 'fail');
assert.match(evaluateWrites(writes({ virgin: 12 })).headline, /virgin/);
assert.equal(status(evaluateWrites(writes({ outside: 1 }))), 'fail');
assert.equal(status(evaluateWrites(writes({ reset: 64 }))), 'fail');
assert.equal(status(evaluateWrites(writes({ reuse: 4 }))), 'fail');
assert.equal(status(evaluateWrites(writes({ inWord: 0 }))), 'error', 'a check that could not see a write');
assert.equal(status(evaluateWrites(writes({ ok: false }))), 'error');

// ---- constant time
const rows = (blocks, ns) => blocks.map((b, i) => ({ blocks: b, ns: ns[i], made: 1e6 }));
const timing = (cycle = [1.1, 1.1, 1.2, 1.3], reset = [1.4, 1.4, 1.5, 1.4], scan = [60, 240, 950], relink = [150, 600, 2400]) => ({
  resolutionNs: 5000, cycle: rows(CONST_BLOCKS, cycle), reset: rows(CONST_BLOCKS, reset), scan: rows(CONTROL_SCAN_BLOCKS, scan), relink: rows(CONTROL_RELINK_BLOCKS, relink) });
assert.equal(status(evaluateConst(timing())), 'pass');
assert.equal(status(evaluateConst(timing([1, 2, 4, 9]))), 'fail');
assert.match(evaluateConst(timing([1, 2, 4, 9])).headline, /allocate\(\) \/ deallocate\(\) grew 9\.0×/);
assert.equal(status(evaluateConst(timing(undefined, [1, 2, 4, 9]))), 'fail');
assert.match(evaluateConst(timing(undefined, [1, 2, 4, 9])).headline, /reset\(\) grew/);
assert.equal(status(evaluateConst(timing(undefined, undefined, [60, 70, 80]))), 'error', 'a control that does not grow');
assert.equal(status(evaluateConst(timing(undefined, undefined, undefined, [100, 110, 120]))), 'error');
{ const t = timing(); t.cycle[0] = { bad: true, blocks: 1000 }; assert.equal(status(evaluateConst(t)), 'error'); }

// ---- stats
const layout = (over = {}) => ({ plain: 44, stats: 60, statsStruct: 16, members: 44, hasStatsOn: true, hasStatsOff: false, wordSize: 4, ...over });
const stats = (over = {}, lay = {}) => ({ runs: [0, 1, 2].map(() => ({ ok: true, steps: 300000, mismatches: 0, firstBad: -1, served: 600000, refused: 100000, peak: 1000, total: 300, deallocs: 200, ...over })), layout: layout(lay) });
assert.equal(status(evaluateStats(stats())), 'pass');
assert.equal(status(evaluateStats(stats({ mismatches: 1, firstBad: 9 }))), 'fail');
assert.equal(status(evaluateStats(stats({}, { stats: 64 }))), 'fail');
assert.match(evaluateStats(stats({}, { stats: 64 })).headline, /not free/);
assert.equal(status(evaluateStats(stats({}, { plain: 60 }))), 'fail');
assert.equal(status(evaluateStats(stats({}, { hasStatsOff: true }))), 'fail');
assert.equal(status(evaluateStats(stats({ ok: false }))), 'error');

// ---- typed
const typed = (t = {}, x = {}) => ({ ok: true,
  typed: { lvalueCopies: 1, lvalueMoves: 0, rvalueCopies: 0, rvalueMoves: 1, directCtors: 1, a: 1, b10: 25, fullNull: true, fullCtors: 0, dtors: 1, usedBefore: 4, usedAfter: 3,
    reused: true, wideAligned: true, foreignDtors: 0, foreignUsedChanged: false, ...t },
  thrown: { threw: true, dtors: 0, usedBefore: 1, usedAfter: 1, freeBefore: 3, freeAfter: 3, allocsBefore: 1, allocsAfter: 2, deallocsBefore: 0, deallocsAfter: 1, sameBlock: true, lost: 0, totalBefore: 1, totalAfter: 2, ...x } });
assert.equal(status(evaluateTyped(typed())), 'pass');
assert.equal(status(evaluateTyped(typed({ lvalueCopies: 2 }))), 'fail');
assert.equal(status(evaluateTyped(typed({ rvalueCopies: 1, rvalueMoves: 0 }))), 'fail');
assert.equal(status(evaluateTyped(typed({ fullNull: false }))), 'fail');
assert.equal(status(evaluateTyped(typed({ usedAfter: 4 }))), 'fail');
assert.equal(status(evaluateTyped(typed({ foreignDtors: 1 }))), 'fail');
assert.equal(status(evaluateTyped(typed({ wideAligned: false }))), 'fail');
assert.equal(status(evaluateTyped({}, {})), 'error');
assert.equal(status(evaluateTyped(typed({}, { usedAfter: 2, freeAfter: 2 }))), 'fail', 'a block that was lost');
assert.match(evaluateTyped(typed({}, { usedAfter: 2, freeAfter: 2 })).headline, /back/);
assert.equal(status(evaluateTyped(typed({}, { lost: 3 }))), 'fail');
assert.equal(status(evaluateTyped(typed({}, { sameBlock: false }))), 'fail');
assert.equal(status(evaluateTyped(typed({}, { dtors: 1 }))), 'fail', 'a destructor ran for an object that was never constructed');
assert.match(evaluateTyped(typed()).notes.join(' '), /allocations_/, 'the note about the counters stays');

// ---- alignment
const align = (over = {}) => ({ runs: ALIGNMENTS.map((alignment) => ({ alignment, ok: true, checked: 4000, misaligned: 0, stride: 0, corrupt: 0, owns: 0, capacity: 0, larger: 50, ...over })) });
assert.equal(status(evaluateAlign(align())), 'pass');
assert.equal(status(evaluateAlign(align({ misaligned: 3 }))), 'fail');
assert.match(evaluateAlign(align({ misaligned: 3 })).headline, /3 misaligned/);
assert.equal(status(evaluateAlign(align({ stride: 1 }))), 'fail');
assert.equal(status(evaluateAlign(align({ corrupt: 1 }))), 'fail');
assert.equal(status(evaluateAlign(align({ owns: 2 }))), 'fail');
assert.equal(status(evaluateAlign(align({ capacity: 2 }))), 'fail');
assert.equal(status(evaluateAlign(align({ larger: 0 }))), 'error', 'no pool with an alignment above its block size');
assert.equal(status(evaluateAlign(align({ ok: false }))), 'error');

// ---- move
const move = (over = {}) => ({ ok: true, srcCap: 0, srcTotal: 0, srcUsed: 0, srcAllocNull: true, srcOwns: false, dstCap: 3200, dstTotal: 100, dstUsed: 3, dstAllocs: 5, dstOwns: true,
  listCarried: true, moveCalls: 0, assignFrees: 1, assignNews: 0, selfMoveOk: true, reuseOk: true, totalNew: 3, totalDelete: 3, ...over });
assert.equal(status(evaluateMove(move())), 'pass');
assert.equal(status(evaluateMove(move({ srcCap: 3200 }))), 'fail');
assert.equal(status(evaluateMove(move({ srcAllocNull: false }))), 'fail');
assert.equal(status(evaluateMove(move({ dstUsed: 0 }))), 'fail');
assert.equal(status(evaluateMove(move({ dstOwns: false }))), 'fail');
assert.equal(status(evaluateMove(move({ listCarried: false }))), 'fail');
assert.equal(status(evaluateMove(move({ moveCalls: 2 }))), 'fail');
assert.equal(status(evaluateMove(move({ assignFrees: 0 }))), 'fail');
assert.equal(status(evaluateMove(move({ selfMoveOk: false }))), 'fail');
assert.equal(status(evaluateMove(move({ totalDelete: 2 }))), 'fail');
assert.equal(status(evaluateMove(move({ ok: false }))), 'error');

console.log('poolallocator claim evaluator tests passed');
