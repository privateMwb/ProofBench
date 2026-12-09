// WASM binding for ArenaPro::Arena<true> (statistics enabled, so the page can show them).
// A small C API over one live arena for the interactive demo. Only the library's public API is used.
// Every function takes and returns plain numbers; the page reads the block list with aa_block().
//
// The library asserts its preconditions (a power-of-two alignment no larger than the buffer's, at most
// eight open frames) and a failed assert aborts the module, so this binding checks them first and returns
// an error code instead. The page can therefore not crash the module by pressing buttons in any order.
#include <emscripten/emscripten.h>

#include <ArenaPro/Arena.h>
#include <ArenaPro/ArenaScope.h>

#include <cstddef>
#include <cstdint>
#include <memory>
#include <utility>
#include <vector>

namespace {

using A = ArenaPro::Arena<true>;

constexpr int kMaxCapacity = 65536;
constexpr int kMaxBlocks = 4096;
constexpr int kMaxFrames = 8; // the library's limit (kMaxFrameDepth_ is private)

struct Block {
    int offset;
    int size;
    int align;
    int kind; // 0 raw bytes, 1 Particle, 2 Vec4, 3 CacheLine, 5 storage left behind by a throwing constructor
    int depth; // frame depth when it was allocated
};

std::unique_ptr<A> g_arena;
std::vector<Block> g_blocks;
std::vector<std::size_t> g_frameBlocks; // block-log length at each open frame, so a rewind drops exactly its blocks
int g_baseAlign = 16;
int g_moveRes[8] = {};

struct Particle {
    float x, y;
    Particle(float px, float py) : x{px}, y{py} {}
};
struct alignas(16) Vec4 {
    float v[4];
    Vec4() : v{0, 0, 0, 0} {}
};
struct alignas(64) CacheLine {
    unsigned char bytes[64];
    CacheLine() : bytes{} {}
};
struct Bomb {
    char pad[32];
    explicit Bomb(int) { throw 1; } // a constructor that fails
};

bool is_pow2(int v) { return v > 0 && (v & (v - 1)) == 0; }

int offset_of(const std::byte* p) { return static_cast<int>(p - g_arena->view().data()); }

void note(int offset, int size, int align, int kind) {
    if (static_cast<int>(g_blocks.size()) < kMaxBlocks) {
        g_blocks.push_back({offset, size, align, kind, static_cast<int>(g_arena->frameDepth())});
    }
}

} // namespace

