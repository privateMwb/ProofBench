import { WasmWorker } from './wasm-client.js';

const N = 'number';
const SIGS = {
  vp_create: [N, [N, N]], vp_push: [N, [N]], vp_pop: [N, []], vp_insert: [N, [N, N]], vp_erase: [N, [N]],
  vp_clear: [N, []], vp_reserve: [N, [N]], vp_shrink: [N, []],
  vp_push_alias: [N, [N]], vp_insert_alias: [N, [N, N]],
  vp_size: [N, []], vp_capacity: [N, []], vp_at: [N, [N]], vp_policy: [N, []],
  vp_last_realloc: [N, []], vp_last_moved: [N, []], vp_cap_before: [N, []], vp_cap_after: [N, []],
  vp_span_sum: [N, []], vp_iter_sum: [N, []],
  vp_event_count: [N, []], vp_event_type: [N, [N]], vp_event_index: [N, [N]], vp_event_old: [N, [N]], vp_event_new: [N, [N]],
  vp_alias_run: [N, []], vp_alias_result: [N, [N]],
  vp_growth_run: [N, [N, N]], vp_growth_result: [N, [N]],
  vp_growth_step_count: [N, []], vp_growth_step_size: [N, [N]], vp_growth_step_cap: [N, [N]],
};

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const MAX_SLOTS = 64;
const MAX_ELEMENTS = 4096;
const EVENT_NAMES = ['PUSHBACK', 'EMPLACEBACK', 'POPBACK', 'INSERT', 'REMOVE', 'ERASE', 'CLEAR', 'SHRINK', 'RESERVE'];
const RATIOS = ['2/1 (doubling)', '3/2', '5/4'];
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTROLS = ['create', 'push', 'pop', 'insert', 'erase', 'alias-push', 'alias-insert', 'reserve', 'shrink', 'clear',
  'demo-grow', 'demo-alias', 'demo-events', 'g-run'];

let w = null;
let busy = false;
let touched = -1;       // index highlighted after the last write
let realloc = null;     // { before, after, moved } after a write that reallocated

function setBusy(b) {
  busy = b;
  for (const id of CONTROLS) $(id).disabled = b || !w;
}

function showError(msg) { $('error').textContent = msg || ''; }

function readInt(id, label, min = INT_MIN, max = INT_MAX) {
  const raw = $(id).value.trim();
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return n;
}

function log(text, kind = '') {
  const li = document.createElement('li');
  li.textContent = text;
  if (kind) li.className = kind;
  const list = $('log');
  list.prepend(li);
  while (list.children.length > 60) list.lastChild.remove();
}

function slot(i, value, filled, isTouched) {
  const e = document.createElement('span');
  e.className = 'slot' + (filled ? '' : ' free') + (isTouched ? ' touched' : '');
  const idx = document.createElement('small');
  idx.textContent = String(i);
  const v = document.createElement('b');
  v.textContent = filled ? String(value) : '';
  e.append(idx, v);
  return e;
}

async function refresh() {
  const { results: [size, cap, spanSum, iterSum] } = await w.batch([
    ['vp_size', []], ['vp_capacity', []], ['vp_span_sum', []], ['vp_iter_sum', []],
  ]);
  const shown = Math.min(cap, MAX_SLOTS);
  const calls = [];
  for (let i = 0; i < Math.min(size, shown); i++) calls.push(['vp_at', [i]]);
  const { results } = calls.length ? await w.batch(calls) : { results: [] };

  const cells = [];
  for (let i = 0; i < shown; i++) cells.push(slot(i, results[i], i < size, i === touched));
  if (cap > MAX_SLOTS) {
    const more = document.createElement('span');
    more.className = 'slots-more';
    more.textContent = `… ${cap - MAX_SLOTS} more slots (${Math.max(0, size - MAX_SLOTS)} filled beyond this view)`;
    cells.push(more);
  }
  if (cap === 0) {
    const empty = document.createElement('span');
    empty.className = 'slots-empty';
    empty.textContent = 'No memory allocated yet (capacity 0)';
    cells.push(empty);
  }
  $('slots').replaceChildren(...cells);
  $('s-size').textContent = size;
  $('s-cap').textContent = cap;
  $('s-ratio').textContent = RATIOS[Number($('ratio').value)].split(' ')[0];
  $('s-span').textContent = spanSum;
  $('s-iter').textContent = iterSum;

  const chip = $('grew');
  chip.hidden = realloc === null;
  if (realloc) {
    chip.textContent = `Reallocated: ${realloc.before} → ${realloc.after} slots` + (realloc.moved ? ', buffer moved in memory' : '');
  }
}

