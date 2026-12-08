// What ArenaAllocator's README claims, how each claim is measured, and how the raw measurements are
// judged. The evaluate* functions are pure, so they are unit-tested without WebAssembly.
const fmt = (n) => Number(n).toLocaleString('en-US');
const fix1 = (n) => Number(n).toFixed(1);
const fix2 = (n) => Number(n).toFixed(2);
const err = (headline) => ({ status: 'error', headline, tables: [], notes: [] });

const N = 'number';
export const VERIFY_SIGS = {
  verify_alloc_selftest: [N, []],
  verify_heap_run: [N, [N, N]], verify_heap_result: [N, [N]],
  verify_bounds_run: [N, [N, N, N]], verify_bounds_result: [N, [N]],
  verify_const_run: [N, [N, N, N]], verify_const_result: [N, [N]], verify_const_resolution_ns: [N, []],
  verify_frames_run: [N, [N, N]], verify_frames_result: [N, [N]],
  verify_scope_run: [N, [N, N]], verify_scope_result: [N, [N]],
  verify_stats_run: [N, [N, N]], verify_stats_result: [N, [N]], verify_layout: [N, [N]],
  verify_typed_run: [N, []], verify_typed_result: [N, [N]],
  verify_throw_run: [N, []], verify_throw_result: [N, [N]],
  verify_align_run: [N, [N, N, N]], verify_align_result: [N, [N]],
  verify_move_run: [N, []], verify_move_result: [N, [N]],
};

// Runs `run` then reads `count` values from `getter`, all in one worker round trip.
const group = (run, getter, count) => [run, ...Array.from({ length: count }, (_, i) => [getter, [i]])];

// ---------------------------------------------------------------- heap
export const HEAP_WORKLOADS = ['Mixed allocations until full, then refused requests', 'Frames opened, filled, closed; reset()', 'create<T>(), destroy(), reset()'];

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
    caption: 'Calls to the global operator new / operator delete, counted around each phase. Capacity 256 KiB. Both Arena<false> and Arena<true> are run; the numbers shown are for Arena<false>, and the two must agree.',
    columns: ['Workload', 'Requests served (refused)', 'At construction', 'During use', 'At destruction', 'operator new per object (baseline)'],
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
    'Counts every call to the global operator new in this module, with all forms (plain, array, aligned, nothrow) replaced. The arena allocates its buffer with the aligned form. Allocations made directly through malloc are not counted. The test’s own bookkeeping is made before counting starts.',
    'A request that does not fit returns nullptr; it does not throw and does not allocate. The first workload keeps asking after the arena is full, so that path is part of what is counted.',
  ];
  const bad = raw.rows.flatMap((r) => ['plain', 'stats'].map((k) => ({ r, k, v: r[k] }))).find(({ v }) =>
    v.constructAllocs !== 1 || v.constructFrees !== 0 || v.duringAllocs !== 0 || v.duringFrees !== 0 || v.totalFrees !== 1);
  if (bad) {
    const { r, v, k } = bad;
    const what = v.constructAllocs !== 1 ? `${fmt(v.constructAllocs)} allocations at construction instead of exactly 1`
      : v.duringAllocs !== 0 || v.duringFrees !== 0 ? `${fmt(v.duringAllocs)} allocations and ${fmt(v.duringFrees)} frees while in use`
        : `${fmt(v.totalFrees)} frees by the time it was destroyed instead of exactly 1`;
    return { status: 'fail', tables: [table], notes, headline: `${k === 'plain' ? 'Arena<false>' : 'Arena<true>'} made ${what} in “${HEAP_WORKLOADS[r.workload]}”.` };
  }
  const served = raw.rows.reduce((s, r) => s + r.plain.ops, 0);
  const asked = raw.rows.reduce((s, r) => s + r.plain.ops + r.plain.refused, 0);
  const base = raw.rows.reduce((s, r) => s + r.base.duringAllocs, 0);
  return { status: 'pass', tables: [table], notes,
    headline: `Exactly 1 allocation (at construction) and 1 free (at destruction), and nothing in between: ${fmt(asked)} requests, ${fmt(served)} served, in 3 workloads. One operator new per object would have made ${fmt(base)}.` };
}

// ---------------------------------------------------------------- bounds
export const BOUNDS_CAPACITIES = [1, 64, 1000, 65536, 1048576];
export const BOUNDS_STEPS = 100000;

