// WASM binding for HashMapPro::HashMap<int, int>.
// A small C API: one live map for the interactive demo, a move-semantics probe, and a
// self-contained "chain length" experiment. Only the library's public API is used. The
// library does not expose bucket indices, so the page derives them exactly as the library
// does: hash(key) & (capacity() - 1).
#include <emscripten/emscripten.h>

#include <HashMapPro/HashMap.h>

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <vector>

namespace {

using Map = HashMapPro::HashMap<int, int>;

constexpr int kMaxBuckets = 1 << 20;
constexpr int kMaxKeys = 1'000'000;

std::unique_ptr<Map> g_map;
int g_lastValue = 0;
int g_grew = 0;
double g_move[6] = {};

struct Entry {
    int key;
    int value;
    int bucket;
};
std::vector<Entry> g_snap;

template <class Hash, class M> int bucket_of(const M& m, int key) {
    return static_cast<int>(Hash{}(key) & (m.capacity() - 1));
}

// A custom Hash functor: the SplitMix64 finalizer, which spreads every input bit.
struct Mixed {
    std::size_t operator()(int k) const noexcept {
        std::uint64_t z = static_cast<std::uint32_t>(k) + 0x9E3779B97F4A7C15ULL;
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
        return static_cast<std::size_t>(z ^ (z >> 31));
    }
};

struct SplitMix64 {
    std::uint64_t s;
    std::uint64_t next() {
        std::uint64_t z = (s += 0x9E3779B97F4A7C15ULL);
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
        return z ^ (z >> 31);
    }
};

double g_chain[8] = {};
double g_hist[11] = {};

// Fills a map with `n` keys of the given pattern and measures how the keys spread over buckets.
template <class Hash> void run_chains(int n, int buckets, int pattern, int seed) {
    HashMapPro::HashMap<int, int, Hash> m(static_cast<std::size_t>(buckets));
    SplitMix64 rng{static_cast<std::uint32_t>(seed)};
    int rehashes = 0;
    for (int i = 0; i < n; ++i) {
        int key = i;
        if (pattern == 1) key = static_cast<int>(rng.next() & 0x7FFFFFFFULL);
        else if (pattern == 2) key = i * 1024;
        else if (pattern == 3) key = i * 65536;
        const std::size_t before = m.capacity();
        m.insert(key, i);
        if (m.capacity() != before) ++rehashes;
    }
    std::vector<int> chain(m.capacity(), 0);
    for (const auto& node : m) ++chain[static_cast<std::size_t>(bucket_of<Hash>(m, node.key))];

    int longest = 0, used = 0;
    double search = 0.0; // sum of (position in chain) over all keys = L(L+1)/2 per bucket
    for (int c : chain) {
        if (c > 0) ++used;
        if (c > longest) longest = c;
        search += 0.5 * c * (c + 1);
    }
    for (double& h : g_hist) h = 0;
    for (int c : chain) g_hist[c > 10 ? 10 : c] += 1;

    const double size = static_cast<double>(m.size());
    g_chain[0] = static_cast<double>(m.capacity());
    g_chain[1] = size;
    g_chain[2] = m.load_factor();
    g_chain[3] = longest;
    g_chain[4] = used ? size / used : 0.0;
    g_chain[5] = 100.0 * static_cast<double>(m.capacity() - static_cast<std::size_t>(used)) /
                 static_cast<double>(m.capacity());
    g_chain[6] = rehashes;
    g_chain[7] = size > 0 ? search / size : 0.0;
}

} // namespace

