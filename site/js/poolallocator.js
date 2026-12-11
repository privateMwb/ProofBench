import { WasmWorker } from './wasm-client.js';
import { el } from './dom.js';

const N = 'number';
const SIGS = {
  pa_create: [N, [N, N, N]], pa_alloc: [N, []], pa_alloc_batch: [N, [N]], pa_batch: [N, [N]], pa_last_value: [N, [N]],
  pa_free: [N, [N]], pa_free_batch: [N, []], pa_create_obj: [N, [N]], pa_probe: [N, [N]], pa_free_foreign: [N, [N]],
  pa_reset: [N, []], pa_move: [N, []], pa_move_result: [N, [N]], pa_info: [N, [N]], pa_stat: [N, [N]], pa_block: [N, [N]],
};

const $ = (id) => document.getElementById(id);
const CONTROLS = ['bsize', 'count', 'align', 'make-btn', 'alloc-btn', 'batch-btn', 'fill-btn', 'freebatch-btn', 'reset', 'obj-particle', 'obj-vec4', 'obj-bomb', 'probe', 'move'];
const fmt = (n) => Number(n).toLocaleString('en-US');
const STATES = [['virgin', 's0'], ['on the free list', 's1'], ['allocated', 's2'], ['Particle', 's3'], ['Vec4', 's4']];

let w = null;
let busy = false;
let hot = -1; // the block the last operation handed out, outlined in the grid

function setBusy(b) {
  busy = b;
  for (const id of CONTROLS) $(id).disabled = b || !w;
}
const showError = (msg) => { $('error').textContent = msg || ''; };
const say = (text) => { $('msg').textContent = text; };

function drawLegend() {
  $('legend').replaceChildren(...STATES.map(([name, cls]) =>
    el('span', { class: 'legend-item' }, el('i', { class: `swatch ${cls}` }), el('span', { text: name }))));
}

async function refresh() {
  const { results: head } = await w.batch([...Array.from({ length: 10 }, (_, i) => ['pa_info', [i]]), ...Array.from({ length: 4 }, (_, i) => ['pa_stat', [i]])]);
  const [total, used, free, capacity, stride, , align, virgin, onList, dtors, allocated, peak, allocs, deallocs] = head;
  const { results: states } = await w.batch(Array.from({ length: total }, (_, i) => ['pa_block', [i]]));

  const grid = $('grid');
  grid.replaceChildren(...states.map((s, i) => {
    const [name, cls] = STATES[s] ?? STATES[0];
    const clickable = s >= 2;
    const b = el('button', { type: 'button', class: `pool-cell ${cls}${i === hot ? ' hot' : ''}`, text: String(i),
      title: `Block ${i}: ${name}${clickable ? ' (tap to free)' : ''}`, 'aria-label': `Block ${i}, ${name}${clickable ? ', tap to free it' : ''}` });
    if (!clickable) b.disabled = true;
    else b.onclick = () => guarded(() => freeBlock(i));
    return b;
  }));

  const tile = (label, v) => el('span', {}, label, el('b', { text: fmt(v) }));
  $('tiles').replaceChildren(tile('allocated', used), tile('available', free), tile('never used', virgin), tile('on the free list', onList),
    tile('block stride', stride), tile('capacity (bytes)', capacity), tile('allocations_', allocs), tile('peakUsed_', peak),
    tile('totalAllocated_', allocated), tile('deallocations_', deallocs), tile('alignment', align), tile('destructors run', dtors));
}

async function guarded(fn) {
  if (busy || !w) return;
  setBusy(true);
  showError('');
  try { await fn(); await refresh(); }
  catch (e) { showError(e.message); }
  finally { setBusy(false); }
}

async function make() {
  const size = Number($('bsize').value), count = Number($('count').value), align = Number($('align').value);
  const ok = await w.call('pa_create', size, count, align);
  if (ok !== 1) throw new Error('The demo did not accept that block size, count or alignment.');
  hot = -1;
  $('move-out').replaceChildren();
  $('probe-out').replaceChildren();
  const stride = await w.call('pa_info', 4);
  say(`A new pool: ${fmt(count)} blocks of ${size} bytes, aligned to ${align}${stride !== size ? `, so each block takes ${fmt(stride)} bytes` : ''}. One buffer, allocated once; no block has been touched yet.`);
}

