// Differential test: random operations on the WebAssembly arena demo and on a small JavaScript model must
// agree after every step: the cursor, the frame depth, the four statistics and the number of logged blocks.
import assert from 'node:assert/strict';
import create from '../site/wasm/arenaallocator/arenaallocator.js';

const m = await create();
const f = (name, n) => m.cwrap(name, 'number', Array(n).fill('number'));
const make = f('aa_create', 2), alloc = f('aa_alloc', 2), obj = f('aa_create_obj', 1), begin = f('aa_begin_frame', 0);
const end = f('aa_end_frame', 0), scope = f('aa_scope', 1), reset = f('aa_reset', 0), info = f('aa_info', 1), stat = f('aa_stat', 1);
const block = f('aa_block', 2);

let seed = 20260607;
const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
const up = (v, a) => Math.ceil(v / a) * a;

for (const [cap, base] of [[64, 16], [1024, 16], [1024, 64], [4096, 256], [65536, 4096]]) {
  assert.equal(make(cap, base), 1);
  const s = { cur: 0, frames: [], blocks: [], total: 0, current: 0, peak: 0, allocs: 0 };
  const take = (size, align, kind) => {
    const off = up(s.cur, align);
    if (off > cap || size > cap - off) return -1;
    s.cur = off + size;
    s.total += size; s.allocs += 1; s.current = s.cur; s.peak = Math.max(s.peak, s.cur);
    if (kind !== null) s.blocks.push({ offset: off, size, align, kind, depth: s.frames.length });
    return off;
  };
  for (let step = 0; step < 6000; step++) {
    const r = rand(100);
    let label;
    if (r < 40) {
      const size = rand(5) === 0 ? rand(cap + 8) : rand(200);
      const align = 2 ** rand(Math.log2(base) + 1);
      label = `alloc(${size}, ${align})`;
      assert.equal(alloc(size, align), take(size, align, 0), `${cap}/${base} step ${step}: ${label}`);
    } else if (r < 55) {
      const kind = 1 + rand(3);
      const [size, align] = kind === 1 ? [8, 4] : kind === 2 ? [16, 16] : [64, 64];
      label = `create kind ${kind}`;
      const got = obj(kind);
      if (align > base) assert.equal(got, -3, `${cap}/${base} step ${step}: ${label}`);
      else assert.equal(got, take(size, align, kind), `${cap}/${base} step ${step}: ${label}`);
    } else if (r < 62) {
      label = 'bomb';
      const before = s.cur;
      const got = obj(4);
      const off = take(32, 1, null);
      if (off === -1) assert.equal(got, -1, `${cap}/${base} step ${step}: ${label}`);
      else { assert.equal(got, -4, `${cap}/${base} step ${step}: ${label}`); s.blocks.push({ offset: off, size: 32, align: 1, kind: 5, depth: s.frames.length }); }
      assert.ok(s.cur >= before);
    } else if (r < 76) {
      label = 'begin';
      const got = begin();
      if (s.frames.length < 8) { assert.equal(got, 1); s.frames.push({ cur: s.cur, blocks: s.blocks.length }); } else assert.equal(got, 0);
    } else if (r < 90) {
      label = 'end';
      const got = end();
      if (s.frames.length > 0) { assert.equal(got, 1); const fr = s.frames.pop(); s.cur = fr.cur; s.current = s.cur; s.blocks.length = fr.blocks; } else assert.equal(got, 0);
    } else if (r < 96) {
      label = 'scope';
      const got = scope(rand(2));
      if (cap - s.cur < 348 || s.frames.length >= 8) assert.equal(got, -1, `${cap}/${base} step ${step}: ${label}`);
      else {
        const keep = s.cur;
        for (let i = 0; i < 3; i++) take(100, 8, null);
        s.cur = keep; s.current = keep;
        assert.equal(got, keep, `${cap}/${base} step ${step}: ${label}`);
      }
    } else {
      label = 'reset';
      assert.equal(reset(), 1);
      Object.assign(s, { cur: 0, frames: [], blocks: [], total: 0, current: 0, peak: 0, allocs: 0 });
    }
    const where = `${cap}/${base} step ${step} after ${label}`;
    assert.equal(info(1), s.cur, `${where}: used`);
    assert.equal(info(2), cap - s.cur, `${where}: remaining`);
    assert.equal(info(3), s.frames.length, `${where}: frames`);
    assert.deepEqual([0, 1, 2, 3].map(stat), [s.total, s.current, s.peak, s.allocs], `${where}: statistics`);
    assert.equal(info(4), s.blocks.length, `${where}: blocks logged`);
    if (step % 50 === 0) {
      s.blocks.forEach((b, i) => assert.deepEqual([0, 1, 2, 3, 4].map((fld) => block(i, fld)), [b.offset, b.size, b.align, b.kind, b.depth], `${where}: block ${i}`));
    }
  }
}
console.log('arenaallocator fuzz test passed');
