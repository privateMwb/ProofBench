import { WasmWorker } from './wasm-client.js';
import { el } from './dom.js';

const N = 'number';
const SIGS = {
  aa_create: [N, [N, N]], aa_alloc: [N, [N, N]], aa_alloc_huge: [N, [N]], aa_huge_size: [N, [N]],
  aa_create_obj: [N, [N]], aa_begin_frame: [N, []], aa_end_frame: [N, []], aa_scope: [N, [N]], aa_reset: [N, []],
  aa_move: [N, []], aa_move_result: [N, [N]], aa_info: [N, [N]], aa_stat: [N, [N]], aa_block: [N, [N, N]],
};

const $ = (id) => document.getElementById(id);
const CONTROLS = ['cap', 'base', 'make-btn', 'alloc-btn', 'align', 'obj-particle', 'obj-vec4', 'obj-line', 'huge-0', 'huge-1',
  'fr-begin', 'fr-end', 'scope-ok', 'scope-throw', 'reset', 'obj-bomb', 'move'];
const MAX_ROWS = 200;
const fmt = (n) => Number(n).toLocaleString('en-US');
const KINDS = { 0: ['raw bytes', 'k0'], 1: ['Particle', 'k1'], 2: ['Vec4', 'k2'], 3: ['CacheLine', 'k3'], 5: ['reserved by a throwing constructor', 'k5'] };

let w = null;
let busy = false;

function setBusy(b) {
  busy = b;
  for (const id of CONTROLS) $(id).disabled = b || !w;
}
const showError = (msg) => { $('error').textContent = msg || ''; };
const say = (text) => { $('msg').textContent = text; };

function fillAlignOptions(base) {
  const sel = $('align');
  const keep = Number(sel.value) || 8;
  sel.replaceChildren();
  for (let a = 1; a <= base; a *= 2) sel.append(el('option', { value: String(a), text: fmt(a) }));
  sel.value = String(keep <= base ? keep : 8);
}

function drawLegend() {
  $('legend').replaceChildren(...[0, 1, 2, 3, 5].map((k) =>
    el('span', { class: 'legend-item' }, el('i', { class: `swatch ${KINDS[k][1]}` }), el('span', { text: KINDS[k][0] }))),
  el('span', { class: 'legend-item' }, el('i', { class: 'swatch pad' }), el('span', { text: 'padding' })),
  el('span', { class: 'legend-item' }, el('i', { class: 'swatch free' }), el('span', { text: 'free' })));
}

