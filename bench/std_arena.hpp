// Standard-library baselines for the ArenaAllocator benchmark. Header-only.
//
//   PmrArena       the closest std-only equivalent: std::pmr::monotonic_buffer_resource over one fixed,
//                  pre-allocated buffer, with std::pmr::null_memory_resource() as the upstream so it can
//                  never fall back to the heap. Same idea (bump a pointer, free everything at once), but
//                  allocation goes through a virtual call and there is no frame stack.
//   NewDeleteHeap  what an arena replaces: one operator new per object and one operator delete per
//                  object. Pointers are kept in a vector, as a program has to, so they can be freed.
#pragma once

#include <cstddef>
#include <cstdint>
#include <memory_resource>
#include <new>
#include <vector>

struct PmrArena {
    PmrArena(std::size_t bytes, std::size_t alignment)
        : buf_(::operator new(bytes, std::align_val_t{alignment})), align_(alignment),
          res_(buf_, bytes, std::pmr::null_memory_resource()) {}
    ~PmrArena() { ::operator delete(buf_, std::align_val_t{align_}); }
    PmrArena(const PmrArena&) = delete;
    PmrArena& operator=(const PmrArena&) = delete;

    // The workloads never ask for more than the buffer holds (the upstream would throw).
    std::byte* allocate(std::size_t size, std::size_t alignment) {
        return static_cast<std::byte*>(res_.allocate(size, alignment));
    }
    void reset() { res_.release(); } // back to the initial buffer, in O(1)

  private:
    void* buf_;
    std::size_t align_;
    std::pmr::monotonic_buffer_resource res_;
};

struct NewDeleteHeap {
    explicit NewDeleteHeap(std::size_t expected) { live_.reserve(expected); }
    ~NewDeleteHeap() { free_all(); }
    NewDeleteHeap(const NewDeleteHeap&) = delete;
    NewDeleteHeap& operator=(const NewDeleteHeap&) = delete;

    // Only the alignment plain operator new guarantees (8 on WebAssembly, 16 on most desktops): all the workloads that use it ask for 8.
    std::byte* allocate(std::size_t size, std::size_t) {
        auto* p = static_cast<std::byte*>(::operator new(size));
        live_.push_back(p);
        return p;
    }
    void free_all() {
        for (std::byte* p : live_) ::operator delete(p);
        live_.clear();
    }

  private:
    std::vector<std::byte*> live_;
};
