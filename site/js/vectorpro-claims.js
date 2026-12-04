// What VectorPro's README claims, how each claim is measured, and how the raw
// measurements are judged. The evaluate* functions are pure, so they are unit-tested.
const fmt = (n) => Number(n).toLocaleString('en-US');
const fix2 = (n) => Number(n).toFixed(2);
const yes = (b) => (b ? 'Yes' : 'No');

export const VERIFY_SIGS = {
  verify_selftest: ['number', []],
  verify_growth_run: ['number', ['number']],
  verify_growth_result: ['number', ['number']],
  verify_alias_run: ['number', []],
  verify_alias_result: ['number', ['number']],
  verify_events_run: ['number', []],
  verify_events_result: ['number', ['number']],
  verify_alloc_run: ['number', []],
  verify_alloc_result: ['number', ['number']],
  verify_iter_run: ['number', []],
  verify_iter_result: ['number', ['number']],
  verify_exc_run: ['number', ['number', 'number']],
  verify_exc_result: ['number', ['number']],
};

// Runs `run` then reads `count` values from `getter`, all in one worker round trip.
const group = (run, getter, count) => [run, ...Array.from({ length: count }, (_, i) => [getter, [i]])];
const err = (headline) => ({ status: 'error', headline, tables: [], notes: [] });

// ---------------------------------------------------------------- growth ratio
export const GROWTH_N = 100000;
export const GROWTH_FIELDS = 7;
export const GROWTH_CASES = [
  { ratio: '2/1 (the default)', num: 2, den: 1, start: 'empty' },
  { ratio: '3/2', num: 3, den: 2, start: 'empty' },
  { ratio: '5/4', num: 5, den: 4, start: 'empty' },
  { ratio: '3/2', num: 3, den: 2, start: 'capacity 1' },
  { ratio: '5/4', num: 5, den: 4, start: 'capacity 1' },
];

