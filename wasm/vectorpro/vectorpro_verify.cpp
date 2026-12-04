// Verification module for VectorPro's README claims. Built with C++ exceptions enabled
// (to inject throwing copy constructors) and with every global operator new/delete
// replaced by a counting version (to count allocations and detect leaks).
//
// Checks, each returning raw measurements for the page to judge:
//   growth : capacity follows the GrowthNum/GrowthDen ratio, always strictly grows, and
//            copies a bounded number of elements per push
//   alias  : push_back(v[i]) and insert(pos, v[i]) give the right answer with and without a
//            reallocation, against a std::vector shadow
//   events : a plain Vector carries no listener storage, cannot subscribe, and allocates
//            nothing extra; an ObservableVector reports every modification correctly
//   alloc  : a stateful allocator is copied, moved, swapped and selected as
//            std::allocator_traits says, and every block is freed by the allocator that made it
//   exc    : a throw at every copy step of reallocate(), copyBufferFrom() and operator=
//            leaks nothing and leaves the vector as it was
//   iter   : the iterator is a std::contiguous_iterator and agrees with plain pointer arithmetic
#include <emscripten/emscripten.h>

#include <VectorPro/Vector.h>

#include <algorithm>
#include <array>
#include <concepts>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <iterator>
#include <map>
#include <memory>
#include <new>
#include <span>
#include <stdexcept>
#include <type_traits>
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

std::int64_t live() { return static_cast<std::int64_t>(g_allocs) - static_cast<std::int64_t>(g_frees); }

// ======================================================================
//  growth: the capacity ratio is a template parameter and is honoured exactly
// ======================================================================
constexpr int kGrowthCases = 5;
constexpr int kGrowthFields = 7;
double g_growth[kGrowthCases * kGrowthFields] = {};

// What the documentation says growCapacity() does: start at 8, otherwise multiply by
// GrowthNum/GrowthDen, and always add at least one slot.
template <std::size_t N, std::size_t D> std::size_t model_grow(std::size_t cap) {
    if (cap == 0) return 8;
    std::size_t grown = cap * N / D;
    if (grown <= cap) grown = cap + 1;
    return grown;
}

template <std::size_t N, std::size_t D> void growth_case(int slot, int n, bool startAtOne) {
    VectorPro::Vector<int, std::allocator<int>, N, D> v;
    if (startAtOne) v.reserve(1);
    std::uint64_t badModel = 0, reallocs = 0, early = 0;
    double copied = 0;
    for (int i = 0; i < n; ++i) {
        const std::size_t before = v.size();
        const std::size_t capBefore = v.capacity();
        v.push_back(i);
        const std::size_t capAfter = v.capacity();
        if (capAfter != capBefore) {
            ++reallocs;
            copied += static_cast<double>(before);
            if (before != capBefore) ++early; // grew although there was room
            if (capAfter != model_grow<N, D>(capBefore)) ++badModel;
        } else if (before == capBefore) {
            ++badModel; // was full, did not grow (cannot happen without writing out of bounds)
        }
    }
    std::uint64_t contentBad = 0;
    for (int i = 0; i < n; ++i)
        if (v[static_cast<std::size_t>(i)] != i) ++contentBad;
    double* o = &g_growth[slot * kGrowthFields];
    o[0] = n;
    o[1] = static_cast<double>(badModel);
    o[2] = static_cast<double>(reallocs);
    o[3] = static_cast<double>(v.capacity());
    o[4] = copied;
    o[5] = static_cast<double>(early);
    o[6] = static_cast<double>(contentBad);
}

void growth_run(int n) {
    growth_case<2, 1>(0, n, false);
    growth_case<3, 2>(1, n, false);
    growth_case<5, 4>(2, n, false);
    growth_case<3, 2>(3, n, true);
    growth_case<5, 4>(4, n, true);
}

