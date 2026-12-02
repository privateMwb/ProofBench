// What HashMapPro's README claims, how each claim is measured, and how the raw
// measurements are judged. The evaluate* functions are pure, so they are unit-tested.
const fmt = (n) => Number(n).toLocaleString('en-US');
const fix2 = (n) => Number(n).toFixed(2);
const yes = (b) => (b ? 'Yes' : 'No');

export const VERIFY_SIGS = {
  verify_selftest: ['number', []],
  verify_pow2_run: ['number', []],
  verify_pow2_result: ['number', ['number']],
  verify_grow_run: ['number', ['number']],
  verify_grow_result: ['number', ['number']],
  verify_move_run: ['number', []],
  verify_move_result: ['number', ['number']],
  verify_write_run: ['number', ['number', 'number']],
  verify_write_result: ['number', ['number']],
  verify_clone_run: ['number', ['number', 'number']],
  verify_clone_result: ['number', ['number']],
};

// Runs `run` then reads `count` values from `getter`, all in one worker round trip.
const group = (run, getter, count) => [run, ...Array.from({ length: count }, (_, i) => [getter, [i]])];
const err = (headline) => ({ status: 'error', headline, tables: [], notes: [] });

// ---------------------------------------------------------------- power of two + bitmask
export const POW2_OPS = ['insert()', 'find() hit', 'find() miss', 'contains()', 'at()', 'update()', 'erase()', 'operator[] (new key)'];

export async function measurePow2(w) {
  const { results } = await w.batch([['verify_selftest', []], ...group(['verify_pow2_run', []], 'verify_pow2_result', 14)]);
  return { selftest: results[0], ok: results[1] === 1, v: results.slice(2) };
}

export function evaluatePow2(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [checks, bad, orderChecks, orderBad, distinct, finalCap, ...calls] = raw.v;
  const table = {
    caption: 'Hash calls made per operation (1,000 operations of each kind, on a table large enough that none of them rehash).',
    columns: ['Operation', 'Hash calls per operation'],
    rows: POW2_OPS.map((name, i) => [name, fix2(calls[i])]),
  };
  const notes = [
    `Capacity was checked after construction with ten different requested sizes, after each of 20,000 inserts, after reserve() and after a copy. Bitmask indexing is checked with an identity Hash: iteration visits buckets in order, so key & (capacity − 1) must never decrease from one entry to the next. ${fmt(orderChecks)} entries were checked in a table of ${fmt(finalCap)} buckets (${fmt(distinct)} of them used).`,
  ];
  const problems = [];
  if (bad !== 0) problems.push(`capacity was not a power of two in ${fmt(bad)} of ${fmt(checks)} checks`);
  if (orderBad !== 0) problems.push(`${fmt(orderBad)} entries were out of bucket order`);
  const off = calls.findIndex((c) => Math.abs(c - 1) > 1e-9);
  if (off >= 0) problems.push(`${POW2_OPS[off]} made ${fix2(calls[off])} hash calls`);
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `Capacity was a power of two in all ${fmt(checks)} checks, every key sat in bucket hash & (capacity − 1), and each operation made exactly one hash call.` };
}

// ---------------------------------------------------------------- growth + relink in place
export const GROW_N = 100000;

