// What PoolAllocator's README claims, how each claim is measured, and how the raw measurements are judged.
// The evaluate* functions are pure, so they are unit-tested without WebAssembly.
const fmt = (n) => Number(n).toLocaleString('en-US');
const fix1 = (n) => Number(n).toFixed(1);
const fix2 = (n) => Number(n).toFixed(2);
const err = (headline) => ({ status: 'error', headline, tables: [], notes: [] });

const N = 'number';
export const VERIFY_SIGS = {
  verify_alloc_selftest: [N, []],
  verify_heap_run: [N, [N, N]], verify_heap_result: [N, [N]],
  verify_model_run: [N, [N, N, N, N]], verify_model_result: [N, [N]],
  verify_writes_run: [N, []], verify_writes_result: [N, [N]],
  verify_const_run: [N, [N, N, N]], verify_const_result: [N, [N]], verify_const_resolution_ns: [N, []],
  verify_stats_run: [N, [N, N]], verify_stats_result: [N, [N]], verify_layout: [N, [N]],
  verify_typed_run: [N, []], verify_typed_result: [N, [N]],
  verify_throw_run: [N, []], verify_throw_result: [N, [N]],
  verify_align_run: [N, [N, N, N]], verify_align_result: [N, [N]],
  verify_move_run: [N, []], verify_move_result: [N, [N]],
};

// Runs `run` then reads `count` values from `getter`, all in one worker round trip.
const group = (run, getter, count) => [run, ...Array.from({ length: count }, (_, i) => [getter, [i]])];

// ---------------------------------------------------------------- heap
export const HEAP_WORKLOADS = ['allocate() until full, refused requests, deallocate() in random order', 'allocateBatch() / deallocateBatch(), reset()', 'create<T>(), destroy(), reset()'];

export async function measureHeap(w) {
  const calls = [['verify_alloc_selftest', []]];
  for (let workload = 0; workload < 3; workload++) {
    for (const impl of [0, 1, 2]) calls.push(...group(['verify_heap_run', [impl, workload]], 'verify_heap_result', 8));
  }
  const { results } = await w.batch(calls);
  const rows = [];
  let at = 1;
  for (let workload = 0; workload < 3; workload++) {
    const row = { workload, ok: true };
    for (const key of ['plain', 'stats', 'base']) {
      const ok = results[at] === 1;
      const v = results.slice(at + 1, at + 9);
      row[key] = { constructAllocs: v[0], constructFrees: v[1], duringAllocs: v[2], duringFrees: v[3], ops: v[4], refused: v[5], totalFrees: v[6], totalAllocs: v[7] };
      row.ok = row.ok && ok;
      at += 9;
    }
    rows.push(row);
  }
  return { selftest: results[0], rows };
}

export function evaluateHeap(raw) {
  if (raw.selftest !== 3) return err('The allocation counter failed its own self-test, so no conclusion can be drawn.');
  if (raw.rows.some((r) => !r.ok)) return err('A measurement run was rejected.');
  if (!raw.rows.every((r) => r.base.duringAllocs > 0)) return err('The counter never saw the baseline allocate, so it cannot be trusted.');

  const table = {
    caption: 'Calls to the global operator new / operator delete, counted around each phase. 4,096 blocks of 32 bytes. Both Pool<false> and Pool<true> are run; the numbers shown are for Pool<false>, and the two must agree.',
    columns: ['Workload', 'Blocks served (refused)', 'At construction', 'During use', 'At destruction', 'operator new per object (baseline)'],
    rows: raw.rows.map((r) => [
      HEAP_WORKLOADS[r.workload],
      `${fmt(r.plain.ops)} (${fmt(r.plain.refused)})`,
      `${fmt(r.plain.constructAllocs)} new`,
      `${fmt(r.plain.duringAllocs)} new, ${fmt(r.plain.duringFrees)} delete`,
      `${fmt(r.plain.totalFrees)} delete`,
      `${fmt(r.base.duringAllocs)} new`,
    ]),
  };
  const notes = [
    'Counts every call to the global operator new in this module, with all forms (plain, array, aligned, nothrow) replaced. The pool allocates its buffer with the aligned form. Allocations made directly through malloc are not counted. The test’s own bookkeeping is made before counting starts.',
    'A request that does not fit returns nullptr (or fewer blocks than asked for in a batch); it does not throw and does not allocate. Every workload keeps asking after the pool is full, so that path is part of what is counted.',
  ];
  const bad = raw.rows.flatMap((r) => ['plain', 'stats'].map((k) => ({ r, k, v: r[k] }))).find(({ v }) =>
    v.constructAllocs !== 1 || v.constructFrees !== 0 || v.duringAllocs !== 0 || v.duringFrees !== 0 || v.totalFrees !== 1);
  if (bad) {
    const { r, v, k } = bad;
    const what = v.constructAllocs !== 1 ? `${fmt(v.constructAllocs)} allocations at construction instead of exactly 1`
      : v.duringAllocs !== 0 || v.duringFrees !== 0 ? `${fmt(v.duringAllocs)} allocations and ${fmt(v.duringFrees)} frees while in use`
        : `${fmt(v.totalFrees)} frees by the time it was destroyed instead of exactly 1`;
    return { status: 'fail', tables: [table], notes, headline: `${k === 'plain' ? 'Pool<false>' : 'Pool<true>'} made ${what} in “${HEAP_WORKLOADS[r.workload]}”.` };
  }
  const served = raw.rows.reduce((s, r) => s + r.plain.ops, 0);
  const asked = raw.rows.reduce((s, r) => s + r.plain.ops + r.plain.refused, 0);
  const base = raw.rows.reduce((s, r) => s + r.base.duringAllocs, 0);
  return { status: 'pass', tables: [table], notes,
    headline: `Exactly 1 allocation (at construction) and 1 free (at destruction), and nothing in between: ${fmt(asked)} requests, ${fmt(served)} blocks served, in 3 workloads. One operator new per object would have made ${fmt(base)}.` };
}

