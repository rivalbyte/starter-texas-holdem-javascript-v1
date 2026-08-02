'use strict';

const { ProtocolError, BotProtocolError } = require('./errors');
const { parseStrict } = require('./json');
const { SCHEMAS, decodeAs, CHIP_BOUND } = require('./schemas');

const SESSION_START = 'codesports.session_start.v2';
const SESSION_READY = 'codesports.session_ready.v2';
const ACTION_REQUEST = 'codesports.action_request.v2';
const ACTION_RESPONSE = 'codesports.action_response.v2';
const SESSION_END = 'codesports.session_end.v2';

/** What the trusted controller may write to a bot's stdin. */
const CONTROLLER_SCHEMA_IDS = Object.freeze([SESSION_START, ACTION_REQUEST, SESSION_END]);

/** What a bot may write to stdout. Anything else on stdout forfeits the match. */
const BOT_WRITABLE_SCHEMA_IDS = Object.freeze([SESSION_READY, ACTION_RESPONSE]);

const BOT_PROTOCOL_SCHEMA_IDS = Object.freeze([
  ...CONTROLLER_SCHEMA_IDS,
  ...BOT_WRITABLE_SCHEMA_IDS,
]);

const SCHEMA_ID = /^codesports\.([a-z][a-z_]*)\.v[1-9][0-9]*$/;

const KNOWN_FAMILIES = new Set(Object.values(SCHEMAS).map((schema) => schema.family));

/** The largest line the controller can send, so the reader knows its bound before the id. */
const CONTROLLER_LINE_BOUND = Math.max(
  ...CONTROLLER_SCHEMA_IDS.map((id) => SCHEMAS[id].maxBytes),
);

/** The largest line a bot can send. The controller reads with this bound. */
const BOT_LINE_BOUND = Math.max(...BOT_WRITABLE_SCHEMA_IDS.map((id) => SCHEMAS[id].maxBytes));

/** Read the schema id a document claims, without yet believing anything else about it. */
function peekSchemaId(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolError('schema.type_mismatch', 'a wire message is a JSON object');
  }

  if (!('schema' in value)) {
    throw new ProtocolError('schema.missing_field', 'member [schema] is required');
  }

  if (typeof value.schema !== 'string') {
    throw new ProtocolError('schema.type_mismatch', 'member [schema] is a string');
  }

  return value.schema;
}

/**
 * Decode one line that must be one of `acceptable`, and say which it was.
 *
 * The claimed id is resolved against this kit's registry BEFORE it is compared with what
 * the state expects, and the two refusals are different codes on purpose. The protocol
 * version lives in the schema id, so `codesports.action_request.v1` is a producer speaking
 * a version this kit does not implement — schema.unknown_schema — while
 * `codesports.session_hello.v2` names a message that does not exist at all, which is the
 * `schema` const failing to hold: schema.const_mismatch. Those are the two codes
 * fixtures/bot-protocol/manifest.json's starter_kit_cases require, and a reader that
 * checked only "is this what I expected" would answer const_mismatch to both and tell the
 * author of a v1 bot the wrong thing.
 */
function decodeOneOf(bytes, acceptable) {
  const claimed = peekSchemaId(parseStrict(bytes));

  if (SCHEMAS[claimed] === undefined) {
    const family = SCHEMA_ID.exec(claimed);

    if (family !== null && KNOWN_FAMILIES.has(family[1])) {
      throw new ProtocolError(
        'schema.unknown_schema',
        `[${claimed}] is a protocol version this kit does not implement`,
      );
    }

    throw new ProtocolError(
      'schema.const_mismatch',
      `expected one of [${acceptable.join(', ')}], got [${claimed}]`,
    );
  }

  if (!acceptable.includes(claimed)) {
    throw new ProtocolError(
      'schema.const_mismatch',
      `expected one of [${acceptable.join(', ')}], got [${claimed}]`,
    );
  }

  return { schemaId: claimed, value: decodeAs(claimed, bytes) };
}

/** Integers reach the strategy as numbers; every bound in the schemas fits a double exactly. */
function plain(value) {
  if (typeof value === 'bigint') {
    return Number(value);
  }

  if (Array.isArray(value)) {
    return value.map(plain);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, plain(item)]));
  }

  return value;
}

