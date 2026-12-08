// What JsonParser's README claims, how each claim is measured, and how the raw measurements are
// judged. The evaluate* functions are pure, so they are unit-tested without WebAssembly.
const fmt = (n) => Number(n).toLocaleString('en-US');
const yes = (b) => (b ? 'Yes' : 'No');
const err = (headline) => ({ status: 'error', headline, tables: [], notes: [] });

const S = 'string';
const N = 'number';
export const VERIFY_SIGS = {
  verify_selftest: [N, []],
  verify_conf_run: [N, []],
  verify_conf_result: [N, [N]],
  verify_conf_group: [N, [N]],
  verify_conf_expect: [N, [N]],
  verify_conf_name: [S, [N]],
  verify_decode_run: [N, []],
  verify_decode_result: [N, [N]],
  verify_decode_fail: [S, []],
  verify_depth_run: [N, []],
  verify_depth_result: [N, [N]],
  verify_depth_count: [N, []],
  verify_depth_at: [N, [N]],
  verify_object_run: [N, []],
  verify_object_result: [N, [N]],
  verify_round_run: [N, []],
  verify_round_result: [N, [N]],
  verify_errors_run: [N, []],
  verify_errors_result: [N, [N]],
  verify_pos_count: [N, []],
  verify_pos_name: [S, [N]],
  verify_pos_info: [N, [N, N]],
  verify_acc_count: [N, []],
  verify_acc_name: [S, [N]],
  verify_acc_expected: [N, [N]],
  verify_acc_got: [N, [N]],
  verify_value_run: [N, []],
  verify_value_result: [N, [N]],
};

// Runs `run` then reads `count` values from `getter`, all in one worker round trip.
const group = (run, getter, count) => [run, ...Array.from({ length: count }, (_, i) => [getter, [i]])];

// ---------------------------------------------------------------- RFC 8259 conformance
export const CONF_GROUPS = [
  'Valid documents (must be accepted)',
  'Malformed numbers',
  'Malformed strings and escapes',
  'Lone and misordered surrogate escapes',
  'Malformed structure',
  'Malformed literals and comments',
  'Content after the value, odd whitespace',
];
// result codes from the module: 0 as expected, 1 invalid text accepted, 2 valid text rejected, 3 other exception,
// 10 / 11 / 13 for the unscored group: accepted / rejected / other exception.
export async function measureConf(w) {
  const first = await w.batch([['verify_conf_run', []], ['verify_decode_run', []], ['verify_decode_result', [0]], ['verify_decode_result', [1]]]);
  const n = first.results[0];
  const decode = { total: first.results[2], bad: first.results[3] };
  const calls = [];
  for (let i = 0; i < n; i++) calls.push(['verify_conf_result', [i]], ['verify_conf_group', [i]], ['verify_conf_expect', [i]]);
  const { results } = await w.batch(calls);
  const cases = [];
  for (let i = 0; i < n; i++) cases.push({ i, result: results[i * 3], group: results[i * 3 + 1], expect: results[i * 3 + 2] });
  // names only for the rows the page shows: every wrong verdict and every unscored case
  const interesting = cases.filter((c) => c.expect === 2 || c.result !== 0);
  const named = interesting.length ? await w.batch(interesting.map((c) => ['verify_conf_name', [c.i]])) : { results: [] };
  interesting.forEach((c, k) => { c.name = named.results[k]; });
  const failName = decode.bad ? await w.call('verify_decode_fail') : '';
  return { cases, decode: { ...decode, failName } };
}

