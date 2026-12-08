// std::from_chars(const char*, const char*, double&) for toolchains whose libc++ lacks it.
//
// JsonParser's Parser.cpp converts numbers with the floating-point std::from_chars. Emscripten's
// libc++ (checked through 4.0.9) declares only the integer overloads, so Parser.cpp does not
// compile for WebAssembly as it is. This header is force-included (-include) when building
// wasm/jsonparser/*, so the library's own sources stay untouched.
//
// It goes away by itself: libc++ defines __cpp_lib_to_chars once floating-point from_chars is
// complete, and then this file does nothing.
//
// Contract implemented (the one <charconv> gives, restricted to the general format): an optional
// '-', digits with an optional fraction and exponent, no '+', no hex, no leading space, no
// inf/nan. The longest valid prefix is converted; ptr says where it ended. Overflow, and
// underflow of a non-zero literal to zero, report result_out_of_range and leave `value` alone.
// The conversion itself is strtod, which rounds correctly but is slower than a real from_chars:
// absolute number-parsing speed measured in this build is not representative of native builds.
#pragma once

#include <version>

#ifndef __cpp_lib_to_chars

#include <cerrno>
#include <charconv>
#include <cmath>
#include <cstdlib>
#include <string>
#include <system_error>

namespace std {

inline from_chars_result from_chars(const char* first, const char* last, double& value) {
    const char* p = first;
    const auto digit = [&](const char* q) { return q < last && *q >= '0' && *q <= '9'; };
    if (p < last && *p == '-') ++p;
    const char* mantissa = p;
    while (digit(p)) ++p;
    bool anyDigits = p != mantissa;
    if (p < last && *p == '.') {
        const char* frac = p + 1;
        const char* q = frac;
        while (digit(q)) ++q;
        if (anyDigits || q != frac) { anyDigits = true; p = q; }
    }
    if (!anyDigits) return {first, errc::invalid_argument};
    if (p < last && (*p == 'e' || *p == 'E')) {
        const char* q = p + 1;
        if (q < last && (*q == '+' || *q == '-')) ++q;
        if (digit(q)) {
            while (digit(q)) ++q;
            p = q; // an exponent with no digits is not part of the number
        }
    }
    const std::string text(first, p); // strtod needs a terminator, and must not read past `p`
    errno = 0;
    char* end = nullptr;
    const double parsed = std::strtod(text.c_str(), &end);
    const bool nonZeroLiteral = text.find_first_of("123456789") != std::string::npos &&
                                text.find_first_of("123456789") < text.find_first_of("eE");
    if (std::isinf(parsed) || (parsed == 0.0 && nonZeroLiteral && errno == ERANGE)) return {p, errc::result_out_of_range};
    value = parsed;
    return {p, errc{}};
}

} // namespace std

#endif // __cpp_lib_to_chars
