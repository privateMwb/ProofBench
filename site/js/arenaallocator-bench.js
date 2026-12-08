import { initBenchPanel } from './bench-panel.js';

initBenchPanel(document.getElementById('bench-root'), {
  moduleUrl: new URL('../wasm/arenaallocator/arenaallocator_bench.js', import.meta.url),
  labels: ['ArenaAllocator', 'std baseline'],
  sizeLabel: 'Blocks',
  sizeWord: 'blocks per pass (scopes per pass for the scoped-scratch workload)',
  maxOps: 20_000_000,
  baselineNote:
    'There are two baselines, because there are two fair questions. For the first two workloads it is std::pmr::monotonic_buffer_resource over one fixed buffer, with the null resource as its upstream so it cannot reach the heap: the closest standard-library equivalent (same idea, but each allocation is a virtual call and there are no frames). For the last two it is one operator new and one operator delete per object, which is what an arena replaces; the pointers are kept in a pre-sized vector, as a program has to, so they can be freed. Every block is written and read back so no loop can be skipped, and both sides must produce the same checksum. This does not compare against jemalloc, mimalloc or a native build’s malloc: in WebAssembly, operator new is Emscripten’s own allocator.',
  workloads: [
    { label: 'Allocate small, then reset',
      desc: '16-byte blocks at alignment 16, size of them per pass, then everything is released at once. Against std::pmr::monotonic_buffer_resource over the same buffer. Per allocation.' },
    { label: 'Mixed sizes and alignments',
      desc: 'Sizes 1 to 128 bytes and alignments 1 to 16, drawn from a fixed random sequence. Against std::pmr::monotonic_buffer_resource. Per allocation.' },
    { label: 'Build and free',
      desc: '32-byte objects, size of them per pass, all freed at the end. The arena releases them with one reset(); the baseline calls operator new for each and operator delete for each. Per object.' },
    { label: 'Scoped scratch',
      desc: 'Per round: 8 blocks of 64 bytes, used and released, size rounds per pass. The arena opens an ArenaScope; the baseline allocates and frees eight times. Per allocation.' },
  ],
  capacities: [1000, 4000, 16000],
  opsChoices: [200000, 1000000, 5000000],
  sweepCapacities: [1000, 4000, 16000, 64000],
});