export async function measureGrow(w) {
  const { results } = await w.batch(group(['verify_grow_run', [GROW_N]], 'verify_grow_result', 12));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateGrow(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [n, loadBad, steps, stepBad, rehashes, copies, allocs, expectedAllocs, tracked, moved, finalCap] = raw.v;
  if (moved >= 1e9) return err('The table never grew during the address check, so no conclusion can be drawn.');
  const table = {
    caption: `${fmt(n)} inserts into a map that starts with 16 buckets, with a value type that counts its copies.`,
    columns: ['Measurement', 'Observed', 'Expected'],
    rows: [
      ['Inserts after which load factor exceeded 0.75', fmt(loadBad), '0'],
      ['Inserts where growth did or did not happen when it should', fmt(stepBad), '0'],
      ['Rehashes (each doubles the bucket count)', fmt(rehashes), '—'],
      ['Element copies', fmt(copies), `${fmt(n)} (one per insert)`],
      ['Heap allocations', fmt(allocs), `${fmt(expectedAllocs)} (a node per insert + an array per rehash)`],
      [`Elements that changed address (of ${fmt(tracked)} tracked)`, fmt(moved), '0'],
    ],
  };
  const notes = [
    `After each insert the load factor, the bucket count before and after, and whether the table had to grow are compared. The address check records where 1,000 values live, grows the table to ${fmt(finalCap)} buckets, and looks again. Allocations are counted by replacing the global operator new and delete.`,
  ];
  const problems = [];
  if (loadBad) problems.push(`load factor exceeded 0.75 after ${fmt(loadBad)} of ${fmt(steps)} inserts`);
  if (stepBad) problems.push(`growth was wrong at ${fmt(stepBad)} inserts`);
  if (copies !== n) problems.push(`${fmt(copies)} element copies for ${fmt(n)} inserts`);
  if (allocs !== expectedAllocs) problems.push(`${fmt(allocs)} allocations, expected ${fmt(expectedAllocs)}`);
  if (moved !== 0) problems.push(`${fmt(moved)} elements moved in memory`);
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `The table doubled ${fmt(rehashes)} times, exactly when the load factor would have passed 0.75, and never exceeded it. Rehashing copied no element and moved none in memory.` };
}

