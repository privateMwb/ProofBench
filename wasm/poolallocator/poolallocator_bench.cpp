// PoolAllocator against the standard library, same operations, same sizes, same compiler flags.
// Separate module so the demo page stays light: this one is only downloaded when someone runs a benchmark.
//
// Every block is 32 bytes at alignment 8 (all that plain operator new guarantees on WebAssembly). All times are per
// allocate-and-free pair; setup such as constructing the pool is not timed.
//   0  Fill, then free        `size` blocks allocated, then all freed in reverse      baseline: a textbook pool built from std::vector (a stack of free pointers)
//   1  Steady churn           `size` blocks live; each step frees a random one and takes a new one   baseline: operator new + delete
//   2  Batches of 64          `size` blocks taken in batches of 64 and given back the same way     baseline: 64 operator new, 64 operator delete
//   3  Fill, then reset       `size` blocks allocated, then released at once       baseline: operator new + delete per block
#include <emscripten/emscripten.h>

#include <PoolPro/Pool.h>

#include "../../bench/harness.hpp"
#include "../../bench/std_pool.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <vector>

namespace {

using Fast = PoolPro::Pool<false>;

constexpr int kMaxSize = 200'000;
constexpr int kMaxOps = 20'000'000;
constexpr int kMaxSamples = 101;
constexpr int kWarmupRounds = 2;
constexpr std::size_t kBlock = 32;
constexpr std::size_t kAlign = 8;

bench::Comparison g_cmp;

// Every block is touched (written, then read back through a volatile) so the loop cannot be elided, and its
// alignment is checked, so an implementation that returned a misaligned pointer changes the checksum.
inline std::uint64_t touch(void* p, std::uint32_t v) {
    auto* w = static_cast<volatile std::uint32_t*>(p);
    *w = v;
    const std::uint32_t back = *w;
    const bool aligned = (reinterpret_cast<std::uintptr_t>(p) & (kAlign - 1)) == 0;
    return static_cast<std::uint64_t>(back) + (aligned ? 0u : 1ULL << 40);
}

struct PoolImpl {
    Fast pool;
    explicit PoolImpl(std::size_t blocks) : pool(kBlock, blocks, kAlign) {}
    void* allocate() { return pool.allocate(); }
    void deallocate(void* p) { pool.deallocate(p); }
};

template <class Impl> bench::SampleOut run_fill(int n, int passes, Impl& impl) {
    std::vector<void*> held(static_cast<std::size_t>(n));
    std::uint64_t sum = 0;
    const double t0 = bench::now_ms();
    for (int pass = 0; pass < passes; ++pass) {
        for (int i = 0; i < n; ++i) {
            held[static_cast<std::size_t>(i)] = impl.allocate();
            sum += touch(held[static_cast<std::size_t>(i)], static_cast<std::uint32_t>(i));
        }
        for (int i = n - 1; i >= 0; --i) impl.deallocate(held[static_cast<std::size_t>(i)]);
    }
    const double t1 = bench::now_ms();
    return {(t1 - t0) * 1e6 / (static_cast<double>(passes) * n), sum};
}

template <class Impl> bench::SampleOut run_churn(int n, int steps, const std::vector<std::uint32_t>& order, Impl& impl) {
    std::vector<void*> live(static_cast<std::size_t>(n));
    std::uint64_t sum = 0;
    for (int i = 0; i < n; ++i) live[static_cast<std::size_t>(i)] = impl.allocate();
    const double t0 = bench::now_ms();
    for (int s = 0; s < steps; ++s) {
        const std::size_t slot = order[static_cast<std::size_t>(s) % order.size()];
        impl.deallocate(live[slot]);
        live[slot] = impl.allocate();
        sum += touch(live[slot], static_cast<std::uint32_t>(s));
    }
    const double t1 = bench::now_ms();
    for (void* p : live) impl.deallocate(p);
    return {(t1 - t0) * 1e6 / static_cast<double>(steps), sum};
}

bench::SampleOut run_batches(bool pool, int n, int passes) {
    constexpr std::size_t kChunk = 64;
    std::array<void*, kChunk> chunk{};
    std::uint64_t sum = 0;
    double t0 = 0.0, t1 = 0.0;
    if (pool) {
        Fast p(kBlock, static_cast<std::size_t>(n), kAlign);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int done = 0; done < n;) {
                const std::size_t want = static_cast<std::size_t>(n - done) < kChunk ? static_cast<std::size_t>(n - done) : kChunk;
                const std::size_t got = p.allocateBatch(std::span<void*>(chunk.data(), want));
                for (std::size_t k = 0; k < got; ++k) sum += touch(chunk[k], static_cast<std::uint32_t>(done + static_cast<int>(k)));
                p.deallocateBatch(std::span<void*>(chunk.data(), got));
                done += static_cast<int>(got);
            }
        }
        t1 = bench::now_ms();
    } else {
        NewDeleteHeap h(kBlock);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int done = 0; done < n;) {
                const std::size_t want = static_cast<std::size_t>(n - done) < kChunk ? static_cast<std::size_t>(n - done) : kChunk;
                for (std::size_t k = 0; k < want; ++k) {
                    chunk[k] = h.allocate();
                    sum += touch(chunk[k], static_cast<std::uint32_t>(done + static_cast<int>(k)));
                }
                for (std::size_t k = 0; k < want; ++k) h.deallocate(chunk[k]);
                done += static_cast<int>(want);
            }
        }
        t1 = bench::now_ms();
    }
    return {(t1 - t0) * 1e6 / (static_cast<double>(passes) * n), sum};
}

