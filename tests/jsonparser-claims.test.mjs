// Unit tests for the claim evaluators, using hand-made measurements. No WebAssembly needed.
import assert from 'node:assert/strict';
import {
  evaluateConf, evaluateDepth, evaluateObject, evaluateValue, evaluateRound, evaluateErrors, evaluateAccess,
  CONF_GROUPS, LOOKUP_FLAT_RATIO, EX_NAMES,
} from '../site/js/jsonparser-claims.js';

const status = (r) => r.status;

// ---- conformance: cases are { result, group, expect, name }
const conf = (over = []) => {
  const cases = [];
  CONF_GROUPS.forEach((_, g) => { for (let k = 0; k < 5; k++) cases.push({ i: cases.length, result: 0, group: g, expect: g === 0 ? 0 : 1, name: `g${g}k${k}` }); });
  cases.push({ i: cases.length, result: 10, group: 7, expect: 2, name: '1e999' });
  over.forEach(([i, patch]) => Object.assign(cases[i], patch));
  return { cases, decode: { total: 13, bad: 0, failName: '' } };
};
assert.equal(status(evaluateConf(conf())), 'pass');
assert.equal(status(evaluateConf(conf([[31, { result: 1 }]]))), 'partial', 'one invalid text accepted');
assert.match(evaluateConf(conf([[31, { result: 1 }]])).headline, /invalid text accepted/);
assert.equal(status(evaluateConf(conf([[2, { result: 2 }]]))), 'fail', 'valid text rejected is never only partial');
assert.equal(status(evaluateConf(conf([[31, { result: 3 }]]))), 'partial', 'a stray exception type');
assert.equal(status(evaluateConf({ ...conf(), decode: { total: 13, bad: 1, failName: 'surrogate pair' } })), 'partial');
const manyWrong = conf(Array.from({ length: 12 }, (_, k) => [10 + k, { result: 1 }]));
assert.equal(status(evaluateConf(manyWrong)), 'fail', 'more than 5% wrong');
assert.equal(status(evaluateConf({ cases: [], decode: { total: 0, bad: 0 } })), 'error');
// the unscored group is shown but never counts against the claim
const withInfo = conf([[35, { result: 11 }]]);
assert.equal(status(evaluateConf(withInfo)), 'pass');
assert.ok(evaluateConf(withInfo).tables.some((t) => /Not scored/.test(t.caption)));

// ---- depth
const depths = [1, 100, 511, 512, 513, 514, 1000, 100000, 1000000];
const goodOutcomes = () => [0, 1, 2].map(() => depths.map((d) => (d <= 512 ? 0 : 1)));
const depth = (over = {}) => ({ ok: true, depths, outcomes: goodOutcomes(), limits: [512, 512, 512], postOk: true, parseTakesLimit: false, parserTakesLimit: false, cfgCases: 0, cfgWrong: 0, ...over });
// an older library, where the limit is a private constant
const d0 = evaluateDepth(depth());
assert.equal(status(d0), 'partial');
assert.match(d0.headline, /not configurable/);
assert.match(d0.notes.join(' '), /private static constexpr/);
// a library where Json::parse(text, limit) exists and every configured limit is honoured
const dOk = evaluateDepth(depth({ parseTakesLimit: true, parserTakesLimit: true, cfgCases: 30, cfgWrong: 0 }));
assert.equal(status(dOk), 'pass');
assert.match(dOk.headline, /30 checks/);
assert.match(dOk.notes.join(' '), /checked by behaviour/);
assert.equal(status(evaluateDepth(depth({ parseTakesLimit: true, cfgCases: 30, cfgWrong: 0 }))), 'pass', 'only parse() takes it');
assert.equal(status(evaluateDepth(depth({ parserTakesLimit: true, cfgCases: 30, cfgWrong: 0 }))), 'pass', 'only Parser takes it');
// an overload that exists but ignores its argument must not pass
const ignored = evaluateDepth(depth({ parseTakesLimit: true, cfgCases: 30, cfgWrong: 12 }));
assert.equal(status(ignored), 'fail');
assert.match(ignored.headline, /12 of 30 caller-chosen limits were not honoured/);
assert.equal(status(evaluateDepth(depth({ limits: [512, 511, 512] }))), 'fail', 'limit differs by shape');
const wrongSide = goodOutcomes(); wrongSide[1][5] = 0;
assert.equal(status(evaluateDepth(depth({ outcomes: wrongSide }))), 'fail', '514 accepted');
const otherReason = goodOutcomes(); otherReason[0][8] = 2;
assert.equal(status(evaluateDepth(depth({ outcomes: otherReason }))), 'fail', 'rejected, but not by the guard');
assert.equal(status(evaluateDepth(depth({ postOk: false }))), 'fail');
assert.equal(status(evaluateDepth({ ok: false })), 'error');

