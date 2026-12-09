// Verification module for ArenaAllocator's README claims. Built with C++ exceptions enabled (needed to
// make a constructor throw inside create()) and with every global operator new/delete replaced by a
// counting version (needed to count heap allocations).
//
// Checks, each returning raw measurements for the page to judge:
//   heap   : operator new/delete calls at construction, during use and at destruction, vs one new per object
//   bounds : every allocate() against an independent modulo-based shadow model, including exact fits,
//            one byte too many and requests near SIZE_MAX
//   const  : time per allocation as the arena grows, with a linear-scan allocator as a control
//   frames : nested frames, reset() and ArenaScope (also while an exception unwinds) against a shadow stack
//   stats  : the statistics against a shadow count, and the size of the arena with and without them
//   typed  : create<T>() forwarding, out-of-space, destroy(), and a constructor that throws
//   align  : alignment, non-overlap and padding of every allocation, for several base alignments
//   move   : move construction, move assignment and self-move, with the heap counted
//
// The library asserts its preconditions and a failed assert aborts the module, so nothing here ever
// breaks one: alignments are powers of two no larger than the base alignment, at most eight frames.
#include <emscripten/emscripten.h>

#include <ArenaPro/Arena.h>
#include <ArenaPro/ArenaScope.h>

#include "../../bench/harness.hpp"

#include <array>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <new>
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

using AP = ArenaPro::Arena<false>;
using AS = ArenaPro::Arena<true>;

// Base alignment given to every arena here. Not the library's default: on Emscripten alignof(std::max_align_t) is 8,
// and the workloads ask for alignments up to 16.
constexpr std::size_t kMaxAlign = 16;

// A byte-for-byte keep-alive: stops the optimizer from discarding a result it cannot see being used.
[[maybe_unused]] std::uint64_t g_sink = 0;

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

// workload 0: mixed allocations until the arena is full, then more requests that all fail
//          1: frames opened, filled and closed, and reset() between rounds
//          2: create<Particle>() and destroy(), then reset()
// impl 0: Arena<false>   1: Arena<true>   2: one operator new / delete per object
template <class Arena>
int heap_arena(int workload, std::uint64_t seed, std::uint64_t& ok) {
    constexpr std::size_t kCap = 256 * 1024;
    std::vector<Particle*> objs; // the test's own bookkeeping, made before anything is counted
    objs.reserve(1000);
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    int fails = 0;
    {
        Arena arena(kCap, kMaxAlign);
        g_heap[0] = static_cast<double>(g_allocs - a0);
        g_heap[1] = static_cast<double>(g_frees - f0);
        const std::uint64_t a1 = g_allocs, f1 = g_frees;
        bench::SplitMix64 rng{seed};
        if (workload == 0) {
            for (int i = 0; i < 400000; ++i) {
                const std::size_t size = 1 + rng.next() % 256;
                const std::size_t align = std::size_t{1} << (rng.next() % 5);
                std::byte* p = arena.allocate(size, align);
                if (p) { ++ok; g_sink += reinterpret_cast<std::uintptr_t>(p) & 1; } else ++fails;
            }
        } else if (workload == 1) {
            for (int round = 0; round < 2000; ++round) {
                const int frames = 1 + static_cast<int>(rng.next() % 8);
                for (int f = 0; f < frames; ++f) {
                    arena.beginFrame();
                    for (int i = 0; i < 16; ++i) {
                        std::byte* p = arena.allocate(1 + rng.next() % 64, std::size_t{1} << (rng.next() % 5));
                        if (p) ++ok; else ++fails;
                    }
                }
                for (int f = 0; f < frames; ++f) arena.endFrame();
                if (round % 100 == 99) arena.reset();
            }
        } else {
            for (int round = 0; round < 20; ++round) {
                objs.clear();
                for (int i = 0; i < 1000; ++i) {
                    Particle* p = arena.template create<Particle>(i);
                    if (p) { objs.push_back(p); ++ok; } else ++fails;
                }
                for (Particle* p : objs) arena.destroy(p);
                arena.reset();
            }
        }
        g_heap[2] = static_cast<double>(g_allocs - a1);
        g_heap[3] = static_cast<double>(g_frees - f1);
    }
    g_heap[6] = static_cast<double>(g_frees - f0); // frees once the arena is gone (includes any during)
    g_heap[7] = static_cast<double>(g_allocs - a0);
    return fails;
}

