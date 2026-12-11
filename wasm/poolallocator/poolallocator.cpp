// WASM binding for PoolPro::Pool<true> (statistics enabled, so the page can show them).
// A small C API over one live pool for the interactive demo. Only the library's public API is used.
// Every function takes and returns plain numbers; the page reads the state of every block with pa_block().
//
// The library does not say which blocks are virgin, on the free list or allocated, so the binding keeps a
// log of what the library told it: a block is "allocated" once allocate() / create() returned it,
// "free" once deallocate() / destroy() took it back, and "virgin" until either has happened (or after reset()).
//
// The library asserts its preconditions and a failed assert aborts the module, so this binding checks them
// first and returns an error code instead. The page can therefore not crash the module by pressing buttons.
#include <emscripten/emscripten.h>

#include <PoolPro/Pool.h>

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <span>
#include <utility>
#include <vector>

namespace {

using P = PoolPro::Pool<true>;

constexpr int kMaxBlocks = 256;

// Block states, as the page draws them.
constexpr int kVirgin = 0;
constexpr int kFree = 1;
constexpr int kRaw = 2;      // allocated with allocate() / allocateBatch()
constexpr int kParticle = 3; // allocated with create<Particle>()
constexpr int kVec4 = 4;     // allocated with create<Vec4>()

std::unique_ptr<P> g_pool;
std::byte* g_base = nullptr; // address of block 0
std::size_t g_stride = 0;
int g_count = 0;
int g_blockSize = 0;
int g_alignment = 0;
std::array<int, kMaxBlocks> g_state{};
std::vector<int> g_freeOrder; // indices on the free list, oldest first: the back is the most recently freed
int g_last[3] = {-1, 0, -1};
int g_dtors = 0;
int g_moveRes[9] = {};
const void* g_bombAt = nullptr;

struct Particle {
    float x, y, z;
    int id;
    Particle(float px, float py, float pz, int i) : x{px}, y{py}, z{pz}, id{i} {}
    ~Particle() { ++g_dtors; }
};
struct alignas(16) Vec4 {
    float v[4];
    Vec4() : v{0, 0, 0, 0} {}
};
struct Bomb {
    char pad[16];
    explicit Bomb(int) {
        g_bombAt = this;
        throw 1; // a constructor that fails
    }
};

bool is_pow2(int v) { return v > 0 && (v & (v - 1)) == 0; }

int index_of(const void* p) { return static_cast<int>((static_cast<const std::byte*>(p) - g_base) / static_cast<std::ptrdiff_t>(g_stride)); }
void* block_at(int i) { return g_base + static_cast<std::size_t>(i) * g_stride; }

// The library handed out block `i`: log it and say whether it came off the free list.
void took(int i, int kind) {
    const bool fromList = g_state[static_cast<std::size_t>(i)] == kFree;
    if (fromList) {
        const auto it = std::find(g_freeOrder.rbegin(), g_freeOrder.rend(), i);
        g_last[2] = (it == g_freeOrder.rbegin()) ? 1 : 0;
        g_freeOrder.erase(std::next(it).base());
    } else {
        g_last[2] = -1;
    }
    g_last[0] = i;
    g_last[1] = fromList ? 1 : 0;
    g_state[static_cast<std::size_t>(i)] = kind;
}

void gave_back(int i) {
    g_state[static_cast<std::size_t>(i)] = kFree;
    g_freeOrder.push_back(i);
}

void clear_log() {
    g_state.fill(kVirgin);
    g_freeOrder.clear();
    g_last[0] = -1;
    g_last[1] = 0;
    g_last[2] = -1;
}

} // namespace

