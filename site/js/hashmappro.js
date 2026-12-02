import { WasmWorker } from './wasm-client.js';

const N = 'number';
const SIGS = {
  hm_create: [N, [N]], hm_clear: [null, []],
  hm_insert: [N, [N, N]], hm_set: [N, [N, N]], hm_update: [N, [N, N]],
  hm_get: [N, [N]], hm_last_value: [N, []], hm_erase: [N, [N]],
  hm_reserve: [null, [N]], hm_last_grew: [N, []],
  hm_snapshot: [N, []], hm_key_at: [N, [N]], hm_value_at: [N, [N]], hm_bucket_at: [N, [N]],
  hm_size: [N, []], hm_capacity: [N, []], hm_load_factor: [N, []], hm_max_load_factor: [N, []],
  hm_move_demo: [N, []], hm_move_result: [N, [N]],
  hm_run_chains: [N, [N, N, N, N, N]], hm_chain_result: [N, [N]], hm_chain_hist: [N, [N]],
};

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const MAX_ROWS = 64;
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTROLS = ['create', 'insert', 'set', 'update', 'get', 'erase', 'clear',
  'demo-grow', 'demo-collide', 'demo-paths', 'demo-move', 'c-run'];

let w = null;
let busy = false;
let touched = null;
let grew = null; // [bucketsBefore, bucketsAfter] after the last write that rehashed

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
  while (list.children.length > 40) list.lastChild.remove();
}

function node(key, value, isTouched) {
  const e = document.createElement('span');
  e.className = 'node' + (isTouched ? ' touched' : '');
  e.textContent = String(key);
  const v = document.createElement('small');
  v.textContent = `: ${value}`;
  e.append(v);
  return e;
}

async function refresh() {
  const { results: [count, size, cap, load, maxLoad] } = await w.batch([
    ['hm_snapshot', []], ['hm_size', []], ['hm_capacity', []], ['hm_load_factor', []], ['hm_max_load_factor', []],
  ]);
  const calls = [];
  for (let i = 0; i < count; i++) calls.push(['hm_key_at', [i]], ['hm_value_at', [i]], ['hm_bucket_at', [i]]);
  const { results } = calls.length ? await w.batch(calls) : { results: [] };

  const chains = new Map();
  for (let i = 0; i < count; i++) {
    const b = results[3 * i + 2];
    if (!chains.has(b)) chains.set(b, []);
    chains.get(b).push([results[3 * i], results[3 * i + 1]]);
  }
  const rows = [];
  for (let b = 0; b < Math.min(cap, MAX_ROWS); b++) {
    const row = document.createElement('div');
    const chain = chains.get(b) ?? [];
    row.className = 'bucket' + (chain.length ? '' : ' empty');
    const idx = document.createElement('span');
    idx.className = 'bidx';
    idx.textContent = String(b);
    const c = document.createElement('div');
    c.className = 'chain';
    c.append(...chain.map(([k, v]) => node(k, v, k === touched)));
    row.append(idx, c);
    rows.push(row);
  }
  if (cap > MAX_ROWS) {
    const more = document.createElement('p');
    more.className = 'note';
    more.textContent = `Showing the first ${MAX_ROWS} of ${cap} buckets.`;
    rows.push(more);
  }
  $('buckets').replaceChildren(...rows);

  $('s-size').textContent = size;
  $('s-cap').textContent = cap;
  $('s-load').textContent = load.toFixed(2);
  $('s-max').textContent = maxLoad.toFixed(2);

  const chip = $('grew');
  chip.hidden = grew === null;
  if (grew) chip.textContent = `Rehashed: ${grew[0]} → ${grew[1]} buckets`;
}

// Runs a write and records whether it made the table grow.
async function write(fn, key, value) {
  const { results: [before, ret, after] } = await w.batch([['hm_capacity', []], [fn, [key, value]], ['hm_capacity', []]]);
  grew = after !== before ? [before, after] : null;
  touched = key;
  return ret;
}

