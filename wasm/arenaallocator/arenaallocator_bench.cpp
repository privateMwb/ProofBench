// ArenaAllocator against the standard library, same operations, same sizes, same compiler flags.
// Separate module so the demo page stays light: this one is only downloaded when someone runs a benchmark.
//
// Workloads (all times are per allocation; setup such as constructing the arena is not timed):
//   0  Allocate small, then reset  16-byte blocks, then free all at once      baseline: std::pmr::monotonic_buffer_resource
//   1  Mixed sizes and alignments  1-128 bytes, alignment 1-16                 baseline: std::pmr::monotonic_buffer_resource
//   2  Build and free              32-byte objects (alignment 8), all freed at the end       baseline: operator new + operator delete per object
//   3  Scoped scratch              8 blocks of 64 bytes (alignment 8) per scope, 1 scope per round   baseline: 8 new + 8 delete per round
// Workloads 2 and 3 use alignment 8 because that is all plain operator new guarantees on WebAssembly.
#include <emscripten/emscripten.h>

#include <ArenaPro/Arena.h>
#include <ArenaPro/ArenaScope.h>

#include "../../bench/harness.hpp"
#include "../../bench/std_arena.hpp"

#include <cstddef>
#include <cstdint>
#include <vector>

namespace {

using Fast = ArenaPro::Arena<false>;

constexpr int kMaxSize = 200'000;
constexpr int kMaxOps = 20'000'000;
constexpr int kMaxSamples = 101;
constexpr int kWarmupRounds = 2;
constexpr std::size_t kBase = 16; // base alignment of every buffer, and the largest alignment requested

bench::Comparison g_cmp;

// Thin adapters so one loop body serves both implementations.
struct ArenaImpl {
    Fast a;
    ArenaImpl(std::size_t bytes) : a(bytes, kBase) {}
    std::byte* allocate(std::size_t size, std::size_t align) { return a.allocate(size, align); }
    void reset() { a.reset(); }
};
struct PmrImpl {
    PmrArena a;
    PmrImpl(std::size_t bytes) : a(bytes, kBase) {}
    std::byte* allocate(std::size_t size, std::size_t align) { return a.allocate(size, align); }
    void reset() { a.reset(); }
};

struct Plan {
    std::vector<std::uint8_t> sizes;  // workload 1
    std::vector<std::uint8_t> shifts; // workload 1: log2 of the alignment
    std::size_t mixed_bytes = 0;
};

// Every block is touched (written, then read back through a volatile) so the loop cannot be elided, and
// its alignment is checked, so an implementation that returned a misaligned pointer changes the checksum.
inline std::uint64_t touch(std::byte* p, std::size_t align, std::uint32_t v) {
    auto* w = reinterpret_cast<volatile std::uint32_t*>(p);
    *w = v;
    const std::uint32_t back = *w;
    const bool aligned = (reinterpret_cast<std::uintptr_t>(p) & (align - 1)) == 0;
    return static_cast<std::uint64_t>(back) + (aligned ? 0u : 1ULL << 40);
}

template <class Impl>
bench::SampleOut run_arena_like(int workload, int n, int passes, const Plan& plan) {
    const std::size_t bytes = workload == 0   ? static_cast<std::size_t>(n) * 16 + 64 // a little slack: the pmr resource must never need its (null) upstream
                              : workload == 1 ? plan.mixed_bytes
                                              : 0;
    Impl impl(bytes);
    std::uint64_t sum = 0;
    const double t0 = bench::now_ms();
    for (int pass = 0; pass < passes; ++pass) {
        if (workload == 0) {
            for (int i = 0; i < n; ++i) sum += touch(impl.allocate(16, 16), 16, static_cast<std::uint32_t>(i));
        } else {
            for (int i = 0; i < n; ++i) {
                const std::size_t align = std::size_t{1} << plan.shifts[static_cast<std::size_t>(i)];
                sum += touch(impl.allocate(plan.sizes[static_cast<std::size_t>(i)], align), align, static_cast<std::uint32_t>(i));
            }
        }
        impl.reset();
    }
    const double t1 = bench::now_ms();
    const double ops = static_cast<double>(passes) * n;
    return {(t1 - t0) * 1e6 / ops, sum};
}

bench::SampleOut run_build_free(bool arena, int n, int passes) {
    std::uint64_t sum = 0;
    double t0 = 0.0;
    double t1 = 0.0;
    if (arena) {
        Fast a(static_cast<std::size_t>(n) * 32, kBase);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int i = 0; i < n; ++i) sum += touch(a.allocate(32, 8), 8, static_cast<std::uint32_t>(i));
            a.reset();
        }
        t1 = bench::now_ms();
    } else {
        NewDeleteHeap h(static_cast<std::size_t>(n));
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int i = 0; i < n; ++i) sum += touch(h.allocate(32, 8), 8, static_cast<std::uint32_t>(i));
            h.free_all();
        }
        t1 = bench::now_ms();
    }
    return {(t1 - t0) * 1e6 / (static_cast<double>(passes) * n), sum};
}

