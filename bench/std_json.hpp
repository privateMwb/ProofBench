// The "textbook" JSON DOM used as the comparison baseline by the JsonParser benchmark:
// the same grammar as JsonPro (strict numbers, string escapes with surrogate pairs), values in a
// std::variant, objects in a std::map (key-ordered tree) instead of a vector plus hash index,
// numbers read with std::from_chars and written with std::to_chars, output formatted exactly
// like JsonPro::Json::dump() (two-space pretty printing) so both sides produce identical text.
//
// It is deliberately not a competitor to real libraries (nlohmann/json, RapidJSON, simdjson):
// it answers one question, "what does JsonPro's design buy over the obvious std-only version?".
// Because std::map sorts keys, benchmark documents are generated with keys already in ascending
// order, so both sides write the same bytes.
#pragma once

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <ostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace stdjson {

struct Value;
using Array = std::vector<Value>;
using Object = std::map<std::string, Value, std::less<>>;

struct Value {
    std::variant<std::nullptr_t, bool, double, std::string, Array, Object> v;
};

class Parser {
    const char* cur_;
    const char* end_;

    [[noreturn]] static void fail(const char* msg) { throw std::runtime_error(msg); }
    unsigned char peek() const { return cur_ < end_ ? static_cast<unsigned char>(*cur_) : '\0'; }
    void ws() {
        while (cur_ < end_ && (*cur_ == ' ' || *cur_ == '\t' || *cur_ == '\n' || *cur_ == '\r')) ++cur_;
    }
    static bool digit(unsigned char c) { return c >= '0' && c <= '9'; }

    unsigned hex4() {
        unsigned cp = 0;
        for (int i = 0; i < 4; ++i) {
            if (cur_ >= end_) fail("bad \\u escape");
            const char c = *cur_++;
            unsigned d;
            if (c >= '0' && c <= '9') d = static_cast<unsigned>(c - '0');
            else if (c >= 'a' && c <= 'f') d = static_cast<unsigned>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') d = static_cast<unsigned>(c - 'A' + 10);
            else fail("bad \\u escape");
            cp = (cp << 4) | d;
        }
        return cp;
    }
    static void utf8(std::string& out, unsigned cp) {
        if (cp <= 0x7F) out += static_cast<char>(cp);
        else if (cp <= 0x7FF) { out += static_cast<char>(0xC0 | (cp >> 6)); out += static_cast<char>(0x80 | (cp & 0x3F)); }
        else if (cp <= 0xFFFF) {
            out += static_cast<char>(0xE0 | (cp >> 12)); out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
            out += static_cast<char>(0x80 | (cp & 0x3F));
        } else {
            out += static_cast<char>(0xF0 | (cp >> 18)); out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
            out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F)); out += static_cast<char>(0x80 | (cp & 0x3F));
        }
    }

    std::string str() {
        if (cur_ >= end_ || *cur_ != '"') fail("expected string");
        ++cur_;
        std::string out;
        const char* seg = cur_;
        for (;;) {
            if (cur_ >= end_) fail("unterminated string");
            const unsigned char c = static_cast<unsigned char>(*cur_);
            if (c == '"') { out.append(seg, cur_); ++cur_; return out; }
            if (c == '\\') {
                out.append(seg, cur_);
                ++cur_;
                if (cur_ >= end_) fail("bad escape");
                const char e = *cur_++;
                switch (e) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'u': {
                    unsigned cp = hex4();
                    if (cp >= 0xD800 && cp <= 0xDBFF) {
                        if (cur_ + 1 >= end_ || cur_[0] != '\\' || cur_[1] != 'u') fail("lone surrogate");
                        cur_ += 2;
                        const unsigned lo = hex4();
                        if (lo < 0xDC00 || lo > 0xDFFF) fail("bad low surrogate");
                        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                        fail("lone low surrogate");
                    }
                    utf8(out, cp);
                    break;
                }
                default: fail("bad escape");
                }
                seg = cur_;
                continue;
            }
            if (c < 0x20) fail("control character in string");
            ++cur_;
        }
    }

    double number() {
        const char* start = cur_;
        if (peek() == '-') ++cur_;
        if (!digit(peek())) fail("expected digit");
        if (peek() == '0') { ++cur_; if (digit(peek())) fail("leading zero"); }
        else while (digit(peek())) ++cur_;
        if (peek() == '.') { ++cur_; if (!digit(peek())) fail("expected digit"); while (digit(peek())) ++cur_; }
        if (peek() == 'e' || peek() == 'E') {
            ++cur_;
            if (peek() == '+' || peek() == '-') ++cur_;
            if (!digit(peek())) fail("expected digit");
            while (digit(peek())) ++cur_;
        }
        double d = 0;
        if (std::from_chars(start, cur_, d).ec != std::errc{}) fail("bad number");
        return d;
    }

    Value value() {
        ws();
        switch (peek()) {
        case 'n': if (end_ - cur_ >= 4 && std::string_view(cur_, 4) == "null") { cur_ += 4; return {nullptr}; } fail("bad literal");
        case 't': if (end_ - cur_ >= 4 && std::string_view(cur_, 4) == "true") { cur_ += 4; return {true}; } fail("bad literal");
        case 'f': if (end_ - cur_ >= 5 && std::string_view(cur_, 5) == "false") { cur_ += 5; return {false}; } fail("bad literal");
        case '"': return {str()};
        case '[': {
            ++cur_;
            Array a;
            ws();
            if (peek() == ']') { ++cur_; return {std::move(a)}; }
            for (;;) {
                a.push_back(value());
                ws();
                if (peek() == ',') { ++cur_; continue; }
                if (peek() == ']') { ++cur_; return {std::move(a)}; }
                fail("expected , or ]");
            }
        }
        case '{': {
            ++cur_;
            Object o;
            ws();
            if (peek() == '}') { ++cur_; return {std::move(o)}; }
            for (;;) {
                ws();
                std::string key = str();
                ws();
                if (peek() != ':') fail("expected :");
                ++cur_;
                o.insert_or_assign(std::move(key), value());
                ws();
                if (peek() == ',') { ++cur_; continue; }
                if (peek() == '}') { ++cur_; return {std::move(o)}; }
                fail("expected , or }");
            }
        }
        default:
            if (digit(peek()) || peek() == '-') return {number()};
            fail("unexpected character");
        }
    }

  public:
    explicit Parser(std::string_view text) : cur_(text.data()), end_(text.data() + text.size()) {}
    Value parse() {
        Value v = value();
        ws();
        if (cur_ != end_) fail("trailing characters");
        return v;
    }
};

