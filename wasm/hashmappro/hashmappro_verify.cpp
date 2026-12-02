// Verification module for HashMapPro's README claims. Built with C++ exceptions enabled
// (to inject throwing copy constructors) and with every global operator new/delete
// replaced by a counting version (to count allocations and detect leaks).
//
// Checks, each returning raw measurements for the page to judge:
//   pow2  : capacity() is always a power of two; keys land in bucket hash & (capacity-1);
//           exactly one hash call per operation
//   grow  : load factor stays <= 0.75, the table doubles exactly when it must, and rehashing
//           copies no element and moves no node
//   move  : a moved-from map holds no storage, costs no allocation to move, and is reusable
//   write : insert / operator[] / update / erase against a reference model
//   clone : a throw at every point of a copy leaks nothing and leaves the source intact
#include <emscripten/emscripten.h>

#include <HashMapPro/HashMap.h>

#include "../../bench/harness.hpp"

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <new>
#include <stdexcept>
#include <unordered_map>
#include <utility>
#include <vector>

// ======================================================================
//  Allocation counting: replace the complete set of global new/delete.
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

using Map = HashMapPro::HashMap<int, int>;

// Identity hash that counts its calls, so bucket = key & (capacity - 1) is directly visible.
std::uint64_t g_hashCalls = 0;
struct CountingHash {
    std::size_t operator()(int k) const noexcept {
        ++g_hashCalls;
        return static_cast<std::size_t>(static_cast<std::uint32_t>(k));
    }
};
using CMap = HashMapPro::HashMap<int, int, CountingHash>;

// A value type that counts copies and can throw from its copy constructor on demand.
struct Injected {};
int g_throwAt = -1;
int g_copyCounter = 0;
std::uint64_t g_valueCopies = 0;
struct Tracked {
    int v = 0;
    Tracked() = default;
    Tracked(int x) : v(x) {} // NOLINT: implicit on purpose
    Tracked(const Tracked& o) : v(o.v) {
        ++g_valueCopies;
        if (g_throwAt >= 0 && g_copyCounter++ == g_throwAt) throw Injected{};
    }
    Tracked& operator=(const Tracked&) = default;
};
using TMap = HashMapPro::HashMap<int, Tracked, CountingHash>;

bool is_pow2(std::size_t n) { return n != 0 && (n & (n - 1)) == 0; }

// ======================================================================
//  pow2: power-of-two capacity, bitmask indexing, one hash call per operation
// ======================================================================
double g_pow2[14] = {};

void pow2_run() {
    std::uint64_t checks = 0, bad = 0;
    auto check = [&](bool ok) { ++checks; if (!ok) ++bad; };

    for (std::size_t req : {0u, 1u, 2u, 3u, 5u, 16u, 17u, 100u, 1000u, 4097u}) {
        Map m(req);
        check(is_pow2(m.capacity()) && m.capacity() >= (req == 0 ? 1 : req));
    }
    {
        Map m(16);
        for (int i = 0; i < 20000; ++i) {
            m.insert(i * 7 + 1, i);
            check(is_pow2(m.capacity()));
        }
        Map copy(m);
        check(is_pow2(copy.capacity()));
    }
    for (std::size_t want : {1u, 10u, 100u, 1000u, 12345u}) {
        Map m(1);
        m.reserve(want);
        check(is_pow2(m.capacity()) && static_cast<double>(want) <= 0.75 * static_cast<double>(m.capacity()));
    }

    // Bitmask indexing: with an identity hash, iteration visits buckets in order, so the
    // sequence of (key & (capacity - 1)) must never decrease.
    CMap m(64);
    bench::SplitMix64 rng{7};
    for (int i = 0; i < 1000; ++i) m.insert(static_cast<int>(rng.next() & 0x7FFFFFFFULL), i);
    const std::size_t mask = m.capacity() - 1;
    std::size_t prev = 0, orderChecks = 0, orderBad = 0, distinct = 0;
    bool first = true;
    for (const auto& node : m) {
        const std::size_t b = static_cast<std::size_t>(node.key) & mask;
        if (!first && b < prev) ++orderBad;
        if (first || b != prev) ++distinct;
        prev = b;
        first = false;
        ++orderChecks;
    }

    // Hash calls per operation, on a table big enough that none of these rehash.
    CMap h(16);
    h.reserve(4000);
    const int N = 1000;
    auto per_op = [&](auto&& op) {
        g_hashCalls = 0;
        for (int i = 0; i < N; ++i) op(i);
        return static_cast<double>(g_hashCalls) / N;
    };
    double calls[8];
    calls[0] = per_op([&](int i) { h.insert(i * 3, i); });
    calls[1] = per_op([&](int i) { (void)h.find(i * 3); });            // hit
    calls[2] = per_op([&](int i) { (void)h.find(i * 3 + 1); });        // miss
    calls[3] = per_op([&](int i) { (void)h.contains(i * 3); });
    calls[4] = per_op([&](int i) { (void)h.at(i * 3); });
    calls[5] = per_op([&](int i) { (void)h.update(i * 3, i); });
    calls[6] = per_op([&](int i) { (void)h.erase(i * 3); });
    calls[7] = per_op([&](int i) { (void)h[i * 3 + 2]; });             // miss: inserts

    g_pow2[0] = static_cast<double>(checks);
    g_pow2[1] = static_cast<double>(bad);
    g_pow2[2] = static_cast<double>(orderChecks);
    g_pow2[3] = static_cast<double>(orderBad);
    g_pow2[4] = static_cast<double>(distinct);
    g_pow2[5] = static_cast<double>(m.capacity());
    for (int i = 0; i < 8; ++i) g_pow2[6 + i] = calls[i];
}