const ops = {
  async insert(k, v) {
    const isNew = await write('hm_insert', k, v);
    if (!isNew) touched = k;
    log(isNew ? `insert(${k}, ${v}) → inserted` : `insert(${k}, ${v}) → key already present, nothing changed`, isNew ? '' : 'miss');
  },
  async set(k, v) {
    const isNew = await write('hm_set', k, v);
    log(isNew ? `map[${k}] = ${v}  → new key: inserted with 0, then assigned` : `map[${k}] = ${v}  → existing key: value overwritten`);
  },
  async update(k, v) {
    const ok = await write('hm_update', k, v);
    if (!ok) touched = null;
    log(ok ? `update(${k}, ${v}) → updated` : `update(${k}, ${v}) → key absent, nothing inserted`, ok ? '' : 'miss');
  },
  async get(k) {
    const { results: [hit, val] } = await w.batch([['hm_get', [k]], ['hm_last_value', []]]);
    touched = hit ? k : null;
    grew = null;
    log(hit ? `at(${k}) → ${val}` : `at(${k}) → not found (the library throws std::out_of_range)`, hit ? '' : 'miss');
  },
  async erase(k) {
    const removed = await w.call('hm_erase', k);
    touched = null;
    grew = null;
    log(removed ? `erase(${k}) → removed` : `erase(${k}) → not present`, removed ? '' : 'miss');
  },
};

async function createMap(buckets) {
  const ok = await w.call('hm_create', buckets);
  if (!ok) throw new Error('Buckets must be between 1 and 64.');
  touched = null;
  grew = null;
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
    buckets: 4,
    note: 'Four buckets hold at most three entries (load factor 0.75). The fourth insert doubles the table to 8 and relinks the existing nodes; the seventh doubles it again to 16.',
    steps: [['insert', 1, 10], ['insert', 2, 20], ['insert', 3, 30], ['insert', 4, 40], ['insert', 5, 50], ['insert', 6, 60], ['insert', 7, 70]],
  },
  collide: {
    buckets: 8,
    note: 'Keys 1, 9 and 17 share their low three bits, so with 8 buckets they all land in bucket 1 and form a chain, newest first. Looking up key 1 has to walk past the other two.',
    steps: [['insert', 1, 10], ['insert', 9, 90], ['insert', 17, 170], ['insert', 2, 20], ['get', 1], ['get', 17]],
  },
  paths: {
    buckets: 8,
    note: 'insert never overwrites. update never inserts. map[key] = value does both: it creates a default entry if the key is missing, then assigns.',
    steps: [['insert', 1, 10], ['insert', 1, 99], ['update', 5, 50], ['set', 5, 50], ['update', 5, 55], ['set', 1, 11]],
  },
};

async function playScript(name) {
  const s = SCRIPTS[name];
  $('cap').value = s.buckets;
  $('demo-note').textContent = s.note;
  await createMap(s.buckets);
  await refresh();
  for (const [op, ...args] of s.steps) {
    await sleep(700);
    await ops[op](...args);
    await refresh();
  }
}

async function moveDemo() {
  await w.call('hm_create', 8);
  for (const k of [1, 2, 3, 4, 5]) await w.call('hm_insert', k, k * 10);
  touched = null;
  grew = null;
  $('log').replaceChildren();
  const { results } = await w.batch([['hm_move_demo', []], ...[0, 1, 2, 3, 4, 5].map((i) => ['hm_move_result', [i]])]);
  const [, movedCap, movedSize, ownerSize, ownerCap, reuse, reuseCap] = results;
  $('cap').value = 8;
  log(`copy the map, then move the copy: the new owner holds ${ownerSize} entries in ${ownerCap} buckets`);
  log(`the moved-from map reports ${movedSize} entries and ${movedCap} buckets: it owns no bucket array`);
  log(reuse ? `insert(1, 1) into the moved-from map works: it allocates a fresh table (${reuseCap} bucket${reuseCap === 1 ? '' : 's'}) on that first write` : 'insert into the moved-from map did not work');
  $('demo-note').textContent = 'The demo map on screen is untouched: the move is done on a private copy. A moved-from HashMap holds no storage until it is written to again, so it can be reused, not just destroyed.';
}

const PATTERNS = ['sequential keys', 'random keys', 'multiples of 1024', 'multiples of 65536'];
const HASHES = ['std::hash<int> (default)', 'custom mixing Hash'];

function barRow(label, count, total) {
  const row = document.createElement('div'); row.className = 'bar-row';
  const l = document.createElement('span'); l.textContent = label;
  const track = document.createElement('div'); track.className = 'bar-track';
  const fill = document.createElement('div'); fill.className = 'bar-fill'; fill.style.width = `${(count / total) * 100}%`;
  track.append(fill);
  const v = document.createElement('span'); v.textContent = count.toLocaleString('en-US');
  row.append(l, track, v);
  return row;
}

