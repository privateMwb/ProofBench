// Verification module for PoolAllocator's README claims. Built with C++ exceptions enabled (needed to make a
// constructor throw inside create()) and with every global operator new/delete replaced by a counting version
// (needed to count heap allocations).
//
// Checks, each returning raw measurements for the page to judge:
//   heap   : operator new/delete calls at construction, during use and at destruction, vs one new per object
//   model  : allocate, deallocate, allocateBatch, deallocateBatch, owns and reset against an independent
//            shadow model of "free list first, then the watermark", with exhaustion and foreign pointers
//   writes : which bytes of the buffer the library writes (virgin blocks, returned blocks, reset)
//   const  : time per operation as the pool grows, with linear controls
//   stats  : the statistics against a shadow count, and the size of the pool with and without them
//   typed  : create<T>() forwarding, exhaustion, destroy(), and a constructor that throws
//   align  : stride, alignment, spacing and ownership of every block, for many block sizes and alignments
//   move   : move construction, move assignment and self-move, with the heap counted
//
// The library asserts its preconditions and a failed assert aborts the module, so nothing here ever breaks one:
// block sizes are at least sizeof(void*), alignments are powers of two, and nothing is freed twice.
#include <emscripten/emscripten.h>

#include <PoolPro/Pool.h>

#include "../../bench/harness.hpp"

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <new>
#include <span>
#include <type_traits>
#include <utility>
#include <vector>

// ======================================================================
//  Allocation counting: replace the complete set of global new/delete.
//  (All forms are defined so none of the library's own versions get linked.)
// ======================================================================
namespace {
std::uint64_t g_allocs = 0;
std::uint64_t g_frees = 0;

void* alloc_plain(std::size_t n) {
    void* p = std::malloc(n != 0 ? n : 1);
    if (p == nullptr) throw std::bad_alloc();
    ++g_allocs;
    return p;
}
void* alloc_plain_nothrow(std::size_t n) noexcept {
    void* p = std::malloc(n != 0 ? n : 1);
    if (p != nullptr) ++g_allocs;
    return p;
}
void* alloc_aligned_nothrow(std::size_t n, std::size_t a) noexcept {
    if (a < sizeof(void*)) a = sizeof(void*);
    void* p = nullptr;
    if (posix_memalign(&p, a, n != 0 ? n : 1) != 0) return nullptr;
    ++g_allocs;
    return p;
}
void* alloc_aligned(std::size_t n, std::size_t a) {
    void* p = alloc_aligned_nothrow(n, a);
    if (p == nullptr) throw std::bad_alloc();
    return p;
}
void release(void* p) noexcept {
    if (p != nullptr) {
        ++g_frees;
        std::free(p);
    }
}
} // namespace

void* operator new(std::size_t n) { return alloc_plain(n); }
void* operator new[](std::size_t n) { return alloc_plain(n); }
void* operator new(std::size_t n, const std::nothrow_t&) noexcept { return alloc_plain_nothrow(n); }
void* operator new[](std::size_t n, const std::nothrow_t&) noexcept { return alloc_plain_nothrow(n); }
void* operator new(std::size_t n, std::align_val_t a) { return alloc_aligned(n, static_cast<std::size_t>(a)); }
void* operator new[](std::size_t n, std::align_val_t a) { return alloc_aligned(n, static_cast<std::size_t>(a)); }
void* operator new(std::size_t n, std::align_val_t a, const std::nothrow_t&) noexcept {
    return alloc_aligned_nothrow(n, static_cast<std::size_t>(a));
}
void* operator new[](std::size_t n, std::align_val_t a, const std::nothrow_t&) noexcept {
    return alloc_aligned_nothrow(n, static_cast<std::size_t>(a));
}
void operator delete(void* p) noexcept { release(p); }
void operator delete[](void* p) noexcept { release(p); }
void operator delete(void* p, std::size_t) noexcept { release(p); }
void operator delete[](void* p, std::size_t) noexcept { release(p); }
void operator delete(void* p, const std::nothrow_t&) noexcept { release(p); }
void operator delete[](void* p, const std::nothrow_t&) noexcept { release(p); }
void operator delete(void* p, std::align_val_t) noexcept { release(p); }
void operator delete[](void* p, std::align_val_t) noexcept { release(p); }
void operator delete(void* p, std::size_t, std::align_val_t) noexcept { release(p); }
void operator delete[](void* p, std::size_t, std::align_val_t) noexcept { release(p); }
void operator delete(void* p, std::align_val_t, const std::nothrow_t&) noexcept { release(p); }
void operator delete[](void* p, std::align_val_t, const std::nothrow_t&) noexcept { release(p); }

