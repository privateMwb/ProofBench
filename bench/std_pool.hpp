// Standard-library baselines for the PoolAllocator benchmark. Header-only.
//
//   StackPool      the textbook pool written with the standard library only: one buffer of blocks and a
//                  std::vector<void*> used as a stack of free blocks, filled with every block's address when the pool
//                  is made (not timed). allocate() pops, deallocate() pushes. Same idea as PoolAllocator, but it needs
//                  a pointer of extra memory per block and a pre-filled stack, and it has no virgin-block shortcut.
//   NewDeleteHeap  what a pool replaces: one operator new and one operator delete per object.
//
// (std::pmr::unsynchronized_pool_resource was tried as the first baseline. In Emscripten's libc++ it stops recycling freed
// blocks after a few rounds and runs out of its fixed buffer, so it cannot serve as a fair comparison here.)
#pragma once

#include <cstddef>
#include <new>
#include <vector>

struct StackPool {
    StackPool(std::size_t blocks, std::size_t block_size, std::size_t alignment)
        : buf_(::operator new(blocks * block_size, std::align_val_t{alignment})), align_(alignment) {
        free_.reserve(blocks);
        for (std::size_t i = blocks; i > 0; --i) free_.push_back(static_cast<std::byte*>(buf_) + (i - 1) * block_size);
    }
    ~StackPool() { ::operator delete(buf_, std::align_val_t{align_}); }
    StackPool(const StackPool&) = delete;
    StackPool& operator=(const StackPool&) = delete;

    void* allocate() {
        if (free_.empty()) return nullptr;
        void* p = free_.back();
        free_.pop_back();
        return p;
    }
    void deallocate(void* p) { free_.push_back(p); }

  private:
    void* buf_;
    std::size_t align_;
    std::vector<void*> free_;
};

struct NewDeleteHeap {
    explicit NewDeleteHeap(std::size_t size) : size_(size) {}
    void* allocate() { return ::operator new(size_); }
    void deallocate(void* p) { ::operator delete(p); }

  private:
    std::size_t size_;
};