// ======================================================================
//  alias: push_back / insert of a reference into the vector itself
// ======================================================================
// A value type whose destructor poisons the slot: reading a destroyed element is visible.
struct Cell {
    int v = 0;
    Cell() = default;
    explicit Cell(int x) : v(x) {}
    Cell(const Cell& o) : v(o.v) {}
    Cell(Cell&& o) noexcept : v(o.v) {}
    Cell& operator=(const Cell& o) { v = o.v; return *this; }
    Cell& operator=(Cell&& o) noexcept { v = o.v; return *this; }
    ~Cell() { v = -999999; }
};
inline int val(int x) { return x; }
inline int val(const Cell& c) { return c.v; }

// per op (0 push_back(const&), 1 push_back(&&), 2 insert(const&), 3 insert(&&)):
// [cases that reallocate or are full, cases with room, wrong answers]
double g_alias[12] = {};

template <class T> T mk(int x) {
    if constexpr (std::is_same_v<T, int>) return x;
    else return Cell(x);
}

template <class T> void alias_for_type() {
    for (int s = 1; s <= 20; ++s) {
        for (int full = 0; full < 2; ++full) {
            for (int j : {0, s / 2, s - 1}) {
                for (int op = 0; op < 4; ++op) {
                    const bool isInsert = op >= 2;
                    for (int pos : {0, s / 2, s}) {
                        if (!isInsert && pos != 0) continue; // push_back has no position
                        VectorPro::Vector<T> v;
                        std::vector<int> shadow;
                        for (int i = 0; i < s; ++i) {
                            v.push_back(mk<T>(i * 10 + 1));
                            shadow.push_back(i * 10 + 1);
                        }
                        if (full) v.shrink_to_fit();
                        else v.reserve(static_cast<std::size_t>(s) + 3);
                        const bool wasFull = v.size() == v.capacity();
                        const std::size_t uj = static_cast<std::size_t>(j);
                        const int expected = shadow[uj];
                        if (op == 0) { v.push_back(v[uj]); shadow.push_back(expected); }
                        else if (op == 1) { v.push_back(std::move(v[uj])); shadow.push_back(expected); }
                        else if (op == 2) {
                            (void)v.insert(v.begin() + pos, v[uj]);
                            shadow.insert(shadow.begin() + pos, expected);
                        } else {
                            (void)v.insert(v.begin() + pos, std::move(v[uj]));
                            shadow.insert(shadow.begin() + pos, expected);
                        }
                        bool wrong = v.size() != shadow.size();
                        for (std::size_t i = 0; !wrong && i < shadow.size(); ++i)
                            if (val(v[i]) != shadow[i]) wrong = true;
                        g_alias[op * 3 + (wasFull ? 0 : 1)] += 1;
                        if (wrong) g_alias[op * 3 + 2] += 1;
                    }
                }
            }
        }
    }
}

void alias_run() {
    for (double& d : g_alias) d = 0;
    alias_for_type<int>();
    alias_for_type<Cell>();
}

// ======================================================================
//  events: no listener storage unless asked for, and the events are right
// ======================================================================
template <class V>
concept CanSubscribe = requires(V v) { v.subscribe([](const V&, typename V::EventData) {}); };
template <class V>
concept CanUnsubscribe = requires(V v, std::size_t h) { v.unsubscribe(h); };

using Plain = VectorPro::Vector<int>;
using Observed = VectorPro::ObservableVector<int>;

double g_events[18] = {};

struct Rec {
    int type;
    std::size_t index, oldSize, newSize, sizeAtCall;
    bool self;
};

std::uint64_t allocs_for_pushes(auto& v, int n, std::uint64_t& reallocs) {
    const std::uint64_t a0 = g_allocs;
    std::size_t cap = v.capacity();
    reallocs = 0;
    for (int i = 0; i < n; ++i) {
        v.push_back(i);
        if (v.capacity() != cap) { cap = v.capacity(); ++reallocs; }
    }
    return g_allocs - a0;
}

