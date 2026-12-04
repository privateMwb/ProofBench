// VectorPro vs std::vector<int>: same operations, same inputs, same compiler flags, neither side
// reserves. Separate module so the demo page stays light: this one is only downloaded when
// someone runs a benchmark.
#include <emscripten/emscripten.h>

#include <VectorPro/Vector.h>

#include "../../bench/harness.hpp"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace {

constexpr int kMaxSize = 1'000'000;
constexpr int kMaxOps = 5'000'000;
constexpr int kMaxSamples = 101;
constexpr int kWarmupRounds = 2;

bench::Comparison g_cmp;

// Both sides are driven through the same tiny interface, written with only the operations
// the two containers have in common.
struct Fast {
    VectorPro::Vector<int> v;
    void push(int x) { v.push_back(x); }
    void pop() { v.pop_back(); }
    int get(std::size_t i) const { return v[i]; }
    void insert_at(std::size_t i, int x) { (void)v.insert(v.begin() + static_cast<std::ptrdiff_t>(i), x); }
    void erase_at(std::size_t i) { (void)v.erase(v.begin() + static_cast<std::ptrdiff_t>(i)); }
    std::size_t size() const { return v.size(); }
    std::uint64_t sum() const {
        std::uint64_t s = 0;
        for (int x : v) s += static_cast<std::uint32_t>(x);
        return s;
    }
};

struct Base {
    std::vector<int> v;
    void push(int x) { v.push_back(x); }
    void pop() { v.pop_back(); }
    int get(std::size_t i) const { return v[i]; }
    void insert_at(std::size_t i, int x) { v.insert(v.begin() + static_cast<std::ptrdiff_t>(i), x); }
    void erase_at(std::size_t i) { v.erase(v.begin() + static_cast<std::ptrdiff_t>(i)); }
    std::size_t size() const { return v.size(); }
    std::uint64_t sum() const {
        std::uint64_t s = 0;
        for (int x : v) s += static_cast<std::uint32_t>(x);
        return s;
    }
};

// Workloads (setup is untimed; only the operation loop is timed):
//   0  push_back          : append `ops` values to a vector that already holds `size` values,
//                           growing as it goes
//   1  iterate            : range-for sum over all `size` values, repeated until `ops` values
//                           have been visited
//   2  random read        : v[i] at random indices
//   3  insert + erase near the end : insert at 8 from the end, then erase it again, so every
//                           operation shifts 8 values
template <class V>
bench::SampleOut run_sample(int workload, const std::vector<int>& idx, int size, int ops) {
    V vec;
    for (int i = 0; i < size; ++i) vec.push(i * 3 + 1);
    std::uint64_t sum = 0;
    const double t0 = bench::now_ms();
    if (workload == 0) {
        for (int i = 0; i < ops; ++i) vec.push(i);
    } else if (workload == 1) {
        const int rounds = ops / size > 0 ? ops / size : 1;
        for (int r = 0; r < rounds; ++r) sum += vec.sum();
    } else if (workload == 2) {
        for (int i = 0; i < ops; ++i) sum += static_cast<std::uint32_t>(vec.get(static_cast<std::size_t>(idx[static_cast<std::size_t>(i)])));
    } else {
        for (int i = 0; i < ops; ++i) {
            const std::size_t at = vec.size() - 8;
            vec.insert_at(at, i);
            sum += static_cast<std::uint32_t>(vec.get(at));
            vec.erase_at(at);
        }
    }
    const double t1 = bench::now_ms();
    const int done = workload == 1 ? (ops / size > 0 ? ops / size : 1) * size : ops;
    const std::uint64_t checksum = (sum & 0xFFFFFFFFULL) + vec.size() * 3ULL + vec.sum() % 1000003ULL;
    return {(t1 - t0) * 1e6 / static_cast<double>(done), checksum};
}

} // namespace

extern "C" {

// Runs `samples` recorded rounds (after warm-up) of both implementations. `size` is the
// number of elements in the vector before timing starts. `skew_x100` is unused (kept so every
// library shares one signature). Returns samples recorded, or -1 for invalid arguments.
EMSCRIPTEN_KEEPALIVE
int bench_run(int workload, int size, int ops, int samples, int skew_x100, int seed) {
    (void)skew_x100;
    if (workload < 0 || workload > 3) return -1;
    if (size < 16 || size > kMaxSize) return -1;
    if (ops < 1000 || ops > kMaxOps) return -1;
    if (samples < 3 || samples > kMaxSamples) return -1;

    std::vector<int> idx;
    if (workload == 2) idx = bench::make_keys_uniform(static_cast<std::size_t>(ops), size, static_cast<std::uint32_t>(seed));

    g_cmp.run(samples, kWarmupRounds, [&](int impl) {
        return impl == 0 ? run_sample<Fast>(workload, idx, size, ops) : run_sample<Base>(workload, idx, size, ops);
    });
    return samples;
}

// ns per operation of recorded sample i for implementation 0 (VectorPro) or 1 (baseline).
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