async function lastInfo() {
  const [i, fromList, newest] = (await w.batch([['pa_last_value', [0]], ['pa_last_value', [1]], ['pa_last_value', [2]]])).results;
  return { i, fromList: fromList === 1, newest };
}

async function allocate() {
  const i = await w.call('pa_alloc');
  if (i === -1) { hot = -1; say('allocate() returned nullptr: the pool is full. Nothing changed, nothing was thrown.'); return; }
  if (i < 0) throw new Error('That request is not allowed.');
  hot = i;
  const l = await lastInfo();
  say(l.fromList
    ? `allocate() returned block ${i}, taken off the free list${l.newest === 1 ? ': the block freed most recently' : ''}. Freed blocks are used before any virgin one.`
    : `allocate() returned block ${i}, virgin memory: the free list was empty, so the watermark moved up by one.`);
}

async function batch(n) {
  const left = await w.call('pa_info', 2);
  const want = n === 0 ? left : n;
  if (want < 1) { say('allocateBatch() returned 0 blocks: the pool is full.'); return; }
  const got = await w.call('pa_alloc_batch', want);
  if (got < 0) throw new Error('That request is not allowed.');
  const idx = (await w.batch(Array.from({ length: Math.min(got, 12) }, (_, i) => ['pa_batch', [i]]))).results;
  hot = -1;
  say(`allocateBatch(${fmt(want)}) returned ${fmt(got)} block${got === 1 ? '' : 's'}${got < want ? ` (fewer than asked: the pool ran out)` : ''}${idx.length ? `: ${idx.join(', ')}${got > idx.length ? ', …' : ''}` : ''}. The free list is drained first, then virgin blocks are taken by address arithmetic.`);
}

async function freeBlock(i) {
  const ok = await w.call('pa_free', i);
  hot = -1;
  const dtors = await w.call('pa_info', 9);
  say(ok === 1 ? `Block ${i} is back on the free list. It will be the next one allocate() returns.${dtors > 0 ? ` (${dtors} destructor${dtors === 1 ? '' : 's'} run so far.)` : ''}` : `Block ${i} is not allocated.`);
}

async function freeBatch() {
  const n = await w.call('pa_free_batch');
  hot = -1;
  say(n > 0 ? `deallocateBatch() took back ${fmt(n)} block${n === 1 ? '' : 's'} (every second raw block) and built the new free list in one go.` : 'There are no raw blocks to give back. Use allocate() or allocateBatch() first.');
}

const OBJ = { 1: 'Particle', 2: 'Vec4' };
async function createObj(kind) {
  const i = await w.call('pa_create_obj', kind);
  if (i === -1) { hot = -1; say(`create<${OBJ[kind]}>() returned nullptr: the pool is full, so nothing was constructed.`); return; }
  if (i === -3) { say('Vec4 needs an alignment of 16. Make a new pool with alignment 16 or more.'); return; }
  if (i < 0) throw new Error('That request is not allowed.');
  hot = i;
  say(`create<${OBJ[kind]}>() constructed it in place in block ${i}. Tap the block to destroy() it.`);
}

async function bomb() {
  const read = async () => (await w.batch([['pa_info', [1]], ['pa_info', [2]], ['pa_info', [7]], ['pa_info', [8]], ['pa_stat', [2]], ['pa_stat', [3]]])).results;
  const b = await read();
  const code = await w.call('pa_create_obj', 3);
  const a = await read();
  hot = -1;
  if (code === -4) {
    say(`The constructor threw and the exception reached the caller; no object exists. Allocated blocks ${b[0]} → ${a[0]}, available ${b[1]} → ${a[1]}: no block was lost. `
      + `${a[2] < b[2] ? `One block that was virgin is now on the free list (never used ${b[2]} → ${a[2]}). ` : ''}`
      + `The counters did see it: allocations_ ${b[4]} → ${a[4]} and deallocations_ ${b[5]} → ${a[5]}.`);
  } else if (code === -1) say('The pool is full, so the constructor was never reached. Free a block first.');
  else throw new Error('Unexpected result from create<Bomb>().');
}