void events_run() {
    for (double& d : g_events) d = 0;
    g_events[0] = static_cast<double>(sizeof(Plain));
    g_events[1] = static_cast<double>(sizeof(Observed));
    g_events[2] = static_cast<double>(sizeof(std::vector<int>));
    g_events[3] = static_cast<double>(3 * sizeof(void*));
    g_events[4] = CanSubscribe<Plain> ? 1 : 0;
    g_events[5] = CanSubscribe<Observed> ? 1 : 0;
    g_events[6] = CanUnsubscribe<Plain> ? 1 : 0;
    g_events[7] = CanUnsubscribe<Observed> ? 1 : 0;
    {
        std::uint64_t r1 = 0, r2 = 0;
        Plain p;
        Observed o;
        g_events[8] = static_cast<double>(allocs_for_pushes(p, 1000, r1));
        g_events[9] = static_cast<double>(allocs_for_pushes(o, 1000, r2));
        g_events[10] = static_cast<double>(r1);
    }

    // A script of every kind of modification, with a shadow std::vector giving the expected sizes.
    Observed v;
    std::vector<Rec> rec;
    const auto h = v.subscribe([&](const Observed& self, Observed::EventData e) {
        rec.push_back({static_cast<int>(e.type), e.index, e.oldSize, e.newSize, self.size(), &self == &v});
    });
    (void)h;
    using ET = Observed::EventType;
    std::vector<int> sh;
    std::uint64_t steps = 0, bad = 0, selfBad = 0, sizeBad = 0;
    auto expect = [&](ET type, long index, std::size_t oldN, std::size_t newN, bool sizeEvent) {
        ++steps;
        bool ok = rec.size() == 1;
        if (ok) {
            const Rec& r = rec[0];
            ok = r.type == static_cast<int>(type) && r.oldSize == oldN && r.newSize == newN &&
                 (index < 0 || r.index == static_cast<std::size_t>(index));
            if (!r.self) ++selfBad;
            if (sizeEvent && r.sizeAtCall != newN) ++sizeBad;
        }
        if (!ok) ++bad;
        rec.clear();
    };

    v.push_back(10); sh.push_back(10);                               expect(ET::PUSHBACK, 0, 0, 1, true);
    v.push_back(20); sh.push_back(20);                               expect(ET::PUSHBACK, 1, 1, 2, true);
    v.emplace_back(30); sh.push_back(30);                            expect(ET::EMPLACEBACK, 2, 2, 3, true);
    (void)v.insert(v.begin() + 1, 15); sh.insert(sh.begin() + 1, 15); expect(ET::INSERT, 1, 3, 4, true);
    v.pop_back(); sh.pop_back();                                     expect(ET::POPBACK, -1, 4, 3, true);
    (void)v.erase(v.begin()); sh.erase(sh.begin());                  expect(ET::ERASE, 0, 3, 2, true);
    (void)v.erase(v.begin(), v.begin() + 1); sh.erase(sh.begin(), sh.begin() + 1); expect(ET::ERASE, 0, 2, 1, true);
    {
        // A range insert is a series of single inserts: one INSERT event per element, and the
        // sizes in those events must chain from the old size to the new one without a gap.
        const std::vector<int> more{7, 8, 9};
        const std::size_t oldN = sh.size();
        (void)v.insert(v.cend(), more.begin(), more.end());
        sh.insert(sh.end(), more.begin(), more.end());
        ++steps;
        bool ok = rec.size() == more.size();
        for (std::size_t i = 0; ok && i < rec.size(); ++i) {
            ok = rec[i].type == static_cast<int>(ET::INSERT) && rec[i].oldSize == oldN + i &&
                 rec[i].newSize == oldN + i + 1 && rec[i].index == oldN + i;
            if (!rec[i].self) ++selfBad;
            if (rec[i].sizeAtCall != rec[i].newSize) ++sizeBad;
        }
        if (!ok) ++bad;
        rec.clear();
    }
    {
        const std::size_t oldN = sh.size();
        const std::size_t removed = v.remove_if([](const int& x) { return x % 2 == 0; });
        sh.erase(std::remove_if(sh.begin(), sh.end(), [](int x) { return x % 2 == 0; }), sh.end());
        if (removed != oldN - sh.size()) ++bad;
        expect(ET::REMOVE, -1, oldN, sh.size(), true);
    }
    {
        const std::size_t capBefore = v.capacity();
        v.reserve(100);
        expect(ET::RESERVE, 0, capBefore, 100, false);
        const std::size_t capNow = v.capacity();
        v.shrink_to_fit();
        expect(ET::SHRINK, 0, capNow, sh.size(), false);
    }
    { const std::size_t oldN = sh.size(); v.clear(); sh.clear(); expect(ET::CLEAR, 0, oldN, 0, true); }

    // Two listeners both hear an event; after unsubscribe() only the other one does.
    int a = 0, b = 0;
    Observed w;
    const auto ha = w.subscribe([&](const Observed&, Observed::EventData) { ++a; });
    const auto hb = w.subscribe([&](const Observed&, Observed::EventData) { ++b; });
    w.push_back(1);
    const bool both = a == 1 && b == 1;
    w.unsubscribe(ha);
    w.push_back(2);
    const bool onlyB = a == 1 && b == 2;
    (void)hb;
    w.unsubscribe(0); // the surviving listener moved down to slot 0
    w.push_back(3);
    const bool none = a == 1 && b == 2;

    g_events[11] = static_cast<double>(steps);
    g_events[12] = static_cast<double>(bad);
    g_events[13] = static_cast<double>(selfBad);
    g_events[14] = static_cast<double>(sizeBad);
    g_events[15] = both ? 1 : 0;
    g_events[16] = onlyB ? 1 : 0;
    g_events[17] = none ? 1 : 0;
}