async function refresh() {
  const { results: head } = await w.batch([...Array.from({ length: 6 }, (_, i) => ['aa_info', [i]]), ...Array.from({ length: 4 }, (_, i) => ['aa_stat', [i]])]);
  const [capacity, used, remaining, depth, count, base, total, current, peak, allocs] = head;
  const shown = Math.min(count, MAX_ROWS);
  const calls = [];
  for (let i = 0; i < count; i++) for (let f = 0; f < 5; f++) calls.push(['aa_block', [i, f]]);
  const { results } = count > 0 ? await w.batch(calls) : { results: [] };
  const blocks = [];
  for (let i = 0; i < count; i++) blocks.push({ offset: results[i * 5], size: results[i * 5 + 1], align: results[i * 5 + 2], kind: results[i * 5 + 3], depth: results[i * 5 + 4] });

  const map = $('map');
  map.replaceChildren(el('div', { class: 'arena-used', style: `width:${(used / capacity) * 100}%` }));
  for (const b of blocks) {
    const k = KINDS[b.kind] ?? KINDS[0];
    const blk = el('div', { class: `arena-blk ${k[1]}`, title: `${k[0]}: offset ${b.offset}, ${b.size} bytes, alignment ${b.align}`,
      style: `left:${(b.offset / capacity) * 100}%;width:max(2px,${(Math.max(b.size, 1) / capacity) * 100}%)` });
    map.append(blk);
  }
  map.setAttribute('aria-label', `Arena buffer, ${fmt(used)} of ${fmt(capacity)} bytes used, ${count} blocks`);

  const tile = (label, v) => el('span', {}, label, el('b', { text: fmt(v) }));
  $('tiles').replaceChildren(tile('used()', used), tile('remaining()', remaining), tile('capacity()', capacity), tile('open frames', depth),
    tile('totalAllocated_', total), tile('currentUsed_', current), tile('peakUsed_', peak), tile('allocations_', allocs), tile('base alignment', base));

  const table = $('blocks-table');
  const th = (t) => el('th', { scope: 'col', text: t });
  const cols = ['#', 'Offset', 'Size', 'Alignment', 'Kind', 'Frame depth'];
  const rows = blocks.slice(0, shown).map((b, i) => el('tr', {},
    el('th', { scope: 'row', text: String(i + 1) }),
    ...[fmt(b.offset), fmt(b.size), fmt(b.align), (KINDS[b.kind] ?? KINDS[0])[0], String(b.depth)].map((t, c) => el('td', { text: t, 'data-label': cols[c + 1] }))));
  if (count === 0) rows.push(el('tr', {}, el('th', { scope: 'row', text: '—' }), el('td', { text: 'nothing allocated yet', 'data-label': 'Offset' }), el('td', {}), el('td', {}), el('td', {}), el('td', {})));
  table.replaceChildren(el('thead', {}, el('tr', {}, ...cols.map(th))), el('tbody', {}, ...rows));
  $('blocks-note').textContent = count > shown ? `Showing the first ${shown} of ${fmt(count)} blocks.` : '';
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
  const cap = Number($('cap').value);
  const base = Number($('base').value);
  const ok = await w.call('aa_create', cap, base);
  if (ok !== 1) throw new Error('The demo did not accept that capacity or alignment.');
  fillAlignOptions(base);
  $('move-out').replaceChildren();
  say(`A new arena: ${fmt(cap)} bytes, base alignment ${fmt(base)}. One buffer, allocated once.`);
}

async function allocate() {
  const size = Number($('size').value);
  const align = Number($('align').value);
  if (!Number.isInteger(size) || size < 0 || size > 65536) throw new Error('The size must be a whole number from 0 to 65,536.');
  const before = await w.call('aa_info', 1);
  const off = await w.call('aa_alloc', size, align);
  if (off === -1) say(`allocate(${fmt(size)}, ${fmt(align)}) returned nullptr: the arena is out of space. Nothing changed.`);
  else if (off < 0) throw new Error('That request is not allowed.');
  else say(`allocate(${fmt(size)}, ${fmt(align)}) returned offset ${fmt(off)}${off > before ? `, after ${fmt(off - before)} bytes of padding` : ''}.`);
}

const OBJ = { 1: 'Particle (8 bytes, align 4)', 2: 'Vec4 (16 bytes, align 16)', 3: 'CacheLine (64 bytes, align 64)' };
async function createObj(kind) {
  const off = await w.call('aa_create_obj', kind);
  if (off === -1) say(`create<${OBJ[kind].split(' ')[0]}>() returned nullptr: the arena is out of space, so nothing was constructed.`);
  else if (off === -3) say('This type needs a base alignment of 64 or more. Make a new arena with a larger base alignment.');
  else if (off < 0) throw new Error('That request is not allowed.');
  else say(`create<${OBJ[kind].split(' ')[0]}>() constructed it in place at offset ${fmt(off)}.`);
}

async function bomb() {
  const [before, allocsBefore] = (await w.batch([['aa_info', [1]], ['aa_stat', [3]]])).results;
  const code = await w.call('aa_create_obj', 4);
  const [after, allocsAfter] = (await w.batch([['aa_info', [1]], ['aa_stat', [3]]])).results;
  if (code === -4) {
    say(`The constructor threw and the exception reached the caller; no object exists. used() went from ${fmt(before)} to ${fmt(after)} and allocations_ from ${fmt(allocsBefore)} to ${fmt(allocsAfter)}: the arena is ${after === before ? 'exactly as it was' : 'not unaffected'}.`);
  } else if (code === -1) say('The arena is out of space, so the constructor was never reached. Make room first.');
  else throw new Error('Unexpected result from create<Bomb>().');
}

