// Differential test: random operations on the WebAssembly pool demo and on a small JavaScript model must agree
// after every step: which block every allocation returns, the counts, the four statistics and the state of every block.
import assert from 'node:assert/strict';
import create from '../site/wasm/poolallocator/poolallocator.js';

const m = await create();
const f = (name, n) => m.cwrap(name, 'number', Array(n).fill('number'));
const make = f('pa_create', 3), alloc = f('pa_alloc', 0), batch = f('pa_alloc_batch', 1), batchAt = f('pa_batch', 1), free = f('pa_free', 1);
const freeBatch = f('pa_free_batch', 0), obj = f('pa_create_obj', 1), reset = f('pa_reset', 0), info = f('pa_info', 1), stat = f('pa_stat', 1), block = f('pa_block', 1);
const foreign = f('pa_free_foreign', 1), probe = f('pa_probe', 1);

let seed = 20260609;
const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };

for (const [size, count, align] of [[16, 4, 8], [32, 16, 16], [64, 64, 64], [16, 256, 8]]) {
  assert.equal(make(size, count, align), 1);
  const s = { watermark: 0, stack: [], state: Array(count).fill(0), total: 0, peak: 0, allocs: 0, deallocs: 0 };
  const used = () => s.state.filter((v) => v >= 2).length;
  const take = (kind) => {
    let i;
    if (s.stack.length) i = s.stack.pop();
    else if (s.watermark < count) i = s.watermark++;
    else return -1;
    s.state[i] = kind;
    s.total += 1; s.allocs += 1; s.peak = Math.max(s.peak, used());
    return i;
  };
  const give = (i) => { s.state[i] = 1; s.stack.push(i); s.deallocs += 1; };
  for (let step = 0; step < 8000; step++) {
    const r = rand(100);
    const label = `${size}x${count}/${align} step ${step}`;
    if (r < 35) {
      assert.equal(alloc(), take(2), `${label}: allocate`);
    } else if (r < 45) {
      const n = 1 + rand(12);
      const want = [];
      for (let k = 0; k < n; k++) { const i = take(2); if (i < 0) break; want.push(i); }
      const got = batch(n);
      assert.equal(got, want.length, `${label}: allocateBatch(${n}) count`);
      assert.deepEqual(Array.from({ length: got }, (_, k) => batchAt(k)), want, `${label}: allocateBatch order`);
    } else if (r < 58) {
      const kind = 1 + rand(2);
      if (kind === 2 && align < 16) { assert.equal(obj(2), -3, `${label}: Vec4 below its alignment`); continue; }
      assert.equal(obj(kind), take(kind + 2), `${label}: create ${kind}`);
    } else if (r < 63) {
      // a constructor that throws: the block it took goes back on top of the free list
      const had = s.stack.length > 0;
      const full = !had && s.watermark >= count;
      const got = obj(3);
      if (full) assert.equal(got, -1, `${label}: bomb on a full pool`);
      else {
        assert.equal(got, -4, `${label}: bomb`);
        const i = had ? s.stack[s.stack.length - 1] : s.watermark++;
        if (!had) { s.state[i] = 1; s.stack.push(i); }
        s.total += 1; s.allocs += 1; s.deallocs += 1; s.peak = Math.max(s.peak, used() + 1);
      }
    } else if (r < 85) {
      const live = s.state.map((v, i) => (v >= 2 ? i : -1)).filter((i) => i >= 0);
      if (live.length) { const i = live[rand(live.length)]; assert.equal(free(i), 1, `${label}: free`); give(i); }
      else assert.equal(free(rand(count)), 0, `${label}: free of nothing`);
    } else if (r < 90) {
      const live = s.state.map((v, i) => (v === 2 ? i : -1)).filter((i) => i >= 0);
      const take2 = live.filter((_, k) => k % 2 === 0);
      assert.equal(freeBatch(), take2.length, `${label}: deallocateBatch`);
      for (const i of take2) give(i);
    } else if (r < 96) {
      assert.equal(foreign(2 + rand(4)), 1, `${label}: foreign deallocate`);
      assert.equal(probe(rand(6)) >= 0, true);
    } else if (r < 97) {
      assert.equal(reset(), 1);
      Object.assign(s, { watermark: 0, stack: [], state: Array(count).fill(0), total: 0, peak: 0, allocs: 0, deallocs: 0 });
    }
    const u = used();
    assert.deepEqual([info(1), info(2), info(7), info(8)], [u, count - u, count - s.watermark, s.stack.length], `${label}: counts`);
    assert.deepEqual([0, 1, 2, 3].map(stat), [s.total, s.peak, s.allocs, s.deallocs], `${label}: statistics`);
    if (step % 50 === 0) assert.deepEqual(Array.from({ length: count }, (_, i) => block(i)), s.state, `${label}: block states`);
  }
}
console.log('poolallocator differential fuzz test passed');
