// Loads the built JsonParser demo module in Node and checks the binding end to end.
import assert from 'node:assert/strict';
import create from '../site/wasm/jsonparser/jsonparser.js';

const m = await create();
const parse = m.cwrap('jp_parse', 'number', ['string']);
const parseLimit = m.cwrap('jp_parse_limit', 'number', ['string', 'number']);
const defaultDepth = m.cwrap('jp_default_depth', 'number', []);
const dump = m.cwrap('jp_dump', 'string', []);
const errMsg = m.cwrap('jp_error_message', 'string', []);
const errLine = m.cwrap('jp_error_line', 'number', []);
const errCol = m.cwrap('jp_error_column', 'number', []);
const stat = m.cwrap('jp_stat', 'number', ['number']);
const access = m.cwrap('jp_access', 'number', ['string', 'number']);
const result = m.cwrap('jp_result', 'string', []);
const after = m.cwrap('jp_after', 'string', []);
const number = m.cwrap('jp_number', 'number', ['string']);
const numDump = m.cwrap('jp_num_dump', 'string', []);
const numBits = m.cwrap('jp_num_bits', 'string', []);
const numRound = m.cwrap('jp_num_roundtrip', 'number', []);

// parse + dump: two-space pretty printing, members in the order read, escapes decoded
const sample = '{"b":1,"a":[true,null,"x\\u00e9"]}';
assert.equal(parse(sample), 1);
assert.equal(dump(), '{\n  "b": 1,\n  "a": [\n    true,\n    null,\n    "xé"\n  ]\n}');
// [objects, arrays, strings, numbers, booleans, nulls, max depth, keys, bytes]
assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map(stat), [1, 1, 1, 1, 1, 1, 3, 2, sample.length]);

// a rejected text reports where, and the previous document is not kept
assert.equal(parse('{ invalid json'), 0);
assert.equal(errLine(), 1);
assert.equal(errCol(), 3);
assert.match(errMsg(), /line 1, col 3/);
assert.equal(parse('[1,\n2,\n x]'), 0);
assert.deepEqual([errLine(), errCol()], [3, 2]);
assert.equal(access('a', 0), 4, 'no document after a failed parse');

// the depth guard: 512 levels pass, 513 are rejected with the guard's own message, a million do not crash
assert.equal(parse('['.repeat(512) + ']'.repeat(512)), 1);
assert.equal(parse('['.repeat(513) + ']'.repeat(513)), 0);
assert.match(errMsg(), /nesting/);
assert.equal(parse('['.repeat(200000)), 0);

// the limit is a parameter: the default is exposed, and a caller's limit is honoured exactly
assert.equal(defaultDepth(), 512);
const deep = (n) => '['.repeat(n) + ']'.repeat(n);
assert.equal(parseLimit(deep(600), 512), 0);
assert.equal(parseLimit(deep(600), 600), 1);
assert.equal(parseLimit(deep(601), 600), 0);
assert.equal(parseLimit(deep(3), 3), 1);
assert.equal(parseLimit(deep(4), 3), 0);
assert.equal(parseLimit('[]', 0), 0, 'a limit of 0 rejects every array');
assert.equal(parseLimit('7', 0), 1, 'and still accepts a scalar');
assert.equal(parseLimit(deep(1000), 1000), 1, 'the largest limit the demo allows');
assert.equal(parseLimit('[]', -1), -3);
assert.equal(parseLimit('[]', 1001), -3, 'above what the 1 MB stack of this build is meant for');

// at(): checked
assert.equal(parse('{"users":[{"name":"Ada"},{"name":"Grace"}],"n":1}'), 1);
assert.equal(access('users[1].name', 0), 0);
assert.equal(result(), '"Grace"');
assert.equal(access('users[5]', 0), 2, 'index past the end: JsonOutOfRange');
assert.match(result(), /./);
assert.equal(access('missing', 0), 2, 'missing key: JsonOutOfRange');
assert.equal(access('n.x', 0), 1, 'key on a number: JsonTypeError');
assert.equal(access('users.name', 0), 1, 'key on an array: JsonTypeError');
assert.equal(access('users[', 0), 3, 'malformed path');
assert.equal(access('', 0), 0, 'the empty path is the whole document');

// operator[]: vivifies on a copy, never in the stored document
assert.equal(access('fresh', 1), 0);
assert.equal(result(), 'null');
assert.match(after(), /"fresh": null/);
assert.equal(access('fresh', 0), 2, 'the stored document was not changed');
assert.equal(access('users[9]', 1), 2, 'operator[] on an array past the end is refused, not read');

// numbers
assert.equal(number('0.1'), 1);
assert.equal(numDump(), '0.1');
assert.equal(numBits(), '0x3fb999999999999a');
assert.equal(numRound(), 1);
assert.equal(number('0.30000000000000004'), 1);
assert.equal(numDump(), '0.30000000000000004');
assert.equal(number('1e21'), 1);
assert.equal(numDump(), '1e+21');
assert.equal(number('-0'), 1);
assert.equal(numDump(), '-0');
assert.equal(numBits(), '0x8000000000000000');
assert.equal(number('9007199254740993'), 1);
assert.equal(numDump(), '9007199254740992', '2^53 + 1 is not representable; the nearest double is written');
assert.equal(number('01'), 0);
assert.equal(number('"s"'), 0);
assert.equal(errMsg(), 'not a number');

console.log('jsonparser test passed');