extern "C" {

// Replaces the live arena. Capacity 16..65536 bytes; base alignment a power of two from 16 to 4096.
// Returns 1, or 0 for arguments the demo does not accept.
EMSCRIPTEN_KEEPALIVE
int aa_create(int capacity, int base_align) {
    if (capacity < 16 || capacity > kMaxCapacity) return 0;
    if (!is_pow2(base_align) || base_align < 16 || base_align > 4096) return 0;
    g_arena = std::make_unique<A>(static_cast<std::size_t>(capacity), static_cast<std::size_t>(base_align));
    g_baseAlign = base_align;
    g_blocks.clear();
    g_frameBlocks.clear();
    return 1;
}

// allocate(size, align). Returns the offset of the block inside the buffer, -1 when the arena is out of
// space (nullptr), -2 for no arena, -3 for an alignment the library's contract forbids.
EMSCRIPTEN_KEEPALIVE
int aa_alloc(int size, int align) {
    if (!g_arena) return -2;
    if (size < 0 || !is_pow2(align) || align > g_baseAlign) return -3;
    std::byte* p = g_arena->allocate(static_cast<std::size_t>(size), static_cast<std::size_t>(align));
    if (p == nullptr) return -1;
    const int off = offset_of(p);
    note(off, size, align, 0);
    return off;
}

// A request of SIZE_MAX - k bytes. Returns 1 if the arena refused it and nothing changed, 0 if it was
// accepted or the state changed, -2 for no arena. (SIZE_MAX is 4294967295 on this 32-bit build.)
EMSCRIPTEN_KEEPALIVE
int aa_alloc_huge(int k) {
    if (!g_arena || k < 0) return -2;
    const std::size_t before = g_arena->used();
    std::byte* p = g_arena->allocate(SIZE_MAX - static_cast<std::size_t>(k), 1);
    return (p == nullptr && g_arena->used() == before) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
double aa_huge_size(int k) { return static_cast<double>(SIZE_MAX - static_cast<std::size_t>(k < 0 ? 0 : k)); }

// create<T>(): 1 Particle(1, 2), 2 Vec4, 3 CacheLine (alignas 64), 4 Bomb (its constructor throws).
// Returns the offset, -1 out of space, -2 no arena, -3 unknown kind or alignment above the base, -4 the constructor threw.
EMSCRIPTEN_KEEPALIVE
int aa_create_obj(int kind) {
    if (!g_arena) return -2;
    const std::size_t before = g_arena->used();
    try {
        switch (kind) {
        case 1: {
            Particle* p = g_arena->create<Particle>(1.0f, 2.0f);
            if (!p) return -1;
            const int off = offset_of(reinterpret_cast<const std::byte*>(p));
            note(off, static_cast<int>(sizeof(Particle)), static_cast<int>(alignof(Particle)), 1);
            return off;
        }
        case 2: {
            Vec4* p = g_arena->create<Vec4>();
            if (!p) return -1;
            const int off = offset_of(reinterpret_cast<const std::byte*>(p));
            note(off, static_cast<int>(sizeof(Vec4)), static_cast<int>(alignof(Vec4)), 2);
            return off;
        }
        case 3: {
            // A type aligned beyond the buffer's base alignment is a contract violation (assert), so refuse it here.
            if (static_cast<int>(alignof(CacheLine)) > g_baseAlign) return -3;
            CacheLine* p = g_arena->create<CacheLine>();
            if (!p) return -1;
            const int off = offset_of(reinterpret_cast<const std::byte*>(p));
            note(off, static_cast<int>(sizeof(CacheLine)), static_cast<int>(alignof(CacheLine)), 3);
            return off;
        }
        case 4: {
            Bomb* p = g_arena->create<Bomb>(0);
            return p ? 0 : -1;
        }
        default: return -3;
        }
    } catch (int) {
        // The constructor threw. The library lets the exception through; what it did to the arena is
        // what the page shows: the cursor now sits past the storage that was reserved for the object.
        const std::size_t after = g_arena->used();
        if (after > before) note(static_cast<int>(after - sizeof(Bomb)), static_cast<int>(sizeof(Bomb)), static_cast<int>(alignof(Bomb)), 5);
        return -4;
    }
}

EMSCRIPTEN_KEEPALIVE
int aa_begin_frame() {
    if (!g_arena) return -2;
    if (static_cast<int>(g_arena->frameDepth()) >= kMaxFrames) return 0;
    g_arena->beginFrame();
    g_frameBlocks.push_back(g_blocks.size());
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int aa_end_frame() {
    if (!g_arena) return -2;
    if (g_arena->frameDepth() == 0) return 0;
    g_arena->endFrame();
    g_blocks.resize(g_frameBlocks.back());
    g_frameBlocks.pop_back();
    return 1;
}

// Opens an ArenaScope, allocates three 100-byte blocks inside it and leaves the scope: normally
// (throw_inside 0) or by throwing (1), which the binding catches outside. Returns used() afterwards,
// or -1 if the three blocks did not fit, -2 for no arena. The scope must rewind either way.
EMSCRIPTEN_KEEPALIVE
int aa_scope(int throw_inside) {
    if (!g_arena) return -2;
    if (g_arena->remaining() < 3 * 100 + 3 * 16) return -1;
    if (static_cast<int>(g_arena->frameDepth()) >= kMaxFrames) return -1;
    const std::size_t logged = g_blocks.size();
    try {
        ArenaPro::ArenaScope<true> scope{*g_arena};
        for (int i = 0; i < 3; ++i) {
            std::byte* p = g_arena->allocate(100, 8);
            if (p) note(offset_of(p), 100, 8, 0);
        }
        if (throw_inside) throw 1;
    } catch (int) {
    }
    g_blocks.resize(logged);
    return static_cast<int>(g_arena->used());
}

EMSCRIPTEN_KEEPALIVE
int aa_reset() {
    if (!g_arena) return -2;
    g_arena->reset();
    g_blocks.clear();
    g_frameBlocks.clear();
    return 1;
}

// Moves the arena out (move construction), reads what is left in the source, then moves it back
// (move assignment) so the demo carries on. Results are read with aa_move_result(i):
//   0 source capacity   1 source used   2 source frame depth   3 source allocate(8) returned nullptr
//   4 destination capacity   5 destination used   6 destination frame depth   7 same buffer (1 = yes)
EMSCRIPTEN_KEEPALIVE
int aa_move() {
    if (!g_arena) return -2;
    const std::byte* base = g_arena->view().data();
    A dst(std::move(*g_arena));
    g_moveRes[0] = static_cast<int>(g_arena->capacity());
    g_moveRes[1] = static_cast<int>(g_arena->used());
    g_moveRes[2] = static_cast<int>(g_arena->frameDepth());
    g_moveRes[3] = g_arena->allocate(8, 8) == nullptr ? 1 : 0;
    g_moveRes[4] = static_cast<int>(dst.capacity());
    g_moveRes[5] = static_cast<int>(dst.used());
    g_moveRes[6] = static_cast<int>(dst.frameDepth());
    g_moveRes[7] = dst.view().data() == base ? 1 : 0;
    *g_arena = std::move(dst);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int aa_move_result(int i) { return (i >= 0 && i < 8) ? g_moveRes[i] : -1; }

// 0 capacity  1 used  2 remaining  3 frame depth  4 blocks logged  5 base alignment  -1 unknown / no arena
EMSCRIPTEN_KEEPALIVE
int aa_info(int i) {
    if (!g_arena) return -1;
    switch (i) {
    case 0: return static_cast<int>(g_arena->capacity());
    case 1: return static_cast<int>(g_arena->used());
    case 2: return static_cast<int>(g_arena->remaining());
    case 3: return static_cast<int>(g_arena->frameDepth());
    case 4: return static_cast<int>(g_blocks.size());
    case 5: return g_baseAlign;
    default: return -1;
    }
}

// 0 totalAllocated  1 currentUsed  2 peakUsed  3 allocations  -1 unknown / no arena
EMSCRIPTEN_KEEPALIVE
int aa_stat(int i) {
    if (!g_arena) return -1;
    const A::Stats& s = g_arena->getStats();
    switch (i) {
    case 0: return static_cast<int>(s.totalAllocated_);
    case 1: return static_cast<int>(s.currentUsed_);
    case 2: return static_cast<int>(s.peakUsed_);
    case 3: return static_cast<int>(s.allocations_);
    default: return -1;
    }
}

// Field of logged block i: 0 offset  1 size  2 alignment  3 kind  4 frame depth. -1 out of range.
EMSCRIPTEN_KEEPALIVE
int aa_block(int i, int field) {
    if (i < 0 || i >= static_cast<int>(g_blocks.size())) return -1;
    const Block& b = g_blocks[static_cast<std::size_t>(i)];
    switch (field) {
    case 0: return b.offset;
    case 1: return b.size;
    case 2: return b.align;
    case 3: return b.kind;
    case 4: return b.depth;
    default: return -1;
    }
}

} // extern "C"