// ======================================================================
//  alloc: a stateful allocator, and who frees what
// ======================================================================
struct Block {
    int id;
    int selected;
};
std::map<void*, Block> g_blocks;
std::uint64_t g_crossFrees = 0;
std::uint64_t g_blockAllocs = 0;

// Equality is by id. `selected` marks an allocator produced by select_on_container_copy_construction
// (which returns a different id on purpose, so the result is recognisable).
template <class T, bool POCCA, bool POCMA, bool POCS> struct TA {
    using value_type = T;
    using propagate_on_container_copy_assignment = std::bool_constant<POCCA>;
    using propagate_on_container_move_assignment = std::bool_constant<POCMA>;
    using propagate_on_container_swap = std::bool_constant<POCS>;
    using is_always_equal = std::false_type;
    template <class U> struct rebind { using other = TA<U, POCCA, POCMA, POCS>; };

    int id;
    int selected;
    TA(int i = 0, int s = 0) noexcept : id(i), selected(s) {}
    template <class U> TA(const TA<U, POCCA, POCMA, POCS>& o) noexcept : id(o.id), selected(o.selected) {}

    T* allocate(std::size_t n) {
        void* p = ::operator new(n * sizeof(T));
        g_blocks[p] = {id, selected};
        ++g_blockAllocs;
        return static_cast<T*>(p);
    }
    void deallocate(T* p, std::size_t) noexcept {
        auto it = g_blocks.find(p);
        if (it == g_blocks.end() || it->second.id != id) ++g_crossFrees;
        if (it != g_blocks.end()) g_blocks.erase(it);
        ::operator delete(static_cast<void*>(p));
    }
    TA select_on_container_copy_construction() const { return TA(id + 100, 1); }
    template <class U> bool operator==(const TA<U, POCCA, POCMA, POCS>& o) const noexcept { return id == o.id; }
};

using AllocProp = TA<int, true, true, true>;
using AllocNone = TA<int, false, false, false>;
using VProp = VectorPro::Vector<int, AllocProp>;
using VNone = VectorPro::Vector<int, AllocNone>;

// Which allocator does this vector hold now? It has no accessor, so make it allocate and
// look at who owns the new block.
template <class V> int held_id(V& v) {
    v.reserve(v.capacity() + 7);
    auto it = g_blocks.find(static_cast<void*>(std::to_address(v.data_ptr())));
    return it == g_blocks.end() ? -1 : it->second.id;
}

template <class V> void fill(V& v, int base, int n) {
    for (int i = 0; i < n; ++i) v.push_back(base + i);
}
template <class V, class W> bool same_contents(const V& a, const W& b) {
    if (a.size() != b.size()) return false;
    for (std::size_t i = 0; i < a.size(); ++i)
        if (a[i] != b[i]) return false;
    return true;
}
void* raw(auto p) { return static_cast<void*>(std::to_address(p)); }