// Reads the events the last write produced and logs them, one line each.
async function logEvents() {
  const count = await w.call('vp_event_count');
  if (count === 0) return;
  const calls = [];
  for (let i = 0; i < count; i++) calls.push(['vp_event_type', [i]], ['vp_event_index', [i]], ['vp_event_old', [i]], ['vp_event_new', [i]]);
  const { results } = await w.batch(calls);
  const lines = [];
  for (let i = 0; i < count; i++) {
    const [type, index, oldN, newN] = results.slice(i * 4, i * 4 + 4);
    const isCap = type === 7 || type === 8;
    lines.push(`event ${EVENT_NAMES[type]}: ${isCap ? 'capacity' : 'size'} ${oldN} → ${newN}${isCap ? '' : `, index ${index}`}`);
  }
  // The log shows newest first, so add them last-to-first: the operation line goes on top and its
  // events read downwards in the order the library emitted them.
  for (const l of lines.reverse()) log(l, 'event');
}

async function logWithEvents(text, kind = '') {
  await logEvents();
  log(text, kind);
}

// Runs a write and records whether it reallocated.
async function write(fn, ...args) {
  const { results: [ok] } = await w.batch([[fn, args]]);
  if (!ok) return 0;
  const { results: [did, before, after, moved] } = await w.batch([
    ['vp_last_realloc', []], ['vp_cap_before', []], ['vp_cap_after', []], ['vp_last_moved', []],
  ]);
  realloc = did ? { before, after, moved: moved === 1 } : null;
  return 1;
}

const ops = {
  async push(v) {
    if (!(await write('vp_push', v))) throw new Error(`The demo holds at most ${MAX_ELEMENTS} elements.`);
    touched = (await w.call('vp_size')) - 1;
    await logWithEvents(`push_back(${v})${realloc ? ` → full, so it reallocated to ${realloc.after} slots first` : ''}`);
  },
  async pop() {
    if (!(await write('vp_pop'))) { log('pop_back() → vector is empty', 'miss'); return; }
    touched = -1;
    await logWithEvents('pop_back()');
  },
  async insert(i, v) {
    if (!(await write('vp_insert', i, v))) throw new Error('Index must be between 0 and the current size.');
    touched = i;
    await logWithEvents(`insert(begin() + ${i}, ${v}) → later elements shifted right by one${realloc ? `, after reallocating to ${realloc.after} slots` : ''}`);
  },
  async erase(i) {
    if (!(await write('vp_erase', i))) { log(`erase(begin() + ${i}) → no such index`, 'miss'); return; }
    touched = -1;
    await logWithEvents(`erase(begin() + ${i}) → later elements shifted left by one`);
  },
  async aliasPush(i) {
    const before = await w.call('vp_at', i);
    if (!(await write('vp_push_alias', i))) throw new Error('Index must refer to an existing element.');
    const size = await w.call('vp_size');
    const got = await w.call('vp_at', size - 1);
    touched = size - 1;
    await logWithEvents(`push_back(v[${i}]) → pushed ${got}; v[${i}] was ${before}${got === before ? ' ✓' : ' ✗ WRONG'}${realloc ? ` (the vector reallocated while its own element was being read)` : ''}`);
  },
  async aliasInsert(pos, i) {
    const before = await w.call('vp_at', i);
    if (!(await write('vp_insert_alias', pos, i))) throw new Error('Position and index must be inside the vector (position may equal its size).');
    const got = await w.call('vp_at', pos);
    touched = pos;
    await logWithEvents(`insert(begin() + ${pos}, v[${i}]) → inserted ${got}; v[${i}] was ${before}${got === before ? ' ✓' : ' ✗ WRONG'}`);
  },
  async reserve(n) {
    await write('vp_reserve', n);
    touched = -1;
    await logWithEvents(realloc ? `reserve(${n}) → capacity ${realloc.before} → ${realloc.after}` : `reserve(${n}) → already large enough, nothing happens`, realloc ? '' : 'miss');
  },
  async shrink() {
    await write('vp_shrink');
    touched = -1;
    await logWithEvents(realloc ? `shrink_to_fit() → capacity ${realloc.before} → ${realloc.after}` : 'shrink_to_fit() → capacity already equals size', realloc ? '' : 'miss');
  },
};