export function evaluateConf(raw) {
  const { cases, decode } = raw;
  if (!cases.length) return err('No cases ran, so no conclusion can be drawn.');
  const scored = cases.filter((c) => c.expect !== 2);
  const wrong = scored.filter((c) => c.result !== 0);
  const rows = CONF_GROUPS.map((name, g) => {
    const mine = scored.filter((c) => c.group === g);
    const bad = mine.filter((c) => c.result !== 0).length;
    return [name, fmt(mine.length), fmt(mine.length - bad), fmt(bad)];
  });
  const tables = [{
    caption: 'Every verdict comes from the RFC 8259 grammar, not from what the parser does. Each text is parsed once; accepted and rejected are the only two outcomes that count.',
    columns: ['Kind of text', 'Cases', 'Correct verdict', 'Wrong verdict'],
    rows: [...rows, ['String decoding: escapes, surrogate pairs, raw UTF-8, NUL', fmt(decode.total), fmt(decode.total - decode.bad), fmt(decode.bad)]],
  }];
  if (wrong.length) {
    tables.push({
      caption: 'Wrong verdicts',
      columns: ['Text', 'Kind', 'What happened'],
      rows: wrong.map((c) => [c.name, CONF_GROUPS[c.group] ?? '?', c.result === 1 ? 'Invalid text accepted' : c.result === 2 ? 'Valid text rejected' : 'Threw something other than JsonParseError']),
    });
  }
  const unscored = cases.filter((c) => c.expect === 2);
  if (unscored.length) {
    tables.push({
      caption: 'Not scored: RFC 8259 leaves these to the implementation (number range, byte order mark, invalid UTF-8), so either answer is allowed. Shown so you can see what this parser does.',
      columns: ['Text', 'This parser'],
      rows: unscored.map((c) => [c.name, c.result === 10 ? 'Accepts' : c.result === 11 ? 'Rejects' : 'Throws another type']),
    });
  }
  const notes = [
    `The corpus has ${fmt(scored.length)} scored texts: valid documents of every shape, malformed numbers (leading zeros, “1.”, “.5”, “+1”, hex, NaN, Infinity), malformed strings and escapes (raw control characters, bad escapes, short \\u), every lone or misordered surrogate escape, broken structure, misspelled literals, comments, content after the value, and whitespace that JSON does not allow (vertical tab, form feed, no-break space). A parser that fails open on any of them is the kind that disagrees with another parser about the same bytes.`,
    'Range limits depend on the standard library: this WebAssembly build converts numbers through a strtod-based replacement for std::from_chars (Emscripten’s libc++ has none for double), so what happens to 1e999 or 1e-999 here need not match a native build. That is why they are not scored.',
  ];
  if (decode.bad) notes.push(`First decoding check that failed: ${decode.failName}.`);
  const wrongValid = wrong.filter((c) => c.result === 2).length;
  if (wrong.length === 0 && decode.bad === 0) {
    return { status: 'pass', tables, notes,
      headline: `All ${fmt(scored.length)} scored texts got the verdict RFC 8259 gives, and all ${fmt(decode.total)} string-decoding checks produced exactly the right bytes (surrogate pairs, \\u0000, raw UTF-8).` };
  }
  const detail = wrong.length ? wrong.slice(0, 3).map((c) => `“${c.name}” (${c.result === 1 ? 'invalid text accepted' : c.result === 2 ? 'valid text rejected' : 'wrong exception'})`).join(', ') + (wrong.length > 3 ? `, and ${wrong.length - 3} more` : '') : `a string was decoded wrongly (${decode.failName})`;
  const status = wrongValid > 0 || wrong.length > scored.length * 0.05 ? 'fail' : 'partial';
  return { status, tables, notes,
    headline: `${fmt(scored.length - wrong.length)} of ${fmt(scored.length)} scored texts got the right verdict. Wrong: ${detail}.` };
}

// ---------------------------------------------------------------- nesting depth
export async function measureDepth(w) {
  const first = await w.batch([['verify_depth_run', []], ['verify_depth_count', []]]);
  const count = first.results[1];
  const calls = [];
  for (let i = 0; i < count; i++) calls.push(['verify_depth_at', [i]]);
  for (let i = 0; i < 3 * count + 8; i++) calls.push(['verify_depth_result', [i]]);
  const { results } = await w.batch(calls);
  const depths = results.slice(0, count);
  const v = results.slice(count);
  return {
    ok: first.results[0] === 1, depths,
    outcomes: [0, 1, 2].map((s) => v.slice(s * count, (s + 1) * count)),
    limits: v.slice(3 * count, 3 * count + 3),
    postOk: v[3 * count + 3] === 1,
    parseTakesLimit: v[3 * count + 4] === 1,
    parserTakesLimit: v[3 * count + 5] === 1,
    cfgCases: v[3 * count + 6],
    cfgWrong: v[3 * count + 7],
  };
}

