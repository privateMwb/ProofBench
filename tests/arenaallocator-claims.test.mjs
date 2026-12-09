// Unit tests for the claim evaluators, using hand-made measurements. No WebAssembly needed.
import assert from 'node:assert/strict';
import {
  evaluateHeap, evaluateBounds, evaluateConst, evaluateFrames, evaluateStats, evaluateTyped, evaluateAlign, evaluateMove,
  CLAIMS, VERIFY_SIGS, BOUNDS_CAPACITIES, CONST_CAPACITIES, CONST_CONTROL_CAPACITIES, ALIGN_BASES,
} from '../site/js/arenaallocator-claims.js';

const status = (r) => r.status;

// the claims and the signatures they need
assert.equal(CLAIMS.length, 8);
for (const c of CLAIMS) assert.ok(c.id && c.quote && c.title && c.how && typeof c.run === 'function', c.id);
assert.equal(new Set(CLAIMS.map((c) => c.id)).size, CLAIMS.length);
for (const name of ['verify_heap_run', 'verify_bounds_run', 'verify_const_run', 'verify_frames_run', 'verify_scope_run', 'verify_stats_run',
  'verify_layout', 'verify_typed_run', 'verify_throw_run', 'verify_align_run', 'verify_move_run']) assert.ok(VERIFY_SIGS[name], name);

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
{
  const h = heap(); h.rows[1].plain = phase({ duringAllocs: 3 });
  assert.equal(status(evaluateHeap(h)), 'fail');
  assert.match(evaluateHeap(h).headline, /3 allocations/);
}
{ const h = heap(); h.rows[0].stats = phase({ constructAllocs: 2 }); assert.equal(status(evaluateHeap(h)), 'fail'); assert.match(evaluateHeap(h).headline, /Arena<true>/); }
{ const h = heap(); h.rows[2].plain = phase({ totalFrees: 2 }); assert.equal(status(evaluateHeap(h)), 'fail'); }
{ const h = heap(); h.rows[0].base = phase({ duringAllocs: 0 }); assert.equal(status(evaluateHeap(h)), 'error', 'a baseline the counter never saw allocate'); }
{ const h = heap(); h.rows[0].ok = false; assert.equal(status(evaluateHeap(h)), 'error'); }

// ---- bounds
const bounds = (over = {}) => ({ runs: BOUNDS_CAPACITIES.map((capacity) => ({ capacity, ok: true, steps: 100000, accepted: 60000, refused: 40000, mismatches: 0, exactOk: 10000, exactTried: 10000,
  overRefused: 10000, overTried: 10000, hugeRefused: 30000, hugeTried: 30000, stateChanged: 0, firstBad: -1, ...over })) });
assert.equal(status(evaluateBounds(bounds())), 'pass');
assert.equal(status(evaluateBounds(bounds({ mismatches: 2, firstBad: 77 }))), 'fail');
assert.match(evaluateBounds(bounds({ mismatches: 2, firstBad: 77 })).headline, /step 77/);
assert.equal(status(evaluateBounds(bounds({ hugeTried: 0, hugeRefused: 0 }))), 'error', 'no boundary cases reached');
assert.equal(status(evaluateBounds(bounds({ ok: false }))), 'error');

// ---- constant time
const flat = (ns) => CONST_CAPACITIES.map((capacity, i) => ({ capacity, ns: ns[i], made: 6e6, perFill: capacity / 16 }));
const ctl = (ns) => CONST_CONTROL_CAPACITIES.map((capacity, i) => ({ capacity, ns: ns[i], made: 1e5, perFill: capacity / 16 }));
const timing = (a = [2.0, 2.1, 2.2, 2.3], c = [70, 300, 1200]) => ({ resolutionNs: 5000, arena: flat(a), control: ctl(c) });
assert.equal(status(evaluateConst(timing())), 'pass');
assert.equal(status(evaluateConst(timing([2, 3, 6, 12]))), 'fail', 'six times slower at the large size');
assert.match(evaluateConst(timing([2, 3, 6, 12])).headline, /6\.0×/);
assert.equal(status(evaluateConst(timing(undefined, [70, 80, 90]))), 'error', 'a control that does not grow cannot validate the check');
assert.equal(status(evaluateConst({ ...timing(), arena: flat([2, 2, 0, 2]) })), 'error', 'a zero timing');
assert.equal(status(evaluateConst({ ...timing(), arena: [{ bad: true }, ...flat([2, 2, 2, 2]).slice(1)] })), 'error');

