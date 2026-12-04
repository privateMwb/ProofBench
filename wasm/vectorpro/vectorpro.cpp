// WASM binding for VectorPro::Vector<int> (events enabled, so the page can show the event stream).
// A small C API: one live vector for the interactive demo, an aliasing probe, and a self-contained
// "growth policy" experiment. Only the library's public API is used. The library does not expose
// its allocation count, so a reallocation is detected the way a user would: capacity() changed.
#include <emscripten/emscripten.h>

#include <VectorPro/Vector.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <vector>

namespace {

constexpr int kMaxElements = 4096; // the demo draws every slot
constexpr int kMaxPush = 2'000'000;

// One abstract handle over the three growth ratios the page offers, so the demo can switch
// policy at run time while each ratio is still a real compile-time instantiation of the library.
struct Event {
    int type;
    int index;
    int oldSize;
    int newSize;
};

struct AnyVec {
    virtual ~AnyVec() = default;
    virtual void push_back(int v) = 0;
    virtual void pop_back() = 0;
    virtual void insert(int index, int v) = 0;
    virtual void erase(int index) = 0;
    virtual void clear() = 0;
    virtual void reserve(int n) = 0;
    virtual void shrink_to_fit() = 0;
    virtual void push_alias(int index) = 0;   // v.push_back(v[index])
    virtual void insert_alias(int pos, int index) = 0; // v.insert(pos, v[index])
    virtual int size() const = 0;
    virtual int capacity() const = 0;
    virtual int at(int i) const = 0;
    virtual std::uintptr_t address() const = 0;
    virtual int span_sum() const = 0;
    virtual int iter_sum() const = 0;
};

std::vector<Event> g_events;

template <std::size_t N, std::size_t D> struct Holder final : AnyVec {
    using V = VectorPro::Vector<int, std::allocator<int>, N, D, true>;
    V v;
    Holder() {
        (void)v.subscribe([](const V&, typename V::EventData e) {
            g_events.push_back({static_cast<int>(e.type), static_cast<int>(e.index), static_cast<int>(e.oldSize),
                                static_cast<int>(e.newSize)});
        });
    }
    void push_back(int x) override { v.push_back(x); }
    void pop_back() override { v.pop_back(); }
    void insert(int index, int x) override { (void)v.insert(v.begin() + index, x); }
    void erase(int index) override { (void)v.erase(v.begin() + index); }
    void clear() override { v.clear(); }
    void reserve(int n) override { v.reserve(static_cast<std::size_t>(n)); }
    void shrink_to_fit() override { v.shrink_to_fit(); }
    void push_alias(int index) override { v.push_back(v[static_cast<std::size_t>(index)]); }
    void insert_alias(int pos, int index) override {
        (void)v.insert(v.begin() + pos, v[static_cast<std::size_t>(index)]);
    }
    int size() const override { return static_cast<int>(v.size()); }
    int capacity() const override { return static_cast<int>(v.capacity()); }
    int at(int i) const override { return v[static_cast<std::size_t>(i)]; }
    std::uintptr_t address() const override { return reinterpret_cast<std::uintptr_t>(v.data_ptr()); }
    int span_sum() const override {
        int s = 0;
        for (int x : v.as_span()) s += x;
        return s;
    }
    int iter_sum() const override {
        int s = 0;
        for (auto it = v.cbegin(); it != v.cend(); ++it) s += *it;
        return s;
    }
};

std::unique_ptr<AnyVec> make(int policy) {
    switch (policy) {
    case 1: return std::make_unique<Holder<3, 2>>();
    case 2: return std::make_unique<Holder<5, 4>>();
    default: return std::make_unique<Holder<2, 1>>();
    }
}

std::unique_ptr<AnyVec> g_vec;
int g_policy = 0;
int g_lastRealloc = 0; // 1 if the last write changed capacity
int g_capBefore = 0;
int g_capAfter = 0;
int g_moved = 0;       // 1 if the last write moved the buffer in memory
double g_alias[6] = {};
double g_growth[8] = {};
std::vector<int> g_steps; // [size at growth, new capacity] pairs from the last growth run

template <class F> int write(F&& op) {
    if (!g_vec) return 0;
    g_capBefore = g_vec->capacity();
    const std::uintptr_t addr = g_vec->address();
    g_events.clear();
    op();
    g_capAfter = g_vec->capacity();
    g_lastRealloc = g_capAfter != g_capBefore ? 1 : 0;
    g_moved = (g_vec->address() != addr && addr != 0) ? 1 : 0;
    return 1;
}

// Pushes `n` ints into an empty vector with the chosen ratio and records every reallocation.
// Results: [reallocations, elements copied, final capacity, unused slots %, copies per push,
//           first capacity, ratio numerator, ratio denominator].
template <std::size_t N, std::size_t D> void run_growth(int n) {
    VectorPro::Vector<int, std::allocator<int>, N, D> v;
    g_steps.clear();
    double copied = 0;
    int reallocs = 0;
    std::size_t cap = v.capacity();
    int first = 0;
    for (int i = 0; i < n; ++i) {
        const std::size_t before = v.size();
        v.push_back(i);
        if (v.capacity() != cap) {
            cap = v.capacity();
            ++reallocs;
            copied += static_cast<double>(before);
            if (first == 0) first = static_cast<int>(cap);
            if (g_steps.size() < 128) {
                g_steps.push_back(static_cast<int>(before));
                g_steps.push_back(static_cast<int>(cap));
            }
        }
    }
    g_growth[0] = reallocs;
    g_growth[1] = copied;
    g_growth[2] = static_cast<double>(v.capacity());
    g_growth[3] = 100.0 * static_cast<double>(v.capacity() - v.size()) / static_cast<double>(v.capacity());
    g_growth[4] = copied / n;
    g_growth[5] = first;
    g_growth[6] = static_cast<double>(N);
    g_growth[7] = static_cast<double>(D);
}

} // namespace