constexpr int kAllocChecks = 13;
double g_alloc[kAllocChecks * 2] = {};
auto set_check = [](int i, double observed, double expected) { g_alloc[2 * i] = observed; g_alloc[2 * i + 1] = expected; };

void alloc_run() {
    for (double& d : g_alloc) d = 0;
    g_crossFrees = 0;
    g_blockAllocs = 0;
    const std::size_t blocks0 = g_blocks.size();
    {
        // 0: copy construction takes select_on_container_copy_construction() of the source's allocator
        VProp src{AllocProp(1)};
        fill(src, 0, 5);
        VProp dst(src);
        set_check(0, held_id(dst), 101);
    }
    {
        // 1, 2: copy assignment, POCCA = true, unequal allocators, destination too small
        VProp src{AllocProp(1)};
        fill(src, 100, 20);
        VProp dst{AllocProp(2)};
        fill(dst, 0, 3);
        dst = src;
        const bool equal = same_contents(dst, src);
        set_check(1, held_id(dst), 1);
        set_check(2, equal ? 1 : 0, 1);
    }
    {
        // 3: copy assignment, POCCA = false, unequal allocators: the destination keeps its own
        VNone src{AllocNone(1)};
        fill(src, 100, 20);
        VNone dst{AllocNone(2)};
        fill(dst, 0, 3);
        dst = src;
        set_check(3, held_id(dst), 2);
    }
    {
        // 4, 5: move assignment, POCMA = true: the allocator travels with the buffer
        VProp src{AllocProp(1)};
        fill(src, 0, 30);
        void* srcData = raw(src.data_ptr());
        VProp dst{AllocProp(2)};
        fill(dst, 500, 4);
        dst = std::move(src);
        set_check(5, raw(dst.data_ptr()) == srcData && src.size() == 0 ? 1 : 0, 1);
        set_check(4, held_id(dst), 1);
    }
    {
        // 6, 7: move assignment, POCMA = false, unequal allocators: elements move one by one
        VNone src{AllocNone(1)};
        fill(src, 0, 30);
        void* srcData = raw(src.data_ptr());
        VNone dst{AllocNone(2)};
        fill(dst, 500, 4);
        std::vector<int> expect;
        for (int i = 0; i < 30; ++i) expect.push_back(i);
        dst = std::move(src);
        const bool ok = raw(dst.data_ptr()) != srcData && same_contents(dst, expect) && src.size() == 0;
        set_check(7, ok ? 1 : 0, 1);
        set_check(6, held_id(dst), 2);
    }
    {
        // 8: move assignment, POCMA = false, equal allocators: the buffer is stolen
        VNone src{AllocNone(1)};
        fill(src, 0, 30);
        void* srcData = raw(src.data_ptr());
        VNone dst{AllocNone(1)};
        fill(dst, 500, 4);
        dst = std::move(src);
        set_check(8, raw(dst.data_ptr()) == srcData ? 1 : 0, 1);
    }
    {
        // 9: swap with POCS = true exchanges the allocators together with the buffers
        VProp a{AllocProp(1)};
        VProp b{AllocProp(2)};
        fill(a, 0, 6);
        fill(b, 50, 9);
        a.swap(b);
        const bool contents = a.size() == 9 && b.size() == 6 && a[0] == 50 && b[0] == 0;
        set_check(9, contents ? held_id(a) : -1, 2);
    }
    {
        // 10: move construction keeps the allocator and allocates nothing
        VProp src{AllocProp(1)};
        fill(src, 0, 12);
        const std::uint64_t before = g_blockAllocs;
        VProp dst(std::move(src));
        const bool noAlloc = g_blockAllocs == before;
        set_check(10, noAlloc ? held_id(dst) : -1, 1);
    }
    set_check(11, static_cast<double>(g_crossFrees), 0);
    set_check(12, static_cast<double>(g_blocks.size() - blocks0), 0);
}

