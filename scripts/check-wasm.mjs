// Fails when a .cpp source under wasm/ has no built counterpart in site/wasm/.
// The layout is mirrored: wasm/lrucache/lrucache_bench.cpp must have
// site/wasm/lrucache/lrucache_bench.js and .wasm.
// Vercel cannot compile C++, so it only serves what is committed: a missing built
// file means a page that fails at runtime. Run by Vercel as the build command
// (see vercel.json), so a deploy with missing modules fails loudly instead.
import { existsSync, readdirSync } from 'node:fs';

// Every .cpp under wasm/, as a path without the extension: "hello", "lrucache/lrucache_bench".
function sources(dir = 'wasm', prefix = '') {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...sources(`${dir}/${entry.name}`, `${prefix}${entry.name}/`));
    else if (entry.name.endsWith('.cpp')) found.push(prefix + entry.name.slice(0, -'.cpp'.length));
  }
  return found.sort();
}

const names = sources();
const missing = [];
for (const name of names) {
  for (const ext of ['js', 'wasm']) {
    const file = `site/wasm/${name}.${ext}`;
    if (!existsSync(file)) missing.push(file);
  }
}
if (missing.length > 0) {
  console.error('Built WebAssembly files are missing. Run scripts/build.sh (or build.ps1), then commit site/wasm/:');
  for (const f of missing) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`ok: all ${names.length} WebAssembly modules are present (${names.join(', ')})`);