// ======================================================================
//  grow: 0.75 load factor, doubling, relink in place
// ======================================================================
double g_grow[12] = {};

void grow_run(int n) {
    g_throwAt = -1;
    {
        TMap m(16);
        std::uint64_t loadBad = 0, stepChecks = 0, stepBad = 0, rehashes = 0;
        const std::uint64_t allocs0 = g_allocs;
        g_valueCopies = 0;
        for (int i = 0; i < n; ++i) {
            const std::size_t capBefore = m.capacity();
            m.insert(i, Tracked(i));
            const std::size_t capAfter = m.capacity();
            if (m.load_factor() > TMap::max_load_factor()) ++loadBad;
            const bool mustGrow = static_cast<double>(m.size()) > 0.75 * static_cast<double>(capBefore);
            ++stepChecks;
            if (mustGrow != (capAfter != capBefore) || (mustGrow && capAfter != 2 * capBefore)) ++stepBad;
            if (capAfter != capBefore) ++rehashes;
        }
        g_grow[0] = n;
        g_grow[1] = static_cast<double>(loadBad);
        g_grow[2] = static_cast<double>(stepChecks);
        g_grow[3] = static_cast<double>(stepBad);
        g_grow[4] = static_cast<double>(rehashes);
        g_grow[5] = static_cast<double>(g_valueCopies);
        g_grow[6] = static_cast<double>(g_allocs - allocs0);
        g_grow[7] = static_cast<double>(n) + static_cast<double>(rehashes); // one node per insert + one array per rehash
        g_grow[10] = static_cast<double>(m.capacity());
        g_grow[11] = static_cast<double>(m.size());
    }
    // Node stability: remember where 1000 values live, grow the table many times, look again.
    TMap m(16);
    for (int i = 0; i < 1000; ++i) m.insert(i, Tracked(i));
    std::vector<const Tracked*> where;
    for (int i = 0; i < 1000; ++i) where.push_back(&m.at(i));
    const std::size_t cap0 = m.capacity();
    for (int i = 1000; i < n; ++i) m.insert(i, Tracked(i));
    std::uint64_t moved = 0;
    for (int i = 0; i < 1000; ++i) if (&m.at(i) != where[static_cast<std::size_t>(i)]) ++moved;
    g_grow[8] = 1000;
    g_grow[9] = static_cast<double>(moved) + (m.capacity() > cap0 ? 0.0 : 1e9); // growth must have happened
}

// ======================================================================
//  move: lazily allocated, reusable moved-from storage
// ======================================================================
double g_move[14] = {};