extern "C" {

// ---- lifecycle -------------------------------------------------------

// Returns 1 on success, 0 if the bucket count is out of range.
EMSCRIPTEN_KEEPALIVE
int hm_create(int buckets) {
    if (buckets < 1 || buckets > kMaxBuckets) return 0;
    g_map = std::make_unique<Map>(static_cast<std::size_t>(buckets));
    g_lastValue = 0;
    g_grew = 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
void hm_clear() {
    if (g_map) g_map->clear();
    g_grew = 0;
}

// ---- operations ------------------------------------------------------
// Every write records whether the bucket array grew (read with hm_last_grew()).

// insert(): returns 1 if the key was new, 0 if it was already present (and nothing changed).
EMSCRIPTEN_KEEPALIVE
int hm_insert(int key, int value) {
    if (!g_map) return 0;
    const std::size_t before = g_map->capacity();
    const bool isNew = !g_map->contains(key);
    g_map->insert(key, value);
    g_grew = g_map->capacity() != before ? 1 : 0;
    return isNew ? 1 : 0;
}

// map[key] = value: returns 1 if the key was new (inserted with a default, then assigned).
EMSCRIPTEN_KEEPALIVE
int hm_set(int key, int value) {
    if (!g_map) return 0;
    const std::size_t before = g_map->capacity();
    const bool isNew = !g_map->contains(key);
    (*g_map)[key] = value;
    g_grew = g_map->capacity() != before ? 1 : 0;
    return isNew ? 1 : 0;
}

// update(): returns 1 if the key was present and changed; never inserts.
EMSCRIPTEN_KEEPALIVE
int hm_update(int key, int value) {
    if (!g_map) return 0;
    g_grew = 0;
    return g_map->update(key, value) ? 1 : 0;
}

// Returns 1 if the key was present (value via hm_last_value()). Uses contains() + at().
EMSCRIPTEN_KEEPALIVE
int hm_get(int key) {
    if (!g_map || !g_map->contains(key)) return 0;
    g_lastValue = g_map->at(key);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int hm_last_value() { return g_lastValue; }

EMSCRIPTEN_KEEPALIVE
int hm_erase(int key) {
    if (!g_map) return 0;
    g_grew = 0;
    return g_map->erase(key) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
void hm_reserve(int count) {
    if (!g_map || count < 1 || count > kMaxKeys) return;
    const std::size_t before = g_map->capacity();
    g_map->reserve(static_cast<std::size_t>(count));
    g_grew = g_map->capacity() != before ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int hm_last_grew() { return g_grew; }

// ---- inspection ------------------------------------------------------

// Snapshots every entry in iteration order (bucket by bucket) and returns the count.
EMSCRIPTEN_KEEPALIVE
int hm_snapshot() {
    g_snap.clear();
    if (g_map) {
        for (const auto& node : *g_map) g_snap.push_back({node.key, node.value, bucket_of<std::hash<int>>(*g_map, node.key)});
    }
    return static_cast<int>(g_snap.size());
}

EMSCRIPTEN_KEEPALIVE
int hm_key_at(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_snap.size() ? g_snap[static_cast<std::size_t>(i)].key : 0; }

EMSCRIPTEN_KEEPALIVE
int hm_value_at(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_snap.size() ? g_snap[static_cast<std::size_t>(i)].value : 0; }

EMSCRIPTEN_KEEPALIVE
int hm_bucket_at(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_snap.size() ? g_snap[static_cast<std::size_t>(i)].bucket : 0; }

EMSCRIPTEN_KEEPALIVE
int hm_size() { return g_map ? static_cast<int>(g_map->size()) : 0; }

EMSCRIPTEN_KEEPALIVE
int hm_capacity() { return g_map ? static_cast<int>(g_map->capacity()) : 0; }

EMSCRIPTEN_KEEPALIVE
double hm_load_factor() { return g_map ? g_map->load_factor() : 0.0; }

EMSCRIPTEN_KEEPALIVE
double hm_max_load_factor() { return Map::max_load_factor(); }

// ---- move semantics --------------------------------------------------

// Copies the demo map, moves the copy, then inspects and reuses the moved-from map.
// Reads: hm_move_result(0..5) = moved-from capacity, moved-from size, new owner size,
// new owner capacity, reuse worked (1/0), moved-from capacity after reuse.
EMSCRIPTEN_KEEPALIVE
int hm_move_demo() {
    if (!g_map) return 0;
    Map src(*g_map);
    Map dst(std::move(src));
    g_move[0] = static_cast<double>(src.capacity()); // NOLINT: reading a moved-from map is the point
    g_move[1] = static_cast<double>(src.size());     // NOLINT
    g_move[2] = static_cast<double>(dst.size());
    g_move[3] = static_cast<double>(dst.capacity());
    src.insert(1, 1);                                // NOLINT: reuse after move
    g_move[4] = (src.size() == 1 && src.contains(1)) ? 1.0 : 0.0; // NOLINT
    g_move[5] = static_cast<double>(src.capacity()); // NOLINT
    return 1;
}

EMSCRIPTEN_KEEPALIVE
double hm_move_result(int i) { return i >= 0 && i < 6 ? g_move[i] : -1.0; }

// ---- chain-length experiment -----------------------------------------

// Inserts n keys into a fresh map and measures how they spread over the buckets.
// pattern: 0 sequential, 1 random, 2 multiples of 1024, 3 multiples of 65536.
// hash: 0 std::hash<int> (the library default), 1 a mixing functor.
// Returns 1 on success, 0 on invalid arguments. Read with hm_chain_result / hm_chain_hist.
EMSCRIPTEN_KEEPALIVE
int hm_run_chains(int n, int buckets, int pattern, int hash, int seed) {
    if (n < 1 || n > kMaxKeys || buckets < 1 || buckets > kMaxBuckets) return 0;
    if (pattern < 0 || pattern > 3 || hash < 0 || hash > 1) return 0;
    if (hash == 0) run_chains<std::hash<int>>(n, buckets, pattern, seed);
    else run_chains<Mixed>(n, buckets, pattern, seed);
    return 1;
}

// 0 capacity, 1 size, 2 load factor, 3 longest chain, 4 mean chain (non-empty buckets),
// 5 empty buckets %, 6 rehashes, 7 mean comparisons to find an existing key.
EMSCRIPTEN_KEEPALIVE
double hm_chain_result(int i) { return i >= 0 && i < 8 ? g_chain[i] : -1.0; }

// Number of buckets holding exactly i entries (i = 10 means 10 or more).
EMSCRIPTEN_KEEPALIVE
double hm_chain_hist(int i) { return i >= 0 && i < 11 ? g_hist[i] : -1.0; }

} // extern "C"