extern "C" {

// Replaces the live pool. Block size 16..256 bytes, 4..256 blocks, alignment a power of two from 8 to 4096.
// Returns 1, or 0 for arguments the demo does not accept.
EMSCRIPTEN_KEEPALIVE
int pa_create(int block_size, int count, int alignment) {
    if (block_size < 16 || block_size > 256 || count < 4 || count > kMaxBlocks) return 0;
    if (!is_pow2(alignment) || alignment < 8 || alignment > 4096) return 0;
    g_pool = std::make_unique<P>(static_cast<std::size_t>(block_size), static_cast<std::size_t>(count), static_cast<std::size_t>(alignment));
    g_count = count;
    g_blockSize = block_size;
    g_alignment = alignment;
    g_stride = g_pool->blockStride();
    // The library does not expose its buffer. A fresh pool hands out block 0 first, so allocate once to learn the
    // address, then reset(): that restores the fresh state exactly (and clears the statistics).
    void* first = g_pool->allocate();
    g_base = static_cast<std::byte*>(first);
    g_pool->reset();
    g_dtors = 0;
    clear_log();
    return 1;
}

// allocate(). Returns the block's index, -1 when the pool is exhausted (nullptr), -2 for no pool.
// Afterwards pa_last(0) is the index, pa_last(1) is 1 when the block came off the free list (0: virgin memory),
// pa_last(2) is 1 when it was the most recently freed block (0: some other one, -1: not from the free list).
EMSCRIPTEN_KEEPALIVE
int pa_alloc() {
    if (!g_pool) return -2;
    void* p = g_pool->allocate();
    if (p == nullptr) return -1;
    const int i = index_of(p);
    took(i, kRaw);
    return i;
}

// allocateBatch(n) for n = 1..256. Returns how many blocks were returned (possibly fewer than n), -2 for no pool,
// -3 for an n the demo does not accept. The indices are read with pa_batch(i).
static int g_batch[kMaxBlocks];
EMSCRIPTEN_KEEPALIVE
int pa_alloc_batch(int n) {
    if (!g_pool) return -2;
    if (n < 1 || n > kMaxBlocks) return -3;
    std::array<void*, kMaxBlocks> out{};
    const std::size_t got = g_pool->allocateBatch(std::span<void*>(out.data(), static_cast<std::size_t>(n)));
    for (std::size_t k = 0; k < got; ++k) {
        const int i = index_of(out[k]);
        g_batch[k] = i;
        took(i, kRaw);
    }
    return static_cast<int>(got);
}

EMSCRIPTEN_KEEPALIVE
int pa_batch(int i) { return (i >= 0 && i < kMaxBlocks) ? g_batch[i] : -1; }

EMSCRIPTEN_KEEPALIVE
int pa_last_value(int field) { return (field >= 0 && field < 3) ? g_last[field] : -1; }

// Gives block `index` back: deallocate() for raw blocks, destroy<T>() for objects. Returns 1, 0 when that block
// is not allocated, -2 for no pool.
EMSCRIPTEN_KEEPALIVE
int pa_free(int index) {
    if (!g_pool) return -2;
    if (index < 0 || index >= g_count) return 0;
    const int s = g_state[static_cast<std::size_t>(index)];
    if (s < kRaw) return 0;
    void* p = block_at(index);
    if (s == kParticle) g_pool->destroy(static_cast<Particle*>(p));
    else if (s == kVec4) g_pool->destroy(static_cast<Vec4*>(p));
    else g_pool->deallocate(p);
    gave_back(index);
    return 1;
}

// deallocateBatch() of every second raw block (the first, third, ... in index order). Returns how many, -2 for no pool.
EMSCRIPTEN_KEEPALIVE
int pa_free_batch() {
    if (!g_pool) return -2;
    std::array<void*, kMaxBlocks> list{};
    std::array<int, kMaxBlocks> idx{};
    std::size_t n = 0;
    bool take = true;
    for (int i = 0; i < g_count; ++i) {
        if (g_state[static_cast<std::size_t>(i)] != kRaw) continue;
        if (take) {
            list[n] = block_at(i);
            idx[n] = i;
            ++n;
        }
        take = !take;
    }
    if (n == 0) return 0;
    g_pool->deallocateBatch(std::span<void*>(list.data(), n));
    for (std::size_t k = 0; k < n; ++k) gave_back(idx[k]);
    return static_cast<int>(n);
}

// create<T>(): 1 Particle(1, 2, 3, id), 2 Vec4 (alignas 16), 3 Bomb (its constructor throws).
// Returns the block index, -1 when exhausted, -2 no pool, -3 unknown kind or an alignment above the pool's, -4 the constructor threw.
EMSCRIPTEN_KEEPALIVE
int pa_create_obj(int kind) {
    if (!g_pool) return -2;
    try {
        switch (kind) {
        case 1: {
            Particle* p = g_pool->create<Particle>(1.0f, 2.0f, 3.0f, g_last[0] + 1);
            if (!p) return -1;
            const int i = index_of(p);
            took(i, kParticle);
            return i;
        }
        case 2: {
            if (static_cast<int>(alignof(Vec4)) > g_alignment) return -3;
            Vec4* p = g_pool->create<Vec4>();
            if (!p) return -1;
            const int i = index_of(p);
            took(i, kVec4);
            return i;
        }
        case 3: {
            g_bombAt = nullptr;
            Bomb* p = g_pool->create<Bomb>(0);
            return p ? 0 : -1;
        }
        default: return -3;
        }
    } catch (int) {
        // The constructor threw: the exception reached us and the library gave the block back. A block that was
        // virgin is now on the free list; one that came off the free list is back on top of it.
        if (g_bombAt != nullptr) {
            const int i = index_of(g_bombAt);
            if (g_state[static_cast<std::size_t>(i)] != kFree) gave_back(i);
        }
        return -4;
    }
}

// owns() of an address: 0 first block, 1 last block, 2 one byte into the first block, 3 one past the end,
// 4 nullptr, 5 an object on the stack. Returns 1 or 0, -2 for no pool, -3 for an unknown kind.
static const void* probe_ptr(int kind) {
    static int onStack = 0;
    switch (kind) {
    case 0: return g_base;
    case 1: return block_at(g_count - 1);
    case 2: return g_base + 1;
    case 3: return g_base + g_stride * static_cast<std::size_t>(g_count);
    case 4: return nullptr;
    case 5: return &onStack;
    default: return nullptr;
    }
}

EMSCRIPTEN_KEEPALIVE
int pa_probe(int kind) {
    if (!g_pool) return -2;
    if (kind < 0 || kind > 5) return -3;
    return g_pool->owns(probe_ptr(kind)) ? 1 : 0;
}

// deallocate() of an address that is not a block of this pool (kinds 2..5 of pa_probe). Returns 1 if the call changed
// nothing (used, free and the deallocation counter are as before), 0 if it did, -2 no pool, -3 unknown kind.
EMSCRIPTEN_KEEPALIVE
int pa_free_foreign(int kind) {
    if (!g_pool) return -2;
    if (kind < 2 || kind > 5) return -3;
    const std::size_t used = g_pool->usedBlocks();
    const std::size_t freeB = g_pool->freeBlocks();
    const std::size_t deallocs = g_pool->getStats().deallocations_;
    g_pool->deallocate(const_cast<void*>(probe_ptr(kind)));
    return (g_pool->usedBlocks() == used && g_pool->freeBlocks() == freeB && g_pool->getStats().deallocations_ == deallocs) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
int pa_reset() {
    if (!g_pool) return -2;
    g_pool->reset();
    clear_log();
    return 1;
}

// Moves the pool out (move construction), reads what is left in the source, then moves it back (move assignment)
// so the demo carries on. Results are read with pa_move_result(i):
//   0 source capacity   1 source totalBlocks   2 source usedBlocks   3 source allocate() returned nullptr
//   4 source still owns block 0 (1 = yes)   5 destination capacity   6 destination totalBlocks
//   7 destination usedBlocks   8 destination owns block 0 (1 = yes, so it is the same buffer)
EMSCRIPTEN_KEEPALIVE
int pa_move() {
    if (!g_pool) return -2;
    P dst(std::move(*g_pool));
    g_moveRes[0] = static_cast<int>(g_pool->capacity());
    g_moveRes[1] = static_cast<int>(g_pool->totalBlocks());
    g_moveRes[2] = static_cast<int>(g_pool->usedBlocks());
    g_moveRes[3] = g_pool->allocate() == nullptr ? 1 : 0;
    g_moveRes[4] = g_pool->owns(g_base) ? 1 : 0;
    g_moveRes[5] = static_cast<int>(dst.capacity());
    g_moveRes[6] = static_cast<int>(dst.totalBlocks());
    g_moveRes[7] = static_cast<int>(dst.usedBlocks());
    g_moveRes[8] = dst.owns(g_base) ? 1 : 0;
    *g_pool = std::move(dst);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int pa_move_result(int i) { return (i >= 0 && i < 9) ? g_moveRes[i] : -1; }

// 0 totalBlocks  1 usedBlocks  2 freeBlocks  3 capacity (bytes)  4 blockStride  5 block size asked for
// 6 alignment  7 virgin blocks (from the log)  8 blocks on the free list (from the log)  9 destructors run
// -1 unknown / no pool
EMSCRIPTEN_KEEPALIVE
int pa_info(int i) {
    if (!g_pool) return -1;
    switch (i) {
    case 0: return static_cast<int>(g_pool->totalBlocks());
    case 1: return static_cast<int>(g_pool->usedBlocks());
    case 2: return static_cast<int>(g_pool->freeBlocks());
    case 3: return static_cast<int>(g_pool->capacity());
    case 4: return static_cast<int>(g_pool->blockStride());
    case 5: return g_blockSize;
    case 6: return g_alignment;
    case 7: return static_cast<int>(std::count(g_state.begin(), g_state.begin() + g_count, kVirgin));
    case 8: return static_cast<int>(g_freeOrder.size());
    case 9: return g_dtors;
    default: return -1;
    }
}

// 0 totalAllocated_  1 peakUsed_  2 allocations_  3 deallocations_  -1 unknown / no pool
EMSCRIPTEN_KEEPALIVE
int pa_stat(int i) {
    if (!g_pool) return -1;
    const P::Stats& s = g_pool->getStats();
    switch (i) {
    case 0: return static_cast<int>(s.totalAllocated_);
    case 1: return static_cast<int>(s.peakUsed_);
    case 2: return static_cast<int>(s.allocations_);
    case 3: return static_cast<int>(s.deallocations_);
    default: return -1;
    }
}

// State of block i: 0 virgin, 1 free (on the free list), 2 allocated raw, 3 Particle, 4 Vec4. -1 out of range.
EMSCRIPTEN_KEEPALIVE
int pa_block(int i) { return (g_pool && i >= 0 && i < g_count) ? g_state[static_cast<std::size_t>(i)] : -1; }

} // extern "C"
