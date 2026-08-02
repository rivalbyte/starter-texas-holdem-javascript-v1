'use strict';

const { BotProtocolError } = require('./errors');
const { LineReader, bufferSource, isExactlyFramed } = require('./framing');
const { decodeAs } = require('./schemas');
const {
  ACTION_RESPONSE,
  SESSION_READY,
  BOT_PROTOCOL_SCHEMA_IDS,
  BOT_LINE_BOUND,
  actionResponseFrom,
  peekSchemaId,
  sessionReadyFrom,
} = require('./messages');
const { parseStrict } = require('./json');

/**
 * The controller's side of one bot protocol v2 session — the judge, not the player.
 *
 * A starter kit does not run this in a match. It is here for two reasons that are really
 * one: it is the code the cross-language parity harness calls, so this kit's parser is
 * compared against Go, PHP and Python on the shared fixture corpus (CS-03 Resolved Question
 * 5); and it is how this kit's own tests find out what the controller would say about the
 * bytes the kit just wrote, rather than comparing the kit's output to the kit's own
 * expectation.
 *
 * Resolution order is part of the contract, not an implementation detail. Two
 * implementations that agreed only on the SET of rules would still disagree about a line
 * that breaks two of them, and the disagreement surfaces as a different failure code in a
 * replay. The order below is fixtures/bot-protocol/manifest.json's `resolution_order`.
 */

const PRE_HANDSHAKE = 'pre_handshake';
const IDLE = 'idle';
const AWAITING_RESPONSE = 'awaiting_response';

/** Internal: the line is not one of the five wire messages, whatever else it may be. */
class NotAProtocolMessage extends Error {
  constructor(cause) {
    super('not a bot protocol v2 message');
    this.cause = cause;
  }
}

class BotSessionReader {
  #sessionId;
  #reader;
  #state = PRE_HANDSHAKE;
  #lastAnswered = null;

  constructor(sessionId, source) {
    this.#sessionId = sessionId;
    this.#reader = new LineReader(source);
  }

  static overBytes(sessionId, bytes) {
    return new BotSessionReader(sessionId, bufferSource(bytes));
  }

  get state() {
    return this.#state;
  }

  readHandshake() {
    const line = this.#readLine();

    if (line === null) {
      // bot.stream_closed, not bot.exited_before_ready. A reader sees only that the stream
      // ended; whether the process died is the entrypoint's observation to make, and the
      // controller may refine this code once it has also seen the exit.
      throw new BotProtocolError(
        'bot.stream_closed',
        'the stream closed before the bot wrote its handshake',
      );
    }

    let decoded;

    try {
      decoded = this.#decodeLine(line);
    } catch (error) {
      if (!(error instanceof NotAProtocolMessage)) {
        throw error;
      }

      // Stdout is protocol-only (CS-03 assumption 2). A friendly startup banner is the
      // single most common way a starter kit forfeits, and skipping non-JSON lines to be
      // helpful would make stdout a channel the controller does not control.
      throw new BotProtocolError(
        'bot.unsolicited_output',
        'the bot wrote something other than a protocol message before the handshake',
        error.cause,
      );
    }

    if (decoded.schemaId !== SESSION_READY) {
      throw new BotProtocolError(
        'bot.unexpected_message',
        `expected ${SESSION_READY} as the handshake, got ${decoded.schemaId}`,
      );
    }

    const ready = sessionReadyFrom(decoded.value);

    this.#assertSession(ready.sessionId);
    this.#state = IDLE;

    return ready;
  }

  issueRequest(requestId) {
    if (this.#state === PRE_HANDSHAKE) {
      throw new Error('no request may be issued before the handshake');
    }

    if (this.#state === AWAITING_RESPONSE) {
      throw new Error('only one request may be outstanding at a time');
    }

    if (this.#lastAnswered !== null && requestId <= this.#lastAnswered) {
      throw new Error(`request ids must strictly increase; ${requestId} follows ${this.#lastAnswered}`);
    }

    this.#state = AWAITING_RESPONSE;
  }

  /** Issue `requestId` and read the single line that answers it. */
  readResponse(requestId) {
    this.issueRequest(requestId);

    const line = this.#readLine();

    if (line === null) {
      throw new BotProtocolError(
        'bot.stream_closed',
        `the stream closed with request ${requestId} unanswered`,
      );
    }

    return this.#accept(line, requestId);
  }

  /**
   * Read the answer to a request that follows an already-answered one.
   *
   * The difference from readResponse is the one thing a transcript cannot record: WHEN the
   * controller wrote the next request. Live, the controller accepts a response, hands it to
   * the engine, and only then writes request N+1 — so a byte arriving in that window has no
   * request outstanding and rule 3 applies. A recorded capture has lost that timing, so it
   * is recovered from content: a line that decodes as an action.response is the bot
   * answering; anything else arrived unprompted.
   */
  readNextResponse(requestId) {
    const line = this.#readLine();

    if (line === null) {
      throw new BotProtocolError(
        'bot.stream_closed',
        `the stream closed with request ${requestId} unanswered`,
      );
    }

    if (!this.#isResponse(line)) {
      this.#refuseUnprompted(line);
    }

    this.issueRequest(requestId);

    return this.#accept(line, requestId);
  }

  /**
   * Refuse any byte written once every request has been answered.
   *
   * A bare newline is a zero-length line rather than the absence of one — print() instead
   * of a single write is how a bot emits that by accident, and tolerating it would mean the
   * framing layer has to guess which newlines count.
   */
  assertSilent() {
    const line = this.#readLine();

    if (line === null) {
      return;
    }

    this.#refuseUnprompted(line);
  }

