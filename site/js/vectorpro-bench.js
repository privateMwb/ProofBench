import { initBenchPanel } from './bench-panel.js';

initBenchPanel(document.getElementById('bench-root'), {
  moduleUrl: new URL('../wasm/vectorpro/vectorpro_bench.js', import.meta.url),
  labels: ['VectorPro', 'std::vector'],
  sizeLabel: 'Elements',
  sizeWord: 'number of elements',
  baselineNote:
    'The baseline is a default-constructed std::vector<int> from the same standard library, compiled with the same flags. Neither side calls reserve(), so both grow as they fill. Both use doubling growth, so any difference comes from the code around it, not from the ratio.',
  workloads: [
    { label: 'push_back',
      desc: 'Append values to a vector that already holds the chosen number of elements, growing and reallocating as it goes.' },
    { label: 'Iterate',
      desc: 'A range-for sum over every element, repeated until the chosen number of values has been visited. The common read path.' },
    { label: 'Random read',
      desc: 'v[i] at random indices. Shows what the operator[] indirection costs once the data no longer fits in cache.' },
    { label: 'Insert + erase near the end',
      desc: 'insert() 8 places from the end, then erase() it again, so each operation shifts 8 elements.' },
  ],
  capacities: [1000, 10000, 100000],
  opsChoices: [100000, 500000, 1000000],
  sweepCapacities: [1000, 4000, 16000, 64000, 256000],
});