// ---------------------------------------------------------------- model
export const MODEL_CONFIGS = [[1, 16], [2, 24], [7, 16], [64, 24], [1000, 16], [1000, 24]]; // [blocks, block size]
export const MODEL_STEPS = 100000;

export async function measureModel(w) {
  const calls = [];
  MODEL_CONFIGS.forEach(([blocks, size], i) => calls.push(...group(['verify_model_run', [blocks, size, 101 + i, MODEL_STEPS]], 'verify_model_result', 12)));
  const { results } = await w.batch(calls);
  const runs = MODEL_CONFIGS.map(([blocks, size], i) => {
    const b = i * 13;
    const v = results.slice(b + 1, b + 13);
    return { blocks, size, ok: results[b] === 1, steps: v[0], differences: v[1], firstBad: v[2], served: v[3], refused: v[4], reused: v[5],
      batches: v[6], shortBatches: v[7], foreign: v[8], resets: v[9], owns: v[10], maxLive: v[11] };
  });
  return { runs };
}

export function evaluateModel(raw) {
  if (raw.runs.some((r) => !r.ok)) return err('A measurement run was rejected.');
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  if (sum('reused') === 0 || sum('refused') === 0 || sum('shortBatches') === 0 || sum('foreign') === 0 || sum('resets') === 0) {
    return err('The run did not reach the free list, an exhausted pool, a short batch, foreign pointers and reset(), which it is meant to test.');
  }
  const table = {
    caption: `${fmt(MODEL_STEPS)} random operations per configuration: allocate, allocateBatch, deallocate, deallocateBatch (with null and foreign pointers mixed in), deallocate of foreign pointers, owns, and a rare reset(). The pool alternates between filling and draining.`,
    columns: ['Blocks × size', 'Steps', 'Blocks served', 'From the free list', 'Refused or cut short', 'Batches (short)', 'Foreign pointers', 'Most allocated at once', 'Differences'],
    rows: raw.runs.map((r) => [`${fmt(r.blocks)} × ${r.size}`, fmt(r.steps), fmt(r.served), fmt(r.reused), fmt(r.refused), `${fmt(r.batches)} (${fmt(r.shortBatches)})`, fmt(r.foreign), fmt(r.maxLive), fmt(r.differences)]),
  };
  const notes = [
    'The shadow model is separate from the library: a stack of freed blocks and one counter for the watermark. For every request it predicts either the exact address (buffer start + index × stride) or nullptr, and after every step usedBlocks(), freeBlocks(), totalBlocks() and capacity() must agree. A batch is predicted as the same sequence of single allocations, so this also checks that batching changes nothing but the cost.',
    'The buffer’s start is learned by allocating once on a fresh pool and calling reset(). The two block sizes give a stride that is a power of two (owns() uses a mask) and one that is not (it uses a remainder).',
    'Not covered: freeing a block twice, or a block that was never allocated. The library catches only the immediate repeat, with assert(), which aborts the program.',
  ];
  const bad = raw.runs.find((r) => r.differences > 0);
  if (bad) {
    return { status: 'fail', tables: [table], notes, headline: `A pool of ${fmt(bad.blocks)} blocks of ${bad.size} bytes differed from the model at step ${fmt(bad.firstBad)}.` };
  }
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(sum('steps'))} operations matched the model exactly: ${fmt(sum('reused'))} blocks came off the free list, most recently freed first, before any new memory was touched; ${fmt(sum('refused'))} requests found the pool full and got nullptr; ${fmt(sum('foreign'))} foreign pointers were ignored.` };
}

// ---------------------------------------------------------------- writes
export async function measureWrites(w) {
  const { results } = await w.batch(group(['verify_writes_run', []], 'verify_writes_result', 10));
  const v = results.slice(1, 11);
  return { ok: results[0] === 1, bytes: v[0], virgin: v[1], inWord: v[2], outside: v[3], reuse: v[4], reset: v[5], afterReset: v[6], word: v[7], released: v[8], fromVirgin: v[9] };
}

export function evaluateWrites(raw) {
  if (!raw.ok) return err('A measurement run was rejected.');
  if (raw.inWord <= 0) return err('Releasing a block changed no byte in it, so the check could not have seen a write.');
  const checks = [
    [`allocate() / allocateBatch() from virgin memory (${raw.fromVirgin} blocks)`, `${fmt(raw.virgin)} bytes changed`, raw.virgin === 0],
    [`Releasing a block writes only its link word (${raw.word} bytes) (${raw.released} blocks)`, `${fmt(raw.inWord)} bytes changed in the words, ${fmt(raw.outside)} elsewhere`, raw.outside === 0 && raw.inWord <= raw.released * raw.word],
    ['Taking blocks off the free list', `${fmt(raw.reuse)} bytes changed`, raw.reuse === 0],
    ['reset()', `${fmt(raw.reset)} bytes changed`, raw.reset === 0],
    ['Taking every block again after reset()', `${fmt(raw.afterReset)} bytes changed`, raw.afterReset === 0],
  ];
  const table = { caption: `The whole ${fmt(raw.bytes)}-byte buffer is filled with 0xA5 and compared with a snapshot after each phase.`, columns: ['Phase', 'Observed', 'Result'], rows: checks.map(([name, seen, ok]) => [name, seen, ok ? 'ok' : 'FAILED']) };
  const notes = [
    'The library does not expose its buffer, so the test uses the address of the first block it hands out as the start and capacity() as the length, and writes the sentinel through that pointer. That is outside what the C++ standard strictly allows for a pointer to one block, and works in WebAssembly because the buffer is one allocation.',
    'This shows the library does not write into virgin blocks, which is what makes construction and reset() independent of the number of blocks. It cannot show that the library never reads them.',
  ];
  const failed = checks.filter(([, , ok]) => !ok);
  if (failed.length > 0) return { status: 'fail', tables: [table], notes, headline: `${failed.length} of ${checks.length} checks failed: ${failed[0][0]}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `Not one byte outside a released block’s link word was written: virgin memory, blocks taken off the free list and reset() all left the ${fmt(raw.bytes)}-byte buffer exactly as it was.` };
}

