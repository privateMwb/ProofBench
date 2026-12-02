import { initBenchPanel } from './bench-panel.js';

initBenchPanel(document.getElementById('bench-root'), {
  moduleUrl: new URL('../wasm/hashmappro/hashmappro_bench.js', import.meta.url),
  labels: ['HashMapPro', 'std::unordered_map'],
  sizeLabel: 'Entries',
  sizeWord: 'number of entries',
  baselineNote:
    'The baseline is a default-constructed std::unordered_map<int, int> from the same standard library, compiled with the same flags. Neither side calls reserve(), so both grow as they fill. Keys are scrambled so neither table gets consecutive integers.',
  workloads: [
    { label: 'Lookup hits',
      desc: 'Random find() of keys that are in the map (100% hits). The common read path.' },
    { label: 'Lookup misses',
      desc: 'Random find() of keys that are not in the map. A miss has to walk a whole chain.' },
    { label: 'Insert new keys',
      desc: 'insert() of fresh keys into a map that already holds the chosen number of entries, so the table grows and rehashes along the way.' },
    { label: 'Erase + insert',
      desc: 'erase() a resident key, then insert() it back. Frees and allocates a node every time.' },
  ],
  capacities: [1000, 10000, 100000],
  opsChoices: [100000, 500000, 1000000],
  sweepCapacities: [1000, 4000, 16000, 64000, 256000],
});
