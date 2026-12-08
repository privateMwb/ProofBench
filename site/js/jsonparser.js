import { WasmWorker } from './wasm-client.js';
import { el } from './dom.js';

const N = 'number';
const S = 'string';
const SIGS = {
  jp_parse: [N, [S]], jp_parse_limit: [N, [S, N]], jp_error_message: [S, []], jp_error_line: [N, []], jp_error_column: [N, []],
  jp_dump: [S, []], jp_stat: [N, [N]],
  jp_access: [N, [S, N]], jp_result: [S, []], jp_after: [S, []],
  jp_number: [N, [S]], jp_num_dump: [S, []], jp_num_bits: [S, []], jp_num_roundtrip: [N, []],
};

const $ = (id) => document.getElementById(id);
const CONTROLS = ['ex-valid', 'ex-dup', 'ex-emoji', 'ex-comma', 'ex-zero', 'ex-deep', 'parse', 'clear', 'at', 'idx',
  'n-a', 'n-b', 'n-c', 'n-d', 'n-e', 'n-f', 'num-run'];
const MAX_SHOWN = 30000;

const EXAMPLES = {
  valid: `{
  "users": [
    { "name": "Ada", "tags": ["math", "engines"], "born": 1815, "score": 12.5 },
    { "name": "Grace", "tags": [], "born": 1906, "score": null }
  ],
  "active": true
}`,
  dup: '{"a": 1, "b": 2, "a": 3}',
  emoji: '{"smile": "\\ud83d\\ude00", "euro": "\\u20ac", "raw": "é"}',
  comma: '[1, 2, 3,]',
  zero: '{"id": 007}',
  deep: '['.repeat(600) + ']'.repeat(600),
};

let w = null;
let busy = false;

function setBusy(b) {
  busy = b;
  for (const id of CONTROLS) $(id).disabled = b || !w;
}
const showError = (msg) => { $('error').textContent = msg || ''; };
const chip = (text, ok) => el('span', { class: `chip${ok ? ' ok' : ''}`, text });

// Index in `line` (a JS string) that sits at the 1-based BYTE column the library reports.
function charIndexForColumn(line, col) {
  const enc = new TextEncoder();
  let bytes = 0;
  let i = 0;
  for (const ch of line) {
    if (bytes >= col - 1) break;
    bytes += enc.encode(ch).length;
    i += ch.length;
  }
  return i;
}

function errorBlock(text, line, col, message) {
  const lines = text.split('\n');
  const src = (lines[line - 1] ?? '').replace(/\r$/, '');
  const at = Math.min(charIndexForColumn(src, col), src.length);
  const start = Math.max(0, at - 30);
  const view = (start > 0 ? '…' : '') + src.slice(start, start + 70) + (start + 70 < src.length ? '…' : '');
  const caretAt = (start > 0 ? 1 : 0) + (at - start);
  return [
    el('dl', { class: 'kv' },
      el('dt', { text: 'Message' }), el('dd', { text: message }),
      el('dt', { text: 'Position' }), el('dd', { text: `line ${line}, column ${col}` })),
    el('pre', { class: 'code' }, `${view}\n`, el('span', { class: 'caret', text: `${' '.repeat(caretAt)}^` })),
  ];
}

async function parse() {
  const text = $('json-in').value;
  const rawLimit = $('max-depth').value.trim();
  const limit = Number(rawLimit);
  if (rawLimit === '' || !Number.isInteger(limit) || limit < 0 || limit > 1000) throw new Error('The nesting limit must be a whole number from 0 to 1000.');
  const { results: [code] } = await w.batch([['jp_parse_limit', [text, limit]]]);
  const out = $('out');
  if (code === 1) {
    const { results } = await w.batch([['jp_dump', []], ...Array.from({ length: 9 }, (_, i) => ['jp_stat', [i]])]);
    const [dumped, objects, arrays, strings, numbers, bools, nulls, depth, keys, bytes] = results;
    const tile = (label, v) => el('span', {}, label, el('b', { text: String(v) }));
    const shown = dumped.length > MAX_SHOWN ? `${dumped.slice(0, MAX_SHOWN)}\n… ${dumped.length - MAX_SHOWN} more characters` : dumped;
    out.replaceChildren(
      el('div', { class: 'verdict' }, chip('✓ Parsed', true), el('span', { class: 'note', text: 'Written back by dump(), two spaces per level, members in the order they were read:' })),
      el('pre', { class: 'code', text: shown }),
      el('div', { class: 'stats tiles' }, tile('objects', objects), tile('arrays', arrays), tile('strings', strings), tile('numbers', numbers),
        tile('booleans', bools), tile('nulls', nulls), tile('max depth', depth), tile('keys', keys), tile('input bytes', bytes)));
  } else if (code === 0) {
    const { results: [message, line, col] } = await w.batch([['jp_error_message', []], ['jp_error_line', []], ['jp_error_column', []]]);
    out.replaceChildren(el('div', { class: 'verdict' }, chip('✗ Rejected', false), el('span', { class: 'note', text: 'JsonParseError' })), ...errorBlock(text, line, col, message));
  } else {
    out.replaceChildren(el('div', { class: 'verdict' }, chip('✗ Not parsed', false),
      el('span', { class: 'note', text: code === -1 ? 'The text is larger than this demo accepts (2 MB).' : 'Something other than a parse error went wrong.' })));
  }
  $('acc-out').replaceChildren();
}