export async function measureGrowth(w) {
  const { results } = await w.batch(group(['verify_growth_run', [GROWTH_N]], 'verify_growth_result', GROWTH_CASES.length * GROWTH_FIELDS));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateGrowth(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const rows = [];
  const problems = [];
  GROWTH_CASES.forEach((c, i) => {
    const [pushes, badModel, reallocs, finalCap, copied, early, contentBad] = raw.v.slice(i * GROWTH_FIELDS, (i + 1) * GROWTH_FIELDS);
    const perPush = copied / pushes;
    const bound = c.num / (c.num - c.den); // copies per push can never exceed N / (N - D)
    rows.push([`${c.ratio}, from ${c.start}`, fmt(reallocs), fmt(badModel), fmt(early), `${fix2(perPush)} (at most ${fix2(bound)})`, fmt(finalCap)]);
    if (badModel) problems.push(`${c.ratio} from ${c.start}: ${fmt(badModel)} capacity steps were not max(capacity × ${c.num}/${c.den}, capacity + 1)`);
    if (early) problems.push(`${c.ratio} from ${c.start}: grew ${fmt(early)} times although there was room`);
    if (contentBad) problems.push(`${c.ratio} from ${c.start}: ${fmt(contentBad)} values were wrong after growing`);
    if (perPush > bound) problems.push(`${c.ratio} from ${c.start}: ${fix2(perPush)} element copies per push, more than the ${fix2(bound)} a geometric ratio allows`);
  });
  const table = {
    caption: `${fmt(GROWTH_N)} push_back() calls on an empty vector (or one holding capacity for a single element), once per ratio.`,
    columns: ['Ratio, starting point', 'Reallocations', 'Wrong capacity steps', 'Grew with room to spare', 'Elements copied per push', 'Final capacity'],
    rows,
  };
  const notes = [
    'Before every push the capacity and size are read; after it, a changed capacity must equal what the documentation describes: 8 for the first allocation, then capacity × GrowthNum / GrowthDen, rounded down but never less than one more slot. Starting from capacity 1 with a ratio like 3/2 or 5/4 makes that rounding rule apply on every step.',
    'Not checked here: the sentence about saturating at SIZE_MAX. growCapacity() is private, and reaching that branch needs a vector that already holds about 2³¹ elements, more than a browser tab can allocate. It can only be confirmed by reading the source.',
  ];
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  const total = raw.v.filter((_, i) => i % GROWTH_FIELDS === 2).reduce((a, b) => a + b, 0);
  return { status: 'pass', tables: [table], notes,
    headline: `Across ${GROWTH_CASES.length} configurations and ${fmt(total)} reallocations, every capacity step followed the ratio, never shrank or stalled, and never happened while there was room.` };
}

// ---------------------------------------------------------------- aliasing
export const ALIAS_OPS = [
  'push_back(v[i])  (const T&)',
  'push_back(std::move(v[i]))  (T&&)',
  'insert(pos, v[i])  (const T&)',
  'insert(pos, std::move(v[i]))  (T&&)',
];

export async function measureAlias(w) {
  const { results } = await w.batch(group(['verify_alias_run', []], 'verify_alias_result', 12));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateAlias(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const rows = [];
  const problems = [];
  let total = 0;
  ALIAS_OPS.forEach((name, i) => {
    const [full, room, wrong] = raw.v.slice(i * 3, i * 3 + 3);
    total += full + room;
    rows.push([name, fmt(full), fmt(room), fmt(wrong)]);
    if (wrong) problems.push(`${name} gave a wrong result ${fmt(wrong)} times`);
  });
  if (total === 0) return err('No cases ran, so no conclusion can be drawn.');
  const table = {
    caption: 'The argument is a reference to an element of the vector that is being modified.',
    columns: ['Call', 'Cases where the vector was full (reallocates)', 'Cases with room to spare', 'Wrong results'],
    rows,
  };
  const notes = [
    'Each case builds a vector of 1 to 20 elements, either exactly full or with room, and passes a reference to its first, middle or last element. insert() is tried at the beginning, the middle and the end, so the shift loop can overwrite the slot being read. Every result is compared, element by element, with a std::vector doing the same thing. Two value types are used: int, and a type whose destructor overwrites its value, so reading an element from the freed buffer shows up as a wrong number.',
  ];
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(total)} calls gave exactly what std::vector gives, whether or not the vector had to reallocate or shift the element being read.` };
}

// ---------------------------------------------------------------- zero-overhead events
export async function measureEvents(w) {
  const { results } = await w.batch(group(['verify_events_run', []], 'verify_events_result', 18));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateEvents(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [plain, observed, stdSize, threeWords, canSubPlain, canSubObs, canUnsubPlain, canUnsubObs,
    allocPlain, allocObs, reallocs, steps, bad, selfBad, sizeBad, both, onlyOne, none] = raw.v;
  const table = {
    caption: 'Sizes are for a 32-bit WebAssembly build; “words” are 4 bytes.',
    columns: ['Property', 'Observed', 'Expected'],
    rows: [
      ['sizeof(Vector<int>)', `${fmt(plain)} bytes`, `${fmt(threeWords)} bytes (pointer, size, capacity); std::vector<int> is ${fmt(stdSize)}`],
      ['sizeof(ObservableVector<int>)', `${fmt(observed)} bytes`, `more than a plain Vector (+${fmt(observed - plain)} for the listener store)`],
      ['subscribe() on a plain Vector', canSubPlain ? 'Compiles' : 'Does not compile', 'Does not compile'],
      ['unsubscribe() on a plain Vector', canUnsubPlain ? 'Compiles' : 'Does not compile', 'Does not compile'],
      ['subscribe() and unsubscribe() on an ObservableVector', canSubObs && canUnsubObs ? 'Compile' : 'Do not compile', 'Compile'],
      ['Heap allocations to push 1,000 ints: plain Vector', fmt(allocPlain), `${fmt(reallocs)} (one per growth step)`],
      ['Heap allocations to push 1,000 ints: ObservableVector, nobody subscribed', fmt(allocObs), `${fmt(reallocs)} (one per growth step)`],
      ['Events for 12 kinds of modification delivered exactly as expected', `${fmt(steps - bad)} of ${fmt(steps)}`, `${fmt(steps)} of ${fmt(steps)}`],
      ['Listener was handed a different object than the vector, or a stale size', `${fmt(selfBad)} / ${fmt(sizeBad)}`, '0 / 0'],
      ['Two listeners both fire; unsubscribe() silences only the chosen one', yes(both && onlyOne && none), 'Yes'],
    ],
  };
  const notes = [
    'The README says notification call sites are compiled away with if constexpr. A call site that no longer exists cannot be seen from running code, so what is measured is its consequences: no storage for listeners, no way to subscribe, and no allocations beyond the vector’s own. The script covers push_back, emplace_back, insert (single and range), pop_back, erase (single and range), remove_if, reserve, shrink_to_fit and clear, with a std::vector shadow giving the expected sizes. A range insert reports one INSERT event per element, with sizes that chain without gaps.',
  ];
  const problems = [];
  if (plain > threeWords) problems.push(`a plain Vector<int> is ${fmt(plain)} bytes, more than pointer + size + capacity (${fmt(threeWords)})`);
  if (observed <= plain) problems.push('an ObservableVector is no larger than a plain Vector, so it has nowhere to keep listeners');
  if (canSubPlain || canUnsubPlain) problems.push('a plain Vector accepts subscribe() or unsubscribe()');
  if (!canSubObs || !canUnsubObs) problems.push('an ObservableVector does not accept subscribe() or unsubscribe()');
  if (allocPlain !== reallocs) problems.push(`a plain Vector made ${fmt(allocPlain)} allocations for ${fmt(reallocs)} growth steps`);
  if (allocObs !== reallocs) problems.push(`an ObservableVector with no listeners made ${fmt(allocObs)} allocations for ${fmt(reallocs)} growth steps`);
  if (bad) problems.push(`${fmt(bad)} of ${fmt(steps)} events were wrong`);
  if (selfBad || sizeBad) problems.push('a listener was given the wrong object or a stale size');
  if (!(both && onlyOne && none)) problems.push('subscribe() / unsubscribe() did not behave as expected');
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `A plain Vector is ${fmt(plain)} bytes, the same as std::vector, cannot subscribe, and allocates only for its elements. An ObservableVector reported all ${fmt(steps)} kinds of modification correctly.` };
}

// ---------------------------------------------------------------- allocators
// observed / expected pairs, in the order the C++ module reports them.
export const ALLOC_CHECKS = [
  { name: 'Copy construction', expect: 'The allocator becomes select_on_container_copy_construction() of the source’s', kind: 'id' },
  { name: 'Copy assignment, propagate_on_container_copy_assignment = true, unequal allocators, destination too small', expect: 'The destination adopts a copy of the source’s allocator', kind: 'id', poccA: true },
  { name: '… and the contents are equal afterwards', expect: 'Yes', kind: 'bool' },
  { name: 'Copy assignment, propagate_on_container_copy_assignment = false, unequal allocators', expect: 'The destination keeps its own allocator', kind: 'id' },
  { name: 'Move assignment, propagate_on_container_move_assignment = true', expect: 'The destination adopts the source’s allocator', kind: 'id' },
  { name: '… and steals the buffer without copying, leaving the source empty', expect: 'Yes', kind: 'bool' },
  { name: 'Move assignment, propagate_on_container_move_assignment = false, unequal allocators', expect: 'The destination keeps its own allocator', kind: 'id' },
  { name: '… and moves the elements one by one into its own storage, leaving the source empty', expect: 'Yes', kind: 'bool' },
  { name: 'Move assignment, propagate_on_container_move_assignment = false, equal allocators', expect: 'The buffer is stolen', kind: 'bool' },
  { name: 'swap(), propagate_on_container_swap = true', expect: 'The allocators change places along with the buffers', kind: 'id',
    ids: { 2: 'exchanged with the other vector’s', 1: 'not exchanged' } },
  { name: 'Move construction', expect: 'The allocator is kept and nothing is allocated', kind: 'id',
    ids: { 1: 'kept, and nothing allocated' } },
  { name: 'Blocks freed by a different allocator than the one that allocated them', expect: '0', kind: 'count' },
  { name: 'Blocks never freed', expect: '0', kind: 'count' },
];

const idText = (id) => {
  if (id === 1) return 'the source’s allocator';
  if (id === 2) return 'the destination’s own allocator';
  if (id === 101) return 'select_on_container_copy_construction() of the source’s';
  if (id === 102) return 'select_on_container_copy_construction() of the destination’s own';
  if (id < 0) return 'could not be determined';
  return `an allocator with id ${id}`;
};

export async function measureAlloc(w) {
  const { results } = await w.batch(group(['verify_alloc_run', []], 'verify_alloc_result', ALLOC_CHECKS.length * 2));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateAlloc(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const rows = [];
  const wrong = [];
  ALLOC_CHECKS.forEach((c, i) => {
    const observed = raw.v[2 * i];
    const expected = raw.v[2 * i + 1];
    const ok = observed === expected;
    // For the swap, id 2 is "the other vector's allocator"; the same numbers mean the same allocators.
    const text = (v) => (c.kind === 'id' ? (c.ids?.[v] ?? (v < 0 ? 'could not be determined' : idText(v))) : c.kind === 'bool' ? yes(v === 1) : fmt(v));
    rows.push([c.name, c.expect, text(observed), ok ? 'Yes' : 'No']);
    if (!ok) wrong.push({ ...c, observed, expected });
  });
  const table = {
    caption: 'A stateful allocator with an id, whose select_on_container_copy_construction() returns id + 100 so the result is recognisable. It records which allocator made every block.',
    columns: ['Operation', 'What std::allocator_traits requires', 'Observed', 'Matches'],
    rows,
  };
  const notes = [
    'A vector has no accessor for its allocator, so after each operation it is made to allocate and the block’s owner is read from the allocator’s own record. Every deallocation is also checked against the allocator that made the block.',
  ];
  const safety = wrong.filter((c) => c.kind !== 'id');
  const onlyAssign = wrong.length > 0 && safety.length === 0 && wrong.every((c) => c.poccA);
  if (wrong.length === 0) {
    return { status: 'pass', tables: [table], notes,
      headline: 'Copying, moving and swapping propagated allocators exactly as std::allocator_traits says, and every block was freed by the allocator that made it.' };
  }
  if (onlyAssign) {
    notes.push(
      'Copy assignment takes the copy-and-swap path whenever the destination’s capacity is too small, which it always is after the old storage has been released for a different allocator. That path builds the copy with select_on_container_copy_construction() of the source’s allocator and swaps it in, so the destination ends up holding that allocator instead of a copy of the source’s. The standard asks for a copy of the source’s allocator; select_on_container_copy_construction() is for copy construction only.',
      'The same thing happens natively, also when the two allocators compare equal: an assignment that has to grow replaces the allocator with the selected one. For std::allocator, which almost everyone uses, the two are identical and nothing is visible. It matters for allocators whose selected copy differs from the original, such as scoped or polymorphic ones. No memory is lost or freed through the wrong allocator.',
      'A likely fix: in operator=(const Vector&), build the temporary with tmp.alloc_ = kPropagate ? other.alloc_ : alloc_. A native build with that one line gave the expected allocator in both cases.',
    );
    return { status: 'partial', tables: [table], notes,
      headline: 'Copy construction, move assignment, swap and non-propagating assignment all follow std::allocator_traits, and no block was freed by the wrong allocator. But a copy assignment that propagates the allocator installs select_on_container_copy_construction() of the source’s allocator instead of a copy of it.' };
  }
  const problems = wrong.map((c) => `“${c.name}”: ${c.kind === 'id' ? idText(c.observed) : c.kind === 'bool' ? 'did not hold' : fmt(c.observed)}`);
  return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
}

// ---------------------------------------------------------------- contiguous iterator
export async function measureIter(w) {
  const { results } = await w.batch(group(['verify_iter_run', []], 'verify_iter_result', 9));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateIter(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [propsOk, propsTotal, checks, bad, emptyOk] = raw.v;
  if (checks === 0) return err('No checks ran, so no conclusion can be drawn.');
  const table = {
    caption: 'The iterator and const_iterator of VectorPro::Vector<int>, against plain pointer arithmetic on the same storage.',
    columns: ['Check', 'Result'],
    rows: [
      ['Type properties: std::contiguous_iterator for both, std::random_access_iterator, iterator → const_iterator conversion (and not back), not a raw pointer, sized sentinel, totally ordered', `${fmt(propsOk)} of ${fmt(propsTotal)}`],
      ['Runtime checks: dereference and address, +, −, +=, −=, [], all six comparisons, const conversion, distance, reverse iteration, as_span() sharing the storage, std::sort and std::reverse through the iterators', `${fmt(checks - bad)} of ${fmt(checks)}`],
      ['Empty vector: begin() == end(), empty span, empty reverse range', yes(emptyOk === 1)],
    ],
  };
  const notes = [
    'The type properties are evaluated as constants rather than as static_assert, so a regression shows up here as a failed check and not as a build error. Each runtime check compares the iterator’s answer with the same answer from a pointer into the vector’s storage.',
  ];
  const problems = [];
  if (propsOk !== propsTotal) problems.push(`${fmt(propsTotal - propsOk)} of ${fmt(propsTotal)} type properties do not hold`);
  if (bad) problems.push(`${fmt(bad)} of ${fmt(checks)} runtime checks disagreed with pointer arithmetic`);
  if (emptyOk !== 1) problems.push('an empty vector did not give an empty range');
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `The iterator satisfies std::contiguous_iterator, is not a raw pointer, and agreed with pointer arithmetic in all ${fmt(checks)} checks. as_span() views the same storage.` };
}

// ---------------------------------------------------------------- exception safety
export const EXC_FILL = 24;
export const EXC_MODES = [
  { name: 'push_back() on a full vector', where: 'reallocate()', claimed: true },
  { name: 'Copy construction', where: 'copyBufferFrom()', claimed: true },
  { name: 'Copy assignment, destination too small', where: 'copy-and-swap fallback', claimed: true },
  { name: 'Copy assignment, destination has room', where: 'in-place path', claimed: false },
];

export async function measureExc(w) {
  const calls = [];
  EXC_MODES.forEach((_, mode) => calls.push(...group(['verify_exc_run', [EXC_FILL, mode]], 'verify_exc_result', 8)));
  const { results } = await w.batch(calls);
  const rows = EXC_MODES.map((m, mode) => {
    const v = results.slice(mode * 9 + 1, mode * 9 + 9);
    return { ...m, ok: results[mode * 9] === 1, points: v[0], thrown: v[1], leaks: v[2], sizeChanged: v[3], contentChanged: v[4], srcChanged: v[5], usable: v[6], capChanged: v[7] };
  });
  return { rows };
}

export function evaluateExc(raw) {
  if (raw.rows.some((r) => !r.ok || r.points === 0 || r.thrown !== r.points)) {
    return err('The throw injection did not reach every copy step, so no conclusion can be drawn.');
  }
  const table = {
    caption: `A value type throws from its copy constructor on demand. For each operation a throw is injected at copy step 1, then 2, and so on until the operation succeeds. Fill: ${EXC_FILL} elements.`,
    columns: ['Operation (code path)', 'Throw points tried', 'Leaks', 'Size changed', 'Contents changed', 'Source changed', 'Still usable'],
    rows: raw.rows.map((r) => [`${r.name} (${r.where})`, fmt(r.points), fmt(r.leaks), fmt(r.sizeChanged), fmt(r.contentChanged),
      fmt(r.srcChanged), `${fmt(r.usable)} of ${fmt(r.points)}`]),
  };
  const problems = [];
  for (const r of raw.rows.filter((x) => x.claimed)) {
    if (r.leaks) problems.push(`${r.where} leaked at ${fmt(r.leaks)} throw points`);
    if (r.sizeChanged || r.contentChanged) problems.push(`${r.where} changed the vector at ${fmt(Math.max(r.sizeChanged, r.contentChanged))} throw points`);
    if (r.srcChanged) problems.push(`${r.where} changed the source at ${fmt(r.srcChanged)} throw points`);
    if (r.usable !== r.points) problems.push(`${r.where} left an unusable object`);
  }
  const inplace = raw.rows[3];
  if (inplace.leaks) problems.push(`the in-place assignment leaked at ${fmt(inplace.leaks)} throw points`);
  if (inplace.usable !== inplace.points) problems.push('the in-place assignment left an unusable destination');
  const notes = [
    'A leak is any allocation still alive after the failed operation and the vectors are destroyed, counted by replacing the global operator new and delete. “Contents changed” compares every element with a copy taken before the call.',
  ];
  const push = raw.rows[0];
  if (push.capChanged > 0) {
    notes.push(`When the throw hits the construction of the new element itself, the reallocation has already succeeded, so the capacity is larger afterwards (${fmt(push.capChanged)} of ${fmt(push.points)} throw points). The size and every value are unchanged.`);
  }
  if (inplace.contentChanged > 0) {
    notes.push(`The fourth row is not one of the paths the README lists. When the destination has enough capacity, operator= assigns over the existing elements first and then constructs the extra ones, so a throw leaves its size as it was, with no leak, but ${fmt(inplace.contentChanged)} of ${fmt(inplace.points)} times the elements already overwritten kept the source’s values. That is the basic guarantee, and the source comment above that code says so.`);
  }
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  const claimedTotal = raw.rows.filter((r) => r.claimed).reduce((s, r) => s + r.points, 0);
  return { status: 'pass', tables: [table], notes,
    headline: `Every one of ${fmt(claimedTotal)} injected throws in reallocate(), copyBufferFrom() and the copy-and-swap fallback leaked nothing, and left the vector’s size and contents as they were.` };
}

// ---------------------------------------------------------------- the claims
export const CLAIMS = [
  { id: 'growth', quote: 'capacity growth is a compile-time GrowthNum/GrowthDen ratio (defaults to 2/1, i.e. doubling), not a hardcoded factor. growCapacity() saturates at SIZE_MAX instead of overflowing, and always guarantees strict growth even for tight ratios',
    title: 'Configurable growth ratio',
    how: 'Vectors with three different ratios (2/1, 3/2, 5/4) take 100,000 push_back() calls. Every capacity change must equal what the documented formula gives, must only happen when the vector was full, and the elements copied in total must stay within what a geometric ratio allows. The 3/2 and 5/4 vectors are also started at capacity 1, where integer rounding would stall growth without the “at least one more” rule.',
    run: async (w) => evaluateGrowth(await measureGrowth(w)) },
  { id: 'alias', quote: 'safe to pass a reference into the vector itself (v.push_back(v[i])). The element’s offset is snapshotted before any reallocation or shift that could invalidate it',
    title: 'Aliasing-safe push_back() and insert()',
    how: 'For vectors of 1 to 20 elements, full and not full, push_back() and insert() are called with a reference to an element of the vector itself, in both the copy and the move overload, and the result is compared with a std::vector. One of the two value types poisons its storage when destroyed, so a read from the old buffer is caught.',
    run: async (w) => evaluateAlias(await measureAlias(w)) },
  { id: 'events', quote: 'subscribe()/unsubscribe() are only available on the ObservableVector alias. A plain Vector with events disabled carries no listener storage at all and compiles away every notification call site',
    title: 'Zero-overhead optional events',
    how: 'The size of a plain Vector is compared with the size of a std::vector and of an ObservableVector. Concepts check that subscribe() and unsubscribe() exist only on the observable one. Heap allocations are counted while 1,000 ints are pushed. A script of every kind of modification runs against an ObservableVector and each event is compared with a shadow std::vector.',
    run: async (w) => evaluateEvents(await measureEvents(w)) },
  { id: 'alloc', quote: 'built on std::allocator_traits, honoring propagate_on_container_copy_assignment, propagate_on_container_move_assignment, and select_on_container_copy_construction rather than assuming the default allocator’s behavior',
    title: 'Custom allocators: propagation and selection',
    how: 'A stateful allocator with an id records the owner of every block. Vectors using it are copy-constructed, copy-assigned, move-constructed, move-assigned and swapped, with propagation switched on and off and with equal and unequal allocators. After each operation the vector is made to allocate, and the owner of the new block reveals which allocator it now holds. Every deallocation must come from the allocator that made the block.',
    run: async (w) => evaluateAlloc(await measureAlloc(w)) },
  { id: 'iter', quote: 'A real std::contiguous_iterator — not a raw pointer typedef. Supports the full random-access iterator interface, implicit iterator → const_iterator conversion, and zero-copy std::span views via as_span()',
    title: 'A real contiguous iterator',
    how: 'The iterator types are tested against the standard concepts. Then every operation of the random-access interface is compared with the same operation on a pointer into the storage, including conversion to const_iterator, reverse iteration, as_span() sharing the storage, and std::sort over the iterator pair.',
    run: async (w) => evaluateIter(await measureIter(w)) },
  { id: 'exceptions', quote: 'reallocate(), copyBufferFrom(), and the copy-and-swap fallback in operator=() all roll back cleanly on a throwing constructor, leaving the vector exactly as it was before the call',
    title: 'Exception-safe reallocation and copying',
    how: 'The element type throws from its copy constructor on demand. A throw is injected at every copy step of a growing push_back(), a copy construction, and a copy assignment that has to reallocate. Afterwards the allocation counter must be back where it started, the size and every element must be unchanged, the source must be untouched and both objects must still work. A fourth row tries the in-place assignment path that the README does not list.',
    run: async (w) => evaluateExc(await measureExc(w)) },
];