void move_run() {
    Map a(64);
    for (int i = 0; i < 50; ++i) a.insert(i, i * 10);
    const std::uint64_t allocs0 = g_allocs;
    Map b(std::move(a));
    g_move[0] = static_cast<double>(g_allocs - allocs0);
    g_move[1] = static_cast<double>(a.capacity()); // NOLINT: reading a moved-from map is the point
    g_move[2] = static_cast<double>(a.size());     // NOLINT
    bool contents = b.size() == 50;
    for (int i = 0; i < 50 && contents; ++i) contents = b.contains(i) && b.at(i) == i * 10;
    g_move[3] = contents ? 1 : 0;

    // Reuse the moved-from map.
    const std::uint64_t allocs1 = g_allocs;
    a.insert(1, 10);                               // NOLINT
    g_move[4] = (a.size() == 1 && a.contains(1) && a.at(1) == 10 && is_pow2(a.capacity())) ? 1 : 0; // NOLINT
    g_move[5] = static_cast<double>(g_allocs - allocs1);

    // Every operation on a fresh moved-from map must be safe.
    Map d(8);
    d.insert(5, 5);
    Map e(std::move(d));
    bool ops = !d.erase(5) && d.find(5) == d.end() && !d.contains(5) && d.begin() == d.end() && d.empty(); // NOLINT
    d.clear();                                     // NOLINT
    d[3] = 33;                                     // NOLINT
    ops = ops && d.size() == 1 && d.at(3) == 33;
    g_move[6] = ops ? 1 : 0;

    // Move assignment, and assignment from itself.
    Map c(8);
    c = std::move(b);
    bool assign = c.size() == 50 && b.capacity() == 0 && b.size() == 0; // NOLINT
    b.insert(2, 2);                                // NOLINT
    assign = assign && b.contains(2);
    g_move[7] = assign ? 1 : 0;
    auto selfMove = [](Map& x, Map& y) { x = std::move(y); };
    selfMove(c, c);
    g_move[8] = (c.size() == 50 && c.contains(7)) ? 1 : 0;

    // Copying a moved-from map. A correct copy stays lazily allocated like its source, so it
    // allocates nothing. Only capacity() and size() of the result are read: the library's own
    // lookups would index the bucket array with hash & (capacity - 1).
    Map f(8);
    f.insert(1, 1);
    Map g(std::move(f));
    const std::uint64_t copyAllocs0 = g_allocs;
    Map copyOfMoved(f);                            // NOLINT
    const double copyAllocs = static_cast<double>(g_allocs - copyAllocs0);
    Map assigned(8);
    const std::uint64_t assignAllocs0 = g_allocs;
    assigned = f;                                  // NOLINT
    const double assignAllocs = static_cast<double>(g_allocs - assignAllocs0);
    g_move[9] = static_cast<double>(copyOfMoved.capacity());
    g_move[10] = static_cast<double>(copyOfMoved.size());
    g_move[11] = static_cast<double>(assigned.capacity());
    g_move[12] = copyAllocs;
    g_move[13] = assignAllocs;
}

// ======================================================================
//  write: insert / operator[] / update / erase against a reference model
// ======================================================================
double g_write[12] = {};

void write_run(int ops, int seed) {
    Map m(4);
    std::unordered_map<int, int> ref;
    bench::SplitMix64 rng{static_cast<std::uint64_t>(static_cast<std::uint32_t>(seed))};
    std::uint64_t count[4] = {}, bad[4] = {};
    for (int i = 0; i < ops; ++i) {
        const int key = static_cast<int>(rng.next() % 96);
        const int val = static_cast<int>(rng.next() % 1000) + 1;
        const int path = static_cast<int>(rng.next() % 4);
        ++count[path];
        bool ok = true;
        if (path == 0) { // insert: a no-op when the key exists
            m.insert(key, val);
            ref.emplace(key, val);
        } else if (path == 1) { // operator[]: insert a default, then assign
            const bool had = ref.count(key) != 0;
            int& slot = m[key];
            ok = slot == (had ? ref[key] : 0);
            slot = val;
            ref[key] = val;
        } else if (path == 2) { // update: only if present, never inserts
            const bool had = ref.count(key) != 0;
            ok = m.update(key, val) == had;
            if (had) ref[key] = val;
        } else { // erase
            ok = m.erase(key) == (ref.erase(key) != 0);
        }
        ok = ok && m.size() == ref.size() && m.contains(key) == (ref.count(key) != 0);
        if (ok && ref.count(key) != 0) ok = m.at(key) == ref[key];
        if (!ok) ++bad[path];
    }
    std::uint64_t finalBad = 0;
    for (const auto& kv : ref) if (!m.contains(kv.first) || m.at(kv.first) != kv.second) ++finalBad;
    std::size_t visited = 0;
    for (const auto& node : m) { ++visited; if (ref.count(node.key) == 0) ++finalBad; }
    if (visited != ref.size()) ++finalBad;

    bool throws = false;
    try { (void)m.at(-12345); } catch (const std::out_of_range&) { throws = true; }
    const Map& cm = m;
    bool constThrows = false;
    try { (void)cm.at(-12345); } catch (const std::out_of_range&) { constThrows = true; }

    for (int i = 0; i < 4; ++i) { g_write[i] = static_cast<double>(count[i]); g_write[4 + i] = static_cast<double>(bad[i]); }
    g_write[8] = static_cast<double>(finalBad);
    g_write[9] = (throws && constThrows) ? 1 : 0;
    g_write[10] = static_cast<double>(m.size());
}