// ---- frames
const frameRun = (over = {}) => ({ ok: true, steps: 300000, mismatches: 0, maxDepth: 8, closed: 25000, resets: 8000, firstBad: -1, closedWithAllocs: 20000, statsWrong: 0, ...over });
const scopes = (over = {}) => [0, 1].flatMap((mode) => [1, 2, 4, 8].map((depth) => ({ mode, depth, ok: true, before: 100, inside: 400, after: 100, depthInside: depth, depthAfter: 0, caught: mode === 1, ...over })));
const frames = (runOver = {}, scopeOver = {}) => ({ runs: [0, 1, 2].map(() => frameRun(runOver)), scopes: scopes(scopeOver) });
assert.equal(status(evaluateFrames(frames())), 'pass');
assert.equal(status(evaluateFrames(frames({ mismatches: 3, firstBad: 9 }))), 'fail');
assert.equal(status(evaluateFrames(frames({}, { after: 140 }))), 'fail', 'a scope that does not rewind');
assert.match(evaluateFrames(frames({}, { after: 140 })).headline, /140/);
assert.equal(status(evaluateFrames(frames({}, { depthAfter: 1 }))), 'fail', 'a frame left open');
assert.equal(status(evaluateFrames(frames({ maxDepth: 5 }))), 'error', 'never reached eight');
assert.equal(status(evaluateFrames(frames({ closedWithAllocs: 0 }))), 'error');

// ---- stats
const statsRun = (over = {}) => ({ ok: true, steps: 300000, mismatches: 0, firstBad: -1, served: 200000, refused: 50, peak: 900, total: 40000, allocations: 300, ...over });
const layout = (over = {}) => ({ plain: 52, stats: 68, statsStruct: 16, members: 52, hasStatsOn: true, hasStatsOff: false, wordSize: 4, ...over });
const stats = (runOver = {}, layOver = {}) => ({ runs: [0, 1, 2].map(() => statsRun(runOver)), layout: layout(layOver) });
assert.equal(status(evaluateStats(stats())), 'pass');
assert.equal(status(evaluateStats(stats({ mismatches: 1, firstBad: 4 }))), 'fail');
assert.equal(status(evaluateStats(stats({}, { plain: 56, stats: 72 }))), 'fail', 'the off arena is bigger than its data members');
assert.match(evaluateStats(stats({}, { plain: 56, stats: 72 })).headline, /not free/);
assert.equal(status(evaluateStats(stats({}, { stats: 60 }))), 'fail', 'the statistics add less than their size: layout is not what the check assumes');
assert.equal(status(evaluateStats(stats({}, { hasStatsOff: true }))), 'fail');
assert.equal(status(evaluateStats(stats({ ok: false }))), 'error');

// ---- typed storage
const typed = (tOver = {}, xOver = {}) => ({ ok: true,
  typed: { lvalueCopies: 1, lvalueMoves: 0, rvalueCopies: 0, rvalueMoves: 1, directCtors: 1, a: 1, b10: 25, fullNull: true, fullCtors: 0, dtors: 1, usedBefore: 48, usedAfter: 48, wideAligned: true, alignedCount: 6, ...tOver },
  thrown: { threw: true, dtors: 0, usedBefore: 10, usedAfter: 34, allocsBefore: 1, allocsAfter: 2, totalBefore: 10, totalAfter: 34, nextOk: true, nextAligned: true, usedNext: 64, depth: 1, ...xOver } });