async function runChains() {
  const n = readInt('c-n', 'Keys', 100, 200000);
  const pattern = readInt('c-pattern', 'Key pattern', 0, 3);
  const calls = [];
  for (const hash of [0, 1]) {
    calls.push(['hm_run_chains', [n, 16, pattern, hash, 42]]);
    for (let i = 0; i < 8; i++) calls.push(['hm_chain_result', [i]]);
    for (let i = 0; i < 11; i++) calls.push(['hm_chain_hist', [i]]);
  }
  $('c-note').textContent = 'Running…';
  const { results, ms } = await w.batch(calls);
  if (results[0] !== 1 || results[20] !== 1) throw new Error('Parameters were rejected.');

  const table = document.createElement('table'); table.className = 'results';
  const head = ['Hash', 'Buckets', 'Longest chain', 'Avg comparisons per lookup', 'Empty buckets', 'Rehashes'];
  const thead = document.createElement('thead'); const hr = document.createElement('tr');
  for (const t of head) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = t; hr.append(th); }
  thead.append(hr); table.append(thead);
  const body = document.createElement('tbody');
  const out = [];
  [0, 1].forEach((hash) => {
    const r = results.slice(hash * 20 + 1, hash * 20 + 9);
    const hist = results.slice(hash * 20 + 9, hash * 20 + 20);
    const tr = document.createElement('tr');
    const cells = [HASHES[hash], r[0].toLocaleString('en-US'), r[3].toLocaleString('en-US'), r[7].toFixed(2), `${r[5].toFixed(1)}%`, String(r[6])];
    cells.forEach((c, i) => { const td = document.createElement(i === 0 ? 'th' : 'td'); if (i === 0) td.scope = 'row'; td.textContent = c; tr.append(td); });
    body.append(tr);
    const g = document.createElement('div'); g.className = 'bar-group'; g.textContent = `${HASHES[hash]}: buckets by chain length`;
    out.push(g, ...hist.map((c, len) => barRow(len === 10 ? 'length 10+' : `length ${len}`, c, r[0])));
  });
  table.append(body);
  const scroll = document.createElement('div'); scroll.className = 'table-scroll'; scroll.append(table);
  $('c-out').replaceChildren(scroll, ...out);
  $('c-note').textContent =
    `${n.toLocaleString('en-US')} ${PATTERNS[pattern]} inserted into a map that starts with 16 buckets, run twice in ${ms.toFixed(0)} ms (WebAssembly, your browser). Fixed seed, so reruns match.`;
}

function wire() {
  $('create').onclick = () => guarded(async () => createMap(readInt('cap', 'Buckets', 1, 64)));
  $('insert').onclick = () => guarded(() => ops.insert(readInt('key', 'Key'), readInt('val', 'Value')));
  $('set').onclick = () => guarded(() => ops.set(readInt('key', 'Key'), readInt('val', 'Value')));
  $('update').onclick = () => guarded(() => ops.update(readInt('key', 'Key'), readInt('val', 'Value')));
  $('get').onclick = () => guarded(() => ops.get(readInt('key', 'Key')));
  $('erase').onclick = () => guarded(() => ops.erase(readInt('key', 'Key')));
  $('clear').onclick = () => guarded(async () => { await w.call('hm_clear'); touched = null; grew = null; log('clear()'); });
  $('demo-grow').onclick = () => guarded(() => playScript('grow'));
  $('demo-collide').onclick = () => guarded(() => playScript('collide'));
  $('demo-paths').onclick = () => guarded(() => playScript('paths'));
  $('demo-move').onclick = () => guarded(moveDemo);
  $('c-run').onclick = () => guarded(runChains);
}

(async () => {
  wire();
  try {
    w = await WasmWorker.create({ moduleUrl: new URL('../wasm/hashmappro/hashmappro.js', import.meta.url), sigs: SIGS });
    await createMap(4);
    await refresh();
    $('status').textContent = 'WebAssembly loaded.';
    setBusy(false);
  } catch (e) {
    $('status').textContent = '';
    showError(`Failed to load WebAssembly: ${e.message}. Did you run the build and commit site/wasm/?`);
  }
})();
