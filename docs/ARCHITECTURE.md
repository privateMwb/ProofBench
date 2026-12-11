# Architecture

ProofBench is a static website. There is no server of its own: C++ libraries are compiled to WebAssembly ahead of time, the built files are committed, and every page runs them in the visitor's browser.

## The pipeline

```
libs/<Name>/include/      C++ library (a git submodule, its own repository)
        │
wasm/<name>/<name>.cpp    small extern "C" binding; one folder per library
        │  scripts/build.sh | build.ps1   (emcc, pinned in .emscripten-version)
        ▼
site/wasm/<name>/<name>.js     Emscripten glue (ES module)  ┐ committed to git,
site/wasm/<name>/<name>.wasm   the compiled module          ┘ served as-is
        │
site/js/wasm-worker.js    loads one module inside a Web Worker
site/js/wasm-client.js    promise API the pages talk to
        │
site/<name>/index.html    a library page: try it, benchmark it, verify it
```

Why the built files are committed: Vercel cannot compile C++, so it serves exactly what is in git. CI rebuilds from source and fails if a built file is not tracked (`ci.yml`), and the deploy fails if a `wasm/*.cpp` has no built counterpart (`scripts/check-wasm.mjs`, run as the Vercel build command).

## Modules

Every `.cpp` under `wasm/` becomes a `.js` + `.wasm` pair at the same relative path under `site/wasm/`, with an ES-module factory named `create_<file name>`. Each library gets its own folder in both places, so everything for one library sits together:

```
wasm/lrucache/lrucache.cpp         →  site/wasm/lrucache/lrucache.js + .wasm      create_lrucache
wasm/lrucache/lrucache_bench.cpp   →  site/wasm/lrucache/lrucache_bench.js + .wasm   create_lrucache_bench
wasm/lrucache/lrucache_verify.cpp  →  site/wasm/lrucache/lrucache_verify.js + .wasm  create_lrucache_verify
wasm/hashmappro/hashmappro*.cpp    →  site/wasm/hashmappro/hashmappro*.js + .wasm        create_hashmappro, _bench, _verify
wasm/vectorpro/vectorpro*.cpp      →  site/wasm/vectorpro/vectorpro*.js + .wasm          create_vectorpro, _bench, _verify
wasm/jsonparser/jsonparser*.cpp    →  site/wasm/jsonparser/jsonparser*.js + .wasm        create_jsonparser, _bench, _verify (build.conf adds the library's src/)
wasm/arenaallocator/arenaallocator*.cpp  →  site/wasm/arenaallocator/arenaallocator*.js + .wasm  create_arenaallocator, _bench, _verify (build.conf turns on exceptions)
wasm/poolallocator/poolallocator*.cpp  →  site/wasm/poolallocator/poolallocator*.js + .wasm  create_poolallocator, _bench, _verify (build.conf turns on exceptions)
wasm/hello.cpp                     →  site/wasm/hello.js + .wasm                  create_hello
```

Three naming conventions matter. The factory name uses the file name only (no folder), so it stays unique as long as file names are:

| File | Purpose |
|---|---|
| `wasm/<name>/<name>.cpp` | The interactive demo: a small C API over one live instance. |
| `wasm/<name>/<name>_bench.cpp` | The benchmark module, built on `bench/harness.hpp`. |
| `wasm/<name>/<name>_verify.cpp` | The verification module. Built with `-fwasm-exceptions` (the `_verify` suffix switches it on in `build.sh`) so it can inject throws, and with a counting `operator new` so it can count heap allocations. |

`wasm/hello.cpp` is the Phase 1 smoke module and is not tied to a library, so it stays at the top level. It proves the toolchain works and is what `tests/smoke.mjs` loads.

All modules are built with `-std=c++23 -O2 -Wall -Wextra`, `-sMODULARIZE=1 -sEXPORT_ES6=1`, `-sALLOW_MEMORY_GROWTH=1` and `-sENVIRONMENT=web,worker,node`. The `node` target is what lets the tests load the same files the browser does. Every `libs/*/include` directory is added to the include path automatically.

## The worker layer

Running a benchmark on the main thread would freeze the page, so each page talks to its module through a Web Worker:

- `site/js/wasm-worker.js` is generic. On `init` it imports the module, wraps each exported function with `cwrap` using the signatures the page supplies, and on `batch` runs a list of calls and reports the elapsed time.
- `site/js/wasm-client.js` exposes `WasmWorker.create({ moduleUrl, sigs })`, then `batch(calls)`, `call(name, ...args)` and `terminate()`.

Batching matters: one `batch` is one round trip to the worker, so a panel groups a "run" call and the calls that read its results into a single message.

## The panels

Two reusable panels sit on top of the worker, so a new library page is mostly configuration:

- **Benchmark panel** (`site/js/bench-panel.js`, `bench-stats.js`). Runs the library against a baseline with identical keys and operations, in alternating order (A,B then B,A), discarding warm-up rounds, with keys scrambled so neither side benefits from consecutive integers. The operation count is chosen automatically so each sample outlasts the browser's deliberately coarse timer. Results are reported as medians with the middle-50% range, and overlapping ranges are called a tie instead of a win. The C++ side is `bench/harness.hpp`; the baseline for LRUCache is `bench/std_lru.hpp` (a `std::list` plus `std::unordered_map`, given `reserve()` up front so it never rehashes).
- **Verify panel** (`site/js/verify-panel.js`, with the claims in `lrucache-claims.js`). A claim is a sentence from the library's README plus a way to measure it. The C++ module produces raw numbers; a pure JavaScript `evaluate*` function turns them into a verdict (`pass`, `partial` or `fail`) and the sentence the page shows. Keeping the evaluators pure is what lets `tests/lrucache-claims.test.mjs` unit-test the verdict logic without a browser.

LRUCache's four claims are: zero steady-state heap allocations, constant work per operation (counted hash and key-comparison calls, not wall-clock time), strong exception guarantee on insert, and exact hit/miss statistics. VectorPro's six are a configurable growth ratio, aliasing-safe `push_back`/`insert`, zero-overhead events, allocator propagation and selection, a real contiguous iterator, and exception-safe reallocation and copying. JsonParser's seven are RFC 8259 conformance, the nesting-depth guard, the insertion-ordered object with O(1) lookup, the `std::variant`-backed value, round-trip-exact serialization, the exception hierarchy with error positions, and bounds-checked access. ArenaAllocator's eight are one allocation ever, overflow-safe bounds, constant-time allocation (timed, with a linear-scan control), nested frames and `ArenaScope`, zero-overhead statistics, typed storage, alignment, and move semantics.

## Tests

`tests/` holds plain Node scripts that load the built WASM from `site/wasm/` (so they test what ships). `npm test` runs them all; each one is a CI step in `ci.yml`. `tests/lrucache.verify.test.mjs` pins the expected verdict of each claim, so if a library regresses (or is fixed) the test says so and has to be updated on purpose. `tests/rulesets.test.mjs` keeps the required status checks in `.github/rulesets/` in sync with the workflow job names.

## Layout reference

| Path | Purpose |
|---|---|
| `libs/` | C++ libraries as git submodules |
| `wasm/` | C++ bindings, one folder per library (`wasm/lrucache/`) |
| `bench/` | Header-only benchmark harness and the shared baseline LRU |
| `site/` | The static frontend (what Vercel serves) |
| `site/wasm/` | Built modules, committed; mirrors the layout of `wasm/` |
| `site/js/` | Page scripts, the worker layer and the reusable panels |
| `tests/` | Node tests that load the built WASM |
| `scripts/` | `build.sh`, `build.ps1`, `check-wasm.mjs`, `serve.py` |
| `.github/` | Workflows, rulesets, Dependabot, CODEOWNERS, README assets |
| `docs/` | These documents |

## Limits

- Timings are WebAssembly in the browser, not native speed, and browsers round timers on purpose. The panels say so and report medians for that reason.
- A page needs a browser with module workers and WebAssembly exceptions (all current evergreen browsers).
- Built files come from whatever Emscripten built them. The pinned version in `.emscripten-version` is the supported one; see [DEPLOYMENT.md](DEPLOYMENT.md#changing-the-emscripten-version).