// ---------------------------------------------------------------- constant time
export const CONST_BLOCKS = [1000, 10000, 100000, 1000000];
export const CONTROL_SCAN_BLOCKS = [256, 1024, 4096];
export const CONTROL_RELINK_BLOCKS = [1000, 4000, 16000];
export const CONST_TRIALS = 5;
export const CONST_TOTAL = 6_000_000;
export const CONTROL_SCAN_TOTAL = 20_000;
export const CONTROL_RELINK_TOTAL = 2_000;
export const CONST_FLAT_RATIO = 4;

export async function measureConst(w) {
  const calls = [['verify_const_resolution_ns', []]];
  const plan = [];
  for (const kind of [0, 1]) for (const blocks of CONST_BLOCKS) for (let t = 0; t < CONST_TRIALS; t++) plan.push({ kind, blocks, total: CONST_TOTAL });
  for (const blocks of CONTROL_SCAN_BLOCKS) for (let t = 0; t < 3; t++) plan.push({ kind: 2, blocks, total: CONTROL_SCAN_TOTAL });
  for (const blocks of CONTROL_RELINK_BLOCKS) for (let t = 0; t < 3; t++) plan.push({ kind: 3, blocks, total: CONTROL_RELINK_TOTAL });
  for (const p of plan) calls.push(...group(['verify_const_run', [p.kind, p.blocks, p.total]], 'verify_const_result', 3));
  const { results } = await w.batch(calls);
  const best = (kind, blocks) => {
    let found = null;
    plan.forEach((p, i) => {
      if (p.kind !== kind || p.blocks !== blocks) return;
      const b = 1 + i * 4;
      if (results[b] !== 1) { found = { bad: true }; return; }
      if (found?.bad) return;
      const r = { ns: results[b + 1], made: results[b + 2] };
      if (!found || r.ns < found.ns) found = r;
    });
    return { blocks, ...found };
  };
  return {
    resolutionNs: results[0],
    cycle: CONST_BLOCKS.map((b) => best(0, b)),
    reset: CONST_BLOCKS.map((b) => best(1, b)),
    scan: CONTROL_SCAN_BLOCKS.map((b) => best(2, b)),
    relink: CONTROL_RELINK_BLOCKS.map((b) => best(3, b)),
  };
}

