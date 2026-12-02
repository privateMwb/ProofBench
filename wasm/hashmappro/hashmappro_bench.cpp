// HashMapPro vs std::unordered_map<int, int>: same operations, same keys, same compiler
// flags, neither side reserves. Separate module so the demo page stays light: this one is
// only downloaded when someone runs a benchmark.
#include <emscripten/emscripten.h>

#include <HashMapPro/HashMap.h>

#include "../../bench/harness.hpp"

#include <cstddef>
#include <cstdint>
#include <unordered_map>
#include <vector>

namespace {

// Distinct, well-spread 31-bit keys (an odd multiplier is a bijection). Without it, keys
// 0..N-1 land in consecutive buckets of an identity hash, the best case for both tables.
inline int scramble_key(int rank) {
    return static_cast<int>((static_cast<std::uint32_t>(rank) * 0x9E3779B1U) & 0x7FFFFFFFU);
}

constexpr int kMaxSize = 1'000'000;
constexpr int kMaxOps = 5'000'000;
constexpr int kMaxSamples = 101;
constexpr int kWarmupRounds = 2;

bench::Comparison g_cmp;

struct Fast {
    HashMapPro::HashMap<int, int> m;
    void insert(int k, int v) { m.insert(k, v); }
    const int* find(int k) const {
        auto it = m.find(k);
        return it == m.end() ? nullptr : &it->value;
    }
    bool erase(int k) { return m.erase(k); }
    std::size_t size() const { return m.size(); }
};

struct Base {
    std::unordered_map<int, int> m;
    void insert(int k, int v) { m.emplace(k, v); }
    const int* find(int k) const {
        auto it = m.find(k);
        return it == m.end() ? nullptr : &it->second;
    }
    bool erase(int k) { return m.erase(k) != 0; }
    std::size_t size() const { return m.size(); }
};

// Workloads (setup is untimed; only the operation loop is timed):
//   0  lookup hits    : random find() of resident keys
//   1  lookup misses  : random find() of keys that are not in the map
//   2  insert new     : insert() of fresh keys, growing the table as it goes
//   3  erase + insert : erase() a resident key, then insert() it back
template <class M>
bench::SampleOut run_sample(int workload, const std::vector<int>& keys, int size, int ops) {
    M map;
    for (int i = 0; i < size; ++i) map.insert(scramble_key(i), i);
    std::uint64_t hits = 0;
    std::uint64_t sum = 0;
    const double t0 = bench::now_ms();
    if (workload == 0 || workload == 1) {
        for (int i = 0; i < ops; ++i) {
            const int* p = map.find(keys[static_cast<std::size_t>(i)]);
            if (p != nullptr) {
                ++hits;
                sum += static_cast<std::uint32_t>(*p);
            }
        }
    } else if (workload == 2) {
        for (int i = 0; i < ops; ++i) map.insert(keys[static_cast<std::size_t>(i)], i);
    } else {
        for (int i = 0; i < ops; ++i) {
            const int k = keys[static_cast<std::size_t>(i)];
            if (map.erase(k)) ++hits;
            map.insert(k, i);
        }
    }
    const double t1 = bench::now_ms();
    const std::uint64_t checksum = hits * 16777216ULL + (sum & 0xFFFFFFULL) + map.size() * 3ULL;
    return {(t1 - t0) * 1e6 / static_cast<double>(ops), checksum};
}

} // namespace

extern "C" {

// Runs `samples` recorded rounds (after warm-up) of both implementations. `size` is the
// number of entries in the map before timing starts. `skew_x100` is unused (kept so every
// library shares one signature). Returns samples recorded, or -1 for invalid arguments.
EMSCRIPTEN_KEEPALIVE
int bench_run(int workload, int size, int ops, int samples, int skew_x100, int seed) {
    (void)skew_x100;
    if (workload < 0 || workload > 3) return -1;
    if (size < 16 || size > kMaxSize) return -1;
    if (ops < 1000 || ops > kMaxOps) return -1;
    if (samples < 3 || samples > kMaxSamples) return -1;

    const std::uint64_t useed = static_cast<std::uint32_t>(seed);
    std::vector<int> keys;
    if (workload == 0 || workload == 3) {
        keys = bench::make_keys_uniform(static_cast<std::size_t>(ops), size, useed);
        for (int& k : keys) k = scramble_key(k);
    } else if (workload == 1) {
        keys = bench::make_keys_uniform(static_cast<std::size_t>(ops), size * 9, useed);
        for (int& k : keys) k = scramble_key(size + k);
    } else {
        keys.resize(static_cast<std::size_t>(ops));
        for (int i = 0; i < ops; ++i) keys[static_cast<std::size_t>(i)] = scramble_key(size + i);
    }

    g_cmp.run(samples, kWarmupRounds, [&](int impl) {
        return impl == 0 ? run_sample<Fast>(workload, keys, size, ops) : run_sample<Base>(workload, keys, size, ops);
    });
    return samples;
}

// ns per operation of recorded sample i for implementation 0 (HashMapPro) or 1 (baseline).
EMSCRIPTEN_KEEPALIVE
double bench_sample(int impl, int i) {
    if (impl < 0 || impl > 1 || i < 0) return -1.0;
    const auto& v = g_cmp.samples(impl);
    return static_cast<std::size_t>(i) < v.size() ? v[static_cast<std::size_t>(i)] : -1.0;
}

EMSCRIPTEN_KEEPALIVE
double bench_checksum(int impl) { return (impl < 0 || impl > 1) ? -1.0 : static_cast<double>(g_cmp.checksum(impl)); }

// 1 if both implementations produced identical results in every round.
EMSCRIPTEN_KEEPALIVE
int bench_consistent() { return g_cmp.consistent() ? 1 : 0; }

EMSCRIPTEN_KEEPALIVE
double bench_resolution_ns() { return bench::timer_resolution_ns(); }

} // extern "C"