assert.equal(status(evaluateTyped(typed())), 'partial', 'the storage of a throwing constructor stays reserved');
assert.match(evaluateTyped(typed()).headline, /10 to 34/);
assert.equal(status(evaluateTyped(typed({}, { usedAfter: 10, allocsAfter: 1, totalAfter: 10 }))), 'pass', 'a library that rolls back');
assert.equal(status(evaluateTyped(typed({}, { usedAfter: 10, allocsAfter: 2, totalAfter: 10 }))), 'partial', 'cursor restored but statistics not');
assert.equal(status(evaluateTyped(typed({ lvalueCopies: 2 }))), 'fail', 'an extra copy');
assert.equal(status(evaluateTyped(typed({ rvalueMoves: 0, rvalueCopies: 1 }))), 'fail', 'not forwarded');
assert.equal(status(evaluateTyped(typed({ fullNull: false }))), 'fail');
assert.equal(status(evaluateTyped(typed({ fullCtors: 1 }))), 'fail', 'constructed although the allocation failed');
assert.equal(status(evaluateTyped(typed({ usedAfter: 40 }))), 'fail', 'destroy() gave storage back');
assert.equal(status(evaluateTyped(typed({ wideAligned: false }))), 'fail');
assert.equal(status(evaluateTyped(typed({}, { nextOk: false }))), 'fail', 'unusable after the exception');
assert.equal(status(evaluateTyped(typed({}, { threw: false }))), 'fail', 'exception swallowed');
assert.equal(status(evaluateTyped({ ...typed(), ok: false })), 'error');

// ---- alignment
const align = (over = {}) => ({ runs: ALIGN_BASES.map((base) => ({ base, ok: true, checked: 200000, misaligned: 0, outside: 0, overlap: 0, baseWrong: false, loose: 0, maxAlign: base, ...over })) });
assert.equal(status(evaluateAlign(align())), 'pass');
assert.equal(status(evaluateAlign(align({ misaligned: 4 }))), 'fail');
assert.match(evaluateAlign(align({ misaligned: 4 })).headline, /misaligned/);
assert.equal(status(evaluateAlign(align({ overlap: 1 }))), 'fail');
assert.equal(status(evaluateAlign(align({ loose: 2 }))), 'fail');
assert.equal(status(evaluateAlign(align({ baseWrong: true }))), 'fail');
assert.equal(status(evaluateAlign(align({ maxAlign: 8 }))), 'error', 'never asked for the largest alignment');

// ---- move
const mv = (over = {}) => ({ ok: true, srcCap: 0, srcUsed: 0, srcDepth: 0, srcAllocNull: true, dstCap: 4096, dstUsed: 180, dstDepth: 2, dstAllocs: 3, sameBuffer: true,
  newCalls: 0, assignFrees: 1, selfMoveOk: true, reuseOk: true, totalNew: 3, totalDelete: 3, ...over });
assert.equal(status(evaluateMove(mv())), 'pass');
assert.equal(status(evaluateMove(mv({ srcCap: 4096 }))), 'fail', 'the source kept its buffer');
assert.equal(status(evaluateMove(mv({ newCalls: 1 }))), 'fail', 'a move that allocates');
assert.equal(status(evaluateMove(mv({ assignFrees: 0 }))), 'fail', 'a leaked buffer');
assert.equal(status(evaluateMove(mv({ totalDelete: 2 }))), 'fail');
assert.equal(status(evaluateMove(mv({ selfMoveOk: false }))), 'fail');
assert.equal(status(evaluateMove(mv({ srcAllocNull: false }))), 'fail');
assert.equal(status(evaluateMove(mv({ ok: false }))), 'error');

console.log('arenaallocator claim evaluator tests passed');