// ---------------------------------------------------------------- moved-from reuse
export async function measureMove(w) {
  const { results } = await w.batch(group(['verify_move_run', []], 'verify_move_result', 14));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateMove(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [allocsOnMove, movedCap, movedSize, contents, reuse, reuseAllocs, opsOk, assignOk, selfOk, copyCap, , assignedCap, copyAllocs, assignAllocs] = raw.v;
  const table = {
    caption: 'A map with 50 entries is moved. Then the moved-from map is used again.',
    columns: ['Check', 'Result'],
    rows: [
      ['Heap allocations made by the move', fmt(allocsOnMove)],
      ['Moved-from map: buckets / entries', `${fmt(movedCap)} / ${fmt(movedSize)}`],
      ['New owner holds all 50 entries', yes(contents)],
      ['Moved-from map accepts a new insert', `${yes(reuse)} (${fmt(reuseAllocs)} allocations on that first write)`],
      ['erase, find, contains, begin, clear and operator[] are safe on it', yes(opsOk)],
      ['Move assignment, and assigning a map to itself', yes(assignOk && selfOk)],
      ['Copy of a moved-from map: buckets / allocations', `${fmt(copyCap)} / ${fmt(copyAllocs)}`],
      ['Copy-assignment from a moved-from map: buckets / allocations', `${fmt(assignedCap)} / ${fmt(assignAllocs)}`],
    ],
  };
  const core = allocsOnMove === 0 && movedCap === 0 && movedSize === 0 && contents && reuse && opsOk && assignOk && selfOk;
  if (!core) return { status: 'fail', tables: [table], notes: [], headline: 'Not verified: a moved-from map did not behave as a reusable empty map.' };
  const notes = [
    'Every global operator new is counted, so “holds no bucket array” is measured as: moving allocates nothing, and the moved-from map reports zero buckets until it is written to.',
  ];
  if (copyAllocs > 0 || assignAllocs > 0) {
    notes.push(
      'This page never inserts into such a copy, because that would write outside the bucket array. Compiled natively under AddressSanitizer, `HashMap<int,int> c(moved_from); c.insert(7, 7);` reports a heap-buffer-overflow in findNode(). The cause: cloneFrom() copies the source’s zero bucket count but still allocates a zero-length array (the allocation counted above), so ensureStorage() sees storage and does nothing, and bucketIndex() computes hash & (0 − 1).',
      'A likely fix: in cloneFrom(), if other.buckets_ is null, return leaving the copy in the same lazily-allocated empty state.',
    );
    return { status: 'partial', tables: [table], notes,
      headline: `Holds for the moved-from map itself, which is safely reusable. But copying a moved-from map allocates a zero-length bucket array (${fmt(copyCap)} buckets, not a power of two), and inserting into that copy would write out of bounds.` };
  }
  return { status: 'pass', tables: [table], notes,
    headline: 'Moving allocates nothing, the moved-from map owns no storage, and it is safely reusable, including as the source of a copy.' };
}

// ---------------------------------------------------------------- three write paths
export const WRITE_OPS = 400000;
export const WRITE_NAMES = ['insert()', 'operator[]', 'update()', 'erase()'];

export async function measureWrite(w) {
  const { results } = await w.batch(group(['verify_write_run', [WRITE_OPS, 7]], 'verify_write_result', 11));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateWrite(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const counts = raw.v.slice(0, 4);
  const bad = raw.v.slice(4, 8);
  const [finalBad, atThrows, finalSize] = raw.v.slice(8);
  const total = counts.reduce((a, b) => a + b, 0);
  const table = {
    caption: `${fmt(total)} random operations on 96 distinct keys, run in lockstep on HashMapPro and a reference model of the documented behaviour.`,
    columns: ['Write path', 'Operations', 'Disagreements'],
    rows: WRITE_NAMES.map((name, i) => [name, fmt(counts[i]), fmt(bad[i])]),
  };
  const notes = [
    `After every operation the return value, the size, contains(), and at() for the key are compared with the model. At the end every entry is compared in both directions (${fmt(finalSize)} entries). The model: insert() leaves an existing key alone; operator[] returns 0 for a new key, then the assigned value sticks; update() returns false and inserts nothing for an absent key.`,
  ];
  const problems = [];
  WRITE_NAMES.forEach((name, i) => { if (bad[i]) problems.push(`${name} disagreed ${fmt(bad[i])} times`); });
  if (finalBad) problems.push(`${fmt(finalBad)} entries differed at the end`);
  if (atThrows !== 1) problems.push('at() did not throw std::out_of_range for a missing key');
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(total)} operations matched the model. insert() never overwrites, operator[] inserts a default then assigns, update() never inserts, and at() throws std::out_of_range for a missing key.` };
}

// ---------------------------------------------------------------- exception-safe cloning
export const CLONE_FILL = 40;
const CLONE_MODES = ['copy construction', 'copy assignment'];

export async function measureClone(w) {
  const calls = [];
  for (const mode of [0, 1]) calls.push(...group(['verify_clone_run', [CLONE_FILL, mode]], 'verify_clone_result', 7));
  const { results } = await w.batch(calls);
  const rows = [0, 1].map((mode) => {
    const v = results.slice(mode * 8 + 1, mode * 8 + 8);
    return { mode: CLONE_MODES[mode], ok: results[mode * 8] === 1, points: v[0], thrown: v[1], leaks: v[2], srcChanged: v[3], usable: v[4], kept: v[5] };
  });
  return { rows };
}

export function evaluateClone(raw) {
  if (raw.rows.some((r) => !r.ok || r.points === 0 || r.thrown !== r.points)) {
    return err('The throw injection did not reach every copy step, so no conclusion can be drawn.');
  }
  const table = {
    caption: `A map of ${CLONE_FILL} entries is copied. A throw is injected into the copy constructor of the value type at every one of the ${CLONE_FILL} copy steps in turn.`,
    columns: ['Operation', 'Throw points tried', 'Leaks', 'Source changed', 'Destination still usable', 'Destination kept old contents'],
    rows: raw.rows.map((r) => [r.mode, fmt(r.points), fmt(r.leaks), fmt(r.srcChanged), `${fmt(r.usable)} of ${fmt(r.points)}`,
      r.mode === 'copy construction' ? 'n/a' : `${fmt(r.kept)} of ${fmt(r.points)}`]),
  };
  const assign = raw.rows[1];
  const notes = [
    'A leak is any allocation still alive after the failed copy and the destination are destroyed, counted by replacing the global operator new and delete. Copy assignment releases the destination’s old contents before cloning, so after a throw the destination is valid and reusable but empty (the basic guarantee, not the strong one).',
  ];
  const problems = [];
  for (const r of raw.rows) {
    if (r.leaks) problems.push(`${r.mode} leaked at ${fmt(r.leaks)} throw points`);
    if (r.srcChanged) problems.push(`${r.mode} changed the source at ${fmt(r.srcChanged)} throw points`);
    if (r.usable !== r.points) problems.push(`${r.mode} left an unusable destination`);
  }
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  const total = raw.rows.reduce((s, r) => s + r.points, 0);
  const emptied = assign.kept === 0;
  return { status: 'pass', tables: [table], notes,
    headline: `Every one of ${fmt(total)} injected throws leaked nothing, left the source untouched and the destination usable.` +
      (emptied ? ' Copy assignment gives the basic guarantee: a failed assignment leaves the destination empty.' : '') };
}

// ---------------------------------------------------------------- the claims
export const CLAIMS = [
  { id: 'pow2', quote: 'bucket count is always kept a power of two, so lookups use bitmask indexing (hash & (capacity - 1)) instead of a division/modulo',
    title: 'Power-of-two buckets with bitmask indexing',
    how: 'The capacity is checked after construction with ten different requested sizes, after every one of 20,000 inserts, after reserve() and after a copy. To see the indexing, a Hash functor that returns the key itself is used: iteration walks the buckets in order, so key & (capacity − 1) must never decrease along the way. A counting Hash also shows each operation computes the hash exactly once.',
    run: async (w) => evaluatePow2(await measurePow2(w)) },
  { id: 'growth', quote: 'the table grows automatically once load_factor() exceeds 0.75 (max_load_factor()), relinking existing nodes in place rather than reallocating or copying elements',
    title: 'Rehashes at 0.75 and relinks in place',
    how: 'After each of 100,000 inserts the load factor is read and the bucket count is compared with what it must be. The value type counts its copies, the global operator new is replaced with a counter, and the address of 1,000 values is recorded before the table grows and checked afterwards.',
    run: async (w) => evaluateGrow(await measureGrow(w)) },
  { id: 'moved', quote: 'a moved-from HashMap holds no bucket array at all rather than a dangling one; ensureStorage() transparently reallocates on the next write, so the moved-from instance stays safely reusable instead of only destructible or assignable',
    title: 'Moved-from maps hold no storage and are reusable',
    how: 'A map is moved while allocations are counted. The moved-from map is inspected (capacity and size), then every read and write operation is called on it, it is move-assigned to and from, and it is assigned to itself. Finally it is used as the source of a copy, reading only capacity() and size() of the result.',
    run: async (w) => evaluateMove(await measureMove(w)) },
  { id: 'writes', quote: 'insert() (no-op if the key is already present), operator[] (insert-or-default, then assign), and update() (updates only if the key is already present)',
    title: 'Three distinct write paths',
    how: 'A random mix of insert, operator[], update and erase runs on HashMapPro and, in lockstep, on std::unordered_map used as the reference for the documented behaviour. After every operation the return value, the size and the stored value for the key must agree.',
    run: async (w) => evaluateWrite(await measureWrite(w)) },
  { id: 'clone', quote: 'Exception-safe cloning — cloneFrom() copies elements directly from a known-unique key set during copy construction/assignment',
    title: 'Exception-safe copying',
    how: 'The value type throws from its copy constructor on demand. A throw is injected at every copy step of a copy construction and of a copy assignment. Afterwards the allocation counter must be back where it started, the source must be unchanged, and the destination must still work.',
    run: async (w) => evaluateClone(await measureClone(w)) },
];