function sessionStartFrom(value) {
  return {
    sessionId: value.session_id,
    game: value.game,
    seat: Number(value.seat),
    playerId: value.player_id,
    configuration: plain(value.configuration),
    actionTimeoutMillis: Number(value.action_timeout_millis),
  };
}

function actionRequestFrom(value) {
  return {
    sessionId: value.session_id,
    // Stays a BigInt: request_id is a positive int64 and must be echoed back exactly, so it
    // never passes through a double.
    requestId: value.request_id,
    deadlineMillis: Number(value.deadline_millis),
    observation: plain(value.observation),
  };
}

function sessionEndFrom(value) {
  return {
    sessionId: value.session_id,
    reason: value.reason,
    standings: plain(value.standings),
    failure: value.failure === undefined ? null : plain(value.failure),
  };
}

function sessionReadyFrom(value) {
  return { sessionId: value.session_id };
}

/**
 * The action shape rule, enforced here rather than in the schema.
 *
 * `amount` is present if and only if `type` is raise_to. That is a conditional, and if/then
 * is outside the keyword subset every implementation validates, so it lives in the DTO and
 * raises bot.malformed_action. The coupling runs both ways: a check carrying an amount is
 * as broken as a raise without one, because two readers would otherwise disagree about
 * whether the bot bet 400 or checked.
 */
function actionResponseFrom(value) {
  const type = value.action.type;
  const carriesAmount = 'amount' in value.action;

  if (type === 'raise_to' && !carriesAmount) {
    throw new BotProtocolError('bot.malformed_action', 'a raise_to with no amount to raise to');
  }

  if (type !== 'raise_to' && carriesAmount) {
    throw new BotProtocolError('bot.malformed_action', `a ${type} cannot carry an amount`);
  }

  return {
    sessionId: value.session_id,
    requestId: value.request_id,
    action: carriesAmount ? { type, amount: value.action.amount } : { type },
  };
}

function encodeSessionReady(sessionId, client) {
  const identification =
    client === undefined
      ? ''
      : `,"client":{"name":${JSON.stringify(client.name)},"version":${JSON.stringify(client.version)}}`;

  return Buffer.from(
    `{"schema":"${SESSION_READY}","session_id":${JSON.stringify(sessionId)}${identification}}\n`,
    'utf8',
  );
}

/**
 * Serialise one response. `requestId` is written from its BigInt so a large int64 survives.
 *
 * JSON.stringify is not used for the whole message because it refuses a BigInt outright,
 * and routing the id through a double to please it is exactly the silent rounding this
 * avoids.
 */
function encodeActionResponse(sessionId, requestId, action) {
  if (action.type === 'raise_to') {
    if (!Number.isSafeInteger(action.amount) || action.amount < 0 || BigInt(action.amount) > CHIP_BOUND) {
      throw new BotProtocolError(
        'bot.malformed_action',
        `raise_to amount [${action.amount}] is not a chip quantity`,
      );
    }
  } else if ('amount' in action) {
    throw new BotProtocolError('bot.malformed_action', `a ${action.type} cannot carry an amount`);
  }

  const amount = action.type === 'raise_to' ? `,"amount":${action.amount}` : '';

  return Buffer.from(
    `{"schema":"${ACTION_RESPONSE}","session_id":${JSON.stringify(sessionId)},` +
      `"request_id":${requestId},"action":{"type":${JSON.stringify(action.type)}${amount}}}\n`,
    'utf8',
  );
}

module.exports = {
  SESSION_START,
  SESSION_READY,
  ACTION_REQUEST,
  ACTION_RESPONSE,
  SESSION_END,
  CONTROLLER_SCHEMA_IDS,
  BOT_WRITABLE_SCHEMA_IDS,
  BOT_PROTOCOL_SCHEMA_IDS,
  CONTROLLER_LINE_BOUND,
  BOT_LINE_BOUND,
  peekSchemaId,
  decodeOneOf,
  sessionStartFrom,
  actionRequestFrom,
  sessionEndFrom,
  sessionReadyFrom,
  actionResponseFrom,
  encodeSessionReady,
  encodeActionResponse,
};