export async function measureBounds(w) {
  const calls = [];
  BOUNDS_CAPACITIES.forEach((capacity, i) => calls.push(...group(['verify_bounds_run', [capacity, 101 + i, BOUNDS_STEPS]], 'verify_bounds_result', 12)));
  const { results } = await w.batch(calls);
  const runs = BOUNDS_CAPACITIES.map((capacity, i) => {
    const b = i * 13;
    const v = results.slice(b + 1, b + 13);
    return { capacity, ok: results[b] === 1, steps: v[0], accepted: v[1], refused: v[2], mismatches: v[3], exactOk: v[4], exactTried: v[5],
      overRefused: v[6], overTried: v[7], hugeRefused: v[8], hugeTried: v[9], stateChanged: v[10], firstBad: v[11] };
  });
  return { runs };
}

export function evaluateBounds(raw) {
  if (raw.runs.some((r) => !r.ok)) return err('A measurement run was rejected.');
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  if (sum('exactTried') === 0 || sum('overTried') === 0 || sum('hugeTried') === 0) return err('The run did not reach the boundary cases it is meant to test.');
  const table = {
    caption: `${fmt(BOUNDS_STEPS)} requests per capacity: random sizes and alignments, zero-size, exact fits, one byte too many, and sizes near SIZE_MAX and SIZE_MAX / 2.`,
    columns: ['Capacity', 'Accepted', 'Refused', 'Exact fits accepted', 'One byte too many refused', 'Huge requests refused', 'Differences from the model'],
    rows: raw.runs.map((r) => [fmt(r.capacity), fmt(r.accepted), fmt(r.refused), `${fmt(r.exactOk)} of ${fmt(r.exactTried)}`,
      `${fmt(r.overRefused)} of ${fmt(r.overTried)}`, `${fmt(r.hugeRefused)} of ${fmt(r.hugeTried)}`, fmt(r.mismatches)]),
  };
  const notes = [
    'The shadow model is separate from the library: it aligns with a plain modulo instead of a shift and mask, and decides whether a request fits with one comparison. For every request it predicts either the exact address (buffer start + offset) or nullptr. A refused request must also leave used() unchanged.',
    'Not covered: a precondition violation (an alignment that is not a power of two or is larger than the buffer’s). The library checks those with assert(), which aborts the program; that cannot be observed from a page.',
  ];
  const bad = raw.runs.find((r) => r.mismatches > 0);
  if (bad) {
    return { status: 'fail', tables: [table], notes,
      headline: `${fmt(bad.mismatches)} of ${fmt(bad.steps)} requests at capacity ${fmt(bad.capacity)} differed from the model, the first at step ${fmt(bad.firstBad)}.` };
  }
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(sum('steps'))} requests landed exactly where the model says or were refused without changing anything: ${fmt(sum('exactOk'))} exact fits accepted, ${fmt(sum('overRefused'))} requests one byte too large refused, ${fmt(sum('hugeRefused'))} huge requests refused.` };
}

// ---------------------------------------------------------------- constant time
export const CONST_CAPACITIES = [4096, 65536, 1048576, 16777216];
export const CONST_CONTROL_CAPACITIES = [4096, 16384, 65536];
export const CONST_TRIALS = 5;
export const CONST_TOTAL = 6_000_000;
export const CONST_CONTROL_TOTAL = 100_000;
export const CONST_FLAT_RATIO = 4;

export async function measureConst(w) {
  const calls = [['verify_const_resolution_ns', []]];
  const plan = [];
  for (const capacity of CONST_CAPACITIES) for (let t = 0; t < CONST_TRIALS; t++) plan.push({ kind: 0, capacity, total: CONST_TOTAL });
  for (const capacity of CONST_CONTROL_CAPACITIES) for (let t = 0; t < 3; t++) plan.push({ kind: 1, capacity, total: CONST_CONTROL_TOTAL });
  for (const p of plan) calls.push(...group(['verify_const_run', [p.kind, p.capacity, p.total]], 'verify_const_result', 3));
  const { results } = await w.batch(calls);
  const best = (kind, capacity) => {
    let found = null;
    plan.forEach((p, i) => {
      if (p.kind !== kind || p.capacity !== capacity) return;
      const b = 1 + i * 4;
      if (results[b] !== 1) { found = { bad: true }; return; }
      if (found?.bad) return;
      const r = { ns: results[b + 1], made: results[b + 2], perFill: results[b + 3] };
      if (!found || r.ns < found.ns) found = r;
    });
    return { capacity, ...found };
  };
  return { resolutionNs: results[0], arena: CONST_CAPACITIES.map((c) => best(0, c)), control: CONST_CONTROL_CAPACITIES.map((c) => best(1, c)) };
}

export function evaluateConst(raw) {
  if ([...raw.arena, ...raw.control].some((r) => r.bad || !(r.ns > 0))) return err('A measurement run was rejected or timed zero.');
  const growth = (rows) => Math.max(...rows.map((r) => r.ns)) / Math.min(...rows.map((r) => r.ns));
  const controlGrowth = growth(raw.control);
  const arenaGrowth = growth(raw.arena);
  const blocks = raw.control[raw.control.length - 1].perFill / raw.control[0].perFill;
  const tables = [
    { caption: `ArenaAllocator: time per allocate(16, 16), best of ${CONST_TRIALS} runs of ${fmt(CONST_TOTAL)} allocations per capacity. The arena is filled until it refuses, reset, and filled again.`,
      columns: ['Capacity', 'Blocks per fill', 'ns per allocation'],
      rows: raw.arena.map((r) => [fmt(r.capacity), fmt(r.perFill), fix2(r.ns)]) },
    { caption: 'Control: a deliberately linear allocator that scans every block it has handed out to find the end of the used space. If the timing cannot tell this from the arena, the check means nothing.',
      columns: ['Capacity', 'Blocks per fill', 'ns per allocation'],
      rows: raw.control.map((r) => [fmt(r.capacity), fmt(r.perFill), fix1(r.ns)]) },
  ];
  const notes = [
    `Unlike the other claims this one is measured with a clock, because a bump pointer has no operation to count. The check allows the slowest capacity to be at most ${CONST_FLAT_RATIO}× the fastest; the control must grow by at least that much over a ${fmt(Math.round(blocks))}× larger fill. The browser’s timer step here is about ${fmt(Math.round(raw.resolutionNs))} ns, and each run lasts far longer than that.`,
    'The blocks are not written to, so this measures the allocator, not the memory hierarchy. Rolling a frame back is a single store, but its cost is not timed on its own here.',
  ];
  if (controlGrowth < CONST_FLAT_RATIO) {
    return { status: 'error', tables, notes, headline: `The control grew only ${fix1(controlGrowth)}× over a ${fmt(Math.round(blocks))}× larger fill, so this timing cannot tell constant from linear on this machine.` };
  }
  if (arenaGrowth > CONST_FLAT_RATIO) {
    return { status: 'fail', tables, notes, headline: `Time per allocation grew ${fix1(arenaGrowth)}× as the arena grew from ${fmt(raw.arena[0].capacity)} to ${fmt(raw.arena[raw.arena.length - 1].capacity)} bytes.` };
  }
  return { status: 'pass', tables, notes,
    headline: `Time per allocation stays flat: ${fix2(Math.min(...raw.arena.map((r) => r.ns)))} to ${fix2(Math.max(...raw.arena.map((r) => r.ns)))} ns from ${fmt(raw.arena[0].capacity)} bytes to ${fmt(raw.arena[raw.arena.length - 1].capacity)} bytes (${fix2(arenaGrowth)}×). The linear control grew ${fix1(controlGrowth)}× over the same kind of range.` };
}

// ---------------------------------------------------------------- frames
export const FRAME_STEPS = 300000;
export const SCOPE_DEPTHS = [1, 2, 4, 8];

export async function measureFrames(w) {
  const calls = [];
  [31, 32, 33].forEach((seed) => calls.push(...group(['verify_frames_run', [seed, FRAME_STEPS]], 'verify_frames_result', 8)));
  const scopes = [];
  for (const mode of [0, 1]) for (const depth of SCOPE_DEPTHS) { scopes.push({ mode, depth }); calls.push(...group(['verify_scope_run', [mode, depth]], 'verify_scope_result', 7)); }
  const { results } = await w.batch(calls);
  const runs = [0, 1, 2].map((i) => {
    const b = i * 9;
    const v = results.slice(b + 1, b + 9);
    return { ok: results[b] === 1, steps: v[0], mismatches: v[1], maxDepth: v[2], closed: v[3], resets: v[4], firstBad: v[5], closedWithAllocs: v[6], statsWrong: v[7] };
  });
  const base = 27;
  const scopeRows = scopes.map((s, i) => {
    const b = base + i * 8;
    const v = results.slice(b + 1, b + 8);
    return { ...s, ok: results[b] === 1, before: v[0], inside: v[1], after: v[2], depthInside: v[4], depthAfter: v[5], caught: v[6] === 1 };
  });
  return { runs, scopes: scopeRows };
}

export function evaluateFrames(raw) {
  if (raw.runs.some((r) => !r.ok) || raw.scopes.some((s) => !s.ok)) return err('A measurement run was rejected.');
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  const maxDepth = Math.max(...raw.runs.map((r) => r.maxDepth));
  if (sum('closed') === 0 || sum('closedWithAllocs') === 0 || maxDepth < 8) return err('The random run did not reach the depths and cases it is meant to test.');
  const tables = [
    { caption: `Random allocate, beginFrame, endFrame and reset operations against a shadow stack, ${fmt(FRAME_STEPS)} per run. After every step used(), frameDepth() and the statistics are compared.`,
      columns: ['Run', 'Operations', 'Frames closed', 'Closed with allocations in them', 'Deepest nesting', 'resets', 'Differences'],
      rows: raw.runs.map((r, i) => [`#${i + 1}`, fmt(r.steps), fmt(r.closed), fmt(r.closedWithAllocs), fmt(r.maxDepth), fmt(r.resets), fmt(r.mismatches)]) },
    { caption: 'ArenaScope nested to a depth, each level allocating, with 100 bytes already in the arena. “Exception” throws from the innermost level and catches outside the outermost scope.',
      columns: ['Exit', 'Depth', 'used() before', 'used() inside', 'used() after', 'Frames open after', 'Exception caught'],
      rows: raw.scopes.map((s) => [s.mode === 0 ? 'Normal' : 'Exception', String(s.depth), fmt(s.before), fmt(s.inside), fmt(s.after), fmt(s.depthAfter), s.mode === 0 ? '—' : (s.caught ? 'yes' : 'no')]) },
  ];
  const notes = [
    'Not covered: opening a ninth frame or closing a frame that was never opened. The library checks those with assert(), which aborts the program.',
    'Rolling back is O(1) by construction (endFrame() is one store of a saved offset). What is checked here is that it rolls back to the right place, every time.',
  ];
  const badRun = raw.runs.find((r) => r.mismatches > 0);
  if (badRun) return { status: 'fail', tables, notes, headline: `${fmt(badRun.mismatches)} operations differed from the shadow stack, the first at step ${fmt(badRun.firstBad)}.` };
  const badScope = raw.scopes.find((s) => s.after !== s.before || s.inside <= s.before || s.depthAfter !== 0 || s.depthInside !== s.depth || s.caught !== (s.mode === 1));
  if (badScope) {
    return { status: 'fail', tables, notes,
      headline: `ArenaScope (${badScope.mode === 0 ? 'normal exit' : 'exception'}, depth ${badScope.depth}) left used() at ${fmt(badScope.after)} and ${fmt(badScope.depthAfter)} frames open; it started at ${fmt(badScope.before)} with none.` };
  }
  return { status: 'pass', tables, notes,
    headline: `${fmt(sum('steps'))} random operations matched the shadow stack, including ${fmt(sum('closedWithAllocs'))} frames closed with allocations in them, down to 8 nested. ArenaScope rewound to the same byte after a normal exit and after an exception, at every depth tried.` };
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
    return { ok: results[b] === 1, steps: v[0], mismatches: v[1], firstBad: v[2], served: v[3], refused: v[4], peak: v[5], total: v[6], allocations: v[7] };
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
    caption: 'Size of the arena object itself, in bytes (this is a 32-bit WebAssembly build: a pointer and a size_t are 4 bytes).',
    columns: ['What', 'Bytes'],
    rows: [
      ['Arena<false> (statistics off)', fmt(l.plain)],
      ['Arena<true> (statistics on)', fmt(l.stats)],
      ['Arena<true> minus Arena<false>', fmt(diff)],
      ['Arena<true>::Stats (four counters)', fmt(l.statsStruct)],
      ['Arena<false>’s other data members, declared alone', fmt(l.members)],
      ['getStats() callable on Arena<true> / Arena<false>', `${l.hasStatsOn ? 'yes' : 'no'} / ${l.hasStatsOff ? 'yes' : 'no'}`],
    ],
  };
  const runTable = {
    caption: `Random allocate, frame and reset operations on Arena<true> against shadow counters, ${fmt(STATS_STEPS)} per run. After every step all four counters are compared.`,
    columns: ['Run', 'Operations', 'Allocations served', 'Refused', 'Differences'],
    rows: raw.runs.map((r, i) => [`#${i + 1}`, fmt(r.steps), fmt(r.served), fmt(r.refused), fmt(r.mismatches)]),
  };
  const notes = [
    'Sizes show that the statistics member takes no space when off, which is the part of “zero overhead” a page can check. That every update site compiles away via if constexpr is a property of the generated code, which is not inspected here.',
    'Counting rules observed and used by the model: totalAllocated_ adds the requested size (not the padding); a refused request counts for nothing; endFrame() moves currentUsed_ back but does not undo totalAllocated_ or allocations_; reset() zeroes all four.',
  ];
  const bad = raw.runs.find((r) => r.mismatches > 0);
  if (bad) return { status: 'fail', tables: [table, runTable], notes, headline: `The statistics differed from the shadow counters in ${fmt(bad.mismatches)} of ${fmt(bad.steps)} operations, the first at step ${fmt(bad.firstBad)}.` };
  if (!l.hasStatsOn || l.hasStatsOff) return { status: 'fail', tables: [table, runTable], notes, headline: 'getStats() must exist on Arena<true> and not on Arena<false>.' };
  if (diff !== l.statsStruct || l.plain > l.members) {
    return { status: 'fail', tables: [table, runTable], notes,
      headline: `Arena<false> is ${fmt(l.plain)} bytes and Arena<true> is ${fmt(l.stats)}: the difference is ${fmt(diff)} bytes where the counters take ${fmt(l.statsStruct)}, so the statistics are not free when off.` };
  }
  return { status: 'pass', tables: [table, runTable], notes,
    headline: `With statistics off the arena is ${fmt(l.plain)} bytes, the size of its other data members alone; turning them on adds exactly the ${fmt(l.statsStruct)} bytes of the counters. ${fmt(sum('steps'))} random operations matched the shadow counts.` };
}