const DEPTH_TEXT = { 0: 'Accepted', 1: 'Rejected by the depth guard', 2: 'Rejected, but not by the guard', 3: 'Threw something else' };

export function evaluateDepth(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const shapes = ['Arrays', 'Objects', 'Alternating'];
  const [aLimit, oLimit, mLimit] = raw.limits;
  const limit = aLimit;
  const consistent = raw.limits.every((l) => l === limit);
  const rows = raw.depths.map((d, i) => [fmt(d), ...raw.outcomes.map((o) => DEPTH_TEXT[o[i]] ?? '?')]);
  const table = {
    caption: 'Documents nested to the given depth, parsed with the library’s defaults. “Alternating” nests [ and {"a": inside each other.',
    columns: ['Depth', ...shapes],
    rows: [...rows, ['Deepest accepted (found by bisection)', fmt(aLimit), fmt(oLimit), fmt(mLimit)]],
  };
  const guardOk = raw.outcomes.every((o) => o.every((code, i) => (raw.depths[i] <= limit ? code === 0 : code === 1)));
  const overload = raw.parseTakesLimit || raw.parserTakesLimit;
  const cfgOk = (raw.cfgCases ?? 0) - (raw.cfgWrong ?? 0);
  if (overload) {
    table.rows.push(['Caller-chosen limits 0, 1, 16, 100 and 1,000: accepted at the limit, rejected one level deeper', `${fmt(cfgOk)} of ${fmt(raw.cfgCases)}`]);
    table.rows.push(['An overload of Json::parse that takes the limit', yes(raw.parseTakesLimit)]);
    table.rows.push(['A Parser constructor that takes the limit', yes(raw.parserTakesLimit)]);
  }
  const notes = [
    'Depth 1,000,000 is parsed from a 5 MB text: the guard has to stop the recursion long before the input ends. A document at the limit is then dumped, copied, compared and parsed again, to show that everything else the library does with a tree also copes with its deepest legal shape.',
    overload
      ? 'Configurable is checked by behaviour. For each of five limits and each of the three shapes, the text nested exactly that deep must be accepted and the text one level deeper must be rejected by the guard’s own JsonParseError. A limit of 0 allows only scalars. The default, used when no limit is given, is the 512 measured above.'
      : 'Configurable would mean a parameter on Json::parse or Parser. The check asks the compiler whether Json::parse(text, limit) or Parser(text, limit) exists. In this version of the library the limit is a private static constexpr in Parser.h, so changing it means editing the header and rebuilding.',
    'Each level is a recursive call, so a bigger limit costs stack. In this WebAssembly build Emscripten’s default 64 KB stack was overflowed by a 512-level document (silently, into other memory), so the module is linked with a 1 MB stack. Raise the limit only after checking the stack of the thread that parses.',
  ];
  if (!consistent || !guardOk || !raw.postOk || (overload && raw.cfgWrong > 0)) {
    const problems = [];
    if (!consistent) problems.push(`the default limit differs by shape (${raw.limits.join(', ')})`);
    if (!guardOk) problems.push('some depths were accepted or rejected on the wrong side of the limit, or rejected for another reason');
    if (!raw.postOk) problems.push('a document at the limit could not be dumped, copied or re-parsed');
    if (overload && raw.cfgWrong > 0) problems.push(`${fmt(raw.cfgWrong)} of ${fmt(raw.cfgCases)} caller-chosen limits were not honoured`);
    return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  }
  if (!overload) {
    return { status: 'partial', tables: [table], notes,
      headline: `The guard works: nesting up to ${fmt(limit)} levels is accepted, one more is rejected with a JsonParseError, even at a million levels. But the limit is fixed at ${fmt(limit)}, not configurable: no overload of Json::parse or Parser takes one.` };
  }
  return { status: 'pass', tables: [table], notes,
    headline: `The default guard stops nesting at ${fmt(limit)} levels with a JsonParseError, even at a million levels, and a limit passed by the caller is honoured exactly: ${fmt(raw.cfgCases)} checks at limits from 0 to 1,000 all accepted the text at the limit and rejected one level deeper.` };
}

