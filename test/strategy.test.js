'use strict';

const assert = require('node:assert/strict');
const { test, describe } = require('node:test');

const { HAS_CORPUS, NO_CORPUS, bytes } = require('./fixtures');

// The corpus is the repository's, not the kit's. Absent, every case here has nothing to run
// against, so the suite skips itself with the reason rather than throwing at require time.
if (!HAS_CORPUS) {
  test('the shared bot protocol corpus is not beside this kit', { skip: NO_CORPUS }, () => {});

  return;
}

const { decodeAs } = require('../lib/schemas');
const { ACTION_REQUEST, actionRequestFrom, encodeActionResponse } = require('../lib/messages');
const { chooseAction, reasonIllegal } = require('../strategy');

/**
 * The strategy's two obligations: never name an illegal action, and answer in time.
 *
 * The observations come from the shared corpus, including the worst case the schema allows —
 * ten seats, ten pot layers — because that is the request a slow reader would miss its
 * deadline on.
 */

function observationOf(file) {
  const line = bytes('valid', file);

  return actionRequestFrom(decodeAs(ACTION_REQUEST, line.subarray(0, line.length - 1)));
}

const REQUESTS = ['action-request-v2-preflop-heads-up.json', 'action-request-v2-worst-case.json'];

// Every legal-action set the engine can present: fold is always there, check and call are
// mutually exclusive, and raising may or may not be allowed.
const LEGAL_SETS = [
  ['fold'],
  ['fold', 'check'],
  ['fold', 'call'],
  ['fold', 'raise_to'],
  ['fold', 'check', 'raise_to'],
  ['fold', 'call', 'raise_to'],
];

describe('the example strategy', () => {
  for (const file of REQUESTS) {
    for (const kinds of LEGAL_SETS) {
      test(`answers ${file} legally when only [${kinds.join(', ')}] are legal`, () => {
        const { observation } = observationOf(file);
        const restricted = {
          ...observation,
          legal_actions: { ...observation.legal_actions, kinds },
        };

        assert.equal(reasonIllegal(chooseAction(restricted), restricted), null);
      });
    }

    test(`raises to exactly the bound when ${file} allows only one raise size`, () => {
      const { observation } = observationOf(file);
      const pinned = {
        ...observation,
        legal_actions: {
          kinds: ['fold', 'raise_to'],
          min_raise_to: observation.legal_actions.max_raise_to,
          max_raise_to: observation.legal_actions.max_raise_to,
        },
      };
      const action = chooseAction(pinned);

      assert.equal(reasonIllegal(action, pinned), null);

      if (action.type === 'raise_to') {
        assert.equal(action.amount, pinned.legal_actions.max_raise_to);
      }
    });
  }

  test('an illegal action is named rather than quietly repaired', () => {
    const { observation } = observationOf('action-request-v2-preflop-heads-up.json');

    assert.match(reasonIllegal({ type: 'check' }, observation), /not among the legal actions/);
    assert.match(reasonIllegal({ type: 'call', amount: 50 }, observation), /cannot carry an amount/);
    assert.match(
      reasonIllegal({ type: 'raise_to', amount: observation.legal_actions.max_raise_to + 1 }, observation),
      /outside \[/,
    );
  });

  test('still answers legally when no seat row matches the acting seat', () => {
    // Nothing cross-checks `acting_seat` against `seats`, so this observation passes every
    // validator in the kit and reaches the strategy. Reading `.stack` off the undefined that
    // `find` returns throws a TypeError, which kills the process mid-session and forfeits
    // the match; the strategy layer must degrade to a legal action instead.
    const { observation } = observationOf('action-request-v2-preflop-heads-up.json');
    const nobodyActing = { ...observation, acting_seat: 5 };

    assert.equal(reasonIllegal(chooseAction(nobodyActing), nobodyActing), null);
  });

  test('answers the worst-case request far inside its own deadline', () => {
    const request = observationOf('action-request-v2-worst-case.json');
    const started = process.hrtime.bigint();

    for (let round = 0; round < 100; round += 1) {
      encodeActionResponse(request.sessionId, request.requestId, chooseAction(request.observation));
    }

    const millisEach = Number(process.hrtime.bigint() - started) / 1e6 / 100;

    // The deadline the controller sent is advisory — it measures the real elapsed time
    // externally — so the margin has to be large enough that a loaded host does not lose a
    // match this strategy had already decided.
    assert.ok(
      millisEach < request.deadlineMillis / 10,
      `${millisEach}ms per decision against a ${request.deadlineMillis}ms deadline`,
    );
  });
});