namespace {

using PB = PoolPro::Pool<false>;
using PS = PoolPro::Pool<true>;

// A keep-alive: stops the optimizer from discarding a result it cannot see being used.
[[maybe_unused]] std::uint64_t g_sink = 0;

// A fresh pool hands out block 0 first. Allocate once to learn the buffer address, then reset(): that restores the
// fresh state exactly (and clears the statistics), so the pool is as if never touched.
template <class Pool> std::byte* learn_base(Pool& pool) {
    void* first = pool.allocate();
    pool.reset();
    return static_cast<std::byte*>(first);
}

// Something that is not a block of any pool here.
char g_foreign[64];

// ======================================================================
//  heap
// ======================================================================
double g_heap[8] = {};

struct Particle {
    int id;
    [[maybe_unused]] static inline int live = 0;
    explicit Particle(int i) : id{i} { ++live; }
    Particle(const Particle&) = delete;
    ~Particle() { --live; }
};

constexpr std::size_t kHeapBlocks = 4096;
constexpr std::size_t kHeapBlockSize = 32;

// workload 0: allocate() until the pool is full and then keep asking, give everything back in a random order, three rounds
//          1: allocateBatch() / deallocateBatch() in chunks of 64, reset() between rounds
//          2: create<Particle>() until full, destroy() in a random order, then reset()
// impl 0: Pool<false>   1: Pool<true>   2: one operator new / delete per object
template <class Pool> int heap_pool(int workload, std::uint64_t seed, std::uint64_t& ok) {
    std::vector<void*> held; // the test's own bookkeeping, made before anything is counted
    held.reserve(kHeapBlocks + 64);
    std::vector<Particle*> objs;
    objs.reserve(kHeapBlocks);
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    int refused = 0;
    {
        Pool pool(kHeapBlockSize, kHeapBlocks);
        g_heap[0] = static_cast<double>(g_allocs - a0);
        g_heap[1] = static_cast<double>(g_frees - f0);
        const std::uint64_t a1 = g_allocs, f1 = g_frees;
        bench::SplitMix64 rng{seed};
        auto shuffle_out = [&](auto& v, auto&& give) {
            while (!v.empty()) {
                const std::size_t k = rng.next() % v.size();
                give(v[k]);
                v[k] = v.back();
                v.pop_back();
            }
        };
        if (workload == 0) {
            for (int round = 0; round < 3; ++round) {
                while (void* p = pool.allocate()) {
                    held.push_back(p);
                    ++ok;
                }
                for (int i = 0; i < 1000; ++i) {
                    if (pool.allocate() == nullptr) ++refused;
                }
                shuffle_out(held, [&](void* p) { pool.deallocate(p); });
            }
        } else if (workload == 1) {
            std::array<void*, 64> chunk{};
            for (int round = 0; round < 6; ++round) {
                for (;;) {
                    const std::size_t got = pool.allocateBatch(std::span<void*>(chunk.data(), chunk.size()));
                    for (std::size_t k = 0; k < got; ++k) held.push_back(chunk[k]);
                    ok += got;
                    if (got < chunk.size()) {
                        refused += static_cast<int>(chunk.size() - got);
                        break;
                    }
                }
                // give back about two thirds in random chunks, then take them again
                for (std::size_t n = held.size() * 2 / 3; n > 0;) {
                    const std::size_t take = std::min<std::size_t>(n, 1 + rng.next() % chunk.size());
                    for (std::size_t k = 0; k < take; ++k) {
                        const std::size_t at = rng.next() % held.size();
                        chunk[k] = held[at];
                        held[at] = held.back();
                        held.pop_back();
                    }
                    pool.deallocateBatch(std::span<void*>(chunk.data(), take));
                    n -= take;
                }
                const std::size_t got = pool.allocateBatch(std::span<void*>(chunk.data(), 40));
                for (std::size_t k = 0; k < got; ++k) held.push_back(chunk[k]);
                ok += got;
                if (round % 2 == 1) {
                    pool.reset();
                    held.clear();
                }
            }
        } else {
            for (int round = 0; round < 3; ++round) {
                for (;;) {
                    Particle* p = pool.template create<Particle>(static_cast<int>(objs.size()));
                    if (p == nullptr) break;
                    objs.push_back(p);
                    ++ok;
                }
                for (int i = 0; i < 1000; ++i) {
                    if (pool.template create<Particle>(i) == nullptr) ++refused;
                }
                shuffle_out(objs, [&](Particle* p) { pool.destroy(p); });
            }
            pool.reset();
        }
        g_heap[2] = static_cast<double>(g_allocs - a1);
        g_heap[3] = static_cast<double>(g_frees - f1);
    }
    g_heap[6] = static_cast<double>(g_frees - f0);
    g_heap[7] = static_cast<double>(g_allocs - a0);
    return refused;
}

// What a pool replaces: one operator new and one operator delete per object, kept in a pre-sized vector.
void heap_baseline(std::uint64_t seed, std::uint64_t& ok) {
    std::vector<Particle*> objs;
    objs.reserve(kHeapBlocks);
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    g_heap[0] = 0;
    g_heap[1] = 0;
    bench::SplitMix64 rng{seed};
    for (int round = 0; round < 3; ++round) {
        for (std::size_t i = 0; i < kHeapBlocks; ++i) {
            objs.push_back(new Particle(static_cast<int>(i)));
            ++ok;
        }
        while (!objs.empty()) {
            const std::size_t k = rng.next() % objs.size();
            delete objs[k];
            objs[k] = objs.back();
            objs.pop_back();
        }
    }
    g_heap[2] = static_cast<double>(g_allocs - a0);
    g_heap[3] = static_cast<double>(g_frees - f0);
    g_heap[6] = g_heap[3];
    g_heap[7] = g_heap[2];
}

// ======================================================================
//  model: the free list and the watermark, against a shadow written separately
// ======================================================================
double g_model[12] = {};

struct Shadow {
    int count;
    int watermark = 0;
    int used = 0;
    std::vector<int> freeStack; // the back is the most recently freed block
    std::vector<int> live;      // allocated blocks, in no particular order
    std::vector<int> pos;       // index into `live`, or -1
    explicit Shadow(int n) : count{n}, pos(static_cast<std::size_t>(n), -1) {
        freeStack.reserve(static_cast<std::size_t>(n));
        live.reserve(static_cast<std::size_t>(n));
    }
    // What the next allocation must return: the most recently freed block, else the next virgin one, else none (-1).
    int take(bool& fromList) {
        int i = -1;
        fromList = false;
        if (!freeStack.empty()) {
            i = freeStack.back();
            freeStack.pop_back();
            fromList = true;
        } else if (watermark < count) {
            i = watermark++;
        } else {
            return -1;
        }
        pos[static_cast<std::size_t>(i)] = static_cast<int>(live.size());
        live.push_back(i);
        ++used;
        return i;
    }
    void give(int i) {
        const int at = pos[static_cast<std::size_t>(i)];
        live[static_cast<std::size_t>(at)] = live.back();
        pos[static_cast<std::size_t>(live.back())] = at;
        live.pop_back();
        pos[static_cast<std::size_t>(i)] = -1;
        freeStack.push_back(i);
        --used;
    }
    void reset() {
        for (int i : live) pos[static_cast<std::size_t>(i)] = -1;
        live.clear();
        freeStack.clear();
        watermark = 0;
        used = 0;
    }
};

} // namespace