  /**
   * Apply the request-outstanding rules to one already-framed line.
   *
   * Exposed because fixtures/bot-protocol/lines is judged in this state without a
   * surrounding stream, and a second code path for it would be a second thing to keep in
   * step.
   */
  judgeResponseLine(line, requestId) {
    let decoded;

    try {
      decoded = this.#decodeLine(line);
    } catch (error) {
      if (!(error instanceof NotAProtocolMessage)) {
        throw error;
      }

      // Framing succeeded and decoding did not, which is the distinction between this and
      // bot.line_unterminated.
      throw new BotProtocolError(
        'bot.malformed_line',
        'the answer to an outstanding request did not decode',
        error.cause,
      );
    }

    if (decoded.schemaId !== ACTION_RESPONSE) {
      // It may decode, and carry the right session and request ids, and still not be an
      // answer — so an implementation that matched on ids before message type would accept
      // the controller's own request echoed back.
      throw new BotProtocolError(
        'bot.unexpected_message',
        `expected ${ACTION_RESPONSE}, got ${decoded.schemaId}`,
      );
    }

    const response = actionResponseFrom(decoded.value);

    // Session before request, so a line replayed from another match reports what it
    // actually is rather than looking like an off-by-one.
    this.#assertSession(response.sessionId);

    if (response.requestId !== requestId) {
      // Checked before the already-answered case. Resolution rule 4 governs the
      // request-outstanding position and names only bot.request_id_mismatch;
      // bot.duplicate_response belongs to rule 3, with nothing outstanding. It is also the
      // more accurate fault: a stale answer presented against a NEW observation is the
      // bank-and-replay case, not a bot repeating itself into silence.
      throw new BotProtocolError(
        'bot.request_id_mismatch',
        `answered request ${response.requestId} while ${requestId} is outstanding`,
      );
    }

    return response;
  }

  /** Apply the no-request-outstanding rules. Always throws. */
  #refuseUnprompted(line) {
    let decoded;

    try {
      decoded = this.#decodeLine(line);
    } catch (error) {
      if (!(error instanceof NotAProtocolMessage)) {
        throw error;
      }

      throw new BotProtocolError(
        'bot.unsolicited_output',
        'the bot wrote to stdout with no request outstanding',
        error.cause,
      );
    }

    if (decoded.schemaId === ACTION_RESPONSE && this.#lastAnswered !== null) {
      if (decoded.value.request_id === this.#lastAnswered) {
        // Accepting the first line and discarding this one would let a bot act twice and
        // keep whichever the engine liked.
        throw new BotProtocolError(
          'bot.duplicate_response',
          `request ${this.#lastAnswered} was already answered`,
        );
      }
    }

    // Well formed, and still meaningless here. Distinct from unsolicited_output on purpose:
    // this one tells the author their state machine is out of step, which is a different
    // bug from writing to the wrong stream.
    throw new BotProtocolError(
      'bot.unexpected_message',
      `a ${decoded.schemaId} arrived with no request outstanding`,
    );
  }

  #accept(line, requestId) {
    const response = this.judgeResponseLine(line, requestId);

    this.#lastAnswered = requestId;
    this.#state = IDLE;

    return response;
  }

  #isResponse(line) {
    try {
      return this.#decodeLine(line).schemaId === ACTION_RESPONSE;
    } catch (error) {
      if (error instanceof NotAProtocolMessage) {
        return false;
      }

      throw error;
    }
  }

  #readLine() {
    return this.#reader.readLine(BOT_LINE_BOUND);
  }

  #assertSession(sessionId) {
    if (sessionId !== this.#sessionId) {
      throw new BotProtocolError('bot.session_id_mismatch', `session ${sessionId} is not this session`);
    }
  }

  /**
   * Decode one line as one of the five wire messages, or refuse it entirely.
   *
   * Refusal is a single internal exception rather than a code, because the SAME refusal
   * means bot.unsolicited_output, bot.malformed_line or nothing at all depending on the
   * state — the caller owns that mapping.
   */
  #decodeLine(line) {
    if (!isExactlyFramed(line)) {
      // Framing is decided before the scanner sees the bytes, because the scanner's own
      // whitespace rules are exactly what this refuses: it would trim a CRLF writer's
      // trailing 0x0D and skip surrounding padding, so a bot with broken framing would
      // never learn, and one message would have several spellings on a byte-exact wire.
      throw new NotAProtocolMessage(null);
    }

    let schemaId;

    try {
      schemaId = peekSchemaId(parseStrict(line));
    } catch (error) {
      throw new NotAProtocolMessage(error);
    }

    if (!BOT_PROTOCOL_SCHEMA_IDS.includes(schemaId)) {
      throw new NotAProtocolMessage(null);
    }

    try {
      // The full pipeline, id and bound included: the peek above decided only which schema
      // to hold the line to, never whether it holds.
      return { schemaId, value: decodeAs(schemaId, line) };
    } catch (error) {
      throw new NotAProtocolMessage(error);
    }
  }
}

/**
 * Drive a whole session against a recorded stdout capture.
 *
 * The loop is the controller's: handshake, ask, read exactly one answer, ask again, and
 * finally require silence and a clean end of stream. The first request is issued the moment
 * the handshake lands — the controller always asks first, so there is no window before it
 * in which the bot could speak unprompted.
 */
function runSession(sessionId, requests, bytes) {
  const reader = BotSessionReader.overBytes(sessionId, bytes);

  reader.readHandshake();

  const responses = [];

  for (const requestId of requests) {
    const id = BigInt(requestId);

    responses.push(responses.length === 0 ? reader.readResponse(id) : reader.readNextResponse(id));
  }

  reader.assertSilent();

  return responses;
}

module.exports = { BotSessionReader, runSession, PRE_HANDSHAKE, IDLE, AWAITING_RESPONSE };
