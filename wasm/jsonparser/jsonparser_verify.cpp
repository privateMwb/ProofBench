// Verification module for JsonParser's README claims. Built with C++ exceptions enabled, because
// the library reports every problem by throwing and the checks look at exactly what is thrown.
//
//   conf   : a corpus of valid and invalid texts, with the verdict taken from the RFC 8259
//            grammar (not from what the parser does), plus string-decoding checks
//   depth  : the nesting-depth guard: where it triggers, that it fails cleanly, and whether it
//            can be configured
//   object : insertion order, duplicate keys, erase, copy, and how lookup time grows
//   round  : parse(dump(x)) is exact, dump() writes the shortest digits, non-finite numbers throw
//   errors : the exception hierarchy, the line/column in parse errors, the type and range errors
//   value  : the type() / is*() / constructor / copy / equality behaviour of the value type
#include <emscripten/emscripten.h>

#include <JsonPro/Json.h>
#include <JsonPro/Parser.h>

#include "../../bench/harness.hpp"

#include <algorithm>
#include <array>
#include <bit>
#include <cfloat>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <sstream>
#include <string>
#include <string_view>
#include <type_traits>
#include <typeinfo>
#include <variant>
#include <vector>

namespace {

using JsonPro::Json;
using namespace std::string_literals;

// ======================================================================
//  conf: valid and invalid JSON texts
// ======================================================================
enum class Expect { Accept, Reject, Info };

struct Case {
    const char* name;
    std::string text;
    Expect expect;
    int group;
};

// groups (the page names them): 0 valid documents, 1 malformed numbers, 2 malformed strings,
// 3 surrogate escapes, 4 malformed structure, 5 malformed literals and comments,
// 6 content after the value, 7 not scored: implementation-defined in RFC 8259
std::vector<Case> g_cases;

void add(int group, Expect e, const char* name, std::string text) { g_cases.push_back({name, std::move(text), e, group}); }
void accept(const char* name, std::string text) { add(0, Expect::Accept, name, std::move(text)); }
void reject(int group, const char* name, std::string text) { add(group, Expect::Reject, name, std::move(text)); }
void info(const char* name, std::string text) { add(7, Expect::Info, name, std::move(text)); }

std::string nest_arrays(int depth) { return std::string(static_cast<std::size_t>(depth), '[') + std::string(static_cast<std::size_t>(depth), ']'); }

void build_cases() {
    g_cases.clear();
    // ---- valid ----
    for (const char* t : {"null", "true", "false", "0", "-0", "1", "-1", "1234567890", "0.5", "-0.5", "10.25", "1e2", "1E2", "1e+2",
                          "1e-2", "0e0", "0E-0", "-0.0", "123e45", "1.7976931348623157e308", "2.2250738585072014e-308",
                          "123456789012345678901234567890"})
        accept(t, t);
    accept("empty string", "\"\"");
    accept("escaped quote", R"("\"")");
    accept("escaped backslash", R"("\\")");
    accept("escaped slash", R"("\/")");
    accept("all short escapes", R"("\b\f\n\r\t")");
    accept("\\u0041", R"("\u0041")");
    accept("\\u00e9", R"("\u00e9")");
    accept("\\u20ac", R"("\u20ac")");
    accept("\\u0000 (NUL as an escape)", R"("\u0000")");
    accept("\\uffff (a noncharacter)", R"("\uffff")");
    accept("surrogate pair, lowercase hex", R"("\ud83d\ude00")");
    accept("surrogate pair, uppercase hex", R"("\uD83D\uDE00")");
    accept("raw 2-byte UTF-8", "\"\xC3\xA9\"");
    accept("raw 4-byte UTF-8", "\"\xF0\x9F\x98\x80\"");
    accept("raw DEL (0x7f) in a string", "\"\x7f\"");
    accept("empty array", "[]");
    accept("empty object", "{}");
    accept("nested empties", "[[],{},[{}]]");
    accept("array of numbers", "[1,2,3]");
    accept("spaces inside an array", "[1, 2 ,3 ]");
    accept("object with two members", R"({"a":1,"b":2})");
    accept("empty key", R"({"":0})");
    accept("one of every type", R"([null,true,false,0,"s",[],{}])");
    accept("surrounding whitespace", " \t\n\r1 \t\n\r");
    accept("CRLF between tokens in an array", "[\r\n1\r\n,\r\n2\r\n]");
    accept("CRLF between tokens in an object", "{\r\n\"a\"\r\n:\r\n1\r\n}");
    accept("duplicate keys (names SHOULD be unique, not MUST)", R"({"a":1,"a":2})");
    accept("100 levels of nesting", nest_arrays(100));
    // ---- malformed numbers ----
    for (const char* t : {"01", "-01", "00", "0123", "1.", "-.5", ".5", "+1", "-", "--1", "1e", "1e+", "1E-", "1.e3", "0.", "-0.",
                          "1.5.2", "1e5e5", "0x10", "0b1", "1_000", "NaN", "Infinity", "-Infinity", "nan", "inf", "- 1", "1-"})
        reject(1, t, t);
    reject(1, "Arabic-Indic digit", "\xD9\xA3");
    reject(1, "fullwidth digit", "\xEF\xBC\x91");
    // ---- malformed strings ----
    reject(2, "unterminated string", "\"abc");
    reject(2, "backslash before the end", "\"abc\\");
    reject(2, "escaped quote, then the end", "\"abc\\\"");
    reject(2, "\\x41", R"("\x41")");
    reject(2, "\\u with 2 hex digits", R"("\u12")");
    reject(2, "\\u with a non-hex digit", R"("\u12G4")");
    reject(2, "\\u with nothing after it", R"("\u")");
    reject(2, "\\u with 3 hex digits, then the quote", R"("\u00e")");
    reject(2, "capital \\U", R"("\U0041")");
    reject(2, "\\a", R"("\a")");
    reject(2, "escaped single quote", R"("\'")");
    reject(2, "raw newline in a string", "\"a\nb\"");
    reject(2, "raw tab in a string", "\"a\tb\"");
    reject(2, "raw 0x01 in a string", "\"\x01\"");
    reject(2, "raw 0x1f in a string", "\"\x1f\"");
    reject(2, "raw NUL in a string", "\"a"s + '\0' + "b\""s);
    reject(2, "single-quoted string", "'a'");
    // ---- surrogates ----
    reject(3, "lone high surrogate at the end", R"("\ud83d")");
    reject(3, "lone low surrogate", R"("\ude00")");
    reject(3, "high surrogate, then a non-surrogate escape", R"("\ud83d\u0041")");
    reject(3, "high surrogate, then a plain character", R"("\ud83dx")");
    reject(3, "low surrogate before high", R"("\ude00\ud83d")");
    reject(3, "two high surrogates", R"("\ud83d\ud83d")");
    reject(3, "high surrogate, then a short escape", R"("\ud83d\n")");
    // ---- structure ----
    for (const char* t : {"", " ", "[", "]", "{", "}", "[1,]", "[,1]", "[1,,2]", "[1 2]", "{\"a\":1,}", "{,}", "{\"a\"}", "{\"a\":}", "{\"a\" 1}",
                          "{1:2}", "{a:1}", "{'a':1}", "{\"a\":1 \"b\":2}", "[}", "{]", "[1}", "[[]", "{\"a\":[}", "[\"a\",]", "[1]]",
                          "{}}", ",", ":", "[:]", "{\"a\"::1}", "{\"a\":1,,\"b\":2}", "[1,2,3", "{\"a\":1", "[\"a\" \"b\"]"})
        reject(4, t[0] ? t : "(empty text)", t);
    reject(4, "whitespace only", " \t\n\r");
    // ---- literals and comments ----
    for (const char* t : {"nul", "nulll", "NULL", "Null", "tru", "True", "TRUE", "truee", "fals", "False", "FALSE", "falsey", "undefined",
                          "None", "// c\n1", "/* c */1", "[1 /*c*/]", "1 // c", "#c\n1"})
        reject(5, t, t);
    // ---- content after the value, odd whitespace ----
    reject(6, "two values", "1 2");
    reject(6, "two objects", "{} {}");
    reject(6, "garbage after an array", "[] x");
    reject(6, "comma after the value", "null,");
    reject(6, "NUL byte right after the value", "1"s + '\0');
    reject(6, "NUL byte, then garbage", "{}"s + '\0' + "garbage"s);
    reject(6, "NUL byte, then more NULs", "[1]"s + '\0' + '\0');
    reject(6, "a lone NUL byte", "\0"s);
    reject(6, "NUL byte between two values", "1"s + '\0' + " 2"s);
    reject(6, "vertical tab as whitespace", "\x0b" "1");
    reject(6, "form feed as whitespace", "\x0c" "1");
    reject(6, "no-break space as whitespace", "\xC2\xA0" "1");
    reject(6, "U+2028 as whitespace", "\xE2\x80\xA8" "1");
    // ---- implementation-defined: reported, not scored ----
    info("1e999 (above the range of a double)", "1e999");
    info("-1e999", "-1e999");
    info("1e-999 (below the range of a double)", "1e-999");
    info("5e-324 (smallest denormal)", "5e-324");
    info("1000-digit integer", std::string(1000, '9'));
    info("UTF-8 byte order mark before the value", "\xEF\xBB\xBF" "1");
    info("invalid UTF-8 byte 0xff inside a string", "\"\xFF\"");
    info("invalid UTF-8 sequence (0xc3 0x28) in a string", "\"\xC3\x28\"");
    info("overlong UTF-8 (0xc0 0xaf) in a string", "\"\xC0\xAF\"");
    info("UTF-8 encoded surrogate (0xed 0xa0 0x80)", "\"\xED\xA0\x80\"");
}

// 0 accepted, 1 rejected with JsonParseError, 2 another exception type
int try_parse(const std::string& text) {
    try {
        (void)Json::parse(std::string_view(text.data(), text.size()));
        return 0;
    } catch (const JsonPro::JsonParseError&) {
        return 1;
    } catch (...) {
        return 2;
    }
}

struct Decode {
    const char* name;
    std::string json;
    std::string expected;
};

int g_confResult[512] = {};

int conf_run() {
    build_cases();
    for (std::size_t i = 0; i < g_cases.size() && i < 512; ++i) {
        const Case& c = g_cases[i];
        const int r = try_parse(c.text);
        if (c.expect == Expect::Info) g_confResult[i] = r == 0 ? 10 : r == 1 ? 11 : 13;
        else if (r == 2) g_confResult[i] = 3;
        else if (c.expect == Expect::Accept) g_confResult[i] = r == 0 ? 0 : 2;  // 2: valid text rejected
        else g_confResult[i] = r == 1 ? 0 : 1;                                   // 1: invalid text accepted
    }
    return static_cast<int>(g_cases.size());
}

// ---- string decoding: what a parsed string actually contains ----
double g_decode[2] = {};
std::string g_decodeFail;

void decode_run() {
    const std::vector<Decode> cases = {
        {"\\u0041 -> A", R"("\u0041")", "A"},
        {"\\u00e9 -> U+00E9 (2 bytes)", R"("\u00e9")", "\xC3\xA9"},
        {"\\u20ac -> U+20AC (3 bytes)", R"("\u20ac")", "\xE2\x82\xAC"},
        {"surrogate pair -> U+1F600 (4 bytes)", R"("\ud83d\ude00")", "\xF0\x9F\x98\x80"},
        {"lowest pair -> U+10000", R"("\ud800\udc00")", "\xF0\x90\x80\x80"},
        {"highest pair -> U+10FFFF", R"("\udbff\udfff")", "\xF4\x8F\xBF\xBF"},
        {"\\u0000 keeps the NUL in the string", R"("a\u0000b")", "a"s + '\0' + "b"s},
        {"all two-character escapes", R"("\"\\\/\b\f\n\r\t")", "\"\\/\b\f\n\r\t"},
        {"escape right before the closing quote", R"("x\n")", "x\n"},
        {"raw UTF-8 passes through unchanged", "\"\xE2\x82\xAC\"", "\xE2\x82\xAC"},
        {"escaped and raw mixed", "\"a\\u00e9\xC3\xA9z\"", "a\xC3\xA9\xC3\xA9z"},
        {"empty string", "\"\"", ""},
        {"key is decoded too", R"({"\u00e9":1})", ""},  // checked separately below
    };
    int total = 0, bad = 0;
    g_decodeFail.clear();
    for (const Decode& d : cases) {
        ++total;
        bool ok = false;
        try {
            const Json j = Json::parse(d.json);
            if (j.isString()) ok = j.asString() == d.expected;
            else if (j.isObject()) ok = j.asObject().entries().size() == 1 && j.asObject().entries()[0].first == "\xC3\xA9";
        } catch (...) {}
        if (!ok) {
            ++bad;
            if (g_decodeFail.empty()) g_decodeFail = d.name;
        }
    }
    g_decode[0] = total;
    g_decode[1] = bad;
}

// ======================================================================
//  depth: the nesting guard
// ======================================================================
constexpr int kDepths[] = {1, 100, 511, 512, 513, 514, 1000, 100000, 1000000};
constexpr int kDepthCount = sizeof(kDepths) / sizeof(kDepths[0]);
constexpr int kShapes = 3; // arrays, objects, alternating

std::string nested(int shape, int depth) {
    std::string open, close;
    for (int i = 0; i < depth; ++i) {
        const bool obj = shape == 1 || (shape == 2 && i % 2 == 1);
        open += obj ? "{\"a\":" : "[";
        close += obj ? '}' : ']';
    }
    std::reverse(close.begin(), close.end()); // innermost closer first; appended, then reversed, to stay linear
    return open + (shape == 0 ? "null" : "0") + close;
}

// 0 accepted, 1 rejected by the depth guard, 2 rejected for another reason, 3 other exception
int depth_outcome(const std::string& text) {
    try {
        (void)Json::parse(text);
        return 0;
    } catch (const JsonPro::JsonParseError& e) {
        return std::string_view(e.what()).find("nesting") != std::string_view::npos ? 1 : 2;
    } catch (...) {
        return 3;
    }
}

template <class T> concept ParseTakesLimit = requires { T::parse(std::string_view{}, std::size_t{}); };
template <class T> concept ParserTakesLimit = requires { T(std::string{}, std::size_t{}); };

// The same outcome codes as depth_outcome(), but with the caller's limit. Compiles against a
// library version that has no such parameter too: it then reports "something else" for every case.
template <class J> int depth_outcome_with(const std::string& text, std::size_t limit) {
    if constexpr (ParseTakesLimit<J>) {
        try {
            (void)J::parse(text, limit);
            return 0;
        } catch (const JsonPro::JsonParseError& e) {
            return std::string_view(e.what()).find("nesting") != std::string_view::npos ? 1 : 2;
        } catch (...) {
            return 3;
        }
    } else {
        (void)text;
        (void)limit;
        return 3;
    }
}

constexpr int kConfigured[] = {0, 1, 16, 100, 1000}; // a thousand levels still fits the 1 MB stack of this build

// [shapes x depths outcomes][3 limits][post-limit ok][parse takes a limit][Parser takes a limit][configured cases][configured wrong]
double g_depth[kShapes * kDepthCount + kShapes + 5] = {};

void depth_run() {
    for (double& d : g_depth) d = 0;
    int k = 0;
    for (int shape = 0; shape < kShapes; ++shape)
        for (int depth : kDepths) g_depth[k++] = depth_outcome(nested(shape, depth));
    for (int shape = 0; shape < kShapes; ++shape) {
        // largest accepted depth, by bisection between "accepted" (1) and "rejected" (100000)
        int lo = 1, hi = 100000;
        while (hi - lo > 1) {
            const int mid = lo + (hi - lo) / 2;
            (depth_outcome(nested(shape, mid)) == 0 ? lo : hi) = mid;
        }
        g_depth[k++] = lo;
    }
    // A document at the limit must survive everything else that is done with it.
    bool ok = false;
    try {
        const Json deep = Json::parse(nested(2, 512));
        const std::string text = deep.dump();
        const Json copy = deep;
        const Json again = Json::parse(text);
        ok = copy == deep && again == deep;
    } catch (...) {}
    g_depth[k++] = ok ? 1 : 0;
    g_depth[k++] = ParseTakesLimit<Json> ? 1 : 0;
    g_depth[k++] = ParserTakesLimit<JsonPro::Parser> ? 1 : 0;
    // A caller-chosen limit must act as the limit: the text nested exactly that deep is accepted and
    // the text one level deeper is rejected by the guard, for every shape. Limit 0 allows only scalars.
    double cases = 0, wrong = 0;
    if constexpr (ParseTakesLimit<Json>) {
        for (int limit : kConfigured) {
            for (int shape = 0; shape < kShapes; ++shape) {
                const auto lim = static_cast<std::size_t>(limit);
                cases += 2;
                if (depth_outcome_with<Json>(nested(shape, limit), lim) != 0) wrong += 1;
                if (depth_outcome_with<Json>(nested(shape, limit + 1), lim) != 1) wrong += 1;
            }
        }
    }
    g_depth[k++] = cases;
    g_depth[k++] = wrong;
}

// ======================================================================
//  object: insertion order, duplicates, erase, copy, lookup cost
// ======================================================================
double g_object[24] = {};

std::string key_of(std::uint64_t n) {
    char b[24];
    std::snprintf(b, sizeof b, "key%llu", static_cast<unsigned long long>(n));
    return b;
}

// ns per find() in an object of n keys
double lookup_ns(int n) {
    JsonPro::JsonObject obj;
    std::vector<std::string> keys;
    keys.reserve(static_cast<std::size_t>(n));
    for (int i = 0; i < n; ++i) {
        keys.push_back(key_of(static_cast<std::uint64_t>(i) * 2654435761ULL % 1000000007ULL));
        obj.insert_or_assign(keys.back(), Json(i));
    }
    const std::vector<int> idx = bench::make_keys_uniform(100000, n, 99);
    volatile double sink = 0;
    double best = 1e18;
    for (int round = 0; round < 4; ++round) {
        double sum = 0;
        const double t0 = bench::now_ms();
        for (int i : idx) {
            const Json* f = obj.find(keys[static_cast<std::size_t>(i)]);
            sum += f ? f->asNumber() : 0;
        }
        const double t1 = bench::now_ms();
        sink = sink + sum;
        best = std::min(best, (t1 - t0) * 1e6 / static_cast<double>(idx.size()));
    }
    return best;
}

// ns per erase() of the first key, in an object of n keys
double erase_ns(int n) {
    double best = 1e18;
    for (int round = 0; round < 2; ++round) {
        JsonPro::JsonObject obj;
        for (int i = 0; i < n; ++i) obj.insert_or_assign(key_of(static_cast<std::uint64_t>(i)), Json(i));
        const int erases = 30;
        const double t0 = bench::now_ms();
        for (int i = 0; i < erases; ++i) (void)obj.erase(key_of(static_cast<std::uint64_t>(i)));
        const double t1 = bench::now_ms();
        best = std::min(best, (t1 - t0) * 1e6 / erases);
    }
    return best;
}

void object_run() {
    for (double& d : g_object) d = 0;
    bench::SplitMix64 rng{12345};

    // (0, 1) 1000 distinct keys in a shuffled order: entries() and dump() keep the text's order
    {
        std::vector<std::string> keys;
        for (int i = 0; i < 1000; ++i) keys.push_back(key_of(static_cast<std::uint64_t>(i)));
        for (std::size_t i = keys.size() - 1; i > 0; --i) std::swap(keys[i], keys[rng.next() % (i + 1)]);
        std::string text = "{";
        for (std::size_t i = 0; i < keys.size(); ++i) text += (i ? ",\"" : "\"") + keys[i] + "\":" + std::to_string(i);
        text += "}";
        const Json parsed = Json::parse(text);
        const auto& entries = parsed.asObject().entries();
        double bad = entries.size() != keys.size() ? 1000 : 0;
        for (std::size_t i = 0; i < keys.size() && i < entries.size(); ++i)
            if (entries[i].first != keys[i] || entries[i].second.asNumber() != static_cast<double>(i)) bad += 1;
        g_object[0] = bad;
        const Json again = Json::parse(parsed.dump());
        double bad2 = 0;
        const auto& e2 = again.asObject().entries();
        for (std::size_t i = 0; i < keys.size() && i < e2.size(); ++i)
            if (e2[i].first != keys[i]) bad2 += 1;
        g_object[1] = bad2 + (e2.size() == keys.size() ? 0 : 1000);
    }
    // (2) duplicate keys: first position, last value, one entry
    {
        const Json j = Json::parse(R"({"a":1,"b":2,"a":3})");
        const auto& e = j.asObject().entries();
        g_object[2] = (e.size() == 2 && e[0].first == "a" && e[0].second.asNumber() == 3 && e[1].first == "b") ? 1 : 0;
    }
    // (3) insert_or_assign on an existing key keeps its position; (4) emplace on an existing key does nothing;
    // (5) operator[] on a missing key appends at the end
    {
        JsonPro::JsonObject o;
        o.insert_or_assign("x", Json(1));
        o.insert_or_assign("y", Json(2));
        o.insert_or_assign("z", Json(3));
        o.insert_or_assign("x", Json(10));
        g_object[3] = (o.entries()[0].first == "x" && o.entries()[0].second.asNumber() == 10 && o.size() == 3) ? 1 : 0;
        const bool inserted = o.emplace("y", Json(99));
        g_object[4] = (!inserted && o.find("y")->asNumber() == 2 && o.size() == 3) ? 1 : 0;
        o["w"] = Json(7);
        g_object[5] = (o.size() == 4 && o.entries().back().first == "w" && o.find("w")->asNumber() == 7) ? 1 : 0;
    }
    // (6, 7) 20000 random operations against a plain vector model
    {
        JsonPro::JsonObject o;
        std::vector<std::pair<std::string, int>> model;
        double ops = 0, bad = 0;
        const auto position = [&](const std::string& k) {
            for (std::size_t i = 0; i < model.size(); ++i)
                if (model[i].first == k) return static_cast<long>(i);
            return -1L;
        };
        for (int step = 0; step < 20000; ++step) {
            const std::string k = key_of(rng.next() % 60);
            const int v = static_cast<int>(rng.next() % 1000);
            const unsigned op = static_cast<unsigned>(rng.next() % 5);
            const long at = position(k);
            if (op == 0) { // insert_or_assign
                o.insert_or_assign(k, Json(v));
                if (at >= 0) model[static_cast<std::size_t>(at)].second = v; else model.emplace_back(k, v);
            } else if (op == 1) { // emplace
                const bool inserted = o.emplace(k, Json(v));
                if ((at < 0) != inserted) bad += 1;
                if (at < 0) model.emplace_back(k, v);
            } else if (op == 2) { // erase
                const std::size_t removed = o.erase(k);
                if ((at >= 0) != (removed == 1)) bad += 1;
                if (at >= 0) model.erase(model.begin() + at);
            } else if (op == 3) { // operator[] (vivifies)
                Json& slot = o[k];
                if (at < 0) { if (!slot.isNull()) bad += 1; slot = Json(v); model.emplace_back(k, v); }
                else if (slot.asNumber() != model[static_cast<std::size_t>(at)].second) bad += 1;
            } else { // lookup
                const Json* f = o.find(k);
                if ((f != nullptr) != (at >= 0) || o.contains(k) != (at >= 0)) bad += 1;
                else if (f && f->asNumber() != model[static_cast<std::size_t>(at)].second) bad += 1;
            }
            ops += 1;
            // full comparison every 50 steps: same size, same order, every key found with the right value
            if (step % 50 == 0 || step == 19999) {
                if (o.size() != model.size()) { bad += 1; continue; }
                for (std::size_t i = 0; i < model.size(); ++i) {
                    if (o.entries()[i].first != model[i].first || o.entries()[i].second.asNumber() != model[i].second) bad += 1;
                    const Json* f = o.find(model[i].first);
                    if (!f || f->asNumber() != model[i].second) bad += 1;
                }
            }
        }
        g_object[6] = ops;
        g_object[7] = bad;
    }
    // (8) a copy is independent and its own index works; (9) a moved-to object works; (10) lookups by string_view into a larger buffer
    {
        JsonPro::JsonObject a;
        for (int i = 0; i < 50; ++i) a.insert_or_assign(key_of(static_cast<std::uint64_t>(i)), Json(i));
        JsonPro::JsonObject b = a;
        (void)b.erase("key0");
        b.insert_or_assign("key1", Json(111));
        b["extra"] = Json(5);
        bool ok = a.size() == 50 && a.find("key0") && a.find("key1")->asNumber() == 1 && !a.contains("extra");
        ok = ok && b.size() == 50 && !b.find("key0") && b.find("key1")->asNumber() == 111 && b.find("key49")->asNumber() == 49;
        g_object[8] = ok ? 1 : 0;
        JsonPro::JsonObject c = std::move(b);
        bool ok2 = c.size() == 50 && c.find("extra") && c.find("key25")->asNumber() == 25;
        c = a;
        ok2 = ok2 && c.size() == 50 && c.find("key0") && !c.contains("extra");
        g_object[9] = ok2 ? 1 : 0;
        const std::string buffer = "xx-key7-yy";
        const std::string_view view(buffer.data() + 3, 4); // "key7"
        g_object[10] = (a.find(view) && a.find(view)->asNumber() == 7 && a.contains(view) && !a.contains(std::string_view(buffer.data() + 3, 3))) ? 1 : 0;
    }
    // (11-13) lookup cost at 1,000 / 10,000 / 100,000 keys; (14-16) erase-the-first-key cost
    g_object[11] = lookup_ns(1000);
    g_object[12] = lookup_ns(10000);
    g_object[13] = lookup_ns(100000);
    g_object[14] = erase_ns(1000);
    g_object[15] = erase_ns(10000);
    g_object[16] = erase_ns(100000);
}

// ======================================================================
//  round: parse(dump(x)) is exact; shortest digits; non-finite numbers throw
// ======================================================================
double g_round[20] = {};

std::uint64_t bits_of(double d) { return std::bit_cast<std::uint64_t>(d); }

// Length of the shortest text that reads back as `d`, in either fixed or scientific notation,
// worked out only from printf probing (the fewest digits that make strtod give `d` back). This
// is what std::to_chars' plain overload promises: the shorter of the two forms. It is a safe
// upper bound, not an exact answer: to_chars can occasionally find a decimal inside the rounding
// interval that printf's nearest value for the same digit count misses.
long shortest_text_length(double d) {
    char buf[48];
    int p = 1;
    for (; p <= 17; ++p) {
        std::snprintf(buf, sizeof buf, "%.*e", p - 1, d);
        if (std::strtod(buf, nullptr) == d) break;
    }
    if (p > 17) p = 17;
    std::snprintf(buf, sizeof buf, "%.*e", p - 1, d);
    const int e10 = std::atoi(std::strchr(buf, 'e') + 1);
    const int expDigits = (e10 < 0 ? -e10 : e10) >= 100 ? 3 : 2;
    const long sci = (p > 1 ? p + 1 : 1) + 2 + expDigits; // d[.ddd] e +XX
    long fixed;
    if (e10 >= 0) {
        const long intDigits = e10 + 1;
        fixed = p > intDigits ? intDigits + 1 + (p - intDigits) : intDigits; // large integers are written with every digit
    } else {
        fixed = 2 + (-e10 - 1) + p; // 0. then zeros then the digits
    }
    return (d < 0 ? 1 : 0) + std::min(sci, fixed);
}

void round_run() {
    for (double& d : g_round) d = 0;
    bench::SplitMix64 rng{777};
    std::vector<double> values;
    for (double d : {0.0, -0.0, 1.0, -1.0, 0.1, 0.2, 0.1 + 0.2, 1.0 / 3.0, 2.0 / 3.0, DBL_MAX, -DBL_MAX, DBL_MIN, DBL_TRUE_MIN, 9007199254740992.0,
                     9007199254740993.0, 1e21, 1e22, 1e23, 123456789012345680000.0, 5e-324, 2.2250738585072009e-308, 4.35, 0.3, 100.0, 1e15, 1e16})
        values.push_back(d);
    for (int i = 0; i < 10000; ++i) { // random bit patterns (finite ones)
        const double d = std::bit_cast<double>(rng.next());
        if (std::isfinite(d)) values.push_back(d);
    }
    for (int i = 0; i < 7000; ++i) values.push_back(static_cast<double>(static_cast<std::int64_t>(rng.next() >> 11)) * ((rng.next() & 1) ? 1 : -1)); // integers up to 2^53
    for (int i = 0; i < 7000; ++i) values.push_back(static_cast<double>(rng.next() % 1000000) / std::pow(10.0, static_cast<double>(rng.next() % 12))); // short decimals
    for (int i = 0; i < 3000; ++i) values.push_back(std::bit_cast<double>(rng.next() & 0x000FFFFFFFFFFFFFULL)); // denormals
    for (int e = -320; e <= 308; ++e) { values.push_back(std::pow(10.0, e)); values.push_back(std::ldexp(1.0, e * 3)); }

    double total = 0, bad = 0, shortestBad = 0, shortestTotal = 0, shorterThanProbe = 0;
    std::uint64_t badBits = 0;
    for (std::size_t i = 0; i < values.size(); ++i) {
        const double d = values[i];
        if (!std::isfinite(d)) continue;
        std::string text;
        try {
            text = Json(d).dump();
            const Json back = Json::parse(text);
            ++total;
            if (!back.isNumber() || bits_of(back.asNumber()) != bits_of(d)) { ++bad; if (!badBits) badBits = bits_of(d); }
        } catch (...) { ++total; ++bad; }
        if (d != 0 && !text.empty()) {
            ++shortestTotal;
            const long want = shortest_text_length(d);
            if (static_cast<long>(text.size()) > want) ++shortestBad;
            else if (static_cast<long>(text.size()) < want) ++shorterThanProbe;
        }
    }
    g_round[0] = total;
    g_round[1] = bad;
    g_round[2] = shortestTotal;
    g_round[3] = shortestBad;
    g_round[13] = shorterThanProbe;

    // non-finite numbers: six places they can appear
    const double nan = std::numeric_limits<double>::quiet_NaN();
    const double inf = std::numeric_limits<double>::infinity();
    double threw = 0, cases = 0, partial = 0;
    for (double d : {nan, inf, -inf}) {
        for (int where = 0; where < 2; ++where) {
            ++cases;
            Json doc;
            if (where == 0) doc = Json(d);
            else { Json::ArrayType a; a.push_back(Json(1)); a.push_back(Json(d)); doc = Json(std::move(a)); }
            try { (void)doc.dump(); }
            catch (const JsonPro::JsonException&) { ++threw; }
            catch (...) {}
            if (where == 1) {
                std::ostringstream os;
                try { doc.dump(os); } catch (...) {}
                if (!os.str().empty()) partial = static_cast<double>(os.str().size());
            }
        }
    }
    g_round[4] = cases;
    g_round[5] = threw;
    g_round[6] = partial;

    // strings: every control character, quote, backslash, DEL, and random valid UTF-8
    double sTotal = 0, sBad = 0, rawCtl = 0;
    std::vector<std::string> strings;
    for (int c = 0; c < 0x20; ++c) strings.push_back("a"s + static_cast<char>(c) + "b"s);
    for (char c : {'"', '\\', '/', '\x7f'}) strings.push_back("x"s + c + "y"s);
    strings.push_back("");
    strings.push_back(std::string(1, '\0'));
    for (int i = 0; i < 3000; ++i) {
        std::string s;
        const int len = static_cast<int>(rng.next() % 20);
        for (int k = 0; k < len; ++k) {
            std::uint32_t cp;
            switch (rng.next() % 4) {
            case 0: cp = static_cast<std::uint32_t>(rng.next() % 0x80); break;
            case 1: cp = 0x80 + static_cast<std::uint32_t>(rng.next() % 0x780); break;
            case 2: do { cp = 0x800 + static_cast<std::uint32_t>(rng.next() % 0xF800); } while (cp >= 0xD800 && cp <= 0xDFFF); break;
            default: cp = 0x10000 + static_cast<std::uint32_t>(rng.next() % 0x100000); break;
            }
            if (cp <= 0x7F) s += static_cast<char>(cp);
            else if (cp <= 0x7FF) { s += static_cast<char>(0xC0 | (cp >> 6)); s += static_cast<char>(0x80 | (cp & 0x3F)); }
            else if (cp <= 0xFFFF) { s += static_cast<char>(0xE0 | (cp >> 12)); s += static_cast<char>(0x80 | ((cp >> 6) & 0x3F)); s += static_cast<char>(0x80 | (cp & 0x3F)); }
            else { s += static_cast<char>(0xF0 | (cp >> 18)); s += static_cast<char>(0x80 | ((cp >> 12) & 0x3F)); s += static_cast<char>(0x80 | ((cp >> 6) & 0x3F)); s += static_cast<char>(0x80 | (cp & 0x3F)); }
        }
        strings.push_back(std::move(s));
    }
    for (const std::string& s : strings) {
        ++sTotal;
        try {
            const std::string text = Json(s).dump();
            for (unsigned char c : text) if (c < 0x20) { ++rawCtl; break; }
            const Json back = Json::parse(text);
            if (!back.isString() || back.asString() != s) ++sBad;
        } catch (...) { ++sBad; }
    }
    g_round[7] = sTotal;
    g_round[8] = sBad;
    g_round[9] = rawCtl;

    // whole documents: dump -> parse -> equal, and dump is a fixed point
    struct Gen {
        bench::SplitMix64& r;
        Json make(int depth) {
            switch (depth > 5 ? r.next() % 4 : r.next() % 6) {
            case 0: return Json(nullptr);
            case 1: return Json((r.next() & 1) != 0);
            case 2: return Json(static_cast<double>(static_cast<std::int64_t>(r.next() >> 20)) / 1000.0);
            case 3: return Json(key_of(r.next() % 1000) + (r.next() % 3 == 0 ? "\n\"\\" : ""));
            case 4: {
                Json::ArrayType a;
                for (std::uint64_t n = r.next() % 5, i = 0; i < n; ++i) a.push_back(make(depth + 1));
                return Json(std::move(a));
            }
            default: {
                Json::ObjectType o;
                for (std::uint64_t n = r.next() % 5, i = 0; i < n; ++i) o.insert_or_assign(key_of(r.next() % 20), make(depth + 1));
                return Json(std::move(o));
            }
            }
        }
    } gen{rng};
    double dTotal = 0, dBad = 0, idemBad = 0;
    for (int i = 0; i < 1500; ++i) {
        const Json doc = gen.make(0);
        ++dTotal;
        try {
            const std::string t1 = doc.dump();
            const Json back = Json::parse(t1);
            if (!(back == doc)) ++dBad;
            if (back.dump() != t1) ++idemBad;
        } catch (...) { ++dBad; }
    }
    g_round[10] = dTotal;
    g_round[11] = dBad;
    g_round[12] = idemBad;
}

// ======================================================================
//  errors: the hierarchy, where a parse error is reported, which exception a misuse throws
// ======================================================================
struct PosCase {
    const char* name;
    std::string text;
    std::size_t line, col; // the first offending byte, 1-based
    bool scored;
};

std::vector<PosCase> g_pos;
struct PosOut {
    std::size_t line = 0, col = 0;
    bool msgOk = false;
    bool threw = false;
};
std::vector<PosOut> g_posOut;

enum Ex { kNone = 0, kType = 1, kRange = 2, kParse = 3, kOtherJson = 4, kOther = 5 };
struct AccCase {
    const char* name;
    int expected;
    int got;
};
std::vector<AccCase> g_acc;

template <class F> int thrown(F&& f) {
    try {
        f();
        return kNone;
    } catch (const JsonPro::JsonTypeError&) { return kType; }
    catch (const JsonPro::JsonOutOfRange&) { return kRange; }
    catch (const JsonPro::JsonParseError&) { return kParse; }
    catch (const JsonPro::JsonException&) { return kOtherJson; }
    catch (...) { return kOther; }
}

double g_errors[16] = {};

void errors_run() {
    for (double& d : g_errors) d = 0;

    // hierarchy, evaluated as constants
    using namespace JsonPro;
    const bool hier[] = {
        std::is_base_of_v<JsonException, JsonParseError>, std::is_base_of_v<JsonException, JsonTypeError>,
        std::is_base_of_v<JsonException, JsonOutOfRange>, std::is_base_of_v<std::runtime_error, JsonException>,
        !std::is_base_of_v<JsonTypeError, JsonOutOfRange>, !std::is_base_of_v<JsonOutOfRange, JsonTypeError>,
        !std::is_base_of_v<JsonParseError, JsonTypeError>, !std::is_base_of_v<JsonParseError, JsonOutOfRange>,
    };
    double ok = 0;
    for (bool b : hier) ok += b ? 1 : 0;
    g_errors[0] = ok;
    g_errors[1] = static_cast<double>(sizeof(hier) / sizeof(hier[0]));

    // where parse errors are reported
    g_pos = {
        {"unquoted key", "{ invalid json", 1, 3, true},
        {"bad value on line 3", "[1,\n2,\n x]", 3, 2, true},
        {"junk after three blank lines", "\n\n\n  ?", 4, 3, true},
        {"garbage after the value, line 2", "[1,2]\nx", 2, 1, true},
        {"missing colon", "{\"a\" 1}", 1, 6, true},
        {"trailing comma in an array", "[1,2,]", 1, 6, true},
        {"trailing comma in an object", "{\"a\":1,}", 1, 8, true},
        {"leading zero", "[01]", 1, 3, true},
        {"missing comma", "[1 2]", 1, 4, true},
        {"raw newline in a string", "\"a\nb\"", 1, 3, true},
        {"CRLF line endings", "[1,\r\n2,\r\n?]", 3, 1, true},
        {"invalid escape letter", "[\"\\x\"]", 1, 4, true},
        {"non-hex digit in \\u escape", "[\"\\u12G4\"]", 1, 7, true},
        {"input ends inside an array", "[1,2", 1, 5, true},
        {"garbage after an object", "{\"a\":1} x", 1, 9, true},
        {"raw UTF-8 before the error (columns count bytes)", "[\"\xC3\xA9\" x]", 1, 7, false},
    };
    g_posOut.assign(g_pos.size(), {});
    double lineWrong = 0, colExact = 0, colLate = 0, colOther = 0, msgBad = 0, scored = 0;
    for (std::size_t i = 0; i < g_pos.size(); ++i) {
        const PosCase& c = g_pos[i];
        try {
            (void)Json::parse(c.text);
        } catch (const JsonParseError& e) {
            PosOut& o = g_posOut[i];
            o.threw = true;
            o.line = e.line();
            o.col = e.column();
            const std::string want = "line " + std::to_string(e.line()) + ", col " + std::to_string(e.column());
            o.msgOk = std::string_view(e.what()).find(want) != std::string_view::npos;
        } catch (...) {}
        if (!c.scored) continue;
        const PosOut& o = g_posOut[i];
        scored += 1;
        if (!o.threw || o.line != c.line) lineWrong += 1;
        if (!o.threw) { colOther += 1; continue; }
        if (!o.msgOk) msgBad += 1;
        if (o.col == c.col) colExact += 1;
        else if (o.col == c.col + 1) colLate += 1;
        else colOther += 1;
    }
    g_errors[2] = scored;
    g_errors[3] = lineWrong;
    g_errors[4] = colExact;
    g_errors[5] = colLate;
    g_errors[6] = colOther;
    g_errors[7] = msgBad;
    // columns are bytes, not characters: the UTF-8 case above puts 'x' at byte column 7 (character column 6)
    g_errors[8] = (g_posOut.back().threw && g_posOut.back().col >= 7) ? 1 : 0;

    // misuse: which exception, and is it the right one
    Json num(1.0), str("s"), yes(true), nul;
    Json::ArrayType items;
    items.push_back(Json(1));
    items.push_back(Json(2));
    Json arr(items);
    Json::ObjectType members;
    members.insert_or_assign("a", Json(1));
    Json obj(members);
    const Json cobj = obj;
    const std::size_t zero = 0;
    g_acc.clear();
    const auto check = [&](const char* name, int expected, int got) { g_acc.push_back({name, expected, got}); };
    check("asString() on a number", kType, thrown([&] { (void)num.asString(); }));
    check("asNumber() on a string", kType, thrown([&] { (void)str.asNumber(); }));
    check("asBool() on null", kType, thrown([&] { (void)nul.asBool(); }));
    check("asArray() on an object", kType, thrown([&] { (void)obj.asArray(); }));
    check("asObject() on an array", kType, thrown([&] { (void)arr.asObject(); }));
    check("asObject() on a number", kType, thrown([&] { (void)num.asObject(); }));
    check("asNumber() on a number", kNone, thrown([&] { (void)num.asNumber(); }));
    check("at(2) on a 2-element array", kRange, thrown([&] { (void)arr.at(std::size_t{2}); }));
    check("at(1) on a 2-element array", kNone, thrown([&] { (void)arr.at(std::size_t{1}); }));
    check("at(\"zz\") on an object without that key", kRange, thrown([&] { (void)obj.at("zz"); }));
    check("at(\"a\") on an object with that key", kNone, thrown([&] { (void)obj.at("a"); }));
    check("at(0) on a number", kType, thrown([&] { (void)num.at(zero); }));
    check("at(\"k\") on a string", kType, thrown([&] { (void)str.at("k"); }));
    check("at(\"k\") on an array", kType, thrown([&] { (void)arr.at("k"); }));
    check("at(0) on an object", kType, thrown([&] { (void)obj.at(zero); }));
    check("operator[](\"k\") on a number", kType, thrown([&] { (void)num["k"]; }));
    check("operator[](\"k\") on an array", kType, thrown([&] { (void)arr["k"]; }));
    check("operator[](0) on an object", kType, thrown([&] { (void)obj[zero]; }));
    check("operator[](0) on a string", kType, thrown([&] { (void)str[zero]; }));
    check("operator[](\"missing\") on a const object", kRange, thrown([&] { (void)cobj["missing"]; }));
    check("operator[](\"a\") on a const object", kNone, thrown([&] { (void)cobj["a"]; }));
    check("operator[](\"new\") on a non-const object", kNone, thrown([&] { (void)obj["new"]; }));
    double accBad = 0;
    for (const AccCase& a : g_acc) if (a.expected != a.got) accBad += 1;
    g_errors[9] = static_cast<double>(g_acc.size());
    g_errors[10] = accBad;
    // the non-const operator[] above must have created the key, as a null, at the end
    g_errors[11] = (obj.size() == 2 && obj.asObject().entries().back().first == "new" && obj.asObject().entries().back().second.isNull()) ? 1 : 0;
    // and at() must not have
    g_errors[12] = (!arr.contains("zz") && !obj.contains("zz")) ? 1 : 0;
}

// ======================================================================
//  value: the std::variant-backed Json
// ======================================================================
double g_value[12] = {};

void value_run() {
    for (double& d : g_value) d = 0;
    using Type = Json::Type;
    const auto one_hot = [](const Json& j) {
        const int n = j.isNull() + j.isBool() + j.isNumber() + j.isString() + j.isArray() + j.isObject();
        return n == 1;
    };
    const auto matches = [&](const Json& j, Type t) {
        const bool flag = t == Type::Null ? j.isNull() : t == Type::Bool ? j.isBool() : t == Type::Number ? j.isNumber()
                        : t == Type::String ? j.isString() : t == Type::Array ? j.isArray() : j.isObject();
        return j.type() == t && flag && one_hot(j);
    };
    double ctorCases = 0, ctorBad = 0;
    const auto ctor = [&](const Json& j, Type t) { ++ctorCases; if (!matches(j, t)) ++ctorBad; };
    ctor(Json(), Type::Null);
    ctor(Json(nullptr), Type::Null);
    ctor(Json(true), Type::Bool);
    ctor(Json(false), Type::Bool);
    ctor(Json(0), Type::Number);
    ctor(Json(42), Type::Number);
    ctor(Json(1.5), Type::Number);
    ctor(Json(1.5f), Type::Number);
    ctor(Json("a C string"), Type::String); // must not decay to bool
    ctor(Json(std::string("s")), Type::String);
    ctor(Json(Json::ArrayType{}), Type::Array);
    ctor(Json(Json::ObjectType{}), Type::Object);
    for (const auto& [text, t] : std::vector<std::pair<const char*, Type>>{
             {"null", Type::Null}, {"true", Type::Bool}, {"false", Type::Bool}, {"-1.5e3", Type::Number},
             {"\"s\"", Type::String}, {"[]", Type::Array}, {"{}", Type::Object}})
        ctor(Json::parse(text), t);
    g_value[0] = ctorCases;
    g_value[1] = ctorBad;

    // copies are deep and independent; moves keep the value; assigning a different type replaces it
    double copyCases = 0, copyBad = 0;
    const auto copyCheck = [&](bool ok) { ++copyCases; if (!ok) ++copyBad; };
    {
        const Json original = Json::parse(R"({"s":"text","a":[1,[2,3]],"o":{"k":true}})");
        Json copy = original;
        copy["s"] = Json("changed");
        copy["a"].asArray().push_back(Json(4));
        copy["a"][std::size_t{1}].asArray().push_back(Json(9));
        copy["o"]["k"] = Json(false);
        copy["extra"] = Json(1);
        copyCheck(original["s"].asString() == "text");
        copyCheck(original["a"].size() == 2 && original["a"][std::size_t{1}].size() == 2);
        copyCheck(original["o"]["k"].asBool() == true);
        copyCheck(!original.contains("extra") && original.size() == 3);
        copyCheck(!(copy == original));
        Json assigned;
        assigned = original;
        copyCheck(assigned == original);
        Json moved = std::move(copy);
        copyCheck(moved["s"].asString() == "changed" && moved.contains("extra"));
        Json x(1);
        x = Json("now a string");
        copyCheck(x.isString() && x.asString() == "now a string");
        x = Json(Json::ArrayType{Json(1)});
        copyCheck(x.isArray() && x.size() == 1);
        x = nullptr;
        copyCheck(x.isNull());
        Json self(Json::ArrayType{Json(1), Json(2)});
        const Json& alias = self;
        self = alias; // self-assignment through an alias
        copyCheck(self.isArray() && self.size() == 2);
    }
    g_value[2] = copyCases;
    g_value[3] = copyBad;

    // equality
    double eqCases = 0, eqBad = 0;
    const auto eq = [&](const Json& a, const Json& b, bool want) { ++eqCases; if ((a == b) != want || (a != b) == want) ++eqBad; };
    eq(Json(0), Json(false), false);
    eq(Json(0), Json(nullptr), false);
    eq(Json(""), Json(nullptr), false);
    eq(Json(1), Json(1.0), true);
    eq(Json("a"), Json("a"), true);
    eq(Json("a"), Json("b"), false);
    eq(Json(Json::ArrayType{}), Json(Json::ObjectType{}), false);
    eq(Json::parse("[1,2]"), Json::parse("[1,2]"), true);
    eq(Json::parse("[1,2]"), Json::parse("[2,1]"), false);
    eq(Json::parse(R"({"a":[1,{"b":null}]})"), Json::parse(R"({"a":[1,{"b":null}]})"), true);
    eq(Json::parse(R"({"a":[1,{"b":null}]})"), Json::parse(R"({"a":[1,{"b":0}]})"), false);
    const double nan = std::numeric_limits<double>::quiet_NaN();
    eq(Json(nan), Json(nan), false); // IEEE: NaN is not equal to itself
    g_value[4] = eqCases;
    g_value[5] = eqBad;

    // layout: no discriminant beside the variant
    using V = std::variant<std::nullptr_t, bool, double, std::string, Json::ArrayType, Json::ObjectType>;
    g_value[6] = static_cast<double>(sizeof(Json));
    g_value[7] = static_cast<double>(sizeof(V));
    // observation: objects compare equal whatever the order of their members
    g_value[8] = (Json::parse(R"({"a":1,"b":2})") == Json::parse(R"({"b":2,"a":1})")) ? 1 : 0;
}

int selftest() {
    try {
        const Json j = Json::parse("[1,2,{\"k\":null}]");
        return (j.isArray() && j.size() == 3 && j.dump().find("\"k\": null") != std::string::npos) ? 1 : 0;
    } catch (...) {
        return 0;
    }
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE int verify_selftest() { return selftest(); }

// ---- conformance ----
EMSCRIPTEN_KEEPALIVE int verify_conf_run() { return conf_run(); }
EMSCRIPTEN_KEEPALIVE int verify_conf_result(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_cases.size() && i < 512 ? g_confResult[i] : -1; }
EMSCRIPTEN_KEEPALIVE int verify_conf_group(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_cases.size() ? g_cases[static_cast<std::size_t>(i)].group : -1; }
EMSCRIPTEN_KEEPALIVE int verify_conf_expect(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_cases.size() ? static_cast<int>(g_cases[static_cast<std::size_t>(i)].expect) : -1; }
EMSCRIPTEN_KEEPALIVE const char* verify_conf_name(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_cases.size() ? g_cases[static_cast<std::size_t>(i)].name : ""; }
EMSCRIPTEN_KEEPALIVE int verify_decode_run() { decode_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_decode_result(int i) { return i >= 0 && i < 2 ? g_decode[i] : -1.0; }
EMSCRIPTEN_KEEPALIVE const char* verify_decode_fail() { return g_decodeFail.c_str(); }

// ---- depth ----
EMSCRIPTEN_KEEPALIVE int verify_depth_run() { depth_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_depth_result(int i) { return i >= 0 && i < static_cast<int>(sizeof(g_depth) / sizeof(g_depth[0])) ? g_depth[i] : -1.0; }
EMSCRIPTEN_KEEPALIVE int verify_depth_count() { return kDepthCount; }
EMSCRIPTEN_KEEPALIVE int verify_depth_at(int i) { return i >= 0 && i < kDepthCount ? kDepths[i] : -1; }

// ---- object ----
EMSCRIPTEN_KEEPALIVE int verify_object_run() { object_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_object_result(int i) { return i >= 0 && i < 24 ? g_object[i] : -1.0; }

// ---- round trip ----
EMSCRIPTEN_KEEPALIVE int verify_round_run() { round_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_round_result(int i) { return i >= 0 && i < 20 ? g_round[i] : -1.0; }

// ---- errors ----
EMSCRIPTEN_KEEPALIVE int verify_errors_run() { errors_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_errors_result(int i) { return i >= 0 && i < 16 ? g_errors[i] : -1.0; }
EMSCRIPTEN_KEEPALIVE int verify_pos_count() { return static_cast<int>(g_pos.size()); }
EMSCRIPTEN_KEEPALIVE const char* verify_pos_name(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_pos.size() ? g_pos[static_cast<std::size_t>(i)].name : ""; }
// field: 0 expected line, 1 expected column, 2 reported line, 3 reported column, 4 scored
EMSCRIPTEN_KEEPALIVE int verify_pos_info(int i, int field) {
    if (i < 0 || static_cast<std::size_t>(i) >= g_pos.size()) return -1;
    const std::size_t k = static_cast<std::size_t>(i);
    switch (field) {
    case 0: return static_cast<int>(g_pos[k].line);
    case 1: return static_cast<int>(g_pos[k].col);
    case 2: return static_cast<int>(g_posOut[k].line);
    case 3: return static_cast<int>(g_posOut[k].col);
    case 4: return g_pos[k].scored ? 1 : 0;
    default: return -1;
    }
}
EMSCRIPTEN_KEEPALIVE int verify_acc_count() { return static_cast<int>(g_acc.size()); }
EMSCRIPTEN_KEEPALIVE const char* verify_acc_name(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_acc.size() ? g_acc[static_cast<std::size_t>(i)].name : ""; }
EMSCRIPTEN_KEEPALIVE int verify_acc_expected(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_acc.size() ? g_acc[static_cast<std::size_t>(i)].expected : -1; }
EMSCRIPTEN_KEEPALIVE int verify_acc_got(int i) { return i >= 0 && static_cast<std::size_t>(i) < g_acc.size() ? g_acc[static_cast<std::size_t>(i)].got : -1; }

// ---- value type ----
EMSCRIPTEN_KEEPALIVE int verify_value_run() { value_run(); return 1; }
EMSCRIPTEN_KEEPALIVE double verify_value_result(int i) { return i >= 0 && i < 12 ? g_value[i] : -1.0; }

} // extern "C"
