'use strict';

const { ProtocolError } = require('./errors');
const { parseStrict } = require('./json');

/**
 * The five bot protocol v2 wire messages, their transport bounds, and their shapes.
 *
 * The numbers are copied from packages/protocol/schemas/registry.json and the shapes from
 * the schema documents beside it. A starter kit carries them rather than reading them,
 * because CS-03 assumption 8 restricts a Release 1 kit to the standard library and the
 * runtime pack ships only the participant's bundle — schemas/ is not in it. The tests read
 * the real registry and fail if any bound here drifts from it, so the copy cannot rot
 * silently.
 */

const CHIP_BOUND = 4503599627370496n; // poker.MaxChips
const INT64_MAX = 9223372036854775807n;

const constant = (value) => ({ kind: 'const', value });
const text = (options = {}) => ({ kind: 'string', ...options });
const integer = (min, max) => ({ kind: 'integer', min, max });
const object = (required, properties) => ({ kind: 'object', required, properties });
const array = (minItems, maxItems, items) => ({ kind: 'array', minItems, maxItems, items });

const ULID = text({ pattern: /^[0-9A-HJKMNP-TV-Z]{26}$/ });
const SLUG = text({ pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/, maxLength: 64 });
const SEMVER = text({ pattern: /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/ });
const PLAYER_ID = text({ pattern: /^[A-Za-z0-9_-]{1,64}$/ });
const CARD = text({ pattern: /^[23456789TJQKA][cdhs]$/ });
const SEAT = integer(0n, 9n);
const CHIPS = integer(0n, CHIP_BOUND);
const POSITIVE_INT64 = integer(1n, INT64_MAX);
const ACTION_TYPE = text({ enum: ['fold', 'check', 'call', 'raise_to'] });

/**
 * `bot_protocol_failure_code` from common.schema.json — a CLOSED vocabulary, not a bounded
 * string. Accepting any 64-character text here let `session-end-v2-unknown-failure-code`
 * through while the PHP and Python kits refused it, and a code one implementation invented
 * reaches a replay and a user-facing diagnostic as an unhandled string.
 */
const FAILURE_CODE = text({
  enum: [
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
  ],
});

const SEAT_STATE = object(
  ['seat', 'player_id', 'stack', 'committed_this_round', 'committed_this_hand', 'status'],
  {
    seat: SEAT,
    player_id: PLAYER_ID,
    stack: CHIPS,
    committed_this_round: CHIPS,
    committed_this_hand: CHIPS,
    status: text({ enum: ['active', 'folded', 'all_in'] }),
  },
);

const OBSERVATION = object(
  [
    'hand_number',
    'betting_round',
    'button_seat',
    'acting_seat',
    'board',
    'hole_cards',
    'seats',
    'pot',
    'to_call',
    'legal_actions',
  ],
  {
    hand_number: integer(1n, 1000000n),
    betting_round: text({ enum: ['preflop', 'flop', 'turn', 'river'] }),
    button_seat: SEAT,
    acting_seat: SEAT,
    board: array(0, 5, CARD),
    hole_cards: array(2, 2, CARD),
    seats: array(2, 10, SEAT_STATE),
    pot: object(['total', 'layers'], {
      total: CHIPS,
      layers: array(
        0,
        10,
        object(['amount', 'eligible_seats'], {
          amount: CHIPS,
          eligible_seats: array(1, 10, SEAT),
        }),
      ),
    }),
    to_call: CHIPS,
    legal_actions: object(['kinds', 'min_raise_to', 'max_raise_to'], {
      kinds: array(1, 3, ACTION_TYPE),
      min_raise_to: CHIPS,
      max_raise_to: CHIPS,
    }),
  },
);

