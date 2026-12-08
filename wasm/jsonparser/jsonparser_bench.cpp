// JsonParser (JsonPro::Json) vs a std-only baseline (bench/std_json.hpp): the same documents,
// the same grammar, the same text out. Separate module so the demo page stays light.
//
// Numbers are converted with the shim in from_chars_shim.h in this WebAssembly build, for BOTH
// sides, so number-heavy workloads measure everything around the conversion, not the conversion.
#include <emscripten/emscripten.h>

#include <JsonPro/Json.h>

#include "../../bench/harness.hpp"
#include "../../bench/std_json.hpp"

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

namespace {

constexpr int kMaxSize = 200'000;
constexpr int kMaxOps = 5'000'000;
constexpr int kMaxSamples = 101;
constexpr int kWarmupRounds = 2;

bench::Comparison g_cmp;

struct Walk {
    std::uint64_t sum = 0;
    std::uint64_t nodes = 0;
};

// ---- the two implementations behind one tiny interface ---------------------------------------
struct FastImpl {
    using Doc = JsonPro::Json;
    static Doc parse(std::string_view t) { return Doc::parse(t); }
    static void dump(std::ostream& os, const Doc& d) { d.dump(os); }
    static void walk(const Doc& d, Walk& w) {
        ++w.nodes;
        switch (d.type()) {
        case Doc::Type::Null: w.sum += 2; break;
        case Doc::Type::Bool: w.sum += d.asBool() ? 3 : 5; break;
        case Doc::Type::Number: w.sum += static_cast<std::uint64_t>(std::llround(std::fabs(d.asNumber()) * 8.0)); break;
        case Doc::Type::String: w.sum += d.asString().size() * 7; break;
        case Doc::Type::Array:
            w.sum += 11;
            for (const auto& v : d.asArray()) walk(v, w);
            break;
        case Doc::Type::Object:
            w.sum += 13;
            for (const auto& [k, v] : d.asObject().entries()) { w.sum += k.size(); walk(v, w); }
            break;
        }
    }
    static double lookup(const Doc& d, const std::string& key) {
        const auto* p = d.asObject().find(key);
        return p ? p->asNumber() : -1.0;
    }
};

struct BaseImpl {
    using Doc = stdjson::Value;
    static Doc parse(std::string_view t) { return stdjson::parse(t); }
    static void dump(std::ostream& os, const Doc& d) { stdjson::dump(os, d); }
    static void walk(const Doc& d, Walk& w) {
        ++w.nodes;
        struct V {
            Walk& w;
            void operator()(std::nullptr_t) const { w.sum += 2; }
            void operator()(bool b) const { w.sum += b ? 3 : 5; }
            void operator()(double x) const { w.sum += static_cast<std::uint64_t>(std::llround(std::fabs(x) * 8.0)); }
            void operator()(const std::string& s) const { w.sum += s.size() * 7; }
            void operator()(const stdjson::Array& a) const { w.sum += 11; for (const auto& v : a) walk(v, w); }
            void operator()(const stdjson::Object& o) const { w.sum += 13; for (const auto& [k, v] : o) { w.sum += k.size(); walk(v, w); } }
        };
        std::visit(V{w}, d.v);
    }
    static double lookup(const Doc& d, const std::string& key) {
        const auto& o = std::get<stdjson::Object>(d.v);
        const auto it = o.find(key);
        return it == o.end() ? -1.0 : std::get<double>(it->second.v);
    }
};

// ---- deterministic documents; object keys are always written in ascending order ----------------
std::string make_records(int n, std::uint64_t seed) {
    bench::SplitMix64 rng{seed};
    static const char* const kTags[] = {"alpha", "beta", "gamma", "delta", "epsilon"};
    std::string out = "[";
    char buf[64];
    for (int i = 0; i < n; ++i) {
        if (i) out += ",\n";
        out += "{\"active\":";
        out += (rng.next() & 1) ? "true" : "false";
        std::snprintf(buf, sizeof buf, ",\"address\":{\"city\":\"City%u\",\"zip\":%u}", static_cast<unsigned>(rng.next() % 500),
                      static_cast<unsigned>(10000 + rng.next() % 90000));
        out += buf;
        std::snprintf(buf, sizeof buf, ",\"email\":\"user%d@example.com\",\"id\":%d", i, i);
        out += buf;
        std::snprintf(buf, sizeof buf, ",\"name\":\"User %d\"", i);
        out += buf;
        out += ",\"note\":\"line one\\nquote \\\" caf\\u00e9 \\ud83d\\ude00 tab\\t\"";
        std::snprintf(buf, sizeof buf, ",\"score\":%.3f,\"tags\":[", static_cast<double>(rng.next() % 1000000) / 1000.0);
        out += buf;
        const int tags = 1 + static_cast<int>(rng.next() % 4);
        for (int t = 0; t < tags; ++t) {
            if (t) out += ',';
            out += '"';
            out += kTags[rng.next() % 5];
            out += '"';
        }
        out += "]}";
    }
    out += "]";
    return out;
}

std::string key_name(int i) {
    char b[16];
    std::snprintf(b, sizeof b, "k%07d", i);
    return b;
}

std::string make_object(int n) {
    std::string out = "{";
    char buf[48];
    for (int i = 0; i < n; ++i) {
        if (i) out += ',';
        std::snprintf(buf, sizeof buf, "\"%s\":%d", key_name(i).c_str(), i * 3 + 1);
        out += buf;
    }
    out += "}";
    return out;
}

std::string make_numbers(int n, std::uint64_t seed) {
    bench::SplitMix64 rng{seed};
    std::string out = "[";
    char buf[48];
    for (int i = 0; i < n; ++i) {
        if (i) out += ',';
        switch (rng.next() % 4) {
        case 0: std::snprintf(buf, sizeof buf, "%u", static_cast<unsigned>(rng.next() % 100000000)); break;
        case 1: std::snprintf(buf, sizeof buf, "%.3f", static_cast<double>(rng.next() % 100000000) / 1000.0); break;
        case 2: std::snprintf(buf, sizeof buf, "%.17g", static_cast<double>(rng.next() % 1000000007) / 7919.0); break;
        default: std::snprintf(buf, sizeof buf, "-%ue-%u", static_cast<unsigned>(1 + rng.next() % 999), static_cast<unsigned>(1 + rng.next() % 30)); break;
        }
        out += buf;
    }
    out += "]";
    return out;
}

// Workloads (setup is untimed; only the operation loop is timed; ns per operation):
//   0  parse        text of size/10 records; operation = one JSON value built
//   1  dump         the same document written back out as text; operation = one JSON value written
//   2  key lookup   one object with `size` keys, random lookups of present keys
//   3  parse numbers   an array of `size` mixed-format numbers; operation = one number parsed
template <class I>
bench::SampleOut run_sample(int workload, const std::string& text, const std::vector<std::string>& keys,
                            const std::vector<int>& idx, int ops) {
    using Doc = typename I::Doc;
    if (workload == 2) {
        const Doc doc = I::parse(text);
        double sum = 0;
        const double t0 = bench::now_ms();
        for (int i = 0; i < ops; ++i) sum += I::lookup(doc, keys[static_cast<std::size_t>(idx[static_cast<std::size_t>(i)])]);
        const double t1 = bench::now_ms();
        return {(t1 - t0) * 1e6 / ops, static_cast<std::uint64_t>(sum)};
    }
    // how many values the document has, to turn "ops" into whole repetitions
    Walk base;
    {
        const Doc d = I::parse(text);
        I::walk(d, base);
    }
    const std::uint64_t perDoc = base.nodes ? base.nodes : 1;
    const int reps = static_cast<int>(std::max<std::uint64_t>(1, static_cast<std::uint64_t>(ops) / perDoc));
    const double done = static_cast<double>(reps) * static_cast<double>(perDoc);

    if (workload == 1) {
        const Doc doc = I::parse(text);
        std::size_t bytes = 0;
        const double t0 = bench::now_ms();
        for (int r = 0; r < reps; ++r) {
            std::ostringstream os;
            I::dump(os, doc);
            bytes += os.str().size();
        }
        const double t1 = bench::now_ms();
        return {(t1 - t0) * 1e6 / done, bytes + base.sum};
    }
    std::uint64_t nodes = 0;
    const double t0 = bench::now_ms();
    for (int r = 0; r < reps; ++r) {
        Doc d = I::parse(text);
        Walk w;
        I::walk(d, w); // keeps the parse result alive and checked; identical work on both sides
        nodes += w.nodes;
    }
    const double t1 = bench::now_ms();
    return {(t1 - t0) * 1e6 / done, nodes + base.sum};
}

} // namespace