// ---------------------------------------------------------------- typed storage
export async function measureTyped(w) {
  const calls = [...group(['verify_typed_run', []], 'verify_typed_result', 14), ...group(['verify_throw_run', []], 'verify_throw_result', 12)];
  const { results } = await w.batch(calls);
  const t = results.slice(1, 15);
  const x = results.slice(16, 28);
  return {
    ok: results[0] === 1 && results[15] === 1,
    typed: { lvalueCopies: t[0], lvalueMoves: t[1], rvalueCopies: t[2], rvalueMoves: t[3], directCtors: t[4], a: t[5], b10: t[6], fullNull: t[7] === 1, fullCtors: t[8],
      dtors: t[9], usedBefore: t[10], usedAfter: t[11], wideAligned: t[12] === 1, alignedCount: t[13] },
    thrown: { threw: x[0] === 1, dtors: x[1], usedBefore: x[2], usedAfter: x[3], allocsBefore: x[4], allocsAfter: x[5], totalBefore: x[6], totalAfter: x[7], nextOk: x[8] === 1, nextAligned: x[9] === 1, usedNext: x[10], depth: x[11] },
  };
}

export function evaluateTyped(raw) {
  if (!raw.ok) return err('A measurement run was rejected.');
  const { typed: t, thrown: x } = raw;
  const checks = [
    ['create<T>(lvalue) copies once, moves never', `${t.lvalueCopies} copy, ${t.lvalueMoves} moves`, t.lvalueCopies === 1 && t.lvalueMoves === 0],
    ['create<T>(std::move(rvalue)) moves once, copies never', `${t.rvalueCopies} copies, ${t.rvalueMoves} move`, t.rvalueCopies === 0 && t.rvalueMoves === 1],
    ['create<T>(1, 2.5) runs one constructor with those arguments', `${t.directCtors} constructor, a = ${t.a}, b = ${t.b10 / 10}`, t.directCtors === 1 && t.a === 1 && t.b10 === 25],
    ['create<T>() on a full arena returns nullptr and constructs nothing', `${t.fullNull ? 'nullptr' : 'a pointer'}, ${t.fullCtors} constructors run`, t.fullNull && t.fullCtors === 0],
    ['destroy() runs the destructor and does not return storage', `${t.dtors} destructor, used() ${fmt(t.usedBefore)} → ${fmt(t.usedAfter)}`, t.dtors === 1 && t.usedBefore === t.usedAfter],
    ['an alignas(256) type lands on a 256-byte boundary', t.wideAligned ? 'yes' : 'no', t.wideAligned],
    ['allocate<T>() is aligned for char, short, int, double, long double and a class', `${t.alignedCount} of 6`, t.alignedCount === 6],
    ['a constructor that throws reaches the caller and nothing is destroyed', `${x.threw ? 'thrown' : 'not thrown'}, ${x.dtors} destructors`, x.threw && x.dtors === 0],
    ['the arena is still usable and aligned afterwards', x.nextOk && x.nextAligned ? 'yes' : 'no', x.nextOk && x.nextAligned],
  ];
  const checkTable = { caption: 'Each check, and what was observed.', columns: ['Check', 'Observed', 'Result'], rows: checks.map(([name, seen, ok]) => [name, seen, ok ? 'ok' : 'FAILED']) };
  const unchanged = x.usedBefore === x.usedAfter && x.allocsBefore === x.allocsAfter && x.totalBefore === x.totalAfter;
  const throwTable = {
    caption: 'Arena<true> after create<T>() whose constructor throws (the arena had 10 bytes in it and one open frame).',
    columns: ['', 'Before', 'After'],
    rows: [['used()', fmt(x.usedBefore), fmt(x.usedAfter)], ['allocations_', fmt(x.allocsBefore), fmt(x.allocsAfter)], ['totalAllocated_', fmt(x.totalBefore), fmt(x.totalAfter)]],
  };
  const notes = [
    'The header comment on create() says the reserved storage “is simply never reused”. That is what is observed: the cursor stays where the failed allocation put it until the enclosing frame ends or reset() is called.',
  ];
  const failed = checks.filter(([, , ok]) => !ok);
  if (failed.length > 0) return { status: 'fail', tables: [checkTable, throwTable], notes, headline: `${failed.length} of ${checks.length} checks failed: ${failed[0][0]}.` };
  if (!unchanged) {
    return { status: 'partial', tables: [checkTable, throwTable], notes,
      headline: `Everything holds except the last clause: after a constructor throws, the arena is not unaffected. used() moved from ${fmt(x.usedBefore)} to ${fmt(x.usedAfter)}, and the statistics count an allocation that never became an object. The arena stays valid and usable.` };
  }
  return { status: 'pass', tables: [checkTable, throwTable], notes,
    headline: 'Perfect forwarding, nullptr without construction, destroy() without returning storage, over-aligned types, and a throwing constructor that leaves used() and the statistics exactly as they were.' };
}

