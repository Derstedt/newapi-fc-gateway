const SPACE = /^[ \t\r\n]$/;
const ESCAPES = { '"': 34, '\\': 92, '/': 47, b: 8, f: 12, n: 10, r: 13, t: 9 };

function invalid(reason) {
  throw new Error('Invalid final-answer JSON: ' + reason);
}

// Project one top-level string from JSON, without retaining it or skipped metadata.
// State is serializable at every character, including inside Unicode escapes.
export function createContentParser(contentKey = 'content', allowExtra = false) {
  return { contentKey, allowExtra, phase: 'start', stack: [], token: null, found: false };
}

function decodeUnit(token, code) {
  const low = code >= 0xdc00 && code <= 0xdfff;
  if (token.high !== null) {
    if (!low) invalid('unpaired high surrogate');
    const text = String.fromCharCode(token.high, code);
    token.high = null;
    return text;
  }
  if (low) invalid('unpaired low surrogate');
  if (code >= 0xd800 && code <= 0xdbff) {
    token.high = code;
    return '';
  }
  return String.fromCharCode(code);
}

function startString(state, key = false, selected = false) {
  state.token = { kind: 'string', key, selected, match: 0, escaped: false, hexDigits: 0, hexValue: 0, high: null };
}

function readString(state, character) {
  const token = state.token;
  let text = '';
  if (token.hexDigits) {
    if (!/^[0-9a-fA-F]$/.test(character)) invalid('invalid Unicode escape');
    token.hexValue = token.hexValue * 16 + parseInt(character, 16);
    if (!--token.hexDigits) text = decodeUnit(token, token.hexValue);
  } else if (token.escaped) {
    token.escaped = false;
    if (character === 'u') {
      token.hexDigits = 4;
      token.hexValue = 0;
    } else {
      if (!Object.hasOwn(ESCAPES, character)) invalid('invalid escape');
      text = decodeUnit(token, ESCAPES[character]);
    }
  } else if (character === '\\') {
    token.escaped = true;
  } else if (character === '"') {
    if (token.high !== null) invalid('unpaired high surrogate');
    if (token.key) {
      const frame = state.stack.at(-1);
      frame.selected = state.stack.length === 1 && token.match === state.contentKey.length;
      if (frame.selected && state.found) invalid('duplicate answer parameter');
      if (state.stack.length === 1 && !frame.selected && !state.allowExtra) invalid('unexpected property');
      frame.expect = 'colon';
    }
    state.token = null;
  } else {
    const code = character.charCodeAt(0);
    if (code < 32) invalid('unescaped control character');
    text = decodeUnit(token, code);
  }
  if (token.key && text && token.match >= 0) {
    token.match = state.contentKey.startsWith(text, token.match) ? token.match + text.length : -1;
  }
  return token.selected ? text : '';
}

// A number needs only a grammar state, not a potentially very long digit buffer.
function readNumber(token, character) {
  const digit = /[0-9]/.test(character);
  const next = {
    sign: character === '0' ? 'zero' : /[1-9]/.test(character) ? 'int' : '',
    zero: character === '.' ? 'dot' : /[eE]/.test(character) ? 'exp' : '',
    int: digit ? 'int' : character === '.' ? 'dot' : /[eE]/.test(character) ? 'exp' : '',
    dot: digit ? 'frac' : '',
    frac: digit ? 'frac' : /[eE]/.test(character) ? 'exp' : '',
    exp: /[+-]/.test(character) ? 'expsign' : digit ? 'digits' : '',
    expsign: digit ? 'digits' : '',
    digits: digit ? 'digits' : '',
  }[token.number];
  if (next) {
    token.number = next;
    return true;
  }
  if (!['zero', 'int', 'frac', 'digits'].includes(token.number)) invalid('incomplete number');
  return false;
}

function closeContainer(state) {
  state.stack.pop();
  if (!state.stack.length) {
    if (!state.found) invalid('missing answer parameter');
    state.phase = 'done';
  }
}

function startValue(state, character, frame) {
  const selected = frame.type === 'object' && frame.selected;
  if (selected && character !== '"') invalid('answer parameter must be a string');
  frame.expect = 'comma';
  if (character === '"') {
    if (selected) state.found = true;
    startString(state, false, selected);
  } else if (character === '{' || character === '[') {
    if (state.stack.length >= 128) invalid('nesting exceeds 128 levels');
    state.stack.push({ type: character === '{' ? 'object' : 'array', expect: 'first', selected: false });
  } else if (character === '-' || /[0-9]/.test(character)) {
    state.token = { kind: 'number', number: character === '-' ? 'sign' : character === '0' ? 'zero' : 'int' };
  } else if (['t', 'f', 'n'].includes(character)) {
    state.token = { kind: 'literal', literal: { t: 'true', f: 'false', n: 'null' }[character], offset: 1 };
  } else invalid('expected a JSON value');
}

export function readContent(state, fragment) {
  if (typeof fragment !== 'string') invalid('arguments must be a string');
  let text = '';
  for (let i = 0; i < fragment.length; i++) {
    const character = fragment[i], token = state.token;
    if (token?.kind === 'string') {
      text += readString(state, character);
      continue;
    }
    if (token?.kind === 'literal') {
      if (character !== token.literal[token.offset++]) invalid('invalid literal');
      if (token.offset === token.literal.length) state.token = null;
      continue;
    }
    if (token?.kind === 'number') {
      if (readNumber(token, character)) continue;
      state.token = null; // Reprocess the number's delimiter below.
    }
    if (SPACE.test(character)) continue;
    if (state.phase === 'done') invalid('unexpected data after object');
    if (state.phase === 'start') {
      if (character !== '{') invalid('expected an object');
      state.phase = 'object';
      state.stack.push({ type: 'object', expect: 'first', selected: false });
      continue;
    }
    const frame = state.stack.at(-1), object = frame.type === 'object';
    if (frame.expect === 'comma') {
      if (character === (object ? '}' : ']')) closeContainer(state);
      else if (character === ',') frame.expect = object ? 'key' : 'value';
      else invalid('expected comma or container end');
    } else if (frame.expect === 'colon') {
      if (character !== ':') invalid('expected colon');
      frame.expect = 'value';
    } else if (frame.expect === 'first' && character === (object ? '}' : ']')) {
      closeContainer(state);
    } else if (object && (frame.expect === 'first' || frame.expect === 'key')) {
      if (character !== '"') invalid('expected property name');
      startString(state, true);
    } else {
      startValue(state, character, frame);
    }
  }
  return text;
}

export function finishContent(state) {
  if (state.phase !== 'done' || state.token || !state.found) invalid('incomplete arguments');
}