extern "C" {

// 3 = both new/delete and aligned new/delete are counted.
EMSCRIPTEN_KEEPALIVE
double verify_alloc_selftest() {
    static void* volatile sink = nullptr;
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    int* a = new int(1);
    sink = a;
    void* b = ::operator new(64, std::align_val_t{64});
    sink = b;
    (void)sink;
    const bool made = g_allocs - a0 == 2;
    delete a;
    ::operator delete(b, std::align_val_t{64});
    const bool freed = g_frees - f0 == 2;
    return (made ? 1 : 0) + (freed ? 2 : 0);
}

// ---------------------------------------------------------------- heap
// impl 0 Pool<false>, 1 Pool<true>, 2 operator new / delete per object; workload 0..2. Returns 1 if accepted.
EMSCRIPTEN_KEEPALIVE
int verify_heap_run(int impl, int workload) {
    if (impl < 0 || impl > 2 || workload < 0 || workload > 2) return 0;
    std::uint64_t ok = 0;
    int refused = 0;
    if (impl == 0) refused = heap_pool<PB>(workload, 11, ok);
    else if (impl == 1) refused = heap_pool<PS>(workload, 11, ok);
    else heap_baseline(11, ok);
    g_heap[4] = static_cast<double>(ok);      // successful allocations
    g_heap[5] = static_cast<double>(refused); // refused (nullptr, or fewer blocks than asked for)
    return 1;
}

// 0 allocations at construction  1 frees at construction  2 allocations during use  3 frees during use
// 4 successful operations  5 refused operations  6 frees up to and including destruction  7 allocations in total
EMSCRIPTEN_KEEPALIVE
double verify_heap_result(int i) { return (i >= 0 && i < 8) ? g_heap[i] : -1.0; }

// ---------------------------------------------------------------- model
// Random operations against the shadow model, which predicts the exact address of every block handed out.
// 0 steps run  1 differences (the run stops at the first)  2 first bad step (-1 none)  3 blocks served
// 4 requests refused or cut short  5 blocks that came off the free list  6 allocateBatch calls
// 7 of which returned fewer than asked  8 foreign pointers given to deallocate / deallocateBatch  9 reset() calls
// 10 owns() queries  11 most blocks allocated at once
EMSCRIPTEN_KEEPALIVE
int verify_model_run(int block_count, int block_size, int seed, int steps) {
    if (block_count < 1 || block_count > 100000 || block_size < static_cast<int>(sizeof(void*)) || block_size > 4096 || steps < 1 || steps > 2'000'000) return 0;
    for (double& g : g_model) g = 0;
    g_model[2] = -1;
    const std::size_t n = static_cast<std::size_t>(block_count);
    PB pool(static_cast<std::size_t>(block_size), n);
    const std::size_t stride = pool.blockStride();
    std::byte* base = learn_base(pool);
    auto at = [&](int i) { return base + static_cast<std::size_t>(i) * stride; };
    Shadow sh{block_count};
    bench::SplitMix64 rng{static_cast<std::uint64_t>(seed)};
    bool failed = false;
    auto bad = [&](int step) {
        if (!failed) {
            failed = true;
            g_model[1] = 1;
            g_model[2] = step;
        }
    };

    // Addresses that are not blocks: inside a block, past the end, null, and somewhere else entirely.
    auto foreign = [&]() -> void* {
        switch (rng.next() % 4) {
        case 0: return base + 1;
        case 1: return base + stride * n;
        case 2: return nullptr;
        default: return g_foreign;
        }
    };

    int step = 0;
    for (; step < steps && !failed; ++step) {
        const bool fill = (step / 1500) % 2 == 0; // alternate between filling the pool and draining it
        const std::uint64_t r = rng.next() % 100;
        const int wAlloc = fill ? 45 : 15;
        const int wBatch = 15;
        const int wFree = fill ? 10 : 40;
        const int wBatchFree = fill ? 5 : 15;
        if (rng.next() % 1000 == 0) {
            pool.reset();
            sh.reset();
            ++g_model[9];
        } else if (static_cast<int>(r) < wAlloc) {
            bool fromList = false;
            const int want = sh.take(fromList);
            void* p = pool.allocate();
            if (want < 0) {
                ++g_model[4];
                if (p != nullptr) bad(step);
            } else {
                ++g_model[3];
                if (fromList) ++g_model[5];
                if (p != at(want)) bad(step);
            }
        } else if (static_cast<int>(r) < wAlloc + wBatch) {
            const std::size_t ask = 1 + rng.next() % 16;
            std::array<void*, 16> out{};
            std::array<int, 16> want{};
            std::size_t expect = 0;
            for (; expect < ask; ++expect) {
                bool fromList = false;
                const int w = sh.take(fromList);
                if (w < 0) break;
                want[expect] = w;
                if (fromList) ++g_model[5];
            }
            const std::size_t got = pool.allocateBatch(std::span<void*>(out.data(), ask));
            ++g_model[6];
            g_model[3] += static_cast<double>(expect);
            if (expect < ask) {
                ++g_model[7];
                g_model[4] += static_cast<double>(ask - expect);
            }
            if (got != expect) bad(step);
            for (std::size_t k = 0; k < std::min(got, expect); ++k) {
                if (out[k] != at(want[k])) bad(step);
            }
        } else if (static_cast<int>(r) < wAlloc + wBatch + wFree) {
            if (!sh.live.empty()) {
                const int i = sh.live[rng.next() % sh.live.size()];
                pool.deallocate(at(i));
                sh.give(i);
            }
        } else if (static_cast<int>(r) < wAlloc + wBatch + wFree + wBatchFree) {
            // some live blocks in random order, with foreign pointers mixed in: those must be skipped
            struct Entry { void* ptr; int idx; };
            std::array<Entry, 24> list{};
            std::size_t total = 0;
            const std::size_t m = std::min<std::size_t>(sh.live.size(), 1 + rng.next() % 12);
            std::vector<int> pick = sh.live; // a copy, so the model can be updated in the order given to the library
            for (std::size_t k = 0; k < m; ++k) {
                const std::size_t j = k + rng.next() % (pick.size() - k);
                std::swap(pick[k], pick[j]);
                list[total++] = {at(pick[k]), pick[k]};
            }
            if (rng.next() % 3 == 0) {
                const std::size_t extra = 1 + rng.next() % 4;
                for (std::size_t k = 0; k < extra; ++k) {
                    list[total++] = {foreign(), -1};
                    ++g_model[8];
                }
            }
            for (std::size_t k = total; k > 1; --k) std::swap(list[k - 1], list[rng.next() % k]);
            std::array<void*, 24> ptrs{};
            for (std::size_t k = 0; k < total; ++k) ptrs[k] = list[k].ptr;
            if (total > 0) pool.deallocateBatch(std::span<void*>(ptrs.data(), total));
            for (std::size_t k = 0; k < total; ++k) {
                if (list[k].idx >= 0) sh.give(list[k].idx);
            }
        } else if (r < 85) {
            // a foreign pointer to deallocate(): ignored
            pool.deallocate(foreign());
            ++g_model[8];
        } else {
            // owns(): true for the start of any block (virgin, free or allocated), false for anything else
            ++g_model[10];
            bool want = false;
            const void* q = nullptr;
            switch (rng.next() % 5) {
            case 0:
            case 1:
            case 2: q = at(static_cast<int>(rng.next() % n)); want = true; break;
            case 3: q = at(static_cast<int>(rng.next() % n)) + 1 + rng.next() % (stride - 1); break;
            default: q = foreign(); break;
            }
            if (pool.owns(q) != want) bad(step);
        }
        if (pool.usedBlocks() != static_cast<std::size_t>(sh.used) || pool.freeBlocks() != n - static_cast<std::size_t>(sh.used) ||
            pool.totalBlocks() != n || pool.capacity() != stride * n) {
            bad(step);
        }
        g_model[11] = std::max(g_model[11], static_cast<double>(sh.used));
    }
    g_model[0] = step;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_model_result(int i) { return (i >= 0 && i < 12) ? g_model[i] : -1.0; }

// ---------------------------------------------------------------- writes
// Which bytes does the library write? The whole buffer is filled with 0xA5 and compared with a snapshot after each phase.
// (The library does not expose its buffer; the first block's address is its start, and the pool's own capacity() is its length.)
// 0 bytes in the buffer  1 bytes changed by allocate() / allocateBatch() from virgin memory  2 bytes changed inside the link
// word of released blocks  3 bytes changed anywhere else by releasing  4 bytes changed by taking blocks off the free list
// 5 bytes changed by reset()  6 bytes changed by taking every block again after reset()  7 size of the link word
// 8 blocks released  9 blocks taken from virgin memory
double g_writes[10] = {};

EMSCRIPTEN_KEEPALIVE
int verify_writes_run() {
    for (double& g : g_writes) g = 0;
    constexpr std::size_t kBlocks = 64;
    constexpr std::size_t kSize = 32;
    PB pool(kSize, kBlocks);
    const std::size_t stride = pool.blockStride();
    const std::size_t cap = pool.capacity();
    std::vector<std::uint8_t> snap(cap);
    auto* base = static_cast<std::byte*>(pool.allocate()); // block 0
    auto block = [&](std::size_t i) { return base + i * stride; };
    std::memset(base, 0xA5, cap);
    auto take_snapshot = [&] { std::memcpy(snap.data(), base, cap); };
    auto changed = [&](std::size_t lo, std::size_t hi) {
        std::size_t c = 0;
        for (std::size_t b = lo; b < hi; ++b) c += (static_cast<std::uint8_t>(base[b]) != snap[b]) ? 1 : 0;
        return c;
    };
    take_snapshot();
    g_writes[0] = static_cast<double>(cap);

    // A: blocks 1..19 one at a time, 20..39 in a batch, all from virgin memory
    for (int i = 0; i < 19; ++i) {
        if (pool.allocate() == nullptr) return 0;
    }
    std::array<void*, 20> chunk{};
    if (pool.allocateBatch(std::span<void*>(chunk.data(), chunk.size())) != chunk.size()) return 0;
    g_writes[1] = static_cast<double>(changed(0, cap));
    g_writes[9] = 40;

    // B: release block 5 on its own, then blocks 9, 12 and 30 in a batch
    constexpr std::size_t kReleased[4] = {5, 9, 12, 30};
    pool.deallocate(block(5));
    std::array<void*, 3> batch{block(9), block(12), block(30)};
    pool.deallocateBatch(std::span<void*>(batch.data(), batch.size()));
    std::size_t inWord = 0;
    for (std::size_t b : kReleased) inWord += changed(b * stride, b * stride + sizeof(void*));
    g_writes[2] = static_cast<double>(inWord);
    g_writes[3] = static_cast<double>(changed(0, cap) - inWord);
    g_writes[7] = static_cast<double>(sizeof(void*));
    g_writes[8] = 4;
    take_snapshot();

    // C: take the four back; nothing may be written (the free list is only read)
    for (int i = 0; i < 4; ++i) {
        if (pool.allocate() == nullptr) return 0;
    }
    g_writes[4] = static_cast<double>(changed(0, cap));

    // D: reset(), then take every block again
    pool.reset();
    g_writes[5] = static_cast<double>(changed(0, cap));
    std::array<void*, kBlocks> all{};
    if (pool.allocateBatch(std::span<void*>(all.data(), all.size())) != kBlocks) return 0;
    g_writes[6] = static_cast<double>(changed(0, cap));
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_writes_result(int i) { return (i >= 0 && i < 10) ? g_writes[i] : -1.0; }

// ---------------------------------------------------------------- const
// Time per operation as the pool grows. kind 0: allocate / deallocate of 64 blocks over and over in a pool of `blocks` blocks
// (the other blocks stay allocated, so the working set is the same at every size); 1: reset() followed by one allocate();
// 2 (control): a first-fit scan over a flag per block, in the same situation as kind 0;
// 3 (control): a reset() that links every block into a free list again, as a pool that prepares all its blocks does.
// Results: 0 ns per operation  1 operations made  2 blocks in the structure
double g_const[3] = {};

namespace {
constexpr std::size_t kHot = 64;
constexpr std::size_t kCtlBlock = 16;

struct ScanPool {
    std::vector<std::uint8_t> used;
    std::vector<std::byte> mem;
    explicit ScanPool(std::size_t n) : used(n, 0), mem(n * kCtlBlock) {}
    void* allocate() {
        for (std::size_t i = 0; i < used.size(); ++i) {
            if (used[i] == 0) {
                used[i] = 1;
                return &mem[i * kCtlBlock];
            }
        }
        return nullptr;
    }
    void release(void* p) { used[static_cast<std::size_t>(static_cast<std::byte*>(p) - mem.data()) / kCtlBlock] = 0; }
};

struct RelinkPool {
    struct Node { Node* next; };
    std::vector<std::byte> mem;
    Node* head = nullptr;
    std::size_t n;
    explicit RelinkPool(std::size_t blocks) : mem(blocks * kCtlBlock), n{blocks} { reset(); }
    void reset() {
        head = nullptr;
        for (std::size_t i = n; i > 0; --i) {
            auto* node = reinterpret_cast<Node*>(&mem[(i - 1) * kCtlBlock]);
            node->next = head;
            head = node;
        }
    }
    void* allocate() {
        Node* node = head;
        if (node != nullptr) head = node->next;
        return node;
    }
};
} // namespace

EMSCRIPTEN_KEEPALIVE
int verify_const_run(int kind, int blocks, int total) {
    if (kind < 0 || kind > 3 || blocks < 256 || blocks > 2'000'000 || total < 1000 || total > 20'000'000) return 0;
    const std::size_t n = static_cast<std::size_t>(blocks);
    g_const[2] = static_cast<double>(blocks);
    double t0 = 0.0, t1 = 0.0;
    std::uint64_t made = 0;
    if (kind == 0) {
        PB pool(kCtlBlock, n);
        std::vector<void*> all(n);
        if (pool.allocateBatch(std::span<void*>(all.data(), n)) != n) return 0;
        std::array<void*, kHot> hot{};
        pool.deallocateBatch(std::span<void*>(all.data() + (n - kHot), kHot));
        const int reps = std::max(1, total / static_cast<int>(2 * kHot));
        t0 = bench::now_ms();
        for (int rep = 0; rep < reps; ++rep) {
            for (std::size_t i = 0; i < kHot; ++i) hot[i] = pool.allocate();
            for (std::size_t i = 0; i < kHot; ++i) pool.deallocate(hot[i]);
        }
        t1 = bench::now_ms();
        made = static_cast<std::uint64_t>(reps) * 2 * kHot;
        g_sink += reinterpret_cast<std::uintptr_t>(hot[0]);
    } else if (kind == 1) {
        PB pool(kCtlBlock, n);
        std::uintptr_t acc = 0;
        t0 = bench::now_ms();
        for (int i = 0; i < total; ++i) {
            pool.reset();
            asm volatile("" : : "r"(&pool) : "memory"); // the optimizer must not fold reset() + allocate() into one constant
            acc += reinterpret_cast<std::uintptr_t>(pool.allocate());
            asm volatile("" : : "r"(&pool) : "memory");
        }
        t1 = bench::now_ms();
        made = static_cast<std::uint64_t>(total);
        g_sink += acc;
    } else if (kind == 2) {
        ScanPool pool(n);
        std::vector<void*> all(n);
        for (std::size_t i = 0; i < n; ++i) all[i] = pool.allocate();
        for (std::size_t i = n - kHot; i < n; ++i) pool.release(all[i]);
        std::array<void*, kHot> hot{};
        const int reps = std::max(1, total / static_cast<int>(2 * kHot));
        t0 = bench::now_ms();
        for (int rep = 0; rep < reps; ++rep) {
            for (std::size_t i = 0; i < kHot; ++i) hot[i] = pool.allocate();
            for (std::size_t i = 0; i < kHot; ++i) pool.release(hot[i]);
        }
        t1 = bench::now_ms();
        made = static_cast<std::uint64_t>(reps) * 2 * kHot;
        g_sink += reinterpret_cast<std::uintptr_t>(hot[0]);
    } else {
        RelinkPool pool(n);
        std::uintptr_t acc = 0;
        t0 = bench::now_ms();
        for (int i = 0; i < total; ++i) {
            pool.reset();
            asm volatile("" : : "r"(&pool) : "memory"); // the optimizer must not fold reset() + allocate() into one constant
            acc += reinterpret_cast<std::uintptr_t>(pool.allocate());
            asm volatile("" : : "r"(&pool) : "memory");
        }
        t1 = bench::now_ms();
        made = static_cast<std::uint64_t>(total);
        g_sink += acc;
    }
    g_const[0] = (t1 - t0) * 1e6 / static_cast<double>(made);
    g_const[1] = static_cast<double>(made);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_const_result(int i) { return (i >= 0 && i < 3) ? g_const[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE
double verify_const_resolution_ns() { return bench::timer_resolution_ns(); }

// ---------------------------------------------------------------- stats
// Random operations on Pool<true> against shadow counters. After every step the four counters, usedBlocks() and freeBlocks() are compared.
// 0 steps run  1 differences (the run stops at the first)  2 first bad step (-1 none)  3 blocks served
// 4 blocks refused or cut short  5 highest peakUsed_ seen  6 totalAllocated_ at the end  7 deallocations_ at the end
double g_stats[10] = {};

EMSCRIPTEN_KEEPALIVE
int verify_stats_run(int seed, int steps) {
    if (steps < 1 || steps > 1'000'000) return 0;
    for (double& g : g_stats) g = 0;
    g_stats[2] = -1;
    constexpr std::size_t kBlocks = 1000;
    PS pool(16, kBlocks);
    bench::SplitMix64 rng{static_cast<std::uint64_t>(seed)};
    std::vector<void*> live;
    live.reserve(kBlocks);
    std::size_t total = 0, peak = 0, deallocs = 0;
    bool failed = false;
    int step = 0;
    for (; step < steps && !failed; ++step) {
        const bool fill = (step / 1200) % 2 == 0;
        const int r = static_cast<int>(rng.next() % 100);
        if (rng.next() % 1500 == 0) {
            pool.reset();
            live.clear();
            total = peak = deallocs = 0;
        } else if (r < (fill ? 45 : 15)) {
            void* p = pool.allocate();
            if (p != nullptr) {
                live.push_back(p);
                ++total;
                peak = std::max(peak, live.size());
                ++g_stats[3];
            } else {
                ++g_stats[4];
            }
        } else if (r < (fill ? 60 : 30)) {
            const std::size_t ask = 1 + rng.next() % 32;
            std::array<void*, 32> out{};
            const std::size_t got = pool.allocateBatch(std::span<void*>(out.data(), ask));
            for (std::size_t k = 0; k < got; ++k) live.push_back(out[k]);
            total += got;
            peak = std::max(peak, live.size());
            g_stats[3] += static_cast<double>(got);
            g_stats[4] += static_cast<double>(ask - got);
        } else if (r < (fill ? 70 : 65)) {
            if (!live.empty()) {
                const std::size_t k = rng.next() % live.size();
                pool.deallocate(live[k]);
                live[k] = live.back();
                live.pop_back();
                ++deallocs;
            }
        } else if (r < (fill ? 78 : 85)) {
            const std::size_t m = std::min<std::size_t>(live.size(), 1 + rng.next() % 24);
            std::array<void*, 28> list{};
            std::size_t cnt = 0;
            for (std::size_t k = 0; k < m; ++k) {
                const std::size_t j = rng.next() % live.size();
                list[cnt++] = live[j];
                live[j] = live.back();
                live.pop_back();
            }
            deallocs += cnt;
            if (rng.next() % 2 == 0) { // foreign pointers are skipped and not counted
                list[cnt++] = nullptr;
                list[cnt++] = g_foreign;
            }
            if (cnt > 0) pool.deallocateBatch(std::span<void*>(list.data(), cnt));
        } else if (r < 92) {
            // a foreign pointer to deallocate(): ignored, and not counted
            const std::uint64_t pick = rng.next() % 3;
            void* q = pick == 0 ? nullptr : pick == 1 ? static_cast<void*>(g_foreign) : (live.empty() ? nullptr : static_cast<void*>(static_cast<std::byte*>(live[0]) + 1));
            pool.deallocate(q);
        } else {
            // statistics are read, not changed
            g_sink += pool.getStats().peakUsed_;
        }
        const auto& s = pool.getStats();
        if (s.totalAllocated_ != total || s.allocations_ != total || s.peakUsed_ != peak || s.deallocations_ != deallocs ||
            pool.usedBlocks() != live.size() || pool.freeBlocks() != kBlocks - live.size()) {
            failed = true;
            g_stats[1] = 1;
            g_stats[2] = step;
        }
        g_stats[5] = std::max(g_stats[5], static_cast<double>(peak));
    }
    g_stats[0] = step;
    g_stats[6] = static_cast<double>(total);
    g_stats[7] = static_cast<double>(deallocs);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_stats_result(int i) { return (i >= 0 && i < 10) ? g_stats[i] : -1.0; }

namespace {
template <class T> concept HasStats = requires(const T& p) { p.getStats(); };

// The pool's data members, declared again in the same order and with the same types as the library's private ones.
struct Members {
    std::size_t blockSize, stride, blockCount, alignment;
    std::byte* memory;
    std::byte* memoryEnd;
    void* freeList;
    std::size_t watermark, freeBlockCount;
    bool strideIsPow2;
    std::size_t strideMask;
};
} // namespace

// Sizes, in bytes. 0 sizeof(Pool<false>)  1 sizeof(Pool<true>)  2 sizeof(Pool<true>::Stats)  3 sizeof of the data
// members of Pool<false> declared alone  4 getStats() callable on Pool<true> (1/0)  5 callable on Pool<false> (1/0)
// 6 sizeof(size_t)
EMSCRIPTEN_KEEPALIVE
double verify_layout(int i) {
    switch (i) {
    case 0: return static_cast<double>(sizeof(PB));
    case 1: return static_cast<double>(sizeof(PS));
    case 2: return static_cast<double>(sizeof(PS::Stats));
    case 3: return static_cast<double>(sizeof(Members));
    case 4: return HasStats<PS> ? 1 : 0;
    case 5: return HasStats<PB> ? 1 : 0;
    case 6: return static_cast<double>(sizeof(std::size_t));
    default: return -1.0;
    }
}

// ---------------------------------------------------------------- typed
namespace {
struct Tracked {
    static inline int copies = 0, moves = 0;
    Tracked() = default;
    Tracked(const Tracked&) { ++copies; }
    Tracked(Tracked&&) noexcept { ++moves; }
};
struct Holder {
    static inline int dtors = 0;
    Tracked t;
    explicit Holder(const Tracked& x) : t(x) {}
    explicit Holder(Tracked&& x) : t(std::move(x)) {}
    ~Holder() { ++dtors; }
};
struct Pair {
    static inline int ctors = 0;
    int a;
    double b;
    Pair(int x, double y) : a{x}, b{y} { ++ctors; }
};
struct alignas(64) Wide {
    unsigned char bytes[64];
    Wide() : bytes{} {}
};
struct Bomb {
    static inline int dtors = 0;
    static inline const void* at = nullptr;
    char pad[16];
    explicit Bomb(int) {
        at = this;
        throw 1; // a constructor that fails
    }
    ~Bomb() { ++dtors; }
};
} // namespace

// Results (verify_typed_result):
//  0 copies for an lvalue argument  1 moves for it  2 copies for an rvalue  3 moves for it  4 constructors run by create<Pair>(1, 2.5)
//  5 a  6 b * 10  7 create<T>() on a full pool returned nullptr (1/0)  8 constructors run by it  9 destructors run by destroy()
//  10 used before destroy()  11 used after  12 the destroyed block was the next one handed out (1/0)
//  13 an alignas(64) type landed on a 64-byte boundary (1/0)  14 destructors run by destroy() of a null or foreign pointer
//  15 usedBlocks() changed by it (1/0)
double g_typed[16] = {};

EMSCRIPTEN_KEEPALIVE
int verify_typed_run() {
    for (double& g : g_typed) g = -1;
    PB pool(32, 4);
    Tracked lv;
    Tracked::copies = Tracked::moves = 0;
    Holder* h1 = pool.create<Holder>(lv);
    g_typed[0] = Tracked::copies;
    g_typed[1] = Tracked::moves;
    Tracked::copies = Tracked::moves = 0;
    Tracked rv;
    Holder* h2 = pool.create<Holder>(std::move(rv));
    g_typed[2] = Tracked::copies;
    g_typed[3] = Tracked::moves;
    Pair::ctors = 0;
    Pair* p = pool.create<Pair>(1, 2.5);
    g_typed[4] = Pair::ctors;
    g_typed[5] = p ? p->a : -1;
    g_typed[6] = p ? static_cast<int>(p->b * 10 + 0.5) : -1;
    Pair* p2 = pool.create<Pair>(3, 4.0); // the fourth and last block
    const int ctorsBefore = Pair::ctors;
    Pair* none = pool.create<Pair>(5, 6.0); // the pool is full
    g_typed[7] = none == nullptr ? 1 : 0;
    g_typed[8] = Pair::ctors - ctorsBefore;
    if (h1 == nullptr || h2 == nullptr || p == nullptr || p2 == nullptr) return 0;

    Holder::dtors = 0;
    g_typed[10] = static_cast<double>(pool.usedBlocks());
    pool.destroy(h1);
    g_typed[9] = Holder::dtors;
    g_typed[11] = static_cast<double>(pool.usedBlocks());
    void* again = pool.allocate();
    g_typed[12] = again == static_cast<void*>(h1) ? 1 : 0;
    pool.deallocate(again);

    {
        // destroy() of something that is not the pool's: nothing is destroyed and nothing is freed
        Holder local(lv);
        const int before = Holder::dtors;
        const std::size_t used = pool.usedBlocks();
        pool.destroy(&local);
        pool.destroy(static_cast<Holder*>(nullptr));
        g_typed[14] = Holder::dtors - before;
        g_typed[15] = pool.usedBlocks() != used ? 1 : 0;
    }
    pool.destroy(h2);
    pool.deallocate(p);
    pool.deallocate(p2);

    PB wide(64, 4, 64);
    Wide* w1 = wide.create<Wide>();
    Wide* w2 = wide.create<Wide>();
    g_typed[13] = (w1 && w2 && reinterpret_cast<std::uintptr_t>(w1) % 64 == 0 && reinterpret_cast<std::uintptr_t>(w2) % 64 == 0) ? 1 : 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_typed_result(int i) { return (i >= 0 && i < 16) ? g_typed[i] : -1.0; }

// A constructor that throws inside create(), on Pool<true>. Results (verify_throw_result):
//  0 the exception reached the caller (1/0)  1 destructors run  2 used before  3 used after  4 free before  5 free after
//  6 allocations_ before  7 after  8 deallocations_ before  9 after  10 the next allocate() returned that very block (1/0)
//  11 blocks lost after 100 throwing constructors in a pool of 2  12 totalAllocated_ before  13 after
double g_throw[14] = {};

EMSCRIPTEN_KEEPALIVE
int verify_throw_run() {
    for (double& g : g_throw) g = -1;
    PS pool(16, 4);
    Pair* keep = pool.create<Pair>(1, 1.0);
    if (keep == nullptr) return 0;
    Bomb::dtors = 0;
    Bomb::at = nullptr;
    g_throw[2] = static_cast<double>(pool.usedBlocks());
    g_throw[4] = static_cast<double>(pool.freeBlocks());
    g_throw[6] = static_cast<double>(pool.getStats().allocations_);
    g_throw[8] = static_cast<double>(pool.getStats().deallocations_);
    g_throw[12] = static_cast<double>(pool.getStats().totalAllocated_);
    bool threw = false;
    try {
        Bomb* b = pool.create<Bomb>(0);
        g_sink += reinterpret_cast<std::uintptr_t>(b);
    } catch (int) {
        threw = true;
    }
    g_throw[0] = threw ? 1 : 0;
    g_throw[1] = Bomb::dtors;
    g_throw[3] = static_cast<double>(pool.usedBlocks());
    g_throw[5] = static_cast<double>(pool.freeBlocks());
    g_throw[7] = static_cast<double>(pool.getStats().allocations_);
    g_throw[9] = static_cast<double>(pool.getStats().deallocations_);
    g_throw[13] = static_cast<double>(pool.getStats().totalAllocated_);
    void* next = pool.allocate();
    g_throw[10] = (next != nullptr && next == Bomb::at) ? 1 : 0;
    pool.deallocate(next);
    pool.deallocate(keep);

    PS small(16, 2);
    for (int i = 0; i < 100; ++i) {
        try {
            Bomb* b = small.create<Bomb>(0);
            g_sink += reinterpret_cast<std::uintptr_t>(b);
        } catch (int) {
        }
    }
    int got = 0;
    while (got < 4 && small.allocate() != nullptr) ++got;
    g_throw[11] = 2 - got;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_throw_result(int i) { return (i >= 0 && i < 14) ? g_throw[i] : -1.0; }

// ---------------------------------------------------------------- align
// Many pools with random block sizes and counts at one alignment. Every block is taken with allocateBatch(), filled with its own
// byte pattern, and the whole pool is checked afterwards. Results:
//  0 blocks checked  1 misaligned  2 blocks not exactly one stride after the previous one, or a stride that is not blockSize
//  rounded up to the alignment  3 blocks whose contents were changed by a neighbour  4 owns() answers that were wrong
//  5 capacity() that was not stride * count  6 pools whose alignment was larger than their block size  7 the alignment
double g_align[8] = {};

EMSCRIPTEN_KEEPALIVE
int verify_align_run(int alignment, int seed, int configs) {
    if (alignment < 1 || alignment > 4096 || (alignment & (alignment - 1)) != 0 || configs < 1 || configs > 10000) return 0;
    for (double& g : g_align) g = 0;
    g_align[7] = alignment;
    const std::size_t al = static_cast<std::size_t>(alignment);
    bench::SplitMix64 rng{static_cast<std::uint64_t>(seed)};
    for (int c = 0; c < configs; ++c) {
        const std::size_t bs = (c % 3 == 0) ? sizeof(void*) + rng.next() % 13 : sizeof(void*) + rng.next() % 300;
        const std::size_t count = 1 + rng.next() % 40;
        PB pool(bs, count, al);
        // An alignment below that of a pointer is raised to it: every free block holds a pointer.
        const std::size_t eal = al < alignof(void*) ? alignof(void*) : al;
        const std::size_t want = (bs + eal - 1) / eal * eal;
        if (eal > bs) ++g_align[6];
        if (pool.blockStride() != want) ++g_align[2];
        if (pool.capacity() != want * count) ++g_align[5];
        std::vector<void*> blocks(count);
        const std::size_t got = pool.allocateBatch(std::span<void*>(blocks.data(), count));
        if (got != count) {
            ++g_align[2];
            continue;
        }
        for (std::size_t k = 0; k < count; ++k) {
            auto* p = static_cast<std::byte*>(blocks[k]);
            ++g_align[0];
            if (reinterpret_cast<std::uintptr_t>(p) % eal != 0) ++g_align[1];
            if (k > 0 && p - static_cast<std::byte*>(blocks[k - 1]) != static_cast<std::ptrdiff_t>(want)) ++g_align[2];
            std::memset(p, static_cast<int>(k + 1), bs);
        }
        for (std::size_t k = 0; k < count; ++k) {
            const auto* p = static_cast<const std::uint8_t*>(blocks[k]);
            bool intact = true;
            for (std::size_t b = 0; b < bs; ++b) intact = intact && p[b] == static_cast<std::uint8_t>(k + 1);
            if (!intact) ++g_align[3];
            const auto* q = static_cast<const std::byte*>(blocks[k]);
            if (!pool.owns(q)) ++g_align[4];
            if (pool.owns(q + 1)) ++g_align[4];
            if (pool.owns(q + want - 1)) ++g_align[4];
        }
        const auto* first = static_cast<const std::byte*>(blocks[0]);
        if (pool.owns(first + want * count)) ++g_align[4];                                  // one past the end
        if (pool.owns(reinterpret_cast<const void*>(reinterpret_cast<std::uintptr_t>(first) - want))) ++g_align[4]; // one block before the start
        if (pool.owns(nullptr)) ++g_align[4];
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_align_result(int i) { return (i >= 0 && i < 8) ? g_align[i] : -1.0; }

// ---------------------------------------------------------------- move
// A pool with 3 blocks allocated (and 2 freed, so a free list exists) is moved into a new one, then move-assigned over another
// pool, then assigned to itself. Results (verify_move_result):
//  0 source capacity  1 source totalBlocks  2 source usedBlocks  3 source allocate() returned nullptr (1/0)  4 source still owns a block (1/0)
//  5 destination capacity  6 destination totalBlocks  7 destination usedBlocks  8 destination allocations_  9 destination owns the block (1/0)
//  10 the destination's next allocate() returned the most recently freed block (1/0)  11 operator new + delete calls made by the move
//  12 operator delete calls made by the move assignment  13 operator new calls made by it  14 self-assignment left the pool unchanged (1/0)
//  15 a moved-from pool took a new pool by assignment and could allocate (1/0)  16 operator new calls in total  17 operator delete calls in total
double g_move[20] = {};

EMSCRIPTEN_KEEPALIVE
int verify_move_run() {
    for (double& g : g_move) g = -1;
    const std::uint64_t a_start = g_allocs, f_start = g_frees;
    {
        void* ptrs[5] = {};
        PS a(32, 100, 16);
        for (void*& p : ptrs) p = a.allocate();
        a.deallocate(ptrs[1]);
        a.deallocate(ptrs[3]); // the free list now holds 3, then 1
        const std::uint64_t n0 = g_allocs, d0 = g_frees;
        PS b(std::move(a));
        g_move[11] = static_cast<double>((g_allocs - n0) + (g_frees - d0));
        g_move[0] = static_cast<double>(a.capacity());
        g_move[1] = static_cast<double>(a.totalBlocks());
        g_move[2] = static_cast<double>(a.usedBlocks());
        g_move[3] = a.allocate() == nullptr ? 1 : 0;
        g_move[4] = a.owns(ptrs[0]) ? 1 : 0;
        g_move[5] = static_cast<double>(b.capacity());
        g_move[6] = static_cast<double>(b.totalBlocks());
        g_move[7] = static_cast<double>(b.usedBlocks());
        g_move[8] = static_cast<double>(b.getStats().allocations_);
        g_move[9] = b.owns(ptrs[0]) ? 1 : 0;
        void* next = b.allocate();
        g_move[10] = next == ptrs[3] ? 1 : 0;
        b.deallocate(next);

        PS c(64, 10, 8);
        const std::uint64_t n1 = g_allocs, f1 = g_frees;
        c = std::move(b);
        g_move[12] = static_cast<double>(g_frees - f1);
        g_move[13] = static_cast<double>(g_allocs - n1);

        PS& alias = c;
        c = std::move(alias);
        g_move[14] = (c.capacity() == 3200 && c.usedBlocks() == 3 && c.owns(ptrs[0])) ? 1 : 0;

        b = PS(16, 8, 8);
        void* again = b.allocate();
        g_move[15] = (again != nullptr && b.capacity() == 128) ? 1 : 0;
    }
    g_move[16] = static_cast<double>(g_allocs - a_start);
    g_move[17] = static_cast<double>(g_frees - f_start);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_move_result(int i) { return (i >= 0 && i < 20) ? g_move[i] : -1.0; }

} // extern "C"
