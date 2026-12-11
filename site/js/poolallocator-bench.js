import { initBenchPanel } from './bench-panel.js';

initBenchPanel(document.getElementById('bench-root'), {
  moduleUrl: new URL('../wasm/poolallocator/poolallocator_bench.js', import.meta.url),
  labels: ['PoolAllocator', 'std baseline'],
  sizeLabel: 'Blocks',
  sizeWord: 'blocks',
  maxOps: 20_000_000,
  baselineNote:
    'There are two baselines, because there are two fair questions. For “Fill, then free” it is a textbook pool written with the standard library only: one buffer and a std::vector used as a stack of free pointers, filled when the pool is made (not timed). For the other three it is one operator new and one operator delete per block, which is what a pool replaces. (std::pmr::unsynchronized_pool_resource was tried first; in Emscripten’s libc++ it stops recycling freed blocks and runs out of its fixed buffer, so it is not used.) Every block is 32 bytes at alignment 8, is written and read back so no loop can be skipped, and both sides must produce the same checksum. All times are per allocate-and-free pair. This does not compare against jemalloc, mimalloc or a native build’s malloc: in WebAssembly, operator new is Emscripten’s own allocator.',
  workloads: [
    { label: 'Fill, then free',
      desc: 'size blocks allocated, then all freed in reverse, over and over. Against a textbook pool built from std::vector. Per allocate-and-free pair.' },
    { label: 'Steady churn',
      desc: 'size blocks live; each step frees a random one and allocates a new one. Against operator new and operator delete. Per step.' },
    { label: 'Batches of 64',
      desc: 'size blocks taken in batches of 64 with allocateBatch() and given back with deallocateBatch(); the baseline calls operator new and operator delete 64 times. Per block.' },
    { label: 'Fill, then reset',
      desc: 'size blocks allocated, then released at once with one reset(); the baseline calls operator delete for each. Per block.' },
  ],
  capacities: [1000, 4000, 16000],
  opsChoices: [200000, 1000000, 5000000],
  sweepCapacities: [1000, 4000, 16000, 64000],
});