// ======================================================================
//  exc: a throw at every copy step
// ======================================================================
struct Injected {};
int g_throwAt = -1;
int g_copyCounter = 0;
struct Tr {
    int v = 0;
    Tr() = default;
    Tr(int x) : v(x) {} // NOLINT: implicit on purpose
    // A user-declared copy constructor suppresses the implicit move, and this one may throw,
    // so reallocation has to copy (std::move_if_noexcept) and every copy is a throw point.
    Tr(const Tr& o) : v(o.v) {
        if (g_throwAt >= 0 && g_copyCounter++ == g_throwAt) throw Injected{};
    }
    Tr& operator=(const Tr&) = default;
};
using TVec = VectorPro::Vector<Tr>;

constexpr int kExcFields = 8;
double g_exc[kExcFields] = {};

void exc_run(int fill, int mode) {
    int points = 0, thrown = 0, leaks = 0, sizeChanged = 0, contentChanged = 0, srcChanged = 0, usable = 0, capChanged = 0;
    for (int t = 0; t < 4 * fill + 64; ++t) {
        bool threw = false;
        const std::int64_t live0 = live();
        {
            g_throwAt = -1;
            TVec dst, src;
            if (mode == 0) {
                for (int i = 0; i < fill; ++i) dst.push_back(Tr(i));
                dst.shrink_to_fit(); // full, so push_back must reallocate
            } else if (mode == 1) {
                for (int i = 0; i < fill; ++i) src.push_back(Tr(i));
            } else if (mode == 2) {
                for (int i = 0; i < 5; ++i) dst.push_back(Tr(100 + i));
                dst.shrink_to_fit();
                for (int i = 0; i < fill; ++i) src.push_back(Tr(i)); // larger than the destination's capacity
            } else {
                for (int i = 0; i < 5; ++i) dst.push_back(Tr(100 + i));
                dst.reserve(64);
                for (int i = 0; i < 20; ++i) src.push_back(Tr(i)); // fits in the destination's capacity
            }
            std::array<int, 64> snapD{}, snapS{};
            const std::size_t dSize = dst.size(), dCap = dst.capacity(), sSize = src.size();
            for (std::size_t i = 0; i < dSize && i < 64; ++i) snapD[i] = dst[i].v;
            for (std::size_t i = 0; i < sSize && i < 64; ++i) snapS[i] = src[i].v;
            const Tr extra(99);

            g_copyCounter = 0;
            g_throwAt = t;
            try {
                if (mode == 0) dst.push_back(extra);
                else if (mode == 1) { TVec copy(src); (void)copy; }
                else dst = src;
            } catch (const Injected&) { threw = true; }
            g_throwAt = -1;

            if (threw) {
                ++thrown;
                bool contentBad = false;
                if (dst.size() != dSize) ++sizeChanged;
                for (std::size_t i = 0; i < dSize && i < dst.size() && i < 64; ++i)
                    if (dst[i].v != snapD[i]) contentBad = true;
                if (contentBad) ++contentChanged;
                if (dst.capacity() != dCap) ++capChanged;
                bool srcBad = src.size() != sSize;
                for (std::size_t i = 0; i < sSize && i < src.size() && i < 64; ++i)
                    if (src[i].v != snapS[i]) srcBad = true;
                if (srcBad) ++srcChanged;
                // Both containers must still work.
                const std::size_t before = dst.size();
                dst.push_back(Tr(7));
                src.push_back(Tr(8));
                if (dst.size() == before + 1 && dst.back().v == 7 && src.back().v == 8) ++usable;
            }
        }
        if (threw && live() != live0) ++leaks; // everything the attempt allocated must be gone again
        if (threw) ++points;
        if (!threw) break; // the operation completed: no copy step is left to fail
    }
    g_exc[0] = points;
    g_exc[1] = thrown;
    g_exc[2] = leaks;
    g_exc[3] = sizeChanged;
    g_exc[4] = contentChanged;
    g_exc[5] = srcChanged;
    g_exc[6] = usable;
    g_exc[7] = capChanged;
}

// ======================================================================
//  iter: a real contiguous iterator
// ======================================================================
double g_iter[9] = {};