export function evaluateConst(raw) {
  const all = [...raw.cycle, ...raw.reset, ...raw.scan, ...raw.relink];
  if (all.some((r) => r.bad || !(r.ns > 0))) return err('A measurement run was rejected or timed zero.');
  const growth = (rows) => Math.max(...rows.map((r) => r.ns)) / Math.min(...rows.map((r) => r.ns));
  const span = (rows) => rows[rows.length - 1].blocks / rows[0].blocks;
  const g = { cycle: growth(raw.cycle), reset: growth(raw.reset), scan: growth(raw.scan), relink: growth(raw.relink) };
  const tables = [
    { caption: `PoolAllocator: time per allocate() or deallocate(), best of ${CONST_TRIALS} runs of ${fmt(CONST_TOTAL)} operations per size. 64 blocks are allocated and freed over and over; every other block of the pool stays allocated.`,
      columns: ['Blocks in the pool', 'ns per operation'], rows: raw.cycle.map((r) => [fmt(r.blocks), fix2(r.ns)]) },
    { caption: `PoolAllocator: time per reset() followed by one allocate(), best of ${CONST_TRIALS} runs of ${fmt(CONST_TOTAL)}.`,
      columns: ['Blocks in the pool', 'ns per reset + allocate'], rows: raw.reset.map((r) => [fmt(r.blocks), fix2(r.ns)]) },
    { caption: 'Control 1: a deliberately linear allocator that scans a flag per block for the first free one, in the same situation as the first table.',
      columns: ['Blocks', 'ns per operation'], rows: raw.scan.map((r) => [fmt(r.blocks), fix1(r.ns)]) },
    { caption: 'Control 2: a reset() that links every block into the free list again, as a pool that prepares all of its blocks would.',
      columns: ['Blocks', 'ns per reset + allocate'], rows: raw.relink.map((r) => [fmt(r.blocks), fix1(r.ns)]) },
  ];
  const notes = [
    `Unlike the other claims this one is measured with a clock. The check allows the slowest size to be at most ${CONST_FLAT_RATIO}× the fastest; each control must grow by at least that much over a ${fmt(span(raw.scan))}× and a ${fmt(span(raw.relink))}× range. The browser’s timer step here is about ${fmt(Math.round(raw.resolutionNs))} ns, and each run lasts far longer than that.`,
    'The same 64 blocks are cycled at every size, so the working set is the same and this measures the allocator, not the memory hierarchy: a pool of a million blocks is 16 MB, and walking all of it would also measure the cache. reset() touches no block, so its time does not depend on how many there are.',
  ];
  if (g.scan < CONST_FLAT_RATIO || g.relink < CONST_FLAT_RATIO) {
    return { status: 'error', tables, notes, headline: `The controls grew only ${fix1(g.scan)}× and ${fix1(g.relink)}×, so this timing cannot tell constant from linear on this machine.` };
  }
  if (g.cycle > CONST_FLAT_RATIO || g.reset > CONST_FLAT_RATIO) {
    const what = g.cycle > CONST_FLAT_RATIO ? `allocate() / deallocate() grew ${fix1(g.cycle)}×` : `reset() grew ${fix1(g.reset)}×`;
    return { status: 'fail', tables, notes, headline: `Time per operation was not flat: ${what} as the pool grew from ${fmt(raw.cycle[0].blocks)} to ${fmt(raw.cycle[raw.cycle.length - 1].blocks)} blocks.` };
  }
  return { status: 'pass', tables, notes,
    headline: `Flat from ${fmt(raw.cycle[0].blocks)} to ${fmt(raw.cycle[raw.cycle.length - 1].blocks)} blocks: ${fix2(Math.min(...raw.cycle.map((r) => r.ns)))} to ${fix2(Math.max(...raw.cycle.map((r) => r.ns)))} ns per allocate / deallocate (${fix2(g.cycle)}×), and ${fix2(Math.min(...raw.reset.map((r) => r.ns)))} to ${fix2(Math.max(...raw.reset.map((r) => r.ns)))} ns per reset (${fix2(g.reset)}×). The linear controls grew ${fix1(g.scan)}× and ${fix1(g.relink)}×.` };
}

// ---------------------------------------------------------------- stats
export const STATS_STEPS = 300000;
export const STATS_SEEDS = [41, 42, 43];

export async function measureStats(w) {
  const calls = [];
  STATS_SEEDS.forEach((seed) => calls.push(...group(['verify_stats_run', [seed, STATS_STEPS]], 'verify_stats_result', 8)));
  for (let i = 0; i < 7; i++) calls.push(['verify_layout', [i]]);
  const { results } = await w.batch(calls);
  const runs = STATS_SEEDS.map((seed, i) => {
    const b = i * 9;
    const v = results.slice(b + 1, b + 9);
    return { ok: results[b] === 1, steps: v[0], mismatches: v[1], firstBad: v[2], served: v[3], refused: v[4], peak: v[5], total: v[6], deallocs: v[7] };
  });
  const l = results.slice(27, 34);
  return { runs, layout: { plain: l[0], stats: l[1], statsStruct: l[2], members: l[3], hasStatsOn: l[4] === 1, hasStatsOff: l[5] === 1, wordSize: l[6] } };
}