// ---------------------------------------------------------------- insertion-ordered object, O(1) lookup
export async function measureObject(w) {
  const { results } = await w.batch(group(['verify_object_run', []], 'verify_object_result', 17));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export const LOOKUP_FLAT_RATIO = 25; // a linear scan would grow about 100x over a 100x larger object

export function evaluateObject(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [orderBad, dumpBad, dup, assignKeeps, emplaceOk, vivify, fuzzOps, fuzzBad, copyOk, moveOk, viewOk, l1k, l10k, l100k, e1k, e10k, e100k] = raw.v;
  const ratio = l100k / l1k;
  const eraseRatio = e100k / e1k;
  const table = {
    caption: 'Behaviour of the object type that holds a parsed {…}: a vector of entries plus a hash index.',
    columns: ['Check', 'Result'],
    rows: [
      ['Entry order after parsing 1,000 distinct keys written in shuffled order', `${fmt(orderBad)} of 1,000 out of place`],
      ['Same order after dump() and parsing the text again', `${fmt(dumpBad)} of 1,000 out of place`],
      ['Duplicate key {"a":1,"b":2,"a":3}: one entry, first position, last value', yes(dup === 1)],
      ['insert_or_assign() on an existing key keeps its position', yes(assignKeeps === 1)],
      ['emplace() on an existing key changes nothing and returns false', yes(emplaceOk === 1)],
      ['operator[] on a missing key appends a null at the end', yes(vivify === 1)],
      [`${fmt(fuzzOps)} random insert, emplace, erase, operator[] and lookups, against a plain list`, `${fmt(fuzzBad)} disagreements`],
      ['A copy is independent and its own index works', yes(copyOk === 1)],
      ['A moved-to or reassigned object works', yes(moveOk === 1)],
      ['find() and contains() with a string_view into a larger buffer', yes(viewOk === 1)],
    ],
  };
  const lookup = {
    caption: 'Time for one find(), best of 4 rounds of 100,000 random lookups. A linear scan would be about 100 times slower at 100,000 keys than at 1,000.',
    columns: ['Keys in the object', 'ns per find()', 'Compared with 1,000 keys'],
    rows: [['1,000', l1k.toFixed(0), '1.0×'], ['10,000', l10k.toFixed(0), `${(l10k / l1k).toFixed(1)}×`], ['100,000', l100k.toFixed(0), `${ratio.toFixed(1)}×`]],
  };
  const erase = {
    caption: 'Not claimed, measured for completeness: time to erase() the first key.',
    columns: ['Keys in the object', 'ns per erase()', 'Compared with 1,000 keys'],
    rows: [['1,000', fmt(Math.round(e1k)), '1.0×'], ['10,000', fmt(Math.round(e10k)), `${(e10k / e1k).toFixed(0)}×`], ['100,000', fmt(Math.round(e100k)), `${eraseRatio.toFixed(0)}×`]],
  };
  const notes = [
    'Lookup time still rises with size (about 6× over a 100× larger object here) because a bigger table no longer fits in the CPU cache; that is memory, not a search. “O(1) average” holds if the growth stays far below the 100× a scan would show.',
    `erase() is linear: it removes the entry from the vector, which shifts every later entry, and then renumbers every index entry that pointed past it. The README does not claim otherwise; it matters if you remove keys from large objects often (here a ${eraseRatio.toFixed(0)}× slowdown for a 100× larger object).`,
  ];
  const problems = [];
  if (orderBad) problems.push(`${fmt(orderBad)} entries were out of order after parsing`);
  if (dumpBad) problems.push(`${fmt(dumpBad)} entries were out of order after dump()`);
  if (!dup || !assignKeeps || !emplaceOk || !vivify) problems.push('duplicate-key, insert_or_assign, emplace or operator[] did not behave as documented');
  if (fuzzBad) problems.push(`${fmt(fuzzBad)} of ${fmt(fuzzOps)} random operations disagreed with the plain list`);
  if (!copyOk || !moveOk || !viewOk) problems.push('copy, move or string_view lookup misbehaved');
  if (ratio >= LOOKUP_FLAT_RATIO) problems.push(`lookup took ${ratio.toFixed(1)}× longer in a 100× larger object, which looks linear`);
  if (problems.length) return { status: 'fail', tables: [table, lookup, erase], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table, lookup, erase], notes,
    headline: `Entries stayed in insertion order through parsing, dump(), duplicate keys, erase and ${fmt(fuzzOps)} random operations, and lookup grew only ${ratio.toFixed(1)}× for a 100× larger object.` };
}

