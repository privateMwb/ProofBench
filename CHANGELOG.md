# Changelog

All notable changes to ProofBench are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

ProofBench has not made a tagged release yet. Everything so far is listed under Unreleased, grouped by the phases in the README's status list.

## [Unreleased]

### Added

- **VectorPro page** (`/vectorpro/`), the third live library, as a git submodule (`libs/VectorPro`) with three modules (`wasm/vectorpro/`): an interactive demo that draws the vector's slots, shows reallocations and the library's own event stream, and runs the aliasing case; a growth-ratio comparison (2/1, 3/2, 5/4); a benchmark against `std::vector`; and six verified README claims (configurable growth ratio, aliasing-safe `push_back`/`insert`, zero-overhead events, allocator propagation and selection, a real contiguous iterator, exception-safe reallocation and copying). Five tests in `tests/vectorpro*`, wired into `ci.yml` and `npm test`.
- Verify finding, fixed in VectorPro: a copy assignment that has to grow, with `propagate_on_container_copy_assignment` true, left the destination holding `select_on_container_copy_construction()` of the source's allocator instead of a copy of it (`operator=(const Vector&)`, copy-and-swap branch). Invisible for `std::allocator`. The claim reported `partial` until the one-line fix (`tmp.alloc_ = kPropagate ? other.alloc_ : alloc_`) landed in `libs/VectorPro`, together with regression tests that fail without it; the claim now reports `pass`. The evaluator keeps its `partial` branch for a regression.
- **HashMapPro page** (`/hashmappro/`), the second live library, as a git submodule (`libs/HashMapPro`) with three modules (`wasm/hashmappro/`): an interactive demo that draws the buckets and chains, a chain-length experiment (default `std::hash<int>` against a mixing `Hash` functor), a benchmark against `std::unordered_map`, and five verified README claims (power-of-two buckets and bitmask indexing, rehash at 0.75 and relink in place, reusable moved-from maps, the three write paths, exception-safe copying). Five new tests, each a step in `ci.yml`.
- The benchmark panel takes optional `sizeLabel` and `sizeWord` settings, so a library can say "Entries" instead of "Capacity".
- **Redesigned frontend:** dark and light themes, a responsive layout with an Android-style bottom tab bar, and Try / Benchmark / Verify tabs on every library page. An installable PWA (manifest, icon, service worker), a new divider, and a home-page badge that follows each library's `main` CI status (`site/js/status.js`).
- Project documents: `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`, this changelog, and `docs/` (`ARCHITECTURE.md`, `ADDING_A_LIBRARY.md`, `DEPLOYMENT.md`). The README was rewritten.
- `.github/`: `CODEOWNERS`, `dependabot.yml` (GitHub Actions, npm and the `libs/` submodules), banner, divider and back-to-top assets, and two rulesets: `main-protection.json` (pull requests plus the required checks) and `release-tags.json` (protects `v*` tags from deletion and moves).
- GitHub Actions: `lint.yml` (oxlint), `codeql.yml` (JavaScript, also weekly) and `release.yml` (tagged releases with the site attached as a zip). `ci.yml` gained a read-only token, a concurrency group and a stable job name ("Build WASM and test") so a ruleset can require it.
- `tests/rulesets.test.mjs`: fails if a required status check in `.github/rulesets/` is not the name of a workflow job.
- `package.json` scripts (`check`, `lint`, `test`, `verify`), an oxlint config (`.oxlintrc.json`) and `.editorconfig`.
- **Phase 4: verify panel.** `wasm/lrucache/lrucache_verify.cpp` and the reusable verify panel check four of LRUCache's README claims live: zero steady-state heap allocations, constant work per operation, strong exception guarantee on insert, and exact hit/miss statistics. The claim evaluators are pure functions with their own tests.
- `scripts/check-wasm.mjs`, run as the Vercel build command, and a CI step that fails when a built WASM file is not committed.
- **Phase 3: benchmark harness.** `bench/harness.hpp` (timer, deterministic key generators, interleaved A/B runner), the shared baseline in `bench/std_lru.hpp`, automatic operation counts and scrambled keys, and the reusable benchmark panel with a summary that calls overlapping ranges a tie.
- **Phase 2: LRUCache page.** An interactive demo and a hit-rate workload runner (uniform to Zipf-skewed traffic).
- **Phase 1: C++ to WebAssembly pipeline.** `scripts/build.sh` and `build.ps1`, a pinned Emscripten (`.emscripten-version`), the generic worker layer (`wasm-worker.js`, `wasm-client.js`), a smoke-test module, the landing page and Vercel deployment.

### Changed

- **One folder per library.** The three LRUCache modules moved from `wasm/` into `wasm/lrucache/`, and their built files from `site/wasm/` into `site/wasm/lrucache/`; `wasm/hello.cpp` stays at the top level. `scripts/build.sh`, `build.ps1` and `check-wasm.mjs` now search recursively and mirror the folder layout, so a new library only needs a new folder. The page scripts, the tests, the `#include` paths and the CI "built but not committed" step (which had only looked at the top level of `site/wasm/`) were updated to match. File names and module factory names (`create_lrucache`, `create_lrucache_bench`, `create_lrucache_verify`) are unchanged, and the rebuilt files are byte-identical to the old ones.
- The LRUCache submodule was updated to a version whose `put()` and `emplace()` build the new node before evicting (see Fixed). The built WASM was rebuilt against it.
- The verification test now expects the exception-guarantee claim to `pass` (it was pinned to `partial` until the fix).

### Fixed

- LRUCache's strong exception guarantee on insert. The verify panel showed it holding only while the cache had room: an insert into a full cache evicted the least recently used entry before the new one was built, so a throwing constructor lost an entry ("4 entries became 3"). The library now keeps one spare pool slot, builds the new node first and evicts afterwards, so a throw leaves the cache unchanged. The fix is in the LRUCache repository; this project picked it up through the submodule.
- The CI and deploy failure "built but not committed": `site/wasm/lrucache_verify.js` and `.wasm` had been built but never committed.

[Unreleased]: https://github.com/privateMwb/ProofBench/commits/main