export function evaluateStats(raw) {
  if (raw.runs.some((r) => !r.ok)) return err('A measurement run was rejected.');
  const { layout: l } = raw;
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  const diff = l.stats - l.plain;
  const table = {
    caption: `Size of the pool object itself, in bytes (this is a 32-bit WebAssembly build: a pointer and a size_t are ${l.wordSize} bytes).`,
    columns: ['What', 'Bytes'],
    rows: [
      ['Pool<false> (statistics off)', fmt(l.plain)],
      ['Pool<true> (statistics on)', fmt(l.stats)],
      ['Pool<true> minus Pool<false>', fmt(diff)],
      ['Pool<true>::Stats (four counters)', fmt(l.statsStruct)],
      ['Pool<false>’s other data members, declared alone', fmt(l.members)],
      ['getStats() callable on Pool<true> / Pool<false>', `${l.hasStatsOn ? 'yes' : 'no'} / ${l.hasStatsOff ? 'yes' : 'no'}`],
    ],
  };
  const runTable = {
    caption: `Random allocate, allocateBatch, deallocate, deallocateBatch, foreign-pointer and reset operations on Pool<true> against shadow counters, ${fmt(STATS_STEPS)} per run. After every step all four counters are compared.`,
    columns: ['Run', 'Operations', 'Blocks served', 'Refused or cut short', 'Highest peak', 'Differences'],
    rows: raw.runs.map((r, i) => [`#${i + 1}`, fmt(r.steps), fmt(r.served), fmt(r.refused), fmt(r.peak), fmt(r.mismatches)]),
  };
  const notes = [
    'Sizes show that the statistics member takes no space when off, which is the part of “zero overhead” a page can check. That every update site compiles away via if constexpr is a property of the generated code, which is not inspected here.',
    'Counting rules observed and used by the model: totalAllocated_ and allocations_ both add one per block handed out (a batch adds its whole size); peakUsed_ is the most blocks allocated at once; deallocations_ counts blocks actually taken back, so a null or foreign pointer counts for nothing; reset() zeroes all four.',
  ];
  const bad = raw.runs.find((r) => r.mismatches > 0);
  if (bad) return { status: 'fail', tables: [table, runTable], notes, headline: `The statistics differed from the shadow counters in step ${fmt(bad.firstBad)} of ${fmt(bad.steps)}.` };
  if (!l.hasStatsOn || l.hasStatsOff) return { status: 'fail', tables: [table, runTable], notes, headline: 'getStats() must exist on Pool<true> and not on Pool<false>.' };
  if (diff !== l.statsStruct || l.plain > l.members) {
    return { status: 'fail', tables: [table, runTable], notes,
      headline: `Pool<false> is ${fmt(l.plain)} bytes and Pool<true> is ${fmt(l.stats)}: the difference is ${fmt(diff)} bytes where the counters take ${fmt(l.statsStruct)}, so the statistics are not free when off.` };
  }
  return { status: 'pass', tables: [table, runTable], notes,
    headline: `With statistics off the pool is ${fmt(l.plain)} bytes, the size of its other data members alone; turning them on adds exactly the ${fmt(l.statsStruct)} bytes of the counters. ${fmt(sum('steps'))} random operations matched the shadow counts.` };
}

// ---------------------------------------------------------------- typed storage
export async function measureTyped(w) {
  const calls = [...group(['verify_typed_run', []], 'verify_typed_result', 16), ...group(['verify_throw_run', []], 'verify_throw_result', 14)];
  const { results } = await w.batch(calls);
  const t = results.slice(1, 17);
  const x = results.slice(18, 32);
  return {
    ok: results[0] === 1 && results[17] === 1,
    typed: { lvalueCopies: t[0], lvalueMoves: t[1], rvalueCopies: t[2], rvalueMoves: t[3], directCtors: t[4], a: t[5], b10: t[6], fullNull: t[7] === 1, fullCtors: t[8],
      dtors: t[9], usedBefore: t[10], usedAfter: t[11], reused: t[12] === 1, wideAligned: t[13] === 1, foreignDtors: t[14], foreignUsedChanged: t[15] === 1 },
    thrown: { threw: x[0] === 1, dtors: x[1], usedBefore: x[2], usedAfter: x[3], freeBefore: x[4], freeAfter: x[5], allocsBefore: x[6], allocsAfter: x[7],
      deallocsBefore: x[8], deallocsAfter: x[9], sameBlock: x[10] === 1, lost: x[11], totalBefore: x[12], totalAfter: x[13] },
  };
}

