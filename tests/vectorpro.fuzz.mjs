// Differential test: random operations on the WebAssembly Vector and on a JS array must agree
// after every step, including aliasing pushes/inserts, for each growth ratio.
import assert from 'node:assert/strict';
import create_vectorpro from '../site/wasm/vectorpro/vectorpro.js';

const m = await create_vectorpro();
const f = (name, ret, args) => m.cwrap(name, ret, args);
const create = f('vp_create', 'number', ['number', 'number']);
const push = f('vp_push', 'number', ['number']);
const pop = f('vp_pop', 'number', []);
const insert = f('vp_insert', 'number', ['number', 'number']);
const erase = f('vp_erase', 'number', ['number']);
const reserve = f('vp_reserve', 'number', ['number']);
const shrink = f('vp_shrink', 'number', []);
const clear = f('vp_clear', 'number', []);
const pushAlias = f('vp_push_alias', 'number', ['number']);
const insertAlias = f('vp_insert_alias', 'number', ['number', 'number']);
const size = f('vp_size', 'number', []);
const capacity = f('vp_capacity', 'number', []);
const at = f('vp_at', 'number', ['number']);
const spanSum = f('vp_span_sum', 'number', []);
const iterSum = f('vp_iter_sum', 'number', []);

let seed = 20240607;
const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };

function checkAll(model, label) {
  assert.equal(size(), model.length, `${label}: size`);
  assert.ok(capacity() >= model.length, `${label}: capacity below size`);
  for (let i = 0; i < model.length; i++) assert.equal(at(i), model[i], `${label}: element ${i}`);
  const sum = model.reduce((a, b) => a + b, 0) | 0;
  assert.equal(spanSum(), sum, `${label}: span sum`);
  assert.equal(iterSum(), sum, `${label}: iterator sum`);
}

let steps = 0;
for (const policy of [0, 1, 2]) {
  create(policy, rand(3) === 0 ? rand(20) : 0);
  const model = [];
  for (let step = 0; step < 6000; step++) {
    const op = rand(100);
    const label = `policy ${policy} step ${step}`;
    if (op < 28) { const v = rand(1000); if (push(v)) model.push(v); }
    else if (op < 40) { if (pop()) model.pop(); }
    else if (op < 55) { const i = rand(model.length + 1); const v = rand(1000); if (insert(i, v)) model.splice(i, 0, v); }
    else if (op < 68) { const i = rand(model.length + 1); if (erase(i)) model.splice(i, 1); }
    else if (op < 80) { if (model.length) { const i = rand(model.length); assert.equal(pushAlias(i), 1); model.push(model[i]); } }
    else if (op < 90) { if (model.length) { const p = rand(model.length + 1); const i = rand(model.length); assert.equal(insertAlias(p, i), 1); model.splice(p, 0, model[i]); } }
    else if (op < 93) { reserve(rand(200)); }
    else if (op < 96) { shrink(); assert.equal(capacity(), model.length, `${label}: shrink`); }
    else if (op < 97) { clear(); model.length = 0; }
    if (model.length > 3000) { clear(); model.length = 0; }
    checkAll(model, label);
    steps++;
  }
}
console.log(`vectorpro fuzz test passed (${steps} steps)`);