const ADDRS = [
  [0, 'the first block'], [1, 'the last block'], [2, 'one byte inside the first block'], [3, 'one past the end of the buffer'], [4, 'nullptr'], [5, 'an object on the stack'],
];
async function probe() {
  const owns = (await w.batch(ADDRS.map(([k]) => ['pa_probe', [k]]))).results;
  const same = (await w.batch(ADDRS.filter(([k]) => k >= 2).map(([k]) => ['pa_free_foreign', [k]]))).results;
  const rows = ADDRS.map(([k, what], i) => el('tr', {},
    el('th', { scope: 'row', text: what }),
    el('td', { text: owns[i] === 1 ? 'true' : 'false', 'data-label': 'owns()' }),
    el('td', { text: k < 2 ? '—' : (same[k - 2] === 1 ? 'ignored: nothing changed' : 'CHANGED THE POOL'), 'data-label': 'deallocate()' })));
  const table = el('table', { class: 'results stack' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Address' }), el('th', { scope: 'col', text: 'owns()' }), el('th', { scope: 'col', text: 'deallocate()' }))),
    el('tbody', {}, ...rows));
  $('probe-out').replaceChildren(el('div', { class: 'table-scroll' }, table));
  say('The first two addresses are blocks, so deallocate() would take them; the rest are not, and deallocate() leaves the pool exactly as it was.');
}

async function move() {
  const ok = await w.call('pa_move');
  if (ok !== 1) throw new Error('There is no pool to move.');
  const r = (await w.batch(Array.from({ length: 9 }, (_, i) => ['pa_move_result', [i]]))).results;
  const row = (what, src, dst) => el('tr', {}, el('th', { scope: 'row', text: what }), el('td', { text: src, 'data-label': 'Moved-from' }), el('td', { text: dst, 'data-label': 'New pool' }));
  const table = el('table', { class: 'results stack' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: '' }), el('th', { scope: 'col', text: 'Moved-from' }), el('th', { scope: 'col', text: 'New pool' }))),
    el('tbody', {}, row('capacity()', fmt(r[0]), fmt(r[5])), row('totalBlocks()', fmt(r[1]), fmt(r[6])), row('usedBlocks()', fmt(r[2]), fmt(r[7])),
      row('allocate()', r[3] === 1 ? 'nullptr' : 'a pointer', '—'), row('owns(first block)', r[4] === 1 ? 'true' : 'false', r[8] === 1 ? 'true' : 'false')));
  $('move-out').replaceChildren(el('div', { class: 'table-scroll' }, table), el('p', { class: 'note', text: 'The pool was then moved back, so the grid above is unchanged.' }));
  say('Moved out and back.');
}

function wire() {
  $('make-btn').onclick = () => guarded(make);
  $('alloc-btn').onclick = () => guarded(allocate);
  $('batch-btn').onclick = () => guarded(() => batch(8));
  $('fill-btn').onclick = () => guarded(() => batch(0));
  $('freebatch-btn').onclick = () => guarded(freeBatch);
  $('obj-particle').onclick = () => guarded(() => createObj(1));
  $('obj-vec4').onclick = () => guarded(() => createObj(2));
  $('obj-bomb').onclick = () => guarded(bomb);
  $('probe').onclick = () => guarded(probe);
  $('move').onclick = () => guarded(move);
  $('reset').onclick = () => guarded(async () => { await w.call('pa_reset'); hot = -1; say('reset(): every block is available again and the statistics are cleared. The pool wrote nothing, not even to the blocks that were in use.'); });
}

(async () => {
  wire();
  drawLegend();
  try {
    w = await WasmWorker.create({ moduleUrl: new URL('../wasm/poolallocator/poolallocator.js', import.meta.url), sigs: SIGS });
    $('status').textContent = 'WebAssembly loaded.';
    setBusy(false);
    await guarded(make);
  } catch (e) {
    $('status').textContent = '';
    showError(`Failed to load WebAssembly: ${e.message}. Did you run the build and commit site/wasm/?`);
  }
})();