void heap_baseline(int workload, std::uint64_t seed, std::uint64_t& ok) {
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    bench::SplitMix64 rng{seed};
    std::vector<void*> live;
    live.reserve(400000);
    const std::uint64_t a1 = g_allocs, f1 = g_frees;
    if (workload == 0) {
        for (int i = 0; i < 4000; ++i) { live.push_back(::operator new(1 + rng.next() % 256)); ++ok; }
    } else if (workload == 1) {
        for (int round = 0; round < 2000; ++round) {
            for (int i = 0; i < 16; ++i) { live.push_back(::operator new(1 + rng.next() % 64)); ++ok; }
            for (void* p : live) ::operator delete(p);
            live.clear();
        }
    } else {
        for (int round = 0; round < 20; ++round) {
            for (int i = 0; i < 1000; ++i) { live.push_back(new Particle(i)); ++ok; }
            for (void* p : live) delete static_cast<Particle*>(p);
            live.clear();
        }
    }
    for (void* p : live) ::operator delete(p);
    g_heap[0] = 0;
    g_heap[1] = 0;
    g_heap[2] = static_cast<double>(g_allocs - a1);
    g_heap[3] = static_cast<double>(g_frees - f1);
    g_heap[6] = static_cast<double>(g_frees - f0);
    g_heap[7] = static_cast<double>(g_allocs - a0);
}

// ======================================================================
//  bounds
// ======================================================================
double g_bounds[12] = {};

// The shadow model: alignment by plain modulo, fit by plain comparison, one request at a time.
struct Shadow {
    std::size_t cap;
    std::size_t cur = 0;
    std::size_t align_up(std::size_t a) const {
        const std::size_t r = cur % a;
        return r == 0 ? cur : cur + (a - r);
    }
    // Offset the request must land on, or SIZE_MAX when it must be refused.
    std::size_t expect(std::size_t size, std::size_t a) const {
        const std::size_t off = align_up(a);
        if (off > cap) return SIZE_MAX;
        if (size > cap - off) return SIZE_MAX;
        return off;
    }
};

// ======================================================================
//  const (time per allocation)
// ======================================================================
double g_const[4] = {};

// A deliberately linear allocator: it finds the end of the used space by scanning every block it has
// handed out. Used only as a control, to show the timing check can tell constant from linear.
struct ScanArena {
    std::vector<std::pair<std::size_t, std::size_t>> blocks;
    std::size_t cap;
    explicit ScanArena(std::size_t c) : cap(c) { blocks.reserve(c / 16 + 1); }
    bool allocate(std::size_t size) {
        std::size_t end = 0;
        for (const auto& b : blocks) end = b.first + b.second > end ? b.first + b.second : end;
        if (size > cap - end) return false;
        blocks.emplace_back(end, size);
        return true;
    }
    void reset() { blocks.clear(); }
};

// ======================================================================
//  frames
// ======================================================================
double g_frames[10] = {};
double g_scope[8] = {};

struct Unwind {};

// Opens `d` nested scopes, allocating in each, then returns or throws. Records used() and frameDepth()
// just inside the innermost scope.
void scope_rec(AP& a, int d, bool do_throw, std::size_t& used_in, std::size_t& depth_in) {
    if (d == 0) {
        used_in = a.used();
        depth_in = a.frameDepth();
        if (do_throw) throw Unwind{};
        return;
    }
    ArenaPro::ArenaScope<false> scope{a};
    (void)a.allocate(40 + 8 * static_cast<std::size_t>(d), 8);
    scope_rec(a, d - 1, do_throw, used_in, depth_in);
}

// ======================================================================
//  stats / layout
// ======================================================================
double g_stats[10] = {};

struct LayoutMock { // the data members of Arena<false>, in declaration order, with no statistics member
    std::byte* a;
    std::size_t b;
    std::size_t c;
    std::uint8_t d;
    std::array<std::size_t, 8> e;
    std::size_t f;
};

template <class T> concept HasStats = requires(const T& t) { t.getStats(); };