async function createVec(policy, reserve) {
  const ok = await w.call('vp_create', policy, reserve);
  if (!ok) throw new Error(`Reserve must be between 0 and ${MAX_ELEMENTS}.`);
  touched = -1;
  realloc = null;
  $('log').replaceChildren();
}

async function guarded(fn) {
  if (busy || !w) return;
  setBusy(true);
  showError('');
  try { await fn(); await refresh(); }
  catch (e) { showError(e.message); }
  finally { setBusy(false); }
}

const SCRIPTS = {
  grow: {
    policy: 0, reserve: 0,
    note: 'An empty vector owns no memory. The first push_back allocates 8 slots. When the ninth value arrives the vector is full, so it allocates twice the space (16), moves the eight values over and frees the old buffer; the seventeenth does it again.',
    steps: Array.from({ length: 17 }, (_, i) => ['push', i + 1]),
  },
  events: {
    policy: 0, reserve: 0,
    note: 'This vector is an ObservableVector: a listener registered with subscribe() hears about every modification. Each line starting with “event” is the library calling that listener with the type of change, an index, and the size before and after.',
    steps: [['push', 10], ['push', 20], ['push', 30], ['insert', 1, 15], ['erase', 0], ['reserve', 40], ['shrink'], ['pop']],
  },
};

async function playScript(name) {
  const s = SCRIPTS[name];
  $('ratio').value = String(s.policy);
  $('reserve-init').value = s.reserve;
  $('demo-note').textContent = s.note;
  await createVec(s.policy, s.reserve);
  await refresh();
  for (const [op, ...args] of s.steps) {
    await sleep(op === 'push' ? 450 : 750);
    await ops[op](...args);
    await refresh();
  }
}

async function aliasDemo() {
  const { results } = await w.batch([['vp_alias_run', []], ...Array.from({ length: 6 }, (_, i) => ['vp_alias_result', [i]])]);
  const [, capBefore, capAfter, pushed, expectedPush, inserted, expectedInsert] = results;
  $('log').replaceChildren();
  log(`start: {10, 20, 30, 40, 50, 60, 70, 80} with capacity exactly ${capBefore}: completely full`);
  log(`push_back(v[2]) → the vector had to reallocate to ${capAfter} slots, freeing the buffer v[2] lived in. It pushed ${pushed} (expected ${expectedPush})${pushed === expectedPush ? ' ✓' : ' ✗'}`);
  log(`insert(begin(), v[7]) → every element shifts right, over the slot v[7] was read from. It inserted ${inserted} (expected ${expectedInsert})${inserted === expectedInsert ? ' ✓' : ' ✗'}`);
  $('demo-note').textContent = 'This runs on a private vector. With std::vector the same call is only safe because the standard library handles it; VectorPro copies the element’s offset before reallocating or shifting, so a reference into the vector can be passed in. The Verify tab runs hundreds of these against std::vector.';
}

const fmt = (n) => Number(n).toLocaleString('en-US');

function barRow(label, count, total) {
  const row = document.createElement('div'); row.className = 'bar-row';
  const l = document.createElement('span'); l.textContent = label;
  const track = document.createElement('div'); track.className = 'bar-track';
  const f = document.createElement('div'); f.className = 'bar-fill'; f.style.width = `${total ? (count / total) * 100 : 0}%`;
  track.append(f);
  const v = document.createElement('span'); v.textContent = fmt(count);
  row.append(l, track, v);
  return row;
}