// ---------------------------------------------------------------- alignment
export const ALIGN_BASES = [16, 64, 256, 4096];
export const ALIGN_STEPS = 200000;

export async function measureAlign(w) {
  const calls = [];
  ALIGN_BASES.forEach((base, i) => calls.push(...group(['verify_align_run', [base, 61 + i, ALIGN_STEPS]], 'verify_align_result', 7)));
  const { results } = await w.batch(calls);
  return { runs: ALIGN_BASES.map((base, i) => {
    const b = i * 8;
    const v = results.slice(b + 1, b + 8);
    return { base, ok: results[b] === 1, checked: v[0], misaligned: v[1], outside: v[2], overlap: v[3], baseWrong: v[4] === 1, loose: v[5], maxAlign: v[6] };
  }) };
}

export function evaluateAlign(raw) {
  if (raw.runs.some((r) => !r.ok)) return err('A measurement run was rejected.');
  const sum = (k) => raw.runs.reduce((s, r) => s + r[k], 0);
  const table = {
    caption: `${fmt(ALIGN_STEPS)} requests per base alignment: random sizes (0 to 299 bytes), each at a random power-of-two alignment up to the base.`,
    columns: ['Base alignment', 'Requests served', 'Largest alignment asked', 'Misaligned', 'Outside the buffer', 'Overlapping or out of order', 'More padding than the alignment'],
    rows: raw.runs.map((r) => [fmt(r.base), fmt(r.checked), fmt(r.maxAlign), fmt(r.misaligned), fmt(r.outside), fmt(r.overlap), fmt(r.loose)]),
  };
  const notes = [
    'The buffer’s own address must be a multiple of the base alignment (the allocation is made with that alignment), and every block is checked from its real address, not from its offset.',
    'Not covered: asking for an alignment above the base, which the library forbids with assert().',
  ];
  const badBase = raw.runs.find((r) => r.baseWrong);
  const bad = raw.runs.find((r) => r.misaligned || r.outside || r.overlap || r.loose);
  if (badBase) return { status: 'fail', tables: [table], notes, headline: `The buffer was not aligned to ${fmt(badBase.base)}.` };
  if (bad) {
    const what = bad.misaligned ? `${fmt(bad.misaligned)} misaligned blocks` : bad.outside ? `${fmt(bad.outside)} blocks outside the buffer` : bad.overlap ? `${fmt(bad.overlap)} overlapping blocks` : `${fmt(bad.loose)} blocks with padding of a whole alignment or more`;
    return { status: 'fail', tables: [table], notes, headline: `${what} at base alignment ${fmt(bad.base)}.` };
  }
  if (raw.runs.some((r) => r.maxAlign !== r.base)) return err('The run never asked for the largest alignment it is meant to test.');
  return { status: 'pass', tables: [table], notes,
    headline: `${fmt(sum('checked'))} blocks at alignments up to ${fmt(Math.max(...raw.runs.map((r) => r.base)))}: every one aligned, inside the buffer, in order, and with less padding than its alignment.` };
}

