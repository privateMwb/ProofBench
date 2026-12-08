// WASM binding for JsonPro::Json (JsonParser). A small C API for the interactive demo:
// parse text and keep the document, dump it, report parse errors with line and column,
// walk it with the checked at() or the auto-vivifying operator[], and probe how one number
// survives parse -> dump -> parse. Strings go in and out as C strings (cwrap 'string').
//
// Built with exceptions on (see build.conf): the library reports every problem by throwing,
// and each entry point catches the library's own exception types and turns them into codes.
#include <emscripten/emscripten.h>

#include <JsonPro/Json.h>

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <string_view>
#include <typeinfo>
#include <vector>

namespace {

using JsonPro::Json;

constexpr std::size_t kMaxInput = 2'000'000;

Json g_doc;
bool g_hasDoc = false;
std::string g_text;    // last string handed back to JS (kept alive until the next call)
std::string g_message; // last error message
std::size_t g_line = 0, g_col = 0;
std::string g_result, g_after;
double g_stats[9] = {};
std::string g_numOut, g_numBits;
double g_numValue = 0;

void count(const Json& j, int depth, double* s) {
    if (depth > s[6]) s[6] = depth;
    switch (j.type()) {
    case Json::Type::Object: {
        s[0] += 1;
        for (const auto& [key, value] : j.asObject().entries()) {
            s[7] += 1;
            count(value, depth + 1, s);
        }
        break;
    }
    case Json::Type::Array:
        s[1] += 1;
        for (const auto& v : j.asArray()) count(v, depth + 1, s);
        break;
    case Json::Type::String: s[2] += 1; break;
    case Json::Type::Number: s[3] += 1; break;
    case Json::Type::Bool: s[4] += 1; break;
    case Json::Type::Null: s[5] += 1; break;
    }
}

// Which of the library's exception types was thrown: 1 parse, 2 type, 3 out of range, 4 other json, 5 other.
template <class F> int guarded(F&& f) {
    try {
        f();
        return 0;
    } catch (const JsonPro::JsonParseError& e) {
        g_message = e.what();
        g_line = e.line();
        g_col = e.column();
        return 1;
    } catch (const JsonPro::JsonTypeError& e) {
        g_message = e.what();
        return 2;
    } catch (const JsonPro::JsonOutOfRange& e) {
        g_message = e.what();
        return 3;
    } catch (const JsonPro::JsonException& e) {
        g_message = e.what();
        return 4;
    } catch (const std::exception& e) {
        g_message = e.what();
        return 5;
    }
}

// Path syntax for the explorer: key, key.key, key[3], [0].key ... Returns false for a malformed path.
struct Step {
    bool isIndex;
    std::string key;
    std::size_t index;
};
bool parsePath(std::string_view path, std::vector<Step>& out) {
    std::size_t i = 0;
    while (i < path.size()) {
        if (path[i] == '.') { ++i; continue; }
        if (path[i] == '[') {
            const std::size_t close = path.find(']', i);
            if (close == std::string_view::npos || close == i + 1) return false;
            std::size_t n = 0;
            for (std::size_t k = i + 1; k < close; ++k) {
                if (path[k] < '0' || path[k] > '9') return false;
                n = n * 10 + static_cast<std::size_t>(path[k] - '0');
                if (n > 1'000'000'000) return false;
            }
            out.push_back({true, {}, n});
            i = close + 1;
        } else {
            std::size_t j = i;
            while (j < path.size() && path[j] != '.' && path[j] != '[') ++j;
            out.push_back({false, std::string(path.substr(i, j - i)), 0});
            i = j;
        }
    }
    return true;
}

} // namespace

extern "C" {

// 1 = parsed and stored, 0 = the library rejected the text (see jp_error_*), -1 = too large,
// -2 = some other failure, -3 = the nesting limit is outside what this demo allows.
// `maxDepth` is the deepest nesting of arrays and objects to accept. The demo caps it at 1000
// because every level is a recursive call and this module has a 1 MB stack.
EMSCRIPTEN_KEEPALIVE
int jp_parse_limit(const char* text, int maxDepth) {
    if (!text) return -2;
    if (maxDepth < 0 || maxDepth > 1000) return -3;
    const std::size_t len = std::strlen(text);
    if (len > kMaxInput) return -1;
    g_hasDoc = false;
    g_message.clear();
    g_line = g_col = 0;
    Json parsed;
    const int code = guarded([&] { parsed = Json::parse(std::string_view(text, len), static_cast<std::size_t>(maxDepth)); });
    if (code == 0) {
        g_doc = std::move(parsed);
        g_hasDoc = true;
        for (double& d : g_stats) d = 0;
        count(g_doc, 1, g_stats);
        g_stats[8] = static_cast<double>(len);
        return 1;
    }
    return code == 1 ? 0 : -2;
}

// The same with the library's default limit.
EMSCRIPTEN_KEEPALIVE
int jp_parse(const char* text) { return jp_parse_limit(text, static_cast<int>(Json::kDefaultMaxDepth)); }

EMSCRIPTEN_KEEPALIVE int jp_default_depth() { return static_cast<int>(Json::kDefaultMaxDepth); }

EMSCRIPTEN_KEEPALIVE const char* jp_error_message() { return g_message.c_str(); }
EMSCRIPTEN_KEEPALIVE int jp_error_line() { return static_cast<int>(g_line); }
EMSCRIPTEN_KEEPALIVE int jp_error_column() { return static_cast<int>(g_col); }

// The stored document written by dump() (the library always pretty-prints, two spaces per level).
EMSCRIPTEN_KEEPALIVE
const char* jp_dump() {
    g_text.clear();
    if (!g_hasDoc) return g_text.c_str();
    if (guarded([&] { g_text = g_doc.dump(); }) != 0) g_text = "(dump failed: " + g_message + ")";
    return g_text.c_str();
}

// [objects, arrays, strings, numbers, booleans, nulls, max depth, keys, input bytes]
EMSCRIPTEN_KEEPALIVE double jp_stat(int i) { return i >= 0 && i < 9 ? g_stats[i] : -1.0; }

// Looks up `path` in the stored document.
//   mode 0: with at(), the checked accessor, on the document itself
//   mode 1: with operator[], on a copy of the document, so a missing object key is created
// Returns 0 on success, 1 not an object/array (JsonTypeError), 2 key or index missing
// (JsonOutOfRange), 3 malformed path, 4 no document, 5 anything else. jp_result() holds the value
// or the exception text; jp_after() holds the copy after the lookup (mode 1).
EMSCRIPTEN_KEEPALIVE
int jp_access(const char* path, int mode) {
    g_result.clear();
    g_after.clear();
    if (!g_hasDoc) return 4;
    std::vector<Step> steps;
    if (!path || !parsePath(path, steps)) { g_result = "malformed path"; return 3; }
    Json copy = g_doc;
    Json* cur = mode == 1 ? &copy : &g_doc;
    const int code = guarded([&] {
        for (const Step& s : steps) {
            if (s.isIndex) {
                if (mode == 1) {
                    // operator[] on an array is unchecked in the library; refuse rather than read out of bounds.
                    if (!cur->isArray()) throw JsonPro::JsonTypeError("Json: not an array");
                    if (s.index >= cur->size()) throw JsonPro::JsonOutOfRange("operator[] is unchecked for arrays; this demo refuses an index past the end");
                    cur = &(*cur)[s.index];
                } else {
                    cur = &cur->at(s.index);
                }
            } else {
                cur = mode == 1 ? &(*cur)[s.key] : &cur->at(s.key);
            }
        }
        g_result = cur->dump();
    });
    if (mode == 1) g_after = copy.dump();
    if (code == 0) return 0;
    g_result = g_message;
    return code == 2 ? 1 : code == 3 ? 2 : 5;
}
EMSCRIPTEN_KEEPALIVE const char* jp_result() { return g_result.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* jp_after() { return g_after.c_str(); }

// ---- one number through parse -> dump -> parse -------------------------------------------
// Returns 1 if the text is a number the library accepts, 0 if it is rejected (jp_error_*),
// -2 for anything else. jp_num_dump() is what dump() writes, jp_num_bits() the IEEE-754 bits
// of the parsed value, jp_num_roundtrip() 1 if parsing the dumped text gives the same bits.
EMSCRIPTEN_KEEPALIVE
int jp_number(const char* text) {
    g_numOut.clear();
    g_numBits.clear();
    g_message.clear();
    g_line = g_col = 0;
    if (!text) return -2;
    Json parsed;
    const int code = guarded([&] { parsed = Json::parse(text); });
    if (code != 0) return code == 1 ? 0 : -2;
    if (!parsed.isNumber()) { g_message = "not a number"; return 0; }
    g_numValue = parsed.asNumber();
    std::uint64_t bits = 0;
    std::memcpy(&bits, &g_numValue, sizeof bits);
    char buf[24];
    std::snprintf(buf, sizeof buf, "0x%016llx", static_cast<unsigned long long>(bits));
    g_numBits = buf;
    if (guarded([&] { g_numOut = parsed.dump(); }) != 0) { g_numOut = "(dump failed: " + g_message + ")"; return 1; }
    return 1;
}
EMSCRIPTEN_KEEPALIVE const char* jp_num_dump() { return g_numOut.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* jp_num_bits() { return g_numBits.c_str(); }
EMSCRIPTEN_KEEPALIVE
int jp_num_roundtrip() {
    if (g_numOut.empty() || g_numOut[0] == '(') return 0;
    Json again;
    if (guarded([&] { again = Json::parse(g_numOut); }) != 0) return 0;
    double v = again.asNumber();
    return std::memcmp(&v, &g_numValue, sizeof v) == 0 ? 1 : 0;
}

} // extern "C"