const SCHEMAS = Object.freeze({
  'codesports.session_start.v2': {
    family: 'session_start',
    maxBytes: 4096,
    shape: object(
      [
        'schema',
        'session_id',
        'game',
        'competitive_ruleset',
        'seat',
        'player_id',
        'table',
        'configuration',
        'action_timeout_millis',
      ],
      {
        schema: constant('codesports.session_start.v2'),
        session_id: ULID,
        game: SLUG,
        competitive_ruleset: object(['key', 'revision'], { key: SLUG, revision: POSITIVE_INT64 }),
        seat: SEAT,
        player_id: PLAYER_ID,
        table: array(2, 10, object(['seat', 'player_id'], { seat: SEAT, player_id: PLAYER_ID })),
        configuration: object(['starting_stack', 'small_blind', 'big_blind', 'hand_cap'], {
          starting_stack: CHIPS,
          small_blind: CHIPS,
          big_blind: CHIPS,
          hand_cap: integer(1n, 1000000n),
        }),
        action_timeout_millis: integer(1n, 3600000n),
      },
    ),
  },
  'codesports.session_ready.v2': {
    family: 'session_ready',
    maxBytes: 1024,
    shape: object(['schema', 'session_id'], {
      schema: constant('codesports.session_ready.v2'),
      session_id: ULID,
      client: object(['name', 'version'], { name: SLUG, version: SEMVER }),
    }),
  },
  'codesports.action_request.v2': {
    family: 'action_request',
    maxBytes: 8192,
    shape: object(['schema', 'session_id', 'request_id', 'deadline_millis', 'observation'], {
      schema: constant('codesports.action_request.v2'),
      session_id: ULID,
      request_id: POSITIVE_INT64,
      deadline_millis: integer(1n, 3600000n),
      observation: OBSERVATION,
    }),
  },
  'codesports.action_response.v2': {
    family: 'action_response',
    maxBytes: 1024,
    shape: object(['schema', 'session_id', 'request_id', 'action'], {
      schema: constant('codesports.action_response.v2'),
      session_id: ULID,
      request_id: POSITIVE_INT64,
      action: object(['type'], { type: ACTION_TYPE, amount: CHIPS }),
    }),
  },
  'codesports.session_end.v2': {
    family: 'session_end',
    maxBytes: 4096,
    shape: object(['schema', 'session_id', 'reason', 'standings'], {
      schema: constant('codesports.session_end.v2'),
      session_id: ULID,
      reason: text({ enum: ['completed', 'forfeit', 'aborted'] }),
      standings: array(
        2,
        10,
        object(['seat', 'player_id', 'final_stack'], {
          seat: SEAT,
          player_id: PLAYER_ID,
          final_stack: CHIPS,
        }),
      ),
      failure: object(['code', 'seat'], { code: FAILURE_CODE, seat: SEAT }),
    }),
  },
});

function refuse(code, pointer, detail) {
  throw new ProtocolError(code, `${pointer || '/'}: ${detail}`);
}

function validate(value, shape, pointer) {
  switch (shape.kind) {
    case 'const':
      if (typeof value !== 'string') {
        refuse('schema.type_mismatch', pointer, 'expected a string');
      }

      if (value !== shape.value) {
        refuse('schema.const_mismatch', pointer, `expected [${shape.value}], got [${value}]`);
      }

      return;

    case 'string': {
      if (typeof value !== 'string') {
        refuse('schema.type_mismatch', pointer, 'expected a string');
      }

      if (shape.enum && !shape.enum.includes(value)) {
        refuse('schema.enum_mismatch', pointer, `[${value}] is not one of the accepted values`);
      }

      if (shape.pattern && !shape.pattern.test(value)) {
        refuse('schema.pattern_mismatch', pointer, `[${value}] does not match the pattern`);
      }

      // Code points, not UTF-16 units, so this reader counts a string the way the Go and
      // PHP implementations do.
      const length = [...value].length;

      if (shape.maxLength !== undefined && length > shape.maxLength) {
        refuse('schema.length_out_of_range', pointer, `longer than ${shape.maxLength}`);
      }

      return;
    }

    case 'integer':
      if (typeof value !== 'bigint') {
        refuse('schema.type_mismatch', pointer, 'expected an integer');
      }

      if (value < shape.min || value > shape.max) {
        refuse('schema.value_out_of_range', pointer, `${value} is outside its bound`);
      }

      return;

    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        refuse('schema.type_mismatch', pointer, 'expected an object');
      }

      for (const name of shape.required) {
        if (!(name in value)) {
          refuse('schema.missing_field', pointer, `member [${name}] is required`);
        }
      }

      for (const name of Object.keys(value)) {
        if (!(name in shape.properties)) {
          refuse('schema.unknown_field', pointer, `member [${name}] is not in this schema`);
        }

        validate(value[name], shape.properties[name], `${pointer}/${name}`);
      }

      return;
    }

    case 'array': {
      if (!Array.isArray(value)) {
        refuse('schema.type_mismatch', pointer, 'expected an array');
      }

      if (value.length < shape.minItems || value.length > shape.maxItems) {
        refuse(
          'schema.item_count_out_of_range',
          pointer,
          `${value.length} items, expected between ${shape.minItems} and ${shape.maxItems}`,
        );
      }

      value.forEach((item, index) => validate(item, shape.items, `${pointer}/${index}`));

      return;
    }

    default:
      throw new Error(`unhandled shape kind [${shape.kind}]`);
  }
}

/**
 * Validate `bytes` against `schemaId`, in the order the other implementations use.
 *
 * The bound is checked before parsing rather than after: "refuse oversized payloads before
 * parsing" is only true if nothing has looked at the bytes yet, and several oversized
 * payloads are also syntactically broken past the cut, so a decoder that parsed first would
 * report the wrong code.
 */
function decodeAs(schemaId, bytes) {
  const schema = SCHEMAS[schemaId];

  if (schema === undefined) {
    throw new ProtocolError('schema.unknown_schema', `unknown schema id [${schemaId}]`);
  }

  if (bytes.length > schema.maxBytes) {
    throw new ProtocolError(
      'payload.too_large',
      `payload of ${bytes.length} bytes exceeds the ${schema.maxBytes}-byte bound for [${schemaId}]`,
    );
  }

  const value = parseStrict(bytes);
  validate(value, schema.shape, '');

  return value;
}

module.exports = { SCHEMAS, decodeAs, CHIP_BOUND };