// ---------------------------------------------------------------- move
export async function measureMove(w) {
  const { results } = await w.batch(group(['verify_move_run', []], 'verify_move_result', 15));
  const v = results.slice(1, 16);
  return { ok: results[0] === 1, srcCap: v[0], srcUsed: v[1], srcDepth: v[2], srcAllocNull: v[3] === 1, dstCap: v[4], dstUsed: v[5], dstDepth: v[6], dstAllocs: v[7],
    sameBuffer: v[8] === 1, newCalls: v[9], assignFrees: v[10], selfMoveOk: v[11] === 1, reuseOk: v[12] === 1, totalNew: v[13], totalDelete: v[14] };
}

export function evaluateMove(raw) {
  if (!raw.ok) return err('A measurement run was rejected.');
  const checks = [
    ['Moved-from arena: capacity, used() and open frames', `${raw.srcCap}, ${raw.srcUsed}, ${raw.srcDepth}`, raw.srcCap === 0 && raw.srcUsed === 0 && raw.srcDepth === 0],
    ['Moved-from arena: allocate(8) returns nullptr', raw.srcAllocNull ? 'nullptr' : 'a pointer', raw.srcAllocNull],
    ['New arena: capacity, used() and open frames carried over', `${fmt(raw.dstCap)}, ${fmt(raw.dstUsed)}, ${raw.dstDepth} (expected 4,096, 180, 2)`, raw.dstCap === 4096 && raw.dstUsed === 180 && raw.dstDepth === 2],
    ['New arena: statistics carried over', `${raw.dstAllocs} allocations (expected 3)`, raw.dstAllocs === 3],
    ['New arena owns the very same buffer (no copy)', raw.sameBuffer ? 'yes' : 'no', raw.sameBuffer],
    ['Both moves allocate nothing', `${raw.newCalls} operator new calls`, raw.newCalls === 0],
    ['Move assignment frees the target’s old buffer, once', `${raw.assignFrees} operator delete call`, raw.assignFrees === 1],
    ['Assigning an arena to itself changes nothing', raw.selfMoveOk ? 'unchanged' : 'changed', raw.selfMoveOk],
    ['A moved-from arena can be assigned a new one and used', raw.reuseOk ? 'yes' : 'no', raw.reuseOk],
    ['Every buffer is freed exactly once', `${raw.totalNew} allocated, ${raw.totalDelete} freed`, raw.totalNew === raw.totalDelete && raw.totalNew === 3],
  ];
  const table = { caption: 'An arena with 180 bytes used, two open frames and three allocations counted is moved into a new one, then move-assigned over another arena, then assigned to itself.',
    columns: ['Check', 'Observed', 'Result'], rows: checks.map(([name, seen, ok]) => [name, seen, ok ? 'ok' : 'FAILED']) };
  const failed = checks.filter(([, , ok]) => !ok);
  const notes = ['The heap is counted with the same replaced operator new / delete as the first claim.'];
  if (failed.length > 0) return { status: 'fail', tables: [table], notes, headline: `${failed.length} of ${checks.length} checks failed: ${failed[0][0]}.` };
  return { status: 'pass', tables: [table], notes, headline: 'Move construction and move assignment transfer the buffer, the frames and the statistics without touching the heap; the source is left empty and usable, and self-assignment is harmless.' };
}

