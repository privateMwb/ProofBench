// One entry per library. Adding a page = add a folder under site/<slug>/ and an entry here.
// `repo` is the GitHub repository whose main branch drives the CI status shown on the home page.
export const LIBRARIES = [
  { slug: 'lrucache', name: 'LRUCache', repo: 'privateMwb/LRUCache', category: 'C++ Library', status: 'live',
    blurb: 'Fixed-capacity LRU cache with O(1) get, put and erase and zero steady-state heap allocations.' },
  { slug: 'hashmappro', name: 'HashMapPro', repo: 'privateMwb/HashMapPro', category: 'C++ Library', status: 'live',
    blurb: 'Separate-chaining hash map with automatic rehashing.' },
  { slug: 'vectorpro', name: 'VectorPro', repo: 'privateMwb/VectorPro', category: 'C++ Library', status: 'live',
    blurb: 'std::vector-like array with a configurable growth policy.' },
  { slug: 'jsonparser', name: 'JsonParser', repo: 'privateMwb/JsonParser', category: 'C++ Library', status: 'live',
    blurb: 'RFC 8259 parser with a nesting-depth guard.' },
  { slug: 'dnsresolver', name: 'DnsResolver', repo: 'privateMwb/DnsResolver', category: 'C++ Library', status: 'soon',
    blurb: 'RFC 1035 packets, with compression-loop protection.' },
  { slug: 'raftcore', name: 'RaftCore', repo: 'privateMwb/RaftCore', category: 'C++ Library', status: 'soon',
    blurb: 'Raft leader election and log replication on a simulated network.' },
  { slug: 'arenaallocator', name: 'ArenaAllocator', repo: 'privateMwb/ArenaAllocator', category: 'C++ Library', status: 'live',
    blurb: 'Bump-pointer arena with nested rollback frames.' },
  { slug: 'poolallocator', name: 'PoolAllocator', repo: 'privateMwb/PoolAllocator', category: 'C++ Library', status: 'live',
    blurb: 'Fixed-size block pool with an intrusive free list and O(1) reset.' },
];