// ======================================================================
//  typed
// ======================================================================
double g_typed[16] = {};

struct Probe {
    static inline int ctors = 0, copies = 0, moves = 0, dtors = 0, direct = 0;
    int a = 0;
    double b = 0;
    Probe(int x, double y) : a{x}, b{y} { ++ctors; ++direct; }
    Probe(const Probe& o) : a{o.a}, b{o.b} { ++ctors; ++copies; }
    Probe(Probe&& o) noexcept : a{o.a}, b{o.b} { ++ctors; ++moves; }
    ~Probe() { ++dtors; }
    static void reset() { ctors = copies = moves = dtors = direct = 0; }
};
struct alignas(256) Wide { char c[256]; };
struct Bomb {
    [[maybe_unused]] static inline int ctors = 0;
    static inline int dtors = 0;
    char pad[24];
    explicit Bomb(int) { ++ctors; throw 1; }
    ~Bomb() { ++dtors; }
};

// ======================================================================
//  align
// ======================================================================
double g_align[8] = {};

// ======================================================================
//  move
// ======================================================================
double g_move[16] = {};
double g_throw[12] = {};

} // namespace

extern "C" {

// ---------------------------------------------------------------- self-test of the counter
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
// impl 0 Arena<false>, 1 Arena<true>, 2 operator new/delete per object; workload 0..2. Returns 1 if accepted.
EMSCRIPTEN_KEEPALIVE
int verify_heap_run(int impl, int workload) {
    if (impl < 0 || impl > 2 || workload < 0 || workload > 2) return 0;
    std::uint64_t ok = 0;
    int fails = 0;
    if (impl == 0) fails = heap_arena<AP>(workload, 11, ok);
    else if (impl == 1) fails = heap_arena<AS>(workload, 11, ok);
    else heap_baseline(workload, 11, ok);
    g_heap[4] = static_cast<double>(ok);   // successful allocations
    g_heap[5] = static_cast<double>(fails); // refused (nullptr)
    return 1;
}

// 0 allocations at construction  1 frees at construction  2 allocations during use  3 frees during use
// 4 successful operations  5 refused operations  6 frees up to and including destruction  7 allocations in total
EMSCRIPTEN_KEEPALIVE
double verify_heap_result(int i) { return (i >= 0 && i < 8) ? g_heap[i] : -1.0; }

// ---------------------------------------------------------------- bounds
// Random and boundary requests against the shadow model. 0 steps  1 accepted  2 refused  3 mismatches
// 4 exact fits accepted (of those tried)  5 exact fits tried  6 one-too-many refused  7 one-too-many tried
// 8 huge requests refused  9 huge requests tried  10 state changed by a refused request  11 first bad step (-1 none)
EMSCRIPTEN_KEEPALIVE
int verify_bounds_run(int capacity, int seed, int steps) {
    if (capacity < 1 || capacity > (1 << 24) || steps < 1 || steps > 2'000'000) return 0;
    for (double& g : g_bounds) g = 0;
    g_bounds[11] = -1;
    AP arena(static_cast<std::size_t>(capacity), kMaxAlign);
    const std::byte* base = arena.view().data();
    Shadow sh{static_cast<std::size_t>(capacity)};
    bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
    auto bad = [&](int step) { ++g_bounds[3]; if (g_bounds[11] < 0) g_bounds[11] = step; };

    for (int step = 0; step < steps; ++step) {
        const std::size_t a = std::size_t{1} << (rng.next() % 5);
        std::size_t size = 0;
        int kind = 0; // 0 plain, 1 exact fit, 2 one too many, 3 huge
        switch (rng.next() % 10) {
        case 0: size = 0; break;
        case 1: { // exactly what is left after alignment
            const std::size_t off = sh.align_up(a);
            size = off <= sh.cap ? sh.cap - off : 0;
            kind = off <= sh.cap ? 1 : 0;
            break;
        }
        case 2: { // one byte more than what is left
            const std::size_t off = sh.align_up(a);
            size = (off <= sh.cap ? sh.cap - off : 0) + 1;
            kind = 2;
            break;
        }
        case 3: size = SIZE_MAX - rng.next() % 64; kind = 3; break;
        case 4: size = SIZE_MAX / 2 + 1 + rng.next() % 3; kind = 3; break;
        case 5: size = std::size_t{1} << (25 + rng.next() % 6); kind = 3; break;
        default: size = 1 + rng.next() % 200; break;
        }
        const std::size_t want = sh.expect(size, a);
        const std::size_t used_before = arena.used();
        std::byte* p = arena.allocate(size, a);
        if (kind == 1) g_bounds[5] += 1;
        if (kind == 2) g_bounds[7] += 1;
        if (kind == 3) g_bounds[9] += 1;
        if (want == SIZE_MAX) {
            ++g_bounds[2];
            if (p != nullptr) bad(step);
            if (arena.used() != used_before) { ++g_bounds[10]; bad(step); }
            if (kind == 2 && p == nullptr) g_bounds[6] += 1;
            if (kind == 3 && p == nullptr) g_bounds[8] += 1;
        } else {
            ++g_bounds[1];
            if (p == nullptr || p != base + want) bad(step);
            else {
                sh.cur = want + size;
                if (arena.used() != sh.cur) bad(step);
            }
            if (kind == 1 && p != nullptr) g_bounds[4] += 1;
        }
        if (arena.remaining() != sh.cap - sh.cur) bad(step);
        if (sh.cur == sh.cap || rng.next() % 50 == 0) { arena.reset(); sh.cur = 0; }
        g_bounds[0] += 1;
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_bounds_result(int i) { return (i >= 0 && i < 12) ? g_bounds[i] : -1.0; }

// ---------------------------------------------------------------- const
// kind 0: ArenaAllocator, 1: the linear-scan control. Fills the arena with 16-byte blocks until it
// refuses, resets, and repeats until `total` allocations were made. Returns 1 if accepted.
// Results: 0 ns per allocation  1 allocations made  2 blocks per fill
EMSCRIPTEN_KEEPALIVE
int verify_const_run(int kind, int capacity, int total) {
    if (kind < 0 || kind > 1 || capacity < 256 || capacity > (1 << 25) || total < 1000 || total > 20'000'000) return 0;
    const std::size_t cap = static_cast<std::size_t>(capacity);
    std::uint64_t made = 0, per_fill = 0;
    double t0 = 0, t1 = 0;
    if (kind == 0) {
        AP arena(cap, kMaxAlign);
        t0 = bench::now_ms();
        while (made < static_cast<std::uint64_t>(total)) {
            std::uint64_t n = 0;
            while (std::byte* p = arena.allocate(16, 16)) { g_sink += reinterpret_cast<std::uintptr_t>(p) & 1; ++n; }
            made += n;
            per_fill = n;
            arena.reset();
        }
        t1 = bench::now_ms();
    } else {
        ScanArena arena(cap);
        t0 = bench::now_ms();
        while (made < static_cast<std::uint64_t>(total)) {
            std::uint64_t n = 0;
            while (arena.allocate(16)) ++n;
            made += n;
            per_fill = n;
            arena.reset();
        }
        t1 = bench::now_ms();
    }
    g_const[0] = (t1 - t0) * 1e6 / static_cast<double>(made);
    g_const[1] = static_cast<double>(made);
    g_const[2] = static_cast<double>(per_fill);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_const_result(int i) { return (i >= 0 && i < 3) ? g_const[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE
double verify_const_resolution_ns() { return bench::timer_resolution_ns(); }

// ---------------------------------------------------------------- frames
// Random allocate / beginFrame / endFrame / reset against a shadow stack, on Arena<true> so the
// statistics are checked too. 0 steps  1 mismatches  2 deepest nesting reached  3 frames closed  4 resets
// 5 first bad step (-1 none)  6 frames closed while holding allocations  7 statistics wrong after a close
EMSCRIPTEN_KEEPALIVE
int verify_frames_run(int seed, int steps) {
    if (steps < 1 || steps > 1'000'000) return 0;
    for (double& g : g_frames) g = 0;
    g_frames[5] = -1;
    AS arena(64 * 1024, kMaxAlign);
    bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
    std::vector<std::size_t> saved; // shadow of the frame stack: used() at each beginFrame
    std::size_t cur = 0;            // shadow cursor
    auto bad = [&](int step) { ++g_frames[1]; if (g_frames[5] < 0) g_frames[5] = step; };
    auto align_up = [](std::size_t v, std::size_t a) { return v % a == 0 ? v : v + (a - v % a); };

    for (int step = 0; step < steps; ++step) {
        const std::uint64_t r = rng.next() % 100;
        if (r < 55) {
            const std::size_t size = rng.next() % 300;
            const std::size_t a = std::size_t{1} << (rng.next() % 5);
            const std::size_t off = align_up(cur, a);
            const bool fits = off <= 64 * 1024 && size <= 64 * 1024 - off;
            std::byte* p = arena.allocate(size, a);
            if ((p != nullptr) != fits) bad(step);
            if (fits) cur = off + size;
        } else if (r < 80) {
            if (saved.size() < 8) {
                arena.beginFrame();
                saved.push_back(cur);
                if (saved.size() > g_frames[2]) g_frames[2] = static_cast<double>(saved.size());
            }
        } else if (r < 97) {
            if (!saved.empty()) {
                if (cur != saved.back()) g_frames[6] += 1;
                arena.endFrame();
                cur = saved.back();
                saved.pop_back();
                g_frames[3] += 1;
                if (arena.getStats().currentUsed_ != cur) { bad(step); g_frames[7] += 1; }
            }
        } else {
            arena.reset();
            cur = 0;
            saved.clear();
            g_frames[4] += 1;
            const AS::Stats& s = arena.getStats();
            if (s.totalAllocated_ != 0 || s.currentUsed_ != 0 || s.peakUsed_ != 0 || s.allocations_ != 0) { bad(step); g_frames[7] += 1; }
        }
        if (arena.used() != cur || arena.frameDepth() != saved.size()) bad(step);
        g_frames[0] += 1;
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_frames_result(int i) { return (i >= 0 && i < 10) ? g_frames[i] : -1.0; }

// ArenaScope nested `depth` deep (1..8). mode 0: leave normally, 1: an exception unwinds through every
// scope and is caught outside. Results: 0 used before  1 used inside the innermost scope  2 used after
// 3 frame depth before  4 frame depth inside  5 frame depth after  6 exception caught (1/0)
EMSCRIPTEN_KEEPALIVE
int verify_scope_run(int mode, int depth) {
    if (mode < 0 || mode > 1 || depth < 1 || depth > 8) return 0;
    AP arena(16 * 1024, kMaxAlign);
    (void)arena.allocate(100, 4); // something already in the arena, so "rewound to where it was" is not "zero"
    const std::size_t before = arena.used();
    std::size_t inside = 0;
    bool caught = false;
    std::size_t depth_inside = 0;
    try {
        scope_rec(arena, depth, mode == 1, inside, depth_inside);
    } catch (const Unwind&) {
        caught = true;
    }
    g_scope[0] = static_cast<double>(before);
    g_scope[1] = static_cast<double>(inside);
    g_scope[2] = static_cast<double>(arena.used());
    g_scope[3] = 0;
    g_scope[4] = static_cast<double>(depth_inside);
    g_scope[5] = static_cast<double>(arena.frameDepth());
    g_scope[6] = caught ? 1 : 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_scope_result(int i) { return (i >= 0 && i < 8) ? g_scope[i] : -1.0; }

// ---------------------------------------------------------------- stats
// Random operations on Arena<true> against shadow statistics. 0 steps  1 mismatches  2 first bad step
// 3 successful allocations  4 refused allocations  5 final peak  6 final total  7 final allocations
EMSCRIPTEN_KEEPALIVE
int verify_stats_run(int seed, int steps) {
    if (steps < 1 || steps > 1'000'000) return 0;
    for (double& g : g_stats) g = 0;
    g_stats[2] = -1;
    constexpr std::size_t kCap = 32 * 1024;
    AS arena(kCap, kMaxAlign);
    bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
    std::size_t cur = 0, peak = 0, total = 0, count = 0;
    std::vector<std::size_t> saved;
    auto bad = [&](int step) { ++g_stats[1]; if (g_stats[2] < 0) g_stats[2] = step; };
    auto align_up = [](std::size_t v, std::size_t a) { return v % a == 0 ? v : v + (a - v % a); };

    for (int step = 0; step < steps; ++step) {
        const std::uint64_t r = rng.next() % 100;
        if (r < 70) {
            const std::size_t size = rng.next() % 700;
            const std::size_t a = std::size_t{1} << (rng.next() % 5);
            const std::size_t off = align_up(cur, a);
            const bool fits = off <= kCap && size <= kCap - off;
            std::byte* p = arena.allocate(size, a);
            if ((p != nullptr) != fits) bad(step);
            if (fits) {
                cur = off + size;
                total += size;
                ++count;
                if (cur > peak) peak = cur;
                g_stats[3] += 1;
            } else {
                g_stats[4] += 1;
            }
        } else if (r < 82) {
            if (saved.size() < 8) { arena.beginFrame(); saved.push_back(cur); }
        } else if (r < 96) {
            if (!saved.empty()) { arena.endFrame(); cur = saved.back(); saved.pop_back(); }
        } else {
            arena.reset();
            cur = peak = total = count = 0;
            saved.clear();
        }
        const AS::Stats& s = arena.getStats();
        if (s.totalAllocated_ != total || s.currentUsed_ != cur || s.peakUsed_ != peak || s.allocations_ != count) bad(step);
        g_stats[0] += 1;
    }
    const AS::Stats& s = arena.getStats();
    g_stats[5] = static_cast<double>(s.peakUsed_);
    g_stats[6] = static_cast<double>(s.totalAllocated_);
    g_stats[7] = static_cast<double>(s.allocations_);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_stats_result(int i) { return (i >= 0 && i < 10) ? g_stats[i] : -1.0; }

// Sizes, in bytes. 0 sizeof(Arena<false>)  1 sizeof(Arena<true>)  2 sizeof(Stats)  3 sizeof of the data
// members of Arena<false> without any statistics member  4 Arena<true> has getStats() (1/0)
// 5 Arena<false> has getStats() (1/0)  6 sizeof(std::size_t)
EMSCRIPTEN_KEEPALIVE
double verify_layout(int i) {
    switch (i) {
    case 0: return static_cast<double>(sizeof(AP));
    case 1: return static_cast<double>(sizeof(AS));
    case 2: return static_cast<double>(sizeof(AS::Stats));
    case 3: return static_cast<double>(sizeof(LayoutMock));
    case 4: return HasStats<AS> ? 1 : 0;
    case 5: return HasStats<AP> ? 1 : 0;
    case 6: return static_cast<double>(sizeof(std::size_t));
    default: return -1;
    }
}

// ---------------------------------------------------------------- typed
// Runs every typed-storage check once. Results are read with verify_typed_result(i):
//  0 lvalue argument: copies   1 lvalue argument: moves   2 rvalue argument: copies   3 rvalue argument: moves
//  4 constructor calls for create<Probe>(1, 2.5)   5 value of a   6 value of b x 10
//  7 create() on a full arena returned nullptr (1/0)   8 constructors run by that call
//  9 destroy(): destructors run  10 used() before destroy  11 used() after destroy
// 12 over-aligned (256) object created at an address that is a multiple of 256 (1/0, -1 not run)
// 13 allocate<T>() returned an address aligned for T for 6 types (count)
EMSCRIPTEN_KEEPALIVE
int verify_typed_run() {
    for (double& g : g_typed) g = -1;
    {
        AP arena(4096, 256);
        Probe src(7, 1.5);
        Probe::reset();
        Probe* a = arena.create<Probe>(src); // lvalue: one copy
        g_typed[0] = Probe::copies;
        g_typed[1] = Probe::moves;
        Probe::reset();
        Probe* b = arena.create<Probe>(std::move(src)); // rvalue: one move
        g_typed[2] = Probe::copies;
        g_typed[3] = Probe::moves;
        Probe::reset();
        Probe* c = arena.create<Probe>(1, 2.5);
        g_typed[4] = Probe::ctors;
        g_typed[5] = c ? c->a : -1;
        g_typed[6] = c ? c->b * 10 : -1;
        const std::size_t used_before = arena.used();
        Probe::reset();
        arena.destroy(c);
        g_typed[9] = Probe::dtors;
        g_typed[10] = static_cast<double>(used_before);
        g_typed[11] = static_cast<double>(arena.used());
        arena.destroy(a);
        arena.destroy(b);

        Wide* w = arena.create<Wide>();
        g_typed[12] = (w && reinterpret_cast<std::uintptr_t>(w) % 256 == 0) ? 1 : 0;

        int ok = 0;
        auto aligned = [&](auto* p) { using T = std::remove_pointer_t<decltype(p)>; return p && reinterpret_cast<std::uintptr_t>(p) % alignof(T) == 0; };
        ok += aligned(arena.allocate<char>());
        ok += aligned(arena.allocate<short>());
        ok += aligned(arena.allocate<int>());
        ok += aligned(arena.allocate<double>());
        ok += aligned(arena.allocate<long double>());
        ok += aligned(arena.allocate<Probe>());
        g_typed[13] = ok;
    }
    {
        AP full(64, kMaxAlign);
        (void)full.allocate(64, 1);
        Probe::reset();
        Probe* p = full.create<Probe>(1, 1.0);
        g_typed[7] = p == nullptr ? 1 : 0;
        g_typed[8] = Probe::ctors;
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_typed_result(int i) { return (i >= 0 && i < 16) ? g_typed[i] : -1.0; }

// A constructor that throws inside create(), on Arena<true>. Results (verify_throw_result):
//  0 the exception reached the caller (1/0)  1 destructors run (must be 0: nothing was constructed)
//  2 used() before  3 used() after  4 allocations_ before  5 allocations_ after  6 totalAllocated_ before
//  7 totalAllocated_ after  8 the next allocate() succeeded (1/0)  9 it landed at an aligned address (1/0)
// 10 used() after the next allocate  11 frame depth after
EMSCRIPTEN_KEEPALIVE
int verify_throw_run() {
    for (double& g : g_throw) g = -1;
    AS arena(1024, kMaxAlign);
    (void)arena.allocate(10, 1); // start somewhere other than zero
    arena.beginFrame();
    Bomb::ctors = Bomb::dtors = 0;
    g_throw[2] = static_cast<double>(arena.used());
    g_throw[4] = static_cast<double>(arena.getStats().allocations_);
    g_throw[6] = static_cast<double>(arena.getStats().totalAllocated_);
    bool threw = false;
    try {
        Bomb* b = arena.create<Bomb>(1);
        g_sink += b != nullptr;
    } catch (int) {
        threw = true;
    }
    g_throw[0] = threw ? 1 : 0;
    g_throw[1] = Bomb::dtors;
    g_throw[3] = static_cast<double>(arena.used());
    g_throw[5] = static_cast<double>(arena.getStats().allocations_);
    g_throw[7] = static_cast<double>(arena.getStats().totalAllocated_);
    std::byte* next = arena.allocate(16, 16);
    g_throw[8] = next ? 1 : 0;
    g_throw[9] = (next && reinterpret_cast<std::uintptr_t>(next) % 16 == 0) ? 1 : 0;
    g_throw[10] = static_cast<double>(arena.used());
    g_throw[11] = static_cast<double>(arena.frameDepth());
    arena.endFrame();
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_throw_result(int i) { return (i >= 0 && i < 12) ? g_throw[i] : -1.0; }

// ---------------------------------------------------------------- align
// Allocates random sizes at random alignments up to `base_align`. 0 allocations checked  1 misaligned
// 2 outside the buffer  3 overlapping an earlier block or out of order  4 base address not a multiple of
// base_align (1/0)  5 padding larger than the alignment asked for  6 largest alignment requested
EMSCRIPTEN_KEEPALIVE
int verify_align_run(int base_align, int seed, int steps) {
    if (base_align < 16 || base_align > 4096 || (base_align & (base_align - 1)) != 0 || steps < 1 || steps > 1'000'000) return 0;
    for (double& g : g_align) g = 0;
    const std::size_t cap = 512 * 1024;
    AP arena(cap, static_cast<std::size_t>(base_align));
    const auto base = reinterpret_cast<std::uintptr_t>(arena.view().data());
    g_align[4] = base % static_cast<std::size_t>(base_align) == 0 ? 0 : 1;
    bench::SplitMix64 rng{static_cast<std::uint32_t>(seed)};
    std::uintptr_t prev_end = base;
    std::size_t max_align = 1;
    int shifts = 0;
    for (std::size_t b = static_cast<std::size_t>(base_align); b > 1; b >>= 1) ++shifts;
    for (int step = 0; step < steps; ++step) {
        const std::size_t a = std::size_t{1} << (rng.next() % static_cast<std::uint64_t>(shifts + 1));
        const std::size_t size = rng.next() % 300;
        std::byte* p = arena.allocate(size, a);
        if (p == nullptr) { arena.reset(); prev_end = base; continue; }
        const auto addr = reinterpret_cast<std::uintptr_t>(p);
        g_align[0] += 1;
        if (addr % a != 0) g_align[1] += 1;
        if (addr < base || addr + size > base + cap) g_align[2] += 1;
        if (addr < prev_end) g_align[3] += 1;
        if (addr - prev_end >= a) g_align[5] += 1;
        if (a > max_align) max_align = a;
        prev_end = addr + size;
    }
    g_align[6] = static_cast<double>(max_align);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_align_result(int i) { return (i >= 0 && i < 8) ? g_align[i] : -1.0; }

// ---------------------------------------------------------------- move
// Move construction, move assignment, self-move and reuse of a moved-from arena, with the heap counted.
// Results (verify_move_result):
//  0 source capacity after move construction   1 source used   2 source frame depth   3 source allocate(8) is nullptr
//  4 destination capacity   5 destination used   6 destination frame depth   7 destination statistics: allocations
//  8 destination has the source's buffer (1/0)   9 operator new calls made by both moves (must be 0)
// 10 operator delete calls made by the move assignment (the target's old buffer: must be 1)
// 11 state unchanged by self-move assignment (1/0)   12 a moved-from arena works again after assignment (1/0)
// 13 operator new calls in total   14 operator delete calls in total (must equal 13 once everything is gone)
EMSCRIPTEN_KEEPALIVE
int verify_move_run() {
    for (double& g : g_move) g = -1;
    const std::uint64_t a_start = g_allocs, f_start = g_frees;
    {
        AS src(4096, 64);
        (void)src.allocate(100, 8);
        (void)src.allocate(50, 2);
        src.beginFrame();
        (void)src.allocate(30, 1);
        src.beginFrame();
        const std::byte* buf = src.view().data();
        const std::size_t used = src.used();

        const std::uint64_t a0 = g_allocs;
        AS dst(std::move(src));
        const std::uint64_t a_m = g_allocs;
        g_move[0] = static_cast<double>(src.capacity());
        g_move[1] = static_cast<double>(src.used());
        g_move[2] = static_cast<double>(src.frameDepth());
        g_move[3] = src.allocate(8, 8) == nullptr ? 1 : 0;
        g_move[4] = static_cast<double>(dst.capacity());
        g_move[5] = dst.used() == used ? static_cast<double>(dst.used()) : -2;
        g_move[6] = static_cast<double>(dst.frameDepth());
        g_move[7] = static_cast<double>(dst.getStats().allocations_);
        g_move[8] = dst.view().data() == buf ? 1 : 0;

        AS target(2048, 16);
        const std::uint64_t a1 = g_allocs, f1 = g_frees;
        target = std::move(dst);
        g_move[9] = static_cast<double>((a_m - a0) + (g_allocs - a1));
        g_move[10] = static_cast<double>(g_frees - f1);

        AS& alias = target;
        const std::size_t cap_before = target.capacity(), used_before = target.used();
        const std::byte* data_before = target.view().data();
        target = std::move(alias); // self-move
        g_move[11] = (target.capacity() == cap_before && target.used() == used_before && target.view().data() == data_before) ? 1 : 0;

        src = AS(512, 16); // reuse a moved-from arena
        std::byte* again = src.allocate(100, 16);
        g_move[12] = (again != nullptr && src.capacity() == 512 && src.used() == 100) ? 1 : 0;
    }
    g_move[13] = static_cast<double>(g_allocs - a_start);
    g_move[14] = static_cast<double>(g_frees - f_start);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double verify_move_result(int i) { return (i >= 0 && i < 16) ? g_move[i] : -1.0; }

} // extern "C"