// ---------------------------------------------------------------- the claims, as the page lists them
export const CLAIMS = [
  { id: 'heap', quote: 'the arena owns one aligned buffer, allocated exactly once at construction. There is no growth, no chunking, and no further heap traffic for the lifetime of the arena. Running out of space is a plain bounds check and a nullptr return: no exceptions, no reallocation.',
    title: 'One allocation, ever',
    how: 'Every call to the global operator new and operator delete is counted (all forms are replaced). Three workloads run on Arena<false> and Arena<true>: mixed requests until the arena is full and then many more that are refused, frames opened and closed with reset() between rounds, and create<T>() / destroy(). The counts at construction, during use and at destruction are compared with one operator new per object.',
    run: async (w) => evaluateHeap(await measureHeap(w)) },
  { id: 'bounds', quote: 'validates that the aligned offset is still inside the buffer, and only then compares the request against the remaining capacity. aligned + size is never computed before it has been validated, so a request near SIZE_MAX fails cleanly instead of wrapping around.',
    title: 'Overflow-safe bounds checks',
    how: 'A shadow model written separately (alignment by modulo, fit by one comparison) predicts, for every request, the exact address or nullptr. 500,000 requests at five capacities, from 1 byte to 1 MiB: random ones, zero-size, exact fits, one byte too many, and sizes at and near SIZE_MAX. Every refused request must leave used() unchanged.',
    run: async (w) => evaluateBounds(await measureBounds(w)) },
  { id: 'const', quote: 'O(1), overflow-safe bump-pointer allocation out of a single upfront buffer',
    title: 'Constant-time allocation',
    how: 'Time per allocate(16, 16) is measured at four capacities from 4 KiB to 16 MiB, best of five runs each. A linear-scan allocator is timed the same way as a control: the check only counts if the control visibly grows.',
    run: async (w) => evaluateConst(await measureConst(w)) },
  { id: 'frames', quote: 'beginFrame()/endFrame() open and close up to eight nested checkpoints, and ArenaScope ties a frame to a scope so it is rolled back on every exit path, including an exception.',
    title: 'Nested frames and exception-safe rollback',
    how: 'Three random runs of 300,000 allocate, beginFrame, endFrame and reset operations are compared with a shadow stack after every step. Then ArenaScope is nested 1, 2, 4 and 8 deep, with an allocation at each level, and left normally and by an exception thrown from the innermost level.',
    run: async (w) => evaluateFrames(await measureFrames(w)) },
  { id: 'stats', quote: 'With it off, the statistics member is an empty [[no_unique_address]] type and every update site compiles away via if constexpr, so a plain arena carries no bookkeeping at all.',
    title: 'Zero-overhead optional statistics',
    how: 'sizeof(Arena<false>) is compared with sizeof(Arena<true>) and with the size of the counters, and a concept check confirms getStats() exists only when statistics are on. Then 900,000 random operations on Arena<true> are compared with shadow counters, after every step.',
    run: async (w) => evaluateStats(await measureStats(w)) },
  { id: 'typed', quote: 'create<T>(args...) constructs a T in place with perfect forwarding, constrained to non-array types that are actually constructible from the arguments. If the allocation fails nothing is constructed; if the constructor throws, the arena is left unaffected. destroy() runs the destructor without pretending to return storage.',
    title: 'Typed storage and in-place construction',
    how: 'A probe type counts copies, moves and destructor calls: an lvalue argument must cost one copy, an rvalue one move. create<T>() on a full arena must return nullptr and construct nothing. destroy() must run one destructor and leave used() alone. An alignas(256) type and six allocate<T>() types are checked for alignment. Then a type whose constructor throws is created in a statistics-enabled arena, and used(), allocations_ and totalAllocated_ are compared before and after.',
    run: async (w) => evaluateTyped(await measureTyped(w)) },
  { id: 'align', quote: 'every allocation can request its own power-of-two alignment, up to the base alignment the arena was constructed with, which covers over-aligned types and cache-line or page-aligned blocks.',
    title: 'Alignment, up to page alignment',
    how: 'For base alignments 16, 64, 256 and 4096, 200,000 requests each with random sizes and random power-of-two alignments up to the base. Every returned address is checked: a multiple of the alignment asked for, inside the buffer, after the previous block, and less padding than one alignment unit.',
    run: async (w) => evaluateAlign(await measureAlign(w)) },
  { id: 'move', quote: 'Arenas are move-constructible and move-assignable; the source is left valid and empty.',
    title: 'Movable, source left valid and empty',
    how: 'An arena with allocations, two open frames and statistics is move-constructed and then move-assigned over another arena; the moved-from arena is inspected, asked for memory, assigned to itself, and reused. The heap is counted throughout: no allocation in a move, one free when a buffer is replaced, and every buffer freed exactly once at the end.',
    run: async (w) => evaluateMove(await measureMove(w)) },
];
