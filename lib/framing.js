'use strict';

const { BotProtocolError } = require('./errors');

/**
 * JSON Lines framing over a hostile byte stream.
 *
 * One message is one line: UTF-8 JSON, no embedded newline, terminated by a single 0x0A.
 * The bound is applied DURING the read, never after: a reader that buffers to the newline
 * and then measures has no bound at all, because a writer that simply never emits 0x0A
 * exhausts the reader's memory. This reader holds at most maxBytes + 2 bytes of any single
 * line before it decides.
 */

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const FRAMING_WHITESPACE = [0x20, 0x09, 0x0d, 0x0a];

/**
 * Answer whether `line` is the message's bytes and nothing around them.
 *
 * JSON tolerates space, tab, CR and LF around a document, so a scanner left to its own rules
 * gives one message several spellings on the wire — a CRLF writer's trailing 0x0D and a
 * padded line decode to the same value. Everything else here is byte-exact, so accepting
 * padding is the same defect class as accepting non-canonical base64. 0x0D is refused
 * ANYWHERE, not only at the ends: between two tokens a JSON scanner treats it as
 * insignificant whitespace, so an ends-only check accepts a line the framing rules say
 * carries an ordinary byte in the middle of a message.
 *
 * Pass a line as `LineReader` returns it, without its terminator.
 */
function isExactlyFramed(line) {
  if (line.includes(CARRIAGE_RETURN)) {
    return false;
  }

  if (line.length === 0) {
    return true;
  }

  return (
    !FRAMING_WHITESPACE.includes(line[0]) && !FRAMING_WHITESPACE.includes(line[line.length - 1])
  );
}

/** A byte source backed by a fixed buffer. Used by the tests and by the parity adapter. */
function bufferSource(bytes) {
  let at = 0;

  return {
    read(count) {
      const chunk = bytes.subarray(at, at + count);
      at += chunk.length;

      return chunk;
    },
  };
}

class LineReader {
  #source;
  #buffer = Buffer.alloc(0);
  #ended = false;

  constructor(source) {
    this.#source = source;
  }

  /**
   * Return the next line without its terminator, or null at a clean end of stream.
   *
   * Throws bot.line_too_large when `maxBytes` passes with no terminator in sight — decided
   * before parsing, because the bound protects the parser and so cannot depend on it — and
   * bot.line_unterminated when the stream ends mid-line. The JSON being complete and valid
   * does not make it a message: a reader that parsed on EOF would accept an action the
   * writer never committed to, which is the same bug as accepting a half-flushed write.
   */
  readLine(maxBytes) {
    for (;;) {
      const terminator = this.#buffer.indexOf(LINE_FEED);

      if (terminator >= 0) {
        if (terminator > maxBytes) {
          throw new BotProtocolError(
            'bot.line_too_large',
            `line of ${terminator} bytes exceeds the ${maxBytes}-byte bound`,
          );
        }

        const line = this.#buffer.subarray(0, terminator);
        this.#buffer = this.#buffer.subarray(terminator + 1);

        return line;
      }

      if (this.#buffer.length > maxBytes) {
        throw new BotProtocolError(
          'bot.line_too_large',
          `more than ${maxBytes} bytes arrived with no line terminator`,
        );
      }

      if (this.#ended) {
        if (this.#buffer.length === 0) {
          return null;
        }

        throw new BotProtocolError(
          'bot.line_unterminated',
          `the stream ended after ${this.#buffer.length} bytes with no line terminator`,
        );
      }

      this.#fill(maxBytes);
    }
  }

  #fill(maxBytes) {
    if (this.#ended) {
      return;
    }

    // One byte past the bound is all that is ever needed to decide: at maxBytes with no
    // terminator yet, the next byte either terminates a legal line or proves an illegal one.
    // Asking for more would hand a hostile writer a larger buffer than the bound.
    const wanted = maxBytes + 2 - this.#buffer.length;

    if (wanted <= 0) {
      return;
    }

    const chunk = this.#source.read(wanted);

    if (chunk.length === 0) {
      this.#ended = true;

      return;
    }

    this.#buffer = Buffer.concat([this.#buffer, chunk]);
  }
}

module.exports = { LineReader, bufferSource, isExactlyFramed };