inline Value parse(std::string_view text) { return Parser(text).parse(); }

namespace detail {
inline void indent(std::ostream& os, std::size_t n) { for (std::size_t i = 0; i < n; ++i) os.put(' '); }
inline void escaped(std::ostream& os, const std::string& s) {
    static constexpr char hex[] = "0123456789abcdef";
    os << '"';
    std::size_t seg = 0;
    for (std::size_t i = 0; i < s.size(); ++i) {
        const unsigned char c = static_cast<unsigned char>(s[i]);
        const char* esc = nullptr;
        switch (c) {
        case '"': esc = "\\\""; break;
        case '\\': esc = "\\\\"; break;
        case '\b': esc = "\\b"; break;
        case '\f': esc = "\\f"; break;
        case '\n': esc = "\\n"; break;
        case '\r': esc = "\\r"; break;
        case '\t': esc = "\\t"; break;
        default:
            if (c < 0x20) {
                os.write(s.data() + seg, static_cast<std::streamsize>(i - seg));
                os << "\\u00" << hex[(c >> 4) & 0xF] << hex[c & 0xF];
                seg = i + 1;
            }
            continue;
        }
        os.write(s.data() + seg, static_cast<std::streamsize>(i - seg));
        os << esc;
        seg = i + 1;
    }
    os.write(s.data() + seg, static_cast<std::streamsize>(s.size() - seg));
    os << '"';
}
} // namespace detail

inline void dump(std::ostream& os, const Value& val, int ind = 0) {
    struct V {
        std::ostream& os;
        int ind;
        void operator()(std::nullptr_t) const { os << "null"; }
        void operator()(bool b) const { os << (b ? "true" : "false"); }
        void operator()(double d) const {
            if (!std::isfinite(d)) throw std::runtime_error("non-finite number");
            char buf[32];
            const auto r = std::to_chars(buf, buf + sizeof buf, d);
            os.write(buf, r.ptr - buf);
        }
        void operator()(const std::string& s) const { detail::escaped(os, s); }
        void operator()(const Array& a) const {
            if (a.empty()) { os << "[]"; return; }
            os << "[\n";
            for (std::size_t i = 0; i < a.size(); ++i) {
                detail::indent(os, static_cast<std::size_t>(ind) + 2);
                dump(os, a[i], ind + 2);
                if (i + 1 != a.size()) os << ',';
                os << '\n';
            }
            detail::indent(os, static_cast<std::size_t>(ind));
            os << ']';
        }
        void operator()(const Object& o) const {
            if (o.empty()) { os << "{}"; return; }
            os << "{\n";
            std::size_t i = 0;
            for (const auto& [k, v] : o) {
                detail::indent(os, static_cast<std::size_t>(ind) + 2);
                detail::escaped(os, k);
                os << ": ";
                dump(os, v, ind + 2);
                if (++i != o.size()) os << ',';
                os << '\n';
            }
            detail::indent(os, static_cast<std::size_t>(ind));
            os << '}';
        }
    };
    std::visit(V{os, ind}, val.v);
}

} // namespace stdjson