// ---- object: [orderBad, dumpBad, dup, assignKeeps, emplaceOk, vivify, fuzzOps, fuzzBad, copyOk, moveOk, viewOk, l1k, l10k, l100k, e1k, e10k, e100k]
const object = (over = {}) => {
  const v = [0, 0, 1, 1, 1, 1, 20000, 0, 1, 1, 1, 50, 100, 330, 17000, 170000, 3800000];
  Object.entries(over).forEach(([i, x]) => { v[Number(i)] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateObject(object())), 'pass');
assert.equal(status(evaluateObject(object({ 0: 3 }))), 'fail', 'order lost on parse');
assert.equal(status(evaluateObject(object({ 1: 1 }))), 'fail', 'order lost on dump');
assert.equal(status(evaluateObject(object({ 2: 0 }))), 'fail', 'duplicate keys');
assert.equal(status(evaluateObject(object({ 7: 2 }))), 'fail', 'random operations disagree');
assert.equal(status(evaluateObject(object({ 8: 0 }))), 'fail', 'copy shares state');
assert.equal(status(evaluateObject(object({ 13: 50 * LOOKUP_FLAT_RATIO }))), 'fail', 'lookup grows linearly');
assert.equal(status(evaluateObject(object({ 13: 50 * (LOOKUP_FLAT_RATIO - 1) }))), 'pass', 'just under the threshold');
assert.match(evaluateObject(object()).notes.join(' '), /erase\(\) is linear/);
assert.equal(evaluateObject(object()).tables.length, 3);

// ---- value: [ctorCases, ctorBad, copyCases, copyBad, eqCases, eqBad, sizeJson, sizeVariant, orderInsensitive]
const value = (over = {}) => {
  const v = [19, 0, 11, 0, 12, 0, 40, 40, 1];
  Object.entries(over).forEach(([i, x]) => { v[Number(i)] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateValue(value())), 'pass');
assert.equal(status(evaluateValue(value({ 1: 1 }))), 'fail');
assert.equal(status(evaluateValue(value({ 3: 2 }))), 'fail');
assert.equal(status(evaluateValue(value({ 5: 1 }))), 'fail');
assert.equal(status(evaluateValue(value({ 6: 48 }))), 'fail', 'a separate discriminant makes Json larger than the variant');
assert.match(evaluateValue(value({ 6: 48 })).headline, /48 bytes/);

// ---- round trip: [dTotal, dBad, sTotal, sLonger, nfCases, nfThrew, partialBytes, strTotal, strBad, rawCtl, docTotal, docBad, idemBad, shorter]
const round = (over = {}) => {
  const v = [28275, 0, 28273, 0, 6, 6, 9, 3038, 0, 0, 1500, 0, 0, 13];
  Object.entries(over).forEach(([i, x]) => { v[Number(i)] = x; });
  return { ok: true, v };
};
assert.equal(status(evaluateRound(round())), 'pass');
assert.equal(status(evaluateRound(round({ 1: 1 }))), 'fail', 'a double changed');
assert.equal(status(evaluateRound(round({ 3: 4 }))), 'fail', 'longer than necessary');
assert.equal(status(evaluateRound(round({ 5: 5 }))), 'fail', 'a non-finite number did not throw');
assert.equal(status(evaluateRound(round({ 8: 1 }))), 'fail');
assert.equal(status(evaluateRound(round({ 9: 2 }))), 'fail', 'raw control character in the output');
assert.equal(status(evaluateRound(round({ 11: 1 }))), 'fail');
assert.equal(status(evaluateRound(round({ 12: 1 }))), 'fail');
assert.match(evaluateRound(round()).notes.join(' '), /half-written/, 'the partial stream output is reported');
assert.doesNotMatch(evaluateRound(round({ 6: 0 })).notes.join(' '), /half-written/);

// ---- errors: v = [hierOk, hierTotal, scored, lineWrong, colExact, colLate, colOther, msgBad, utf8Bytes]
const pos = (name, line, col, gotLine, gotCol) => ({ name, line, col, gotLine, gotCol, scored: true });
const errors = (over = {}, cases) => {
  const v = [8, 8, 15, 0, 12, 3, 0, 0, 1];
  Object.entries(over).forEach(([i, x]) => { v[Number(i)] = x; });
  return { ok: true, v, cases: cases ?? [pos('a', 1, 3, 1, 3), pos('b', 1, 6, 1, 7)] };
};
assert.equal(status(evaluateErrors(errors())), 'pass');
const verdicts = evaluateErrors(errors()).tables[1].rows.map((r) => r[3]);
assert.deepEqual(verdicts, ['Exact', 'One column late']);
assert.equal(status(evaluateErrors(errors({ 0: 7 }))), 'fail', 'hierarchy');
assert.equal(status(evaluateErrors(errors({ 3: 1 }))), 'fail', 'wrong line');
assert.equal(status(evaluateErrors(errors({ 6: 1 }))), 'fail', 'column far from the failure');
assert.equal(status(evaluateErrors(errors({ 7: 1 }))), 'fail', 'message disagrees with line()/column()');
assert.equal(evaluateErrors(errors({}, [pos('c', 2, 1, 3, 1), pos('d', 1, 5, 1, 9)])).tables[1].rows.map((r) => r[3]).join(), 'Wrong line,Wrong column');

// ---- access
const acc = (name, expected, got) => ({ name, expected, got });
const access = (over = {}) => ({
  ok: true, vivify: true, atNoVivify: true,
  cases: [acc('asString() on a number', 1, 1), acc('at(2) past the end', 2, 2), acc('at(1)', 0, 0)], ...over,
});
assert.equal(status(evaluateAccess(access())), 'pass');
assert.equal(status(evaluateAccess(access({ cases: [acc('x', 1, 2)] }))), 'fail', 'wrong exception type');
assert.equal(status(evaluateAccess(access({ cases: [acc('x', 2, 0)] }))), 'fail', 'no exception where one is documented');
assert.equal(status(evaluateAccess(access({ vivify: false }))), 'fail');
assert.equal(status(evaluateAccess(access({ atNoVivify: false }))), 'fail');
assert.equal(status(evaluateAccess(access({ cases: [] }))), 'error');
assert.match(evaluateAccess(access()).notes.join(' '), /thread/i, 'the unverifiable thread-safety claim is stated');
assert.equal(EX_NAMES[1], 'JsonTypeError');

console.log('jsonparser claims test passed');