bench::SampleOut run_scopes(bool arena, int rounds, int passes) {
    constexpr int kPerScope = 8;
    std::uint64_t sum = 0;
    double t0 = 0.0;
    double t1 = 0.0;
    if (arena) {
        Fast a(kPerScope * 64, kBase);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int r = 0; r < rounds; ++r) {
                ArenaPro::ArenaScope<false> scope{a};
                for (int i = 0; i < kPerScope; ++i) sum += touch(a.allocate(64, 8), 8, static_cast<std::uint32_t>(r + i));
            }
        }
        t1 = bench::now_ms();
    } else {
        NewDeleteHeap h(kPerScope);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int r = 0; r < rounds; ++r) {
                for (int i = 0; i < kPerScope; ++i) sum += touch(h.allocate(64, 8), 8, static_cast<std::uint32_t>(r + i));
                h.free_all();
            }
        }
        t1 = bench::now_ms();
    }
    return {(t1 - t0) * 1e6 / (static_cast<double>(passes) * rounds * kPerScope), sum};
}

} // namespace

extern "C" {

// Runs `samples` recorded rounds (after warm-up) of both implementations. `size` is the number of blocks
// per pass (rounds per pass for workload 3), `ops` the allocations timed per sample, `skew_x100` is unused
// (the panel passes 100). Returns the number of samples recorded, or -1 for invalid arguments.
EMSCRIPTEN_KEEPALIVE
int bench_run(int workload, int size, int ops, int samples, int skew_x100, int seed) {
    if (workload < 0 || workload > 3) return -1;
    if (size < 16 || size > kMaxSize) return -1;
    if (ops < 1000 || ops > kMaxOps) return -1;
    if (samples < 3 || samples > kMaxSamples) return -1;
    if (skew_x100 < 0 || skew_x100 > 300) return -1;

    const int per_pass = workload == 3 ? size * 8 : size;
    const int passes = ops / per_pass > 1 ? ops / per_pass : 1;

    Plan plan;
    if (workload == 1) {
        bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
        plan.sizes.resize(static_cast<std::size_t>(size));
        plan.shifts.resize(static_cast<std::size_t>(size));
        for (int i = 0; i < size; ++i) {
            plan.sizes[static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(1 + rng.next() % 128);
            plan.shifts[static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(rng.next() % 5); // 1..16
            plan.mixed_bytes += plan.sizes[static_cast<std::size_t>(i)] + 16;
        }
        plan.mixed_bytes += 64;
    }

    g_cmp.run(samples, kWarmupRounds, [&](int impl) -> bench::SampleOut {
        switch (workload) {
        case 0:
        case 1: return impl == 0 ? run_arena_like<ArenaImpl>(workload, size, passes, plan)
                                 : run_arena_like<PmrImpl>(workload, size, passes, plan);
        case 2: return run_build_free(impl == 0, size, passes);
        default: return run_scopes(impl == 0, size, passes);
        }
    });
    return samples;
}

// ns per allocation of recorded sample i for implementation 0 (ArenaAllocator) or 1 (baseline).
EMSCRIPTEN_KEEPALIVE
double bench_sample(int impl, int i) {
    if (impl < 0 || impl > 1 || i < 0) return -1.0;
    const auto& v = g_cmp.samples(impl);
    return static_cast<std::size_t>(i) < v.size() ? v[static_cast<std::size_t>(i)] : -1.0;
}

EMSCRIPTEN_KEEPALIVE
double bench_checksum(int impl) {
    return (impl < 0 || impl > 1) ? -1.0 : static_cast<double>(g_cmp.checksum(impl));
}

// 1 if both implementations produced identical results in every round.
EMSCRIPTEN_KEEPALIVE
int bench_consistent() { return g_cmp.consistent() ? 1 : 0; }

EMSCRIPTEN_KEEPALIVE
double bench_resolution_ns() { return bench::timer_resolution_ns(); }

} // extern "C"