const ACC_CODES = {
  0: ['✓ Found', true, ''],
  1: ['✗ JsonTypeError', false, 'The value at some step is not an object or array (or the wrong one for that step).'],
  2: ['✗ JsonOutOfRange', false, 'The key is missing or the index is past the end.'],
  3: ['✗ Malformed path', false, 'Use keys and [indexes], for example users[0].name'],
  4: ['✗ No document', false, 'Parse a document first (section 1).'],
  5: ['✗ Other error', false, ''],
};

async function access(mode) {
  const path = $('path').value.trim();
  const { results: [code, result, after] } = await w.batch([['jp_access', [path, mode]], ['jp_result', []], ['jp_after', []]]);
  const [label, ok, hint] = ACC_CODES[code] ?? ACC_CODES[5];
  const parts = [el('div', { class: 'verdict' }, chip(label, ok), el('span', { class: 'note', text: `${mode === 0 ? 'at()' : 'operator[]'} on ${path || '(empty path)'}` }))];
  if (code === 0) parts.push(el('pre', { class: 'code', text: result }));
  else if (result) parts.push(el('dl', { class: 'kv' }, el('dt', { text: 'Message' }), el('dd', { text: result })));
  if (hint && code !== 0 && !result.includes(hint)) parts.push(el('p', { class: 'note', text: hint }));
  if (mode === 1 && after) {
    parts.push(el('p', { class: 'note', text: 'The copy afterwards. A missing object key was created as null, at the end; your document above is unchanged:' }));
    parts.push(el('pre', { class: 'code', text: after.length > MAX_SHOWN ? after.slice(0, MAX_SHOWN) + '\n…' : after }));
  }
  $('acc-out').replaceChildren(...parts);
}

async function roundTrip() {
  const text = $('num-in').value.trim();
  const { results: [code, dumped, bits, same, message, line, col] } = await w.batch([
    ['jp_number', [text]], ['jp_num_dump', []], ['jp_num_bits', []], ['jp_num_roundtrip', []],
    ['jp_error_message', []], ['jp_error_line', []], ['jp_error_column', []],
  ]);
  const out = $('num-out');
  if (code !== 1) {
    out.replaceChildren(el('div', { class: 'verdict' }, chip('✗ Rejected', false), el('span', { class: 'note', text: 'JsonParseError' })),
      ...errorBlock(text, line || 1, col || 1, message || 'Not a JSON number.'));
    return;
  }
  out.replaceChildren(
    el('div', { class: 'verdict' }, chip(same === 1 ? '✓ Identical bits' : '✗ Bits differ', same === 1)),
    el('dl', { class: 'kv' },
      el('dt', { text: 'You wrote' }), el('dd', { text: text }),
      el('dt', { text: 'dump() writes' }), el('dd', { text: dumped }),
      el('dt', { text: 'IEEE-754 bits' }), el('dd', { text: bits }),
      el('dt', { text: 'Reads back as' }), el('dd', { text: same === 1 ? 'the very same double' : 'a different double' })));
}

async function guarded(fn) {
  if (busy || !w) return;
  setBusy(true);
  showError('');
  try { await fn(); }
  catch (e) { showError(e.message); }
  finally { setBusy(false); }
}

function load(name) {
  $('json-in').value = EXAMPLES[name];
  return parse();
}

function wire() {
  for (const name of ['valid', 'dup', 'emoji', 'comma', 'zero', 'deep']) $(`ex-${name}`).onclick = () => guarded(() => load(name));
  $('parse').onclick = () => guarded(parse);
  $('clear').onclick = () => guarded(async () => { $('json-in').value = ''; $('out').replaceChildren(); $('acc-out').replaceChildren(); });
  $('at').onclick = () => guarded(() => access(0));
  $('idx').onclick = () => guarded(() => access(1));
  const numbers = { 'n-a': '0.1', 'n-b': '1e21', 'n-c': '5e-324', 'n-d': '9007199254740993', 'n-e': '1e400', 'n-f': '-0' };
  for (const [id, text] of Object.entries(numbers)) $(id).onclick = () => guarded(async () => { $('num-in').value = text; await roundTrip(); });
  $('num-run').onclick = () => guarded(roundTrip);
}

(async () => {
  wire();
  try {
    w = await WasmWorker.create({ moduleUrl: new URL('../wasm/jsonparser/jsonparser.js', import.meta.url), sigs: SIGS });
    $('status').textContent = 'WebAssembly loaded.';
    setBusy(false);
    await guarded(() => load('valid'));
  } catch (e) {
    $('status').textContent = '';
    showError(`Failed to load WebAssembly: ${e.message}. Did you run the build and commit site/wasm/?`);
  }
})();