async function runGrowth() {
  const n = readInt('g-n', 'Pushes', 10, 1000000);
  const calls = [];
  for (const policy of [0, 1, 2]) {
    calls.push(['vp_growth_run', [policy, n]]);
    for (let i = 0; i < 8; i++) calls.push(['vp_growth_result', [i]]);
  }
  $('g-note').textContent = 'Running…';
  const { results, ms } = await w.batch(calls);
  if (results[0] !== 1 || results[9] !== 1 || results[18] !== 1) throw new Error('Parameters were rejected.');

  const table = document.createElement('table'); table.className = 'results';
  const thead = document.createElement('thead'); const hr = document.createElement('tr');
  for (const t of ['Growth ratio', 'Reallocations', 'Elements copied', 'Copied per push', 'Final capacity', 'Unused slots']) {
    const th = document.createElement('th'); th.scope = 'col'; th.textContent = t; hr.append(th);
  }
  thead.append(hr); table.append(thead);
  const body = document.createElement('tbody');
  const bars = [];
  const per = [0, 1, 2].map((p) => results.slice(p * 9 + 1, p * 9 + 9));
  const maxReallocs = Math.max(...per.map((r) => r[0]));
  per.forEach((r, p) => {
    const tr = document.createElement('tr');
    const cells = [RATIOS[p], fmt(r[0]), fmt(r[1]), r[4].toFixed(2), fmt(r[2]), `${r[3].toFixed(1)}%`];
    cells.forEach((c, i) => { const td = document.createElement(i === 0 ? 'th' : 'td'); if (i === 0) td.scope = 'row'; td.textContent = c; tr.append(td); });
    body.append(tr);
    bars.push(barRow(`${RATIOS[p].split(' ')[0]} reallocations`, r[0], maxReallocs));
  });
  table.append(body);
  const scroll = document.createElement('div'); scroll.className = 'table-scroll'; scroll.append(table);
  $('g-out').replaceChildren(scroll, ...bars);

  // The capacities the default ratio walks through.
  await w.call('vp_growth_run', 0, Math.min(n, 5000));
  const stepCount = await w.call('vp_growth_step_count');
  const stepCalls = [];
  for (let i = 0; i < Math.min(stepCount, 12); i++) stepCalls.push(['vp_growth_step_cap', [i]]);
  const { results: caps } = stepCalls.length ? await w.batch(stepCalls) : { results: [] };
  $('g-note').textContent =
    `${fmt(n)} push_back() calls into an empty vector for each ratio, in ${ms.toFixed(0)} ms (WebAssembly, your browser). Doubling reallocates least but leaves the most slack; 5/4 wastes less memory and copies more. For ratio 2/1 the capacities start ${caps.join(' → ')}.`;
}

function wire() {
  $('create').onclick = () => guarded(async () => createVec(readInt('ratio', 'Growth ratio', 0, 2), readInt('reserve-init', 'Reserve', 0, MAX_ELEMENTS)));
  $('push').onclick = () => guarded(() => ops.push(readInt('val', 'Value')));
  $('pop').onclick = () => guarded(() => ops.pop());
  $('insert').onclick = () => guarded(() => ops.insert(readInt('idx', 'Index', 0, MAX_ELEMENTS), readInt('val', 'Value')));
  $('erase').onclick = () => guarded(() => ops.erase(readInt('idx', 'Index', 0, MAX_ELEMENTS)));
  $('alias-push').onclick = () => guarded(() => ops.aliasPush(readInt('idx', 'Index', 0, MAX_ELEMENTS)));
  $('alias-insert').onclick = () => guarded(() => ops.aliasInsert(0, readInt('idx', 'Index', 0, MAX_ELEMENTS)));
  $('reserve').onclick = () => guarded(() => ops.reserve(readInt('reserve-init', 'Reserve', 0, MAX_ELEMENTS)));
  $('shrink').onclick = () => guarded(() => ops.shrink());
  $('clear').onclick = () => guarded(async () => { await write('vp_clear'); touched = -1; await logWithEvents('clear() → size 0, capacity unchanged'); });
  $('demo-grow').onclick = () => guarded(() => playScript('grow'));
  $('demo-alias').onclick = () => guarded(aliasDemo);
  $('demo-events').onclick = () => guarded(() => playScript('events'));
  $('g-run').onclick = () => guarded(runGrowth);
  $('ratio').onchange = () => { if (!busy && w) $('create').click(); };
}

(async () => {
  wire();
  try {
    w = await WasmWorker.create({ moduleUrl: new URL('../wasm/vectorpro/vectorpro.js', import.meta.url), sigs: SIGS });
    await createVec(0, 0);
    await refresh();
    $('status').textContent = 'WebAssembly loaded.';
    setBusy(false);
  } catch (e) {
    $('status').textContent = '';
    showError(`Failed to load WebAssembly: ${e.message}. Did you run the build and commit site/wasm/?`);
  }
})();