bench::SampleOut run_reset(bool pool, int n, int passes) {
    std::vector<void*> held(static_cast<std::size_t>(n));
    std::uint64_t sum = 0;
    double t0 = 0.0, t1 = 0.0;
    if (pool) {
        Fast p(kBlock, static_cast<std::size_t>(n), kAlign);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int i = 0; i < n; ++i) sum += touch(p.allocate(), static_cast<std::uint32_t>(i));
            p.reset();
        }
        t1 = bench::now_ms();
    } else {
        NewDeleteHeap h(kBlock);
        t0 = bench::now_ms();
        for (int pass = 0; pass < passes; ++pass) {
            for (int i = 0; i < n; ++i) {
                held[static_cast<std::size_t>(i)] = h.allocate();
                sum += touch(held[static_cast<std::size_t>(i)], static_cast<std::uint32_t>(i));
            }
            for (int i = 0; i < n; ++i) h.deallocate(held[static_cast<std::size_t>(i)]);
        }
        t1 = bench::now_ms();
    }
    return {(t1 - t0) * 1e6 / (static_cast<double>(passes) * n), sum};
}

} // namespace

extern "C" {

// Runs `samples` recorded rounds (after warm-up) of both implementations. `size` is the number of blocks, `ops` the
// allocate-and-free pairs timed per sample, `skew_x100` is unused (the panel passes 100). Returns the number of samples
// recorded, or -1 for invalid arguments.
EMSCRIPTEN_KEEPALIVE
int bench_run(int workload, int size, int ops, int samples, int skew_x100, int seed) {
    if (workload < 0 || workload > 3) return -1;
    if (size < 64 || size > kMaxSize) return -1;
    if (ops < 1000 || ops > kMaxOps) return -1;
    if (samples < 3 || samples > kMaxSamples) return -1;
    if (skew_x100 < 0 || skew_x100 > 300) return -1;

    const int passes = ops / size > 1 ? ops / size : 1;
    std::vector<std::uint32_t> order;
    if (workload == 1) {
        bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
        order.resize(static_cast<std::size_t>(size));
        for (auto& o : order) o = static_cast<std::uint32_t>(rng.next() % static_cast<std::uint64_t>(size));
    }

    g_cmp.run(samples, kWarmupRounds, [&](int impl) -> bench::SampleOut {
        switch (workload) {
        case 0:
            if (impl == 0) {
                PoolImpl p(static_cast<std::size_t>(size));
                return run_fill(size, passes, p);
            } else {
                StackPool p(static_cast<std::size_t>(size), kBlock, kAlign);
                return run_fill(size, passes, p);
            }
        case 1:
            if (impl == 0) {
                PoolImpl p(static_cast<std::size_t>(size));
                return run_churn(size, ops, order, p);
            } else {
                NewDeleteHeap h(kBlock);
                return run_churn(size, ops, order, h);
            }
        case 2: return run_batches(impl == 0, size, passes);
        default: return run_reset(impl == 0, size, passes);
        }
    });
    return samples;
}

// ns per allocate-and-free pair of recorded sample i for implementation 0 (PoolAllocator) or 1 (baseline).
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