export function evaluateTyped(raw) {
  if (!raw.ok) return err('A measurement run was rejected.');
  const { typed: t, thrown: x } = raw;
  const checks = [
    ['create<T>(lvalue) copies once, moves never', `${t.lvalueCopies} copy, ${t.lvalueMoves} moves`, t.lvalueCopies === 1 && t.lvalueMoves === 0],
    ['create<T>(std::move(rvalue)) moves once, copies never', `${t.rvalueCopies} copies, ${t.rvalueMoves} move`, t.rvalueCopies === 0 && t.rvalueMoves === 1],
    ['create<T>(1, 2.5) runs one constructor with those arguments', `${t.directCtors} constructor, a = ${t.a}, b = ${t.b10 / 10}`, t.directCtors === 1 && t.a === 1 && t.b10 === 25],
    ['create<T>() on a full pool returns nullptr and constructs nothing', `${t.fullNull ? 'nullptr' : 'a pointer'}, ${t.fullCtors} constructors run`, t.fullNull && t.fullCtors === 0],
    ['destroy() runs the destructor and gives the block back', `${t.dtors} destructor, usedBlocks() ${fmt(t.usedBefore)} → ${fmt(t.usedAfter)}`, t.dtors === 1 && t.usedAfter === t.usedBefore - 1],
    ['the destroyed block is the next one handed out', t.reused ? 'yes' : 'no', t.reused],
    ['destroy() of a null or foreign pointer destroys and frees nothing', `${t.foreignDtors} destructors, usedBlocks() ${t.foreignUsedChanged ? 'changed' : 'unchanged'}`, t.foreignDtors === 0 && !t.foreignUsedChanged],
    ['an alignas(64) type lands on a 64-byte boundary', t.wideAligned ? 'yes' : 'no', t.wideAligned],
    ['a constructor that throws reaches the caller and nothing is destroyed', `${x.threw ? 'thrown' : 'not thrown'}, ${x.dtors} destructors`, x.threw && x.dtors === 0],
    ['the block is back: usedBlocks() and freeBlocks() are as before', `used ${x.usedBefore} → ${x.usedAfter}, free ${x.freeBefore} → ${x.freeAfter}`, x.usedBefore === x.usedAfter && x.freeBefore === x.freeAfter],
    ['it is the very next block handed out', x.sameBlock ? 'yes' : 'no', x.sameBlock],
    ['no block is lost: 100 throwing constructors in a pool of 2', `${x.lost} lost`, x.lost === 0],
  ];
  const checkTable = { caption: 'Each check, and what was observed.', columns: ['Check', 'Observed', 'Result'], rows: checks.map(([name, seen, ok]) => [name, seen, ok ? 'ok' : 'FAILED']) };
  const throwTable = {
    caption: 'Pool<true> after create<T>() whose constructor throws (the pool had one block in use).',
    columns: ['', 'Before', 'After'],
    rows: [['usedBlocks()', fmt(x.usedBefore), fmt(x.usedAfter)], ['freeBlocks()', fmt(x.freeBefore), fmt(x.freeAfter)], ['allocations_', fmt(x.allocsBefore), fmt(x.allocsAfter)],
      ['deallocations_', fmt(x.deallocsBefore), fmt(x.deallocsAfter)], ['totalAllocated_', fmt(x.totalBefore), fmt(x.totalAfter)]],
  };
  const notes = [
    'The README promises that the block goes back to the pool, not that the statistics are untouched. They are not: create() allocates through allocate() and gives the block back through deallocate(), so one failed construction adds one to allocations_, totalAllocated_ and deallocations_ (and can raise peakUsed_). That is a faithful count of what the pool did, but a program that reads the counters as “objects built” will be off by the number of failures.',
    'That the exception handling is compiled out for types whose constructors cannot throw is a property of the generated code, which is not inspected here.',
  ];
  const failed = checks.filter(([, , ok]) => !ok);
  if (failed.length > 0) return { status: 'fail', tables: [checkTable, throwTable], notes, headline: `${failed.length} of ${checks.length} checks failed: ${failed[0][0]}.` };
  return { status: 'pass', tables: [checkTable, throwTable], notes,
    headline: 'Perfect forwarding, nullptr without construction, destroy() that runs the destructor and returns the block, over-aligned types, and a throwing constructor that hands its block back: nothing lost, and it is the next block handed out.' };
}

// ---------------------------------------------------------------- alignment
export const ALIGNMENTS = [1, 2, 4, 8, 16, 64, 256, 4096];
export const ALIGN_CONFIGS = 200;

export async function measureAlign(w) {
  const calls = [];
  ALIGNMENTS.forEach((alignment, i) => calls.push(...group(['verify_align_run', [alignment, 61 + i, ALIGN_CONFIGS]], 'verify_align_result', 8)));
  const { results } = await w.batch(calls);
  return { runs: ALIGNMENTS.map((alignment, i) => {
    const b = i * 9;
    const v = results.slice(b + 1, b + 9);
    return { alignment, ok: results[b] === 1, checked: v[0], misaligned: v[1], stride: v[2], corrupt: v[3], owns: v[4], capacity: v[5], larger: v[6] };
  }) };
}

export function evaluateAlign(raw) {
  if (raw.runs.some((r) => !r.ok)) return err('A measurement run was rejected.');
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  const table = {
    caption: `${fmt(ALIGN_CONFIGS)} pools per alignment, each with a random block size (4 to 312 bytes) and 1 to 40 blocks. Every block is filled with its own byte pattern and the whole pool is checked afterwards.`,
    columns: ['Alignment', 'Blocks checked', 'Pools with alignment > block size', 'Misaligned', 'Wrong stride or spacing', 'Overwritten by a neighbour', 'Wrong owns() answers', 'Wrong capacity()'],
    rows: raw.runs.map((r) => [fmt(r.alignment), fmt(r.checked), fmt(r.larger), fmt(r.misaligned), fmt(r.stride), fmt(r.corrupt), fmt(r.owns), fmt(r.capacity)]),
  };
  const notes = [
    'The expected stride is computed here as the block size rounded up to the alignment, where an alignment below that of a pointer counts as the pointer’s (every free block holds a pointer, so the library raises it; this build is 32-bit, so that is 4 bytes). owns() is asked about the start of every block (true), one byte in and the last byte of the block (false), one block before the start, one past the end and nullptr (false).',
    'Not covered: an alignment that is not a power of two, which the library forbids with assert().',
    'History: this check found that alignments below alignof(void*) were accepted as asked, which put the free-list pointer at a misaligned address (harmless in WebAssembly, undefined behaviour and a fault on some CPUs). It was fixed upstream by raising the alignment to alignof(void*).',
  ];
  const bad = raw.runs.find((r) => r.misaligned || r.stride || r.corrupt || r.owns || r.capacity);
  if (bad) {
    const what = bad.misaligned ? `${fmt(bad.misaligned)} misaligned blocks` : bad.stride ? `${fmt(bad.stride)} blocks with the wrong stride` : bad.corrupt ? `${fmt(bad.corrupt)} blocks overwritten by a neighbour` : bad.owns ? `${fmt(bad.owns)} wrong owns() answers` : `${fmt(bad.capacity)} wrong capacity() values`;
    return { status: 'fail', tables: [table], notes, headline: `${what} at alignment ${fmt(bad.alignment)}.` };
  }
  if (raw.runs.some((r) => r.checked === 0) || sum('larger') === 0) return err('The run never used an alignment larger than the block size, which it is meant to test.');
  return { status: 'pass', tables: [table], notes,
    headline: `${fmt(sum('checked'))} blocks at alignments from ${fmt(Math.min(...ALIGNMENTS))} to ${fmt(Math.max(...ALIGNMENTS))}, including ${fmt(sum('larger'))} pools whose alignment exceeds the block size: every one aligned, exactly one stride from the last, intact, and owned.` };
}