// ======================================================================
//  clone: throw at every point of a copy
// ======================================================================
double g_clone[8] = {};

// mode 0: copy construction. mode 1: copy assignment into a destination that already holds data.
void clone_run(int fill, int mode) {
    g_throwAt = -1;
    TMap src(16);
    for (int i = 0; i < fill; ++i) src.insert(i, Tracked(i + 100));
    auto srcIntact = [&] {
        if (src.size() != static_cast<std::size_t>(fill)) return false;
        for (int i = 0; i < fill; ++i) if (!src.contains(i) || src.at(i).v != i + 100) return false;
        return true;
    };
    std::uint64_t points = 0, thrown = 0, leaks = 0, srcChanged = 0, usable = 0, kept = 0;
    std::size_t destSize = 0;
    auto live = [] { return static_cast<std::int64_t>(g_allocs) - static_cast<std::int64_t>(g_frees); };
    for (int t = 0; t < fill; ++t) {
        ++points;
        const std::int64_t live0 = live(); // src exists, the destination does not yet
        {
            TMap dest(8);
            if (mode == 1) for (int i = 0; i < 5; ++i) dest.insert(1000 + i, Tracked(i));
            g_copyCounter = 0;
            g_throwAt = t;
            bool threw = false;
            try {
                if (mode == 0) { TMap copy(src); (void)copy; }
                else dest = src;
            } catch (const Injected&) { threw = true; }
            g_throwAt = -1;
            if (threw) ++thrown;
            if (!srcIntact()) ++srcChanged;
            if (mode == 1) {
                destSize = dest.size();
                bool keep = dest.size() == 5;
                for (int i = 0; i < 5 && keep; ++i) keep = dest.contains(1000 + i);
                if (keep) ++kept;
                dest.insert(77, Tracked(7)); // the destination must still be usable
                if (dest.contains(77) && dest.at(77).v == 7) ++usable;
            } else {
                ++usable;
            }
        }
        if (live() != live0) ++leaks; // everything the attempt allocated must be gone again
    }
    g_clone[0] = static_cast<double>(points);
    g_clone[1] = static_cast<double>(thrown);
    g_clone[2] = static_cast<double>(leaks);
    g_clone[3] = static_cast<double>(srcChanged);
    g_clone[4] = static_cast<double>(usable);
    g_clone[5] = static_cast<double>(kept);
    g_clone[6] = static_cast<double>(destSize);
}

// Counter self-test: the allocation counter must see an allocation and its release.
int alloc_selftest() {
    // Explicit calls: the compiler may assume a new-expression has no side effects on globals.
    const std::uint64_t a0 = g_allocs, f0 = g_frees;
    void* p = ::operator new(16);
    const bool sawAlloc = g_allocs == a0 + 1;
    ::operator delete(p);
    const bool sawFree = g_frees == f0 + 1;
    return (sawAlloc ? 1 : 0) + (sawFree ? 2 : 0);
}

} // namespace

extern "C" {

// 3 when the counter saw both an allocation and its release.
EMSCRIPTEN_KEEPALIVE int verify_selftest() { return alloc_selftest(); }

EMSCRIPTEN_KEEPALIVE int verify_pow2_run() { pow2_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_pow2_result(int i) { return i >= 0 && i < 14 ? g_pow2[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_grow_run(int n) {
    if (n < 2000 || n > 400000) return 0;
    grow_run(n);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double verify_grow_result(int i) { return i >= 0 && i < 12 ? g_grow[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_move_run() { move_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_move_result(int i) { return i >= 0 && i < 14 ? g_move[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_write_run(int ops, int seed) {
    if (ops < 1000 || ops > 2000000) return 0;
    write_run(ops, seed);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double verify_write_result(int i) { return i >= 0 && i < 11 ? g_write[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_clone_run(int fill, int mode) {
    if (fill < 1 || fill > 64 || mode < 0 || mode > 1) return 0;
    clone_run(fill, mode);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double verify_clone_result(int i) { return i >= 0 && i < 7 ? g_clone[i] : -1.0; }

} // extern "C"
