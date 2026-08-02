'use strict';

/**
 * Two vocabularies, kept apart on purpose.
 *
 * A ProtocolError describes bytes that failed to decode. A BotProtocolError describes a
 * participant that failed to hold up its end of a session, and only the second forfeits a
 * game (CS-03 assumption 4). Collapsing them would make a bot that wrote one bad byte
 * indistinguishable from a bot that cheated.
 */

class ProtocolError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

class BotProtocolError extends Error {
  constructor(code, detail, cause) {
    super(cause ? `${code}: ${detail} (${cause.message})` : `${code}: ${detail}`);
    this.name = 'BotProtocolError';
    this.code = code;
    this.cause = cause;
  }
}

/**
 * The closed set from fixtures/bot-protocol/manifest.json `failure_codes`. A starter kit
 * never emits these — the controller does — but a kit author reading this file can see
 * exactly which mistakes forfeit a match, which is why the list lives next to the parser
 * instead of only in the README.
 */
const FAILURE_CODES = Object.freeze([
  'bot.unsolicited_output',
  'bot.unexpected_message',
  'bot.duplicate_response',
  'bot.request_id_mismatch',
  'bot.session_id_mismatch',
  'bot.malformed_line',
  'bot.malformed_action',
  'bot.line_too_large',
  'bot.line_unterminated',
  'bot.handshake_timeout',
  'bot.response_timeout',
  'bot.startup_failed',
  'bot.exited_before_ready',
  'bot.exited_during_request',
  'bot.exited_nonzero',
  'bot.stream_closed',
]);

module.exports = { ProtocolError, BotProtocolError, FAILURE_CODES };