// ---------------------------------------------------------------- move
export async function measureMove(w) {
  const { results } = await w.batch(group(['verify_move_run', []], 'verify_move_result', 18));
  const v = results.slice(1, 19);
  return { ok: results[0] === 1, srcCap: v[0], srcTotal: v[1], srcUsed: v[2], srcAllocNull: v[3] === 1, srcOwns: v[4] === 1, dstCap: v[5], dstTotal: v[6], dstUsed: v[7], dstAllocs: v[8],
    dstOwns: v[9] === 1, listCarried: v[10] === 1, moveCalls: v[11], assignFrees: v[12], assignNews: v[13], selfMoveOk: v[14] === 1, reuseOk: v[15] === 1, totalNew: v[16], totalDelete: v[17] };
}

export function evaluateMove(raw) {
  if (!raw.ok) return err('A measurement run was rejected.');
  const checks = [
    ['Moved-from pool: capacity, totalBlocks() and usedBlocks()', `${raw.srcCap}, ${raw.srcTotal}, ${raw.srcUsed}`, raw.srcCap === 0 && raw.srcTotal === 0 && raw.srcUsed === 0],
    ['Moved-from pool: allocate() returns nullptr, owns() says no', `${raw.srcAllocNull ? 'nullptr' : 'a pointer'}, owns ${raw.srcOwns ? 'yes' : 'no'}`, raw.srcAllocNull && !raw.srcOwns],
    ['New pool: capacity, totalBlocks() and usedBlocks() carried over', `${fmt(raw.dstCap)}, ${fmt(raw.dstTotal)}, ${raw.dstUsed} (expected 3,200, 100, 3)`, raw.dstCap === 3200 && raw.dstTotal === 100 && raw.dstUsed === 3],
    ['New pool: statistics carried over', `${raw.dstAllocs} allocations (expected 5)`, raw.dstAllocs === 5],
    ['New pool owns the very same blocks (no copy)', raw.dstOwns ? 'yes' : 'no', raw.dstOwns],
    ['New pool: the free list came along (most recently freed block first)', raw.listCarried ? 'yes' : 'no', raw.listCarried],
    ['Move construction allocates and frees nothing', `${raw.moveCalls} operator new / delete calls`, raw.moveCalls === 0],
    ['Move assignment frees the target’s old buffer, once, and allocates nothing', `${raw.assignFrees} operator delete, ${raw.assignNews} operator new`, raw.assignFrees === 1 && raw.assignNews === 0],
    ['Assigning a pool to itself changes nothing', raw.selfMoveOk ? 'unchanged' : 'changed', raw.selfMoveOk],
    ['A moved-from pool can be assigned a new one and used', raw.reuseOk ? 'yes' : 'no', raw.reuseOk],
    ['Every buffer is freed exactly once', `${raw.totalNew} allocated, ${raw.totalDelete} freed`, raw.totalNew === raw.totalDelete && raw.totalNew === 3],
  ];
  const table = { caption: 'A pool with 5 blocks allocated and 2 freed again is moved into a new one, then move-assigned over another pool, then assigned to itself.',
    columns: ['Check', 'Observed', 'Result'], rows: checks.map(([name, seen, ok]) => [name, seen, ok ? 'ok' : 'FAILED']) };
  const failed = checks.filter(([, , ok]) => !ok);
  const notes = ['The heap is counted with the same replaced operator new / delete as the first claim.'];
  if (failed.length > 0) return { status: 'fail', tables: [table], notes, headline: `${failed.length} of ${checks.length} checks failed: ${failed[0][0]}.` };
  return { status: 'pass', tables: [table], notes, headline: 'Move construction and move assignment transfer the buffer, the free list and the statistics without touching the heap; the source is left empty (capacity 0, allocate() gives nullptr) and reusable, and self-assignment is harmless.' };
}

