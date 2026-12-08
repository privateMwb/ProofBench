// Differential test: random JSON texts, valid and mutated, are parsed by the WebAssembly parser
// and by JavaScript's JSON.parse. They must agree on accept / reject, and accepted documents must
// come back from dump() as something JSON.parse reads as the same value.
import assert from 'node:assert/strict';
import create from '../site/wasm/jsonparser/jsonparser.js';

const m = await create();
const parse = m.cwrap('jp_parse', 'number', ['string']);
const dump = m.cwrap('jp_dump', 'string', []);

let seed = 20260606;
const rand = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
const pick = (a) => a[rand(a.length)];

const WORDS = ['a', 'b', 'key', 'é', 'x y', '', 'q"uote', 'back\\slash', 'tab\t', '😀', '\u0001'];
function gen(depth) {
  const k = depth > 4 ? rand(4) : rand(6);
  switch (k) {
    case 0: return null;
    case 1: return rand(2) === 1;
    case 2: return pick([0, 1, -1, 0.5, -2.25, 1e21, 1e-7, 123456789, 3.141592653589793, 2 ** 53]);
    case 3: return pick(WORDS);
    case 4: return Array.from({ length: rand(5) }, () => gen(depth + 1));
    default: { const o = {}; for (let i = 0, n = rand(5); i < n; i++) o[pick(WORDS) + i] = gen(depth + 1); return o; }
  }
}
// JSON.parse and JSON.stringify differ from JsonParser only in details this test does not care about,
// so compare parsed VALUES. (-0 is the one number JSON.stringify drops, so it is not generated.)
// A number outside the range of a double (1e999, 1e-999) is valid JSON; JavaScript reads it as
// Infinity or 0 and JsonParser rejects it. RFC 8259 leaves that to the implementation, so such texts are skipped.
const hasInfinity = (v) => (typeof v === 'number' ? !Number.isFinite(v) : v && typeof v === 'object' ? Object.values(v).some(hasInfinity) : false);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const MUTATIONS = [
  (t) => t.slice(0, rand(t.length + 1)),                                   // truncate
  (t) => { const i = rand(t.length + 1); return t.slice(0, i) + pick([',', ':', '[', ']', '{', '}', '"', '\\', ' ', 'x', '01', '.', '-', 'e']) + t.slice(i); },
  (t) => { if (!t.length) return t; const i = rand(t.length); return t.slice(0, i) + t.slice(i + 1); },
  (t) => t + pick([' ', ',', ']', '}', 'x', ' 1', '\n', '\t']),
  (t) => t.replace(/[\],}]/, pick(['', ',,', ',]', ',}'])),
];

let total = 0, accepted = 0, rejected = 0, disagreements = [];
for (let n = 0; n < 6000; n++) {
  const value = gen(0);
  let text = JSON.stringify(value);
  if (rand(3) === 0) text = JSON.stringify(value, null, rand(2) ? 2 : '\t');
  if (rand(2) === 0) text = MUTATIONS[rand(MUTATIONS.length)](text);
  // A mutation can cut a surrogate pair in half. A lone surrogate cannot be written as UTF-8 at all,
  // so JavaScript and a UTF-8 parser cannot be compared on such a text.
  if (!text.isWellFormed()) continue;
  let expected;
  try { expected = { ok: true, value: JSON.parse(text) }; } catch { expected = { ok: false }; }
  // JSON.parse tolerates what RFC 8259 and JsonParser reject only in one place this test avoids:
  // lone surrogates written as escapes are accepted by JSON.parse and rejected by JsonParser.
  if (expected.ok && /\\u[dD][89abAB]/.test(text) && !/\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F]/.test(text)) continue;
  if (expected.ok && (hasInfinity(expected.value) || /[eE][+-]?\d{3,}/.test(text))) continue; // range limits: see above
  total++;
  const code = parse(text);
  if ((code === 1) !== expected.ok) { disagreements.push({ text, expected: expected.ok, got: code }); continue; }
  if (expected.ok) {
    accepted++;
    const back = JSON.parse(dump());
    if (!same(back, expected.value)) disagreements.push({ text, why: 'dump() differs from JSON.parse' });
  } else rejected++;
}
assert.deepEqual(disagreements.slice(0, 3), [], `${disagreements.length} disagreements out of ${total}`);
assert.ok(accepted > 1500 && rejected > 1500, `a useful mix is needed (accepted ${accepted}, rejected ${rejected})`);
console.log(`jsonparser fuzz test passed (${total} texts: ${accepted} accepted, ${rejected} rejected)`);