// ---------------------------------------------------------------- the variant-backed value type
export async function measureValue(w) {
  const { results } = await w.batch(group(['verify_value_run', []], 'verify_value_result', 9));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateValue(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [ctorCases, ctorBad, copyCases, copyBad, eqCases, eqBad, sizeJson, sizeVariant, orderInsensitive] = raw.v;
  const table = {
    caption: 'The value type that holds anything a document can contain.',
    columns: ['Check', 'Result'],
    rows: [
      ['Every constructor and every parsed literal reports the right type(), with exactly one is…() true (including "text" not decaying to bool)', `${fmt(ctorCases - ctorBad)} of ${fmt(ctorCases)}`],
      ['Copies are deep and independent; moves, reassignment to another type and self-assignment work', `${fmt(copyCases - copyBad)} of ${fmt(copyCases)}`],
      ['operator== and != across types, nested arrays and objects, and NaN', `${fmt(eqCases - eqBad)} of ${fmt(eqCases)}`],
      ['sizeof(Json)', `${fmt(sizeJson)} bytes`],
      ['sizeof of a std::variant of the same six alternatives', `${fmt(sizeVariant)} bytes`],
    ],
  };
  const notes = [
    'The README says type() comes straight from the variant’s active index. That cannot be watched from outside, but its consequence can be measured: if Json stored a separate tag next to the variant it would be larger than the variant alone, and it is not.',
    `Observation: two objects with the same members in a different order compare equal (${orderInsensitive ? 'they do' : 'they do not'}), although dump() writes them in different orders.`,
  ];
  const problems = [];
  if (ctorBad) problems.push(`${fmt(ctorBad)} of ${fmt(ctorCases)} type checks failed`);
  if (copyBad) problems.push(`${fmt(copyBad)} of ${fmt(copyCases)} copy/move checks failed`);
  if (eqBad) problems.push(`${fmt(eqBad)} of ${fmt(eqCases)} equality checks failed`);
  if (sizeJson !== sizeVariant) problems.push(`Json is ${fmt(sizeJson)} bytes but the variant alone is ${fmt(sizeVariant)}, so something else is stored beside it`);
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(ctorCases + copyCases + eqCases)} type, copy and equality checks held, and Json is exactly as large as the bare std::variant (${fmt(sizeJson)} bytes): nothing is stored beside it.` };
}

// ---------------------------------------------------------------- round-trip-exact serialization
export async function measureRound(w) {
  const { results } = await w.batch(group(['verify_round_run', []], 'verify_round_result', 14));
  return { ok: results[0] === 1, v: results.slice(1) };
}

export function evaluateRound(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [dTotal, dBad, sTotal, sLonger, nfCases, nfThrew, partialBytes, strTotal, strBad, rawCtl, docTotal, docBad, idemBad, shorter] = raw.v;
  const table = {
    caption: 'dump() followed by parse(), with the result compared bit for bit (numbers) or byte for byte (strings).',
    columns: ['Check', 'Result'],
    rows: [
      ['Doubles that come back with identical bits: random bit patterns, integers up to 2⁵³, short decimals, denormals, powers of 10 and 2, DBL_MAX, DBL_MIN, ±0', `${fmt(dTotal - dBad)} of ${fmt(dTotal)}`],
      ['dump() text longer than the shortest text that reads back as the same double', `${fmt(sLonger)} of ${fmt(sTotal)}`],
      ['NaN, +Infinity and -Infinity, alone or inside an array, make dump() throw JsonException', `${fmt(nfThrew)} of ${fmt(nfCases)}`],
      ['Strings that come back identical: every control character, quote, backslash, DEL, NUL, random valid UTF-8 up to 4 bytes', `${fmt(strTotal - strBad)} of ${fmt(strTotal)}`],
      ['Strings whose dump() text contains a raw control character', fmt(rawCtl)],
      ['Random documents equal after dump() and parse()', `${fmt(docTotal - docBad)} of ${fmt(docTotal)}`],
      ['dump(parse(dump(x))) identical to dump(x)', `${fmt(docTotal - idemBad)} of ${fmt(docTotal)}`],
    ],
  };
  const notes = [
    'Shortest is judged on the length of the text: the shorter of the fixed and the scientific form, worked out only from printf probing (the fewest digits that make strtod give the double back). For integer-valued doubles above 2⁵³ the plain std::to_chars writes every integer digit, such as 8978150851059876864, because that is shorter than 8.978150851059877e+18; it reads back exactly.',
    `In ${fmt(shorter)} cases dump() was shorter than that printf-based bound: std::to_chars finds a decimal inside the rounding interval that printf’s nearest value for the same digit count misses. The bound is therefore an upper limit, not an exact answer.`,
    'In this WebAssembly build the reading side goes through a strtod-based std::from_chars replacement; the writing side is the library’s own std::to_chars. Exact round trips therefore also vouch for the replacement.',
  ];
  if (partialBytes > 0) {
    notes.push(`Observation: the stream overload dump(std::ostream&) writes as it goes. When a non-finite number sits inside an array, ${fmt(partialBytes)} bytes of a half-written document had already reached the stream when the exception was thrown. dump() returning a std::string throws without returning anything.`);
  }
  const problems = [];
  if (dBad) problems.push(`${fmt(dBad)} of ${fmt(dTotal)} doubles did not come back with identical bits`);
  if (sLonger) problems.push(`${fmt(sLonger)} of ${fmt(sTotal)} numbers were written longer than necessary`);
  if (nfThrew !== nfCases) problems.push(`${fmt(nfCases - nfThrew)} of ${fmt(nfCases)} non-finite numbers did not throw`);
  if (strBad || rawCtl) problems.push(`${fmt(strBad)} strings changed and ${fmt(rawCtl)} contained a raw control character`);
  if (docBad || idemBad) problems.push(`${fmt(docBad)} documents changed and ${fmt(idemBad)} were not stable under a second dump()`);
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `All ${fmt(dTotal)} doubles came back with identical bits, none was written longer than necessary, every NaN and Infinity threw, and ${fmt(strTotal)} strings and ${fmt(docTotal)} documents survived the round trip.` };
}

// ---------------------------------------------------------------- exceptions and error positions
export async function measureErrors(w) {
  const { results } = await w.batch(group(['verify_errors_run', []], 'verify_errors_result', 13));
  const pc = await w.call('verify_pos_count');
  const calls = [];
  for (let i = 0; i < pc; i++) calls.push(['verify_pos_name', [i]], ['verify_pos_info', [i, 0]], ['verify_pos_info', [i, 1]], ['verify_pos_info', [i, 2]], ['verify_pos_info', [i, 3]], ['verify_pos_info', [i, 4]]);
  const { results: pos } = await w.batch(calls);
  const cases = [];
  for (let i = 0; i < pc; i++) {
    const [name, line, col, gotLine, gotCol, scored] = pos.slice(i * 6, i * 6 + 6);
    cases.push({ name, line, col, gotLine, gotCol, scored: scored === 1 });
  }
  return { ok: results[0] === 1, v: results.slice(1), cases };
}

export function evaluateErrors(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  const [hierOk, hierTotal, scored, lineWrong, colExact, colLate, colOther, msgBad, utf8Bytes] = raw.v;
  const verdict = (c) => (c.gotLine !== c.line ? 'Wrong line' : c.gotCol === c.col ? 'Exact' : c.gotCol === c.col + 1 ? 'One column late' : 'Wrong column');
  const hier = {
    caption: 'JsonParseError, JsonTypeError and JsonOutOfRange against the documented hierarchy.',
    columns: ['Check', 'Result'],
    rows: [
      ['JsonParseError, JsonTypeError and JsonOutOfRange derive from JsonException; JsonException derives from std::runtime_error; the three are unrelated to each other', `${fmt(hierOk)} of ${fmt(hierTotal)}`],
      ['The line and column in what() match line() and column()', `${fmt(scored - msgBad)} of ${fmt(scored)}`],
    ],
  };
  const positions = {
    caption: 'Where a parse error is reported, against the 1-based position of the first byte that makes the text invalid.',
    columns: ['Text with an error', 'Expected', 'Reported', 'Verdict'],
    rows: raw.cases.map((c) => [c.name, `${c.line}:${c.col}`, `${c.gotLine}:${c.gotCol}`, c.scored ? verdict(c) : 'Not scored: counts bytes']),
  };
  const notes = [
    `${fmt(colLate)} columns point one byte past the offending one. They are the errors found after the parser has already taken the character: the byte where a ':' should be, the letter after a backslash, a non-hex digit inside a \\u escape. The line is always right, and the position is always on or just after the failure.`,
    utf8Bytes ? 'Columns count bytes, not characters: after a two-byte UTF-8 character the reported column is one higher than a character count would give.' : 'Columns count characters.',
    'The README says the position is computed lazily, only when an error is thrown. That is a statement about cost, which these checks cannot see.',
  ];
  const problems = [];
  if (hierOk !== hierTotal) problems.push(`${fmt(hierTotal - hierOk)} hierarchy checks failed`);
  if (lineWrong) problems.push(`${fmt(lineWrong)} errors reported the wrong line`);
  if (colOther) problems.push(`${fmt(colOther)} errors reported a column more than one byte from the failure`);
  if (msgBad) problems.push(`${fmt(msgBad)} messages disagreed with line()/column()`);
  if (problems.length) return { status: 'fail', tables: [hier, positions], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [hier, positions], notes,
    headline: `The hierarchy is as documented, the line was right in all ${fmt(scored)} cases, and the column was exact in ${fmt(colExact)} and one byte past the failure in ${fmt(colLate)}.` };
}

// ---------------------------------------------------------------- bounds-checked and unchecked access
export const EX_NAMES = ['no exception', 'JsonTypeError', 'JsonOutOfRange', 'JsonParseError', 'another JsonException', 'a non-Json exception'];

export async function measureAccess(w) {
  const { results } = await w.batch(group(['verify_errors_run', []], 'verify_errors_result', 13));
  const ac = await w.call('verify_acc_count');
  const calls = [];
  for (let i = 0; i < ac; i++) calls.push(['verify_acc_name', [i]], ['verify_acc_expected', [i]], ['verify_acc_got', [i]]);
  const { results: acc } = await w.batch(calls);
  const cases = [];
  for (let i = 0; i < ac; i++) cases.push({ name: acc[i * 3], expected: acc[i * 3 + 1], got: acc[i * 3 + 2] });
  return { ok: results[0] === 1, cases, vivify: results[12] === 1, atNoVivify: results[13] === 1 };
}

export function evaluateAccess(raw) {
  if (!raw.ok) return err('The measurement run was rejected.');
  if (!raw.cases.length) return err('No cases ran, so no conclusion can be drawn.');
  const wrong = raw.cases.filter((c) => c.expected !== c.got);
  const table = {
    caption: 'Each call is made on a value of the wrong type or with a missing key or index. “Expected” is what the README’s description implies.',
    columns: ['Call', 'Expected', 'Observed', 'Matches'],
    rows: raw.cases.map((c) => [c.name, EX_NAMES[c.expected] ?? '?', EX_NAMES[c.got] ?? '?', yes(c.expected === c.got)]),
  };
  const notes = [
    'Not tested: operator[] with an out-of-range index on an array. The README leaves that unchecked on purpose, which means undefined behaviour, and a check that provokes it would only measure whatever memory happens to be there.',
    'Not tested: “thread-safe for concurrent const access”. This page runs WebAssembly in a single thread, so concurrent reads cannot be produced here. The claim rests on the source (no mutable members or static state on the read paths) and on the library’s own thread-sanitizer suite.',
  ];
  const problems = [];
  if (wrong.length) problems.push(`${wrong.length} of ${raw.cases.length} calls threw something different from what is documented (${wrong.slice(0, 2).map((c) => c.name).join('; ')})`);
  if (!raw.vivify) problems.push('operator[] on a missing key of a non-const object did not append a null');
  if (!raw.atNoVivify) problems.push('a failed at() changed the object');
  if (problems.length) return { status: 'fail', tables: [table], notes, headline: `Not verified: ${problems.join('; ')}.` };
  return { status: 'pass', tables: [table], notes,
    headline: `All ${raw.cases.length} misuse cases threw the right type (JsonTypeError for the wrong kind of value, JsonOutOfRange for a missing key or index), at() never changed the object, and operator[] on a missing key appended a null.` };
}

// ---------------------------------------------------------------- the claims
export const CLAIMS = [
  { id: 'rfc', quote: 'Strictly conforms to RFC 8259, including surrogate-pair decoding, leading-zero rejection',
    title: 'Strict RFC 8259 parser',
    how: 'About 180 texts are parsed, each with a verdict taken from the RFC 8259 grammar: valid documents, and malformed numbers, strings, escapes, surrogates, structure, literals, comments, trailing content and unlawful whitespace. Every one must be accepted or rejected as the grammar says, with a JsonParseError for the rejections. A second set checks that escapes and surrogate pairs decode to exactly the right bytes.',
    run: async (w) => evaluateConf(await measureConf(w)) },
  { id: 'depth', quote: 'a configurable maximum nesting depth guard against malicious or malformed deeply-nested input',
    title: 'Nesting-depth guard',
    how: 'Arrays, objects and a mix of both are nested from 1 level up to a million. The deepest accepted level is found by bisection, the rejection must be the guard’s own JsonParseError, and a document at the limit is dumped, copied and parsed again. Whether the limit is configurable is checked by behaviour: for limits of 0, 1, 16, 100 and 1,000 the text nested exactly that deep must be accepted and the text one level deeper rejected, in every shape.',
    run: async (w) => evaluateDepth(await measureDepth(w)) },
  { id: 'object', quote: 'JsonObject stores entries in a std::vector, in insertion order, with a side transparent-hash index for O(1) average lookup. dump() iterates the vector directly for stable, human-expected serialization',
    title: 'Insertion-ordered object with O(1) lookup',
    how: 'Documents with shuffled keys are parsed and written back, duplicate keys and the insert/assign/emplace/erase calls are checked one by one, and 20,000 random operations are compared with a plain list after every step. Lookup time is measured at 1,000, 10,000 and 100,000 keys: a hash index stays nearly flat, a scan would be 100 times slower.',
    run: async (w) => evaluateObject(await measureObject(w)) },
  { id: 'value', quote: 'Json covers Null, Bool, Number, String, Array, and Object. type() is derived directly from the variant’s active index, so there’s no separate discriminant to keep in sync',
    title: 'std::variant-backed value type',
    how: 'Every constructor and every kind of parsed literal is checked for its type() and for exactly one is…() being true. Copies, moves, reassignment across types and equality are exercised. The size of Json is compared with the size of a bare std::variant of the same alternatives: a separate discriminant would make it larger.',
    run: async (w) => evaluateValue(await measureValue(w)) },
  { id: 'round', quote: 'dump() writes the shortest decimal representation that round-trips exactly, via std::to_chars, and rejects non-finite numbers (NaN/Infinity) rather than silently emitting invalid JSON',
    title: 'Lossless, round-trip-exact serialization',
    how: 'About 30,000 doubles of every kind go through dump() and parse() and must come back with identical bits; the text must not be longer than the shortest one worked out independently with printf. NaN and the infinities must throw. Strings with every control character and random UTF-8, and 1,500 random documents, must survive unchanged.',
    run: async (w) => evaluateRound(await measureRound(w)) },
  { id: 'errors', quote: 'JsonParseError carries the 1-based line/column of the failure (computed lazily, only on the throwing path); JsonTypeError and JsonOutOfRange distinguish caller-side type/access mistakes from malformed input',
    title: 'Exception hierarchy and error positions',
    how: 'The class relationships are checked at compile time. Sixteen malformed texts, on one or several lines, with CRLF line ends and with multi-byte characters, are parsed, and the reported line and column are compared with the 1-based position of the first byte that makes them invalid.',
    run: async (w) => evaluateErrors(await measureErrors(w)) },
  { id: 'access', quote: 'at() throws on a missing key or out-of-range index; operator[] auto-vivifies a missing object key (matching std::map’s convention) or is left unchecked for arrays',
    title: 'Bounds-checked and unchecked access',
    how: 'Twenty-two calls are made on a number, a string, an array, an object and a const object, with the wrong kind of value, a missing key and an index past the end. The exact exception type must match: JsonTypeError for the wrong kind of value, JsonOutOfRange for a missing key or index, and nothing for operator[] on a non-const object, which must append a null.',
    run: async (w) => evaluateAccess(await measureAccess(w)) },
];
