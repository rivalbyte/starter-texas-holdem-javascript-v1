'use strict';

const { ProtocolError } = require('./errors');

/**
 * A strict JSON scanner, because JSON.parse is not strict enough to be a protocol reader.
 *
 * JSON.parse accepts a duplicate key and silently keeps the last one, decodes invalid UTF-8
 * to U+FFFD rather than refusing it, and gives no way to bound nesting depth. Every one of
 * those is a place where two implementations of this protocol could read the same bytes and
 * disagree, and disagreement is what the cross-language parity harness exists to catch.
 *
 * Integers arrive as BigInt and never as Number. `request_id` is a positive int64 and the
 * bot must echo it back exactly; routing it through a double would silently round any value
 * above 2^53 and answer a request nobody asked.
 */

const MAX_DEPTH = 32;

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const NUMBER = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/y;

/** Parse one line of untrusted bytes into a value, or throw a ProtocolError. */
function parseStrict(bytes) {
  let text;

  try {
    text = UTF8.decode(bytes);
  } catch {
    throw new ProtocolError('json.invalid_utf8', 'the bytes are not valid UTF-8');
  }

  const scanner = new Scanner(text);
  const value = scanner.readValue(0);

  scanner.skipWhitespace();

  if (!scanner.atEnd()) {
    throw new ProtocolError('json.trailing_data', `unexpected bytes at offset ${scanner.at}`);
  }

  return value;
}

class Scanner {
  constructor(text) {
    this.text = text;
    this.at = 0;
  }

  atEnd() {
    return this.at >= this.text.length;
  }

  skipWhitespace() {
    while (this.at < this.text.length && ' \t\n\r'.includes(this.text[this.at])) {
      this.at += 1;
    }
  }

  fail(detail, code = 'json.syntax') {
    throw new ProtocolError(code, `${detail} at offset ${this.at}`);
  }

  readValue(depth) {
    this.skipWhitespace();

    if (this.atEnd()) {
      this.fail('the document ended where a value was expected');
    }

    const start = this.text[this.at];

    if (start === '{') {
      return this.readObject(depth + 1);
    }

    if (start === '[') {
      return this.readArray(depth + 1);
    }

    if (start === '"') {
      return this.readString();
    }

    if (this.text.startsWith('true', this.at)) {
      this.at += 4;

      return true;
    }

    if (this.text.startsWith('false', this.at)) {
      this.at += 5;

      return false;
    }

    if (this.text.startsWith('null', this.at)) {
      this.at += 4;

      return null;
    }

    return this.readNumber();
  }

  readObject(depth) {
    this.enter(depth);
    this.at += 1;

    // A null prototype, so a member literally named __proto__ is data rather than a way to
    // reach this reader's own object graph.
    const object = Object.create(null);

    this.skipWhitespace();

    if (this.text[this.at] === '}') {
      this.at += 1;

      return object;
    }

    for (;;) {
      this.skipWhitespace();

      if (this.text[this.at] !== '"') {
        this.fail('an object member name must be a string');
      }

      const name = this.readString();

      if (name in object) {
        // Keeping the last one is what JSON.parse does, and it lets a hostile writer show
        // one value to a reader that keeps the first and another to a reader that keeps the
        // last — from the same bytes.
        this.fail(`member [${name}] appears more than once`, 'json.duplicate_key');
      }

      this.skipWhitespace();

      if (this.text[this.at] !== ':') {
        this.fail('expected a colon after a member name');
      }

      this.at += 1;
      object[name] = this.readValue(depth);
      this.skipWhitespace();

      if (this.text[this.at] === ',') {
        this.at += 1;

        continue;
      }

      if (this.text[this.at] === '}') {
        this.at += 1;

        return object;
      }

      this.fail('expected a comma or the end of the object');
    }
  }

  readArray(depth) {
    this.enter(depth);
    this.at += 1;

    const items = [];

    this.skipWhitespace();

    if (this.text[this.at] === ']') {
      this.at += 1;

      return items;
    }

    for (;;) {
      items.push(this.readValue(depth));
      this.skipWhitespace();

      if (this.text[this.at] === ',') {
        this.at += 1;

        continue;
      }

      if (this.text[this.at] === ']') {
        this.at += 1;

        return items;
      }

      this.fail('expected a comma or the end of the array');
    }
  }

  enter(depth) {
    if (depth > MAX_DEPTH) {
      this.fail(`nesting deeper than ${MAX_DEPTH}`, 'json.depth_exceeded');
    }
  }

  readString() {
    this.at += 1;

    let out = '';

    for (;;) {
      if (this.atEnd()) {
        this.fail('the document ended inside a string');
      }

      const character = this.text[this.at];

      if (character === '"') {
        this.at += 1;

        return out;
      }

      if (character === '\\') {
        out += this.readEscape();

        continue;
      }

      if (character.charCodeAt(0) < 0x20) {
        this.fail('an unescaped control character inside a string');
      }

      out += character;
      this.at += 1;
    }
  }

  readEscape() {
    this.at += 1;

    const marker = this.text[this.at];
    const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

    if (marker in simple) {
      this.at += 1;

      return simple[marker];
    }

    if (marker !== 'u') {
      this.fail(`unknown escape [\\${marker}]`, 'json.invalid_escape');
    }

    const first = this.readCodeUnit();

    if (first < 0xd800 || first > 0xdfff) {
      return String.fromCharCode(first);
    }

    if (first > 0xdbff || this.text[this.at] !== '\\' || this.text[this.at + 1] !== 'u') {
      // A lone surrogate has no UTF-8 encoding, so accepting it would put a value on the
      // wire that cannot survive a round trip through any other implementation.
      this.fail('a lone surrogate escape', 'json.invalid_escape');
    }

    this.at += 1;

    const second = this.readCodeUnit();

    if (second < 0xdc00 || second > 0xdfff) {
      this.fail('a high surrogate escape without its low half', 'json.invalid_escape');
    }

    return String.fromCharCode(first, second);
  }

  readCodeUnit() {
    if (this.text[this.at] !== 'u') {
      this.fail('expected a \\u escape', 'json.invalid_escape');
    }

    const digits = this.text.slice(this.at + 1, this.at + 5);

    if (!/^[0-9a-fA-F]{4}$/.test(digits)) {
      this.fail('a \\u escape needs four hexadecimal digits', 'json.invalid_escape');
    }

    this.at += 5;

    return Number.parseInt(digits, 16);
  }

  readNumber() {
    NUMBER.lastIndex = this.at;

    const matched = NUMBER.exec(this.text);

    if (matched === null || matched.index !== this.at) {
      // NaN, Infinity, +1, .5 and 01 all land here: JSON's number grammar admits none of
      // them, and a reader that stretched to accept one would accept it from a hostile bot.
      this.fail('not a JSON value');
    }

    this.at = NUMBER.lastIndex;

    const [literal, fraction, exponent] = matched;

    if (fraction === undefined && exponent === undefined) {
      return BigInt(literal);
    }

    const asFloat = Number(literal);

    if (!Number.isFinite(asFloat)) {
      throw new ProtocolError('json.number_out_of_range', `[${literal}] is not a finite number`);
    }

    return asFloat;
  }
}

module.exports = { parseStrict };