async function huge(k) {
  const [refused, size] = (await w.batch([['aa_alloc_huge', [k]], ['aa_huge_size', [k]]])).results;
  say(refused === 1 ? `allocate(${fmt(size)}) returned nullptr and left the arena untouched: no wrap-around, no exception.` : `allocate(${fmt(size)}) was NOT refused cleanly.`);
}

async function scope(throwing) {
  const r = await w.call('aa_scope', throwing);
  say(r === -1 ? 'Not enough room (or too many frames open) for three 100-byte blocks.'
    : `The scope allocated three 100-byte blocks${throwing ? ', then threw' : ''} and closed. used() is back to ${fmt(r)}.`);
}

async function move() {
  const ok = await w.call('aa_move');
  if (ok !== 1) throw new Error('There is no arena to move.');
  const r = (await w.batch(Array.from({ length: 8 }, (_, i) => ['aa_move_result', [i]]))).results;
  const row = (what, src, dst) => el('tr', {}, el('th', { scope: 'row', text: what }), el('td', { text: src, 'data-label': 'Moved-from' }), el('td', { text: dst, 'data-label': 'New arena' }));
  const table = el('table', { class: 'results stack' },
    el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: '' }), el('th', { scope: 'col', text: 'Moved-from' }), el('th', { scope: 'col', text: 'New arena' }))),
    el('tbody', {}, row('capacity()', fmt(r[0]), fmt(r[4])), row('used()', fmt(r[1]), fmt(r[5])), row('frameDepth()', String(r[2]), String(r[6])),
      row('allocate(8)', r[3] === 1 ? 'nullptr' : 'a pointer', '—'), row('same buffer', '—', r[7] === 1 ? 'yes' : 'no')));
  $('move-out').replaceChildren(el('div', { class: 'table-scroll' }, table), el('p', { class: 'note', text: 'The arena was then moved back, so the bar above is unchanged.' }));
  say('Moved out and back.');
}

function wire() {
  $('make-btn').onclick = () => guarded(make);
  $('alloc-btn').onclick = () => guarded(allocate);
  $('obj-particle').onclick = () => guarded(() => createObj(1));
  $('obj-vec4').onclick = () => guarded(() => createObj(2));
  $('obj-line').onclick = () => guarded(() => createObj(3));
  $('obj-bomb').onclick = () => guarded(bomb);
  $('huge-0').onclick = () => guarded(() => huge(0));
  $('huge-1').onclick = () => guarded(() => huge(15));
  $('fr-begin').onclick = () => guarded(async () => {
    const r = await w.call('aa_begin_frame');
    say(r === 1 ? 'beginFrame(): the cursor is remembered.' : 'Eight frames are already open, which is the limit.');
  });
  $('fr-end').onclick = () => guarded(async () => {
    const r = await w.call('aa_end_frame');
    say(r === 1 ? 'endFrame(): everything allocated since beginFrame() is reclaimed at once.' : 'No frame is open.');
  });
  $('scope-ok').onclick = () => guarded(() => scope(0));
  $('scope-throw').onclick = () => guarded(() => scope(1));
  $('reset').onclick = () => guarded(async () => { await w.call('aa_reset'); say('reset(): the whole buffer is free again, and the statistics are cleared.'); });
  $('move').onclick = () => guarded(move);
  $('base').onchange = () => fillAlignOptions(Number($('base').value));
}

(async () => {
  wire();
  drawLegend();
  fillAlignOptions(16);
  try {
    w = await WasmWorker.create({ moduleUrl: new URL('../wasm/arenaallocator/arenaallocator.js', import.meta.url), sigs: SIGS });
    $('status').textContent = 'WebAssembly loaded.';
    setBusy(false);
    await guarded(make);
  } catch (e) {
    $('status').textContent = '';
    showError(`Failed to load WebAssembly: ${e.message}. Did you run the build and commit site/wasm/?`);
  }
})();