// ---------------------------------------------------------------- the claims, as the page lists them
export const CLAIMS = [
  { id: 'heap', quote: 'Construction is a single allocation, and reset() is a handful of stores rather than a pass over every block. Exhaustion is a plain bounds check and a nullptr return — no exceptions, no reallocation.',
    title: 'One allocation, ever',
    how: 'Every call to the global operator new and operator delete is counted (all forms are replaced). Three workloads run on Pool<false> and Pool<true>: allocate() until the pool is full and then many more requests that are refused, batches with reset() between rounds, and create<T>() / destroy(). The counts at construction, during use and at destruction are compared with one operator new per object.',
    run: async (w) => evaluateHeap(await measureHeap(w)) },
  { id: 'model', quote: 'Every block is in exactly one of three states: virgin, on the intrusive free list, or allocated. The free list is drained before the watermark is ever touched, and virgin blocks are handed out by address arithmetic alone. Batch allocation drains the free list first, then bump-allocates the remainder. owns() is an O(1) pointer-ownership query.',
    title: 'Free list first, then the watermark',
    how: 'A shadow model written separately (a stack of freed blocks and one counter) predicts, for every request, the exact address or nullptr. Six pools of 1 to 1,000 blocks, 600,000 operations: allocate, allocateBatch, deallocate, deallocateBatch with null and foreign pointers mixed in, owns, and reset(). After every step the counts of used and free blocks must agree. The first difference stops the run.',
    run: async (w) => evaluateModel(await measureModel(w)) },
  { id: 'writes', quote: 'Virgin blocks are handed out by address arithmetic alone... never written to. A FreeNode is only ever written into a block at the moment it is released back to the pool. allocate() writes no bookkeeping into the returned block.',
    title: 'Writes only where it says',
    how: 'The pool’s whole buffer is filled with a sentinel and compared with a snapshot after each phase: taking virgin blocks one at a time and in a batch, releasing blocks singly and in a batch (only the first pointer-sized word of each may change), taking them off the free list, reset(), and taking every block again.',
    run: async (w) => evaluateWrites(await measureWrites(w)) },
  { id: 'const', quote: 'O(1) allocate(), deallocate() and reset() through an intrusive free list and a bump-pointer watermark',
    title: 'Constant-time operations',
    how: 'Time per allocate() or deallocate() and per reset() is measured at four pool sizes from 1,000 to 1,000,000 blocks, best of five runs each. Two linear controls (a first-fit scan, and a reset that relinks every block) are timed the same way: the check only counts if they visibly grow.',
    run: async (w) => evaluateConst(await measureConst(w)) },
  { id: 'stats', quote: 'A plain Pool carries zero bytes of statistics storage ([[no_unique_address]]) and compiles every bookkeeping call away, rather than paying a runtime check per operation. Pool<true> tracks allocation counters and peak usage through getStats().',
    title: 'Zero-overhead optional statistics',
    how: 'sizeof(Pool<false>) is compared with sizeof(Pool<true>) and with the size of the counters, and a concept check confirms getStats() exists only when statistics are on. Then 900,000 random operations on Pool<true> are compared with shadow counters, after every step.',
    run: async (w) => evaluateStats(await measureStats(w)) },
  { id: 'typed', quote: 'create<T>() ... if T’s constructor throws, the block is handed back to the pool before the exception propagates, so no block is ever lost. destroy<T>() runs the destructor and returns the block to the pool.',
    title: 'Exception-safe create<T>()',
    how: 'A probe type counts copies, moves and destructor calls: an lvalue argument must cost one copy, an rvalue one move. create<T>() on a full pool must return nullptr and construct nothing. destroy() must run one destructor and return the block, and must ignore null and foreign pointers. Then a type whose constructor throws is created on a statistics-enabled pool: the block counts must be as before and the block must be the next one handed out, and 100 failures on a pool of 2 must lose nothing.',
    run: async (w) => evaluateTyped(await measureTyped(w)) },
  { id: 'align', quote: 'any power-of-two alignment (defaulting to alignof(std::max_align_t)), including alignments larger than the block size; the stride is the block size rounded up to that alignment.',
    title: 'Alignment-aware blocks',
    how: 'For alignments 1, 2, 4, 8, 16, 64, 256 and 4096, 200 pools each with a random block size and block count. Every block must be aligned, exactly one stride (the block size rounded up to the alignment, which is at least that of a pointer) after the previous one, and keep its own contents when all the others are written. owns() must be true for each block start and false for the bytes in between, before and after.',
    run: async (w) => evaluateAlign(await measureAlign(w)) },
  { id: 'move', quote: 'Move construction and move assignment; a moved-from pool is left valid and empty (zero capacity).',
    title: 'Movable, source left valid and empty',
    how: 'A pool with allocations, a free list and statistics is move-constructed and then move-assigned over another pool; the moved-from pool is inspected, asked for memory, assigned to itself, and reused. The heap is counted throughout: no allocation in a move, one free when a buffer is replaced, and every buffer freed exactly once at the end.',
    run: async (w) => evaluateMove(await measureMove(w)) },
];