void iter_run() {
    using V = VectorPro::Vector<int>;
    using It = V::iterator;
    using CIt = V::const_iterator;
    for (double& d : g_iter) d = 0;

    // Compile-time properties of the iterator types, evaluated (not static_asserted) so a
    // regression shows up as a failed check instead of a build error.
    const bool props[] = {
        std::contiguous_iterator<It>,
        std::contiguous_iterator<CIt>,
        std::random_access_iterator<It>,
        std::is_convertible_v<It, CIt>,
        !std::is_convertible_v<CIt, It>,
        !std::is_same_v<It, int*>,
        std::sized_sentinel_for<It, It>,
        std::totally_ordered<It>,
    };
    double ok = 0;
    for (bool b : props) ok += b ? 1 : 0;
    g_iter[0] = ok;
    g_iter[1] = static_cast<double>(sizeof(props) / sizeof(props[0]));

    constexpr int n = 50;
    V v;
    for (int i = 0; i < n; ++i) v.push_back((i * 37) % 101);
    const int* data = std::to_address(v.data_ptr());
    std::uint64_t checks = 0, bad = 0;
    auto check = [&](bool good) { ++checks; if (!good) ++bad; };

    It b = v.begin();
    It e = v.end();
    check(e - b == n);
    check(std::distance(b, e) == n);
    check(std::to_address(b) == data);
    for (int i = 0; i < n; ++i) {
        It it = b + i;
        check(&*it == data + i);
        check(std::to_address(it) == data + i);
        check(b[i] == v[static_cast<std::size_t>(i)]);
        check((i + b) == it);
        check(it - b == i);
        check((it - i) == b);
        It m = b;
        m += i;
        check(m == it);
        m -= i;
        check(m == b);
        check((b < it) == (i > 0));
        check((b <= it) && (it >= b) && ((it > b) == (i > 0)));
        check((it != e) == (i < n));
        CIt c = it; // implicit iterator -> const_iterator conversion
        check(&*c == data + i);
        check(c - v.cbegin() == i);
    }
    check(b + n == e);
    check((e - 1) + 1 == e);

    // reverse iteration visits the elements back to front
    {
        int idx = n - 1;
        bool inOrder = true;
        for (auto r = v.rbegin(); r != v.rend(); ++r, --idx) inOrder = inOrder && *r == v[static_cast<std::size_t>(idx)];
        check(inOrder && idx == -1);
    }
    // span: same storage, same size, writes through the span are visible through the vector
    {
        std::span<int> s = v.as_span();
        check(s.size() == v.size() && s.data() == v.begin().operator->());
        s[3] = 4242;
        check(v[3] == 4242);
        const V& cv = v;
        std::span<const int> cs = cv.as_span();
        check(cs.data() == data && cs.size() == v.size());
    }
    // standard algorithms over the iterator pair
    std::sort(v.begin(), v.end());
    check(std::is_sorted(v.begin(), v.end()));
    std::reverse(v.begin(), v.end());
    check(std::is_sorted(v.rbegin(), v.rend()));
    g_iter[2] = static_cast<double>(checks);
    g_iter[3] = static_cast<double>(bad);

    // an empty vector
    V empty;
    const bool emptyOk = empty.begin() == empty.end() && empty.as_span().empty() && empty.cbegin() == empty.cend() &&
                         empty.rbegin() == empty.rend();
    g_iter[4] = emptyOk ? 1 : 0;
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

EMSCRIPTEN_KEEPALIVE int verify_growth_run(int n) {
    if (n < 2000 || n > 400000) return 0;
    growth_run(n);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double verify_growth_result(int i) { return i >= 0 && i < kGrowthCases * kGrowthFields ? g_growth[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_alias_run() { alias_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_alias_result(int i) { return i >= 0 && i < 12 ? g_alias[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_events_run() { events_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_events_result(int i) { return i >= 0 && i < 18 ? g_events[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_alloc_run() { alloc_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_alloc_result(int i) { return i >= 0 && i < kAllocChecks * 2 ? g_alloc[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_exc_run(int fill, int mode) {
    if (fill < 6 || fill > 40 || mode < 0 || mode > 3) return 0;
    exc_run(fill, mode);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double verify_exc_result(int i) { return i >= 0 && i < kExcFields ? g_exc[i] : -1.0; }

EMSCRIPTEN_KEEPALIVE int verify_iter_run() { iter_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_iter_result(int i) { return i >= 0 && i < 9 ? g_iter[i] : -1.0; }

} // extern "C"