extern "C" {

// policy: 0 = 2/1, 1 = 3/2, 2 = 5/4. Returns 1 on success.
EMSCRIPTEN_KEEPALIVE
int vp_create(int policy, int reserve) {
    if (policy < 0 || policy > 2 || reserve < 0 || reserve > kMaxElements) return 0;
    g_vec = make(policy);
    g_policy = policy;
    g_events.clear();
    g_lastRealloc = 0;
    g_moved = 0;
    if (reserve > 0) g_vec->reserve(reserve);
    g_capBefore = g_capAfter = g_vec->capacity();
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int vp_push(int v) {
    if (!g_vec || g_vec->size() >= kMaxElements) return 0;
    return write([&] { g_vec->push_back(v); });
}

EMSCRIPTEN_KEEPALIVE
int vp_pop() {
    if (!g_vec || g_vec->size() == 0) return 0;
    return write([&] { g_vec->pop_back(); });
}

EMSCRIPTEN_KEEPALIVE
int vp_insert(int index, int v) {
    if (!g_vec || index < 0 || index > g_vec->size() || g_vec->size() >= kMaxElements) return 0;
    return write([&] { g_vec->insert(index, v); });
}

EMSCRIPTEN_KEEPALIVE
int vp_erase(int index) {
    if (!g_vec || index < 0 || index >= g_vec->size()) return 0;
    return write([&] { g_vec->erase(index); });
}

EMSCRIPTEN_KEEPALIVE
int vp_clear() { return write([&] { g_vec->clear(); }); }

EMSCRIPTEN_KEEPALIVE
int vp_reserve(int n) {
    if (!g_vec || n < 0 || n > kMaxElements) return 0;
    return write([&] { g_vec->reserve(n); });
}

EMSCRIPTEN_KEEPALIVE
int vp_shrink() { return write([&] { g_vec->shrink_to_fit(); }); }

// v.push_back(v[index]): the argument is a reference into the vector being grown.
EMSCRIPTEN_KEEPALIVE
int vp_push_alias(int index) {
    if (!g_vec || index < 0 || index >= g_vec->size() || g_vec->size() >= kMaxElements) return 0;
    return write([&] { g_vec->push_alias(index); });
}

// v.insert(pos, v[index])
EMSCRIPTEN_KEEPALIVE
int vp_insert_alias(int pos, int index) {
    if (!g_vec || pos < 0 || pos > g_vec->size() || index < 0 || index >= g_vec->size() ||
        g_vec->size() >= kMaxElements)
        return 0;
    return write([&] { g_vec->insert_alias(pos, index); });
}

EMSCRIPTEN_KEEPALIVE int vp_size() { return g_vec ? g_vec->size() : 0; }
EMSCRIPTEN_KEEPALIVE int vp_capacity() { return g_vec ? g_vec->capacity() : 0; }
EMSCRIPTEN_KEEPALIVE int vp_at(int i) { return g_vec && i >= 0 && i < g_vec->size() ? g_vec->at(i) : 0; }
EMSCRIPTEN_KEEPALIVE int vp_policy() { return g_policy; }
EMSCRIPTEN_KEEPALIVE int vp_last_realloc() { return g_lastRealloc; }
EMSCRIPTEN_KEEPALIVE int vp_last_moved() { return g_moved; }
EMSCRIPTEN_KEEPALIVE int vp_cap_before() { return g_capBefore; }
EMSCRIPTEN_KEEPALIVE int vp_cap_after() { return g_capAfter; }

// Sum of the elements through std::span and through iterators (they must agree).
EMSCRIPTEN_KEEPALIVE int vp_span_sum() { return g_vec ? g_vec->span_sum() : 0; }
EMSCRIPTEN_KEEPALIVE int vp_iter_sum() { return g_vec ? g_vec->iter_sum() : 0; }

// ---- the event stream of the last write ---------------------------------
EMSCRIPTEN_KEEPALIVE int vp_event_count() { return static_cast<int>(g_events.size()); }
EMSCRIPTEN_KEEPALIVE int vp_event_type(int i) {
    return i >= 0 && static_cast<std::size_t>(i) < g_events.size() ? g_events[static_cast<std::size_t>(i)].type : -1;
}
EMSCRIPTEN_KEEPALIVE int vp_event_index(int i) {
    return i >= 0 && static_cast<std::size_t>(i) < g_events.size() ? g_events[static_cast<std::size_t>(i)].index : -1;
}
EMSCRIPTEN_KEEPALIVE int vp_event_old(int i) {
    return i >= 0 && static_cast<std::size_t>(i) < g_events.size() ? g_events[static_cast<std::size_t>(i)].oldSize : -1;
}
EMSCRIPTEN_KEEPALIVE int vp_event_new(int i) {
    return i >= 0 && static_cast<std::size_t>(i) < g_events.size() ? g_events[static_cast<std::size_t>(i)].newSize : -1;
}

// ---- aliasing demo -------------------------------------------------------
// Builds {10, 20, ..., 80} with capacity exactly 8 (so it is full), then calls
// push_back(v[2]) and insert(begin, v[7]) with references into the vector itself.
// Results: [capBefore, capAfter, pushed value, expected, inserted value, expected].
EMSCRIPTEN_KEEPALIVE
int vp_alias_run() {
    VectorPro::Vector<int> v{10, 20, 30, 40, 50, 60, 70, 80};
    g_alias[0] = static_cast<double>(v.capacity());
    v.push_back(v[2]);
    g_alias[1] = static_cast<double>(v.capacity());
    g_alias[2] = v[v.size() - 1];
    g_alias[3] = 30;
    (void)v.insert(v.begin(), v[7]);
    g_alias[4] = v[0];
    g_alias[5] = 80;
    return 1;
}
EMSCRIPTEN_KEEPALIVE double vp_alias_result(int i) { return i >= 0 && i < 6 ? g_alias[i] : -1.0; }

// ---- growth experiment ---------------------------------------------------
EMSCRIPTEN_KEEPALIVE
int vp_growth_run(int policy, int n) {
    if (policy < 0 || policy > 2 || n < 1 || n > kMaxPush) return 0;
    if (policy == 0) run_growth<2, 1>(n);
    else if (policy == 1) run_growth<3, 2>(n);
    else run_growth<5, 4>(n);
    return 1;
}
EMSCRIPTEN_KEEPALIVE double vp_growth_result(int i) { return i >= 0 && i < 8 ? g_growth[i] : -1.0; }
EMSCRIPTEN_KEEPALIVE int vp_growth_step_count() { return static_cast<int>(g_steps.size() / 2); }
EMSCRIPTEN_KEEPALIVE int vp_growth_step_size(int i) {
    return i >= 0 && static_cast<std::size_t>(2 * i) < g_steps.size() ? g_steps[static_cast<std::size_t>(2 * i)] : -1;
}
EMSCRIPTEN_KEEPALIVE int vp_growth_step_cap(int i) {
    return i >= 0 && static_cast<std::size_t>(2 * i + 1) < g_steps.size() ? g_steps[static_cast<std::size_t>(2 * i + 1)] : -1;
}

} // extern "C"