extern "C" {

// Runs `samples` recorded rounds (after warm-up) of both implementations. `size` means records x10
// (workloads 0 and 1), keys (2) or numbers (3). `skew_x100` is unused (one signature for every
// library). Returns samples recorded, or -1 for invalid arguments.
EMSCRIPTEN_KEEPALIVE
int bench_run(int workload, int size, int ops, int samples, int skew_x100, int seed) {
    (void)skew_x100;
    if (workload < 0 || workload > 3) return -1;
    if (size < 100 || size > kMaxSize) return -1;
    if (ops < 1000 || ops > kMaxOps) return -1;
    if (samples < 3 || samples > kMaxSamples) return -1;

    std::string text;
    std::vector<std::string> keys;
    std::vector<int> idx;
    const auto s = static_cast<std::uint64_t>(seed);
    if (workload <= 1) text = make_records(size / 10, s);
    else if (workload == 2) {
        text = make_object(size);
        keys.reserve(static_cast<std::size_t>(size));
        for (int i = 0; i < size; ++i) keys.push_back(key_name(i));
        idx = bench::make_keys_uniform(static_cast<std::size_t>(ops), size, s);
    } else {
        text = make_numbers(size, s);
    }

    g_cmp.run(samples, kWarmupRounds, [&](int impl) {
        return impl == 0 ? run_sample<FastImpl>(workload, text, keys, idx, ops) : run_sample<BaseImpl>(workload, text, keys, idx, ops);
    });
    return samples;
}

// ns per operation of recorded sample i for implementation 0 (JsonParser) or 1 (baseline).
EMSCRIPTEN_KEEPALIVE
double bench_sample(int impl, int i) {
    if (impl < 0 || impl > 1 || i < 0) return -1.0;
    const auto& v = g_cmp.samples(impl);
    return static_cast<std::size_t>(i) < v.size() ? v[static_cast<std::size_t>(i)] : -1.0;
}

EMSCRIPTEN_KEEPALIVE
double bench_checksum(int impl) { return (impl < 0 || impl > 1) ? -1.0 : static_cast<double>(g_cmp.checksum(impl)); }

// 1 if both implementations produced identical results in every round.
EMSCRIPTEN_KEEPALIVE
int bench_consistent() { return g_cmp.consistent() ? 1 : 0; }

EMSCRIPTEN_KEEPALIVE
double bench_resolution_ns() { return bench::timer_resolution_ns(); }

} // extern "C"
