#!/usr/bin/env node
'use strict';

/**
 * The RivalByte JavaScript starter bot.
 *
 * ONE RULE ABOVE ALL OTHERS: stdout carries protocol lines and nothing else.
 *
 * console.log writes to stdout. A single console.log — a startup banner, a debug dump, even
 * an accidental bare newline — is unsolicited output, and unsolicited output forfeits the
 * match instantly (CS-03 assumption 2, fixtures/bot-protocol/manifest.json's
 * `banner-before-ready`). It is the single most common way a starter kit loses. Use
 * diagnostic() below, which writes to stderr, where the controller collects it for you.
 *
 * The loop is: read session.start, say session.ready, then answer exactly one action.request
 * at a time until the controller sends session.end or closes the stream.
 */

const { LineReader, isExactlyFramed } = require('./lib/framing');
const { BotProtocolError } = require('./lib/errors');
const { readFrom, writeAll } = require('./lib/stdio');
const { chooseAction, reasonIllegal, FOLD } = require('./strategy');
const {
  ACTION_REQUEST,
  ACTION_RESPONSE,
  SESSION_END,
  SESSION_START,
  actionRequestFrom,
  actionResponseFrom,
  decodeOneOf,
  encodeActionResponse,
  encodeSessionReady,
  sessionEndFrom,
  sessionStartFrom,
} = require('./lib/messages');
const { SCHEMAS, decodeAs } = require('./lib/schemas');

const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;

/** fixtures/bot-protocol/manifest.json `diagnostics.stderr_max_line_bytes`. */
const DIAGNOSTIC_LINE_BOUND = 8192;

/**
 * Diagnostics only; nothing in a match may branch on it. Hard-coded rather than read out of
 * starter.json, because a bundle missing that file would then die on a module-load stack
 * trace — before main()'s try/catch exists to turn it into a named diagnostic. A test keeps
 * these two in step.
 */
const CLIENT = { name: 'javascript-starter', version: '1.0.0' };

/**
 * Say something to the operator. Never to stdout.
 *
 * The controller keeps a bounded ring buffer of stderr per participant and flags
 * bot.stderr_truncated when it overflows. Truncation is not a forfeit — a bot that logs too
 * much has broken no rule of the game — but a truncated buffer keeps the newest bytes, so
 * the diagnostic that mattered is usually still there.
 */
function diagnostic(message) {
  const line = Buffer.from(`${message}\n`, 'utf8');

  writeAll(STDERR, line.subarray(0, DIAGNOSTIC_LINE_BOUND));
}

/**
 * Write one response, after judging it with the same code the controller will use.
 *
 * The self-check is cheap and it turns "the kit wrote something the controller refused"
 * into a local failure with a name, instead of a forfeit discovered in a replay.
 */
function writeResponse(sessionId, requestId, action) {
  const line = encodeActionResponse(sessionId, requestId, action);

  actionResponseFrom(decodeAs(ACTION_RESPONSE, line.subarray(0, line.length - 1)));
  writeAll(STDOUT, line);
}

/** Take the strategy's answer, or fold if the strategy produced something illegal. */
function decide(observation) {
  const action = chooseAction(observation);
  const illegal = reasonIllegal(action, observation);

  if (illegal === null) {
    return action;
  }

  // Folding rather than exiting: an illegal action and a dead process both lose the match,
  // and a fold at least leaves the operator a session that keeps running while they read
  // this line.
  diagnostic(`strategy returned an illegal action and was overridden with a fold: ${illegal}`);

  return FOLD;
}

/**
 * Read one line that must be one of `acceptable`, under that position's own bound.
 *
 * Two rules the framing layer owns and the parser must never be asked to re-decide:
 *
 * The bound is the largest of the messages legal HERE, not the largest in the protocol. A
 * 5 KB session_start is over its 4096-byte registry row, and reading everything under the
 * 8192-byte action_request bound would let it through framing and be caught later as
 * payload.too_large — deciding after parsing exactly what the bound exists to prevent.
 *
 * A line is the message's bytes and nothing around them. JSON tolerates space, tab, CR and
 * LF around a document, so a scanner left to its own rules gives one message several
 * spellings on the wire; a CRLF writer's trailing 0x0D would decode to the same value the
 * other kits refuse outright.
 */
function readMessageLine(controller, acceptable) {
  const bound = Math.max(...acceptable.map((id) => SCHEMAS[id].maxBytes));
  const line = controller.readLine(bound);

  if (line !== null && !isExactlyFramed(line)) {
    throw new BotProtocolError('bot.malformed_line', 'a line is the message and nothing around it');
  }

  return line;
}

function run() {
  const controller = new LineReader(readFrom(STDIN));
  const startLine = readMessageLine(controller, [SESSION_START]);

  if (startLine === null) {
    // The controller closed stdin before saying anything. There is no session to speak in,
    // so there is nothing to report and nothing to write.
    return 0;
  }

  const start = sessionStartFrom(decodeOneOf(startLine, [SESSION_START]).value);

  diagnostic(`session ${start.sessionId}: seat ${start.seat} at ${start.game}`);
  writeAll(STDOUT, encodeSessionReady(start.sessionId, CLIENT));

  for (;;) {
    const line = readMessageLine(controller, [ACTION_REQUEST, SESSION_END]);

    if (line === null) {
      // Clean shutdown. The controller closed the stream, so the session is over: exit zero
      // and write nothing further. A goodbye line here would be unsolicited output.
      return 0;
    }

    const { schemaId, value } = decodeOneOf(line, [ACTION_REQUEST, SESSION_END]);

    if (schemaId === SESSION_END) {
      const end = sessionEndFrom(value);
      const because = end.failure === null ? '' : ` (${end.failure.code} at seat ${end.failure.seat})`;

      diagnostic(`session ${end.sessionId} ended: ${end.reason}${because}`);

      // The bot does not answer session.end. It flushes, closes, and exits zero.
      return 0;
    }

    const request = actionRequestFrom(value);

    if (request.sessionId !== start.sessionId) {
      throw new Error(`request ${request.requestId} belongs to session ${request.sessionId}`);
    }

    writeResponse(start.sessionId, request.requestId, decide(request.observation));
  }
}

function main() {
  try {
    return run();
  } catch (error) {
    // Edge Cases row 8: a message this kit does not understand ends the process with a
    // clear stderr diagnostic and a non-zero code. Never guess, never continue — a bot that
    // improvises past a message it did not understand is acting on a table state it does
    // not have.
    diagnostic(`fatal: ${error.message}`);

    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main();
}
