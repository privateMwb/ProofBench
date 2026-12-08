import { initBenchPanel } from './bench-panel.js';

initBenchPanel(document.getElementById('bench-root'), {
  moduleUrl: new URL('../wasm/jsonparser/jsonparser_bench.js', import.meta.url),
  labels: ['JsonParser', 'std-only baseline'],
  sizeLabel: 'Size',
  sizeWord: 'size (records × 10, keys or numbers, depending on the workload)',
  baselineNote:
    'The baseline is a small std-only JSON DOM written for this page (bench/std_json.hpp): the same grammar, values in a std::variant, objects in a std::map, std::from_chars and std::to_chars, and output formatted exactly like JsonParser’s so both sides write the same bytes. It answers “what does JsonParser’s design buy over the obvious std-only version?”, not “is it faster than nlohmann/json, RapidJSON or simdjson?”, which this page does not measure. In this WebAssembly build numbers are converted by a strtod-based replacement for std::from_chars (Emscripten’s libc++ has none for double), used by both sides, so the number workload is dominated by it and absolute number-parsing speed is not representative of a native build.',
  workloads: [
    { label: 'Parse documents',
      desc: 'Parse a text of size ÷ 10 records (objects with strings, escapes, numbers, nested object and array). Per value built. Objects are a vector plus hash index in JsonParser and a std::map in the baseline.' },
    { label: 'Dump (serialize)',
      desc: 'Write the parsed document back out as text, through an ostringstream on both sides. Per value written.' },
    { label: 'Key lookup',
      desc: 'Random lookups of present keys in one object with the chosen number of keys. This is where a hash index and an ordered tree differ most.' },
    { label: 'Parse numbers',
      desc: 'Parse an array of mixed integers, decimals and exponents. Per number. Dominated by the shared strtod-based conversion in this build.' },
  ],
  capacities: [1000, 4000, 16000],
  opsChoices: [100000, 500000, 2000000],
  sweepCapacities: [1000, 4000, 16000, 64000],
});
