'use strict';

/**
 * The example strategy. This is the file to rewrite; everything else is the protocol.
 *
 * It is deliberately not a good poker player. It exists to show three things: that every
 * decision is taken from the observation the controller just sent, that the raise bounds
 * are obeyed rather than clamped by someone else, and that the strategy never touches
 * stdout. Whatever you replace it with, chooseAction stays a pure function of the
 * observation — that is what makes it testable without a controller.
 */

const RANKS = '23456789TJQKA';

/** Fold is the terminal fallback of CS-02 assumption 5 and is always in `kinds`. */
const FOLD = { type: 'fold' };

function rankOf(card) {
  return RANKS.indexOf(card[0]);
}

/** A crude read of two hole cards, in the spirit of "big cards are better than small ones". */
function isStrong(holeCards) {
  const [first, second] = holeCards;

  if (first[0] === second[0]) {
    return true;
  }

  return rankOf(first) >= RANKS.indexOf('T') && rankOf(second) >= RANKS.indexOf('T');
}

/**
 * Choose one legal action for `observation`.
 *
 * Everything it needs is in the message: the observation is a complete participant-visible
 * snapshot, restated in full on every request, so a strategy never accumulates state from
 * increments and never has to reconstruct the table.
 */
function chooseAction(observation) {
  const legal = observation.legal_actions;
  const kinds = legal.kinds;
  const stack = actingStack(observation);

  if (kinds.includes('raise_to') && isStrong(observation.hole_cards)) {
    // A raise is a TOTAL commitment for this betting round, not an increment, and a raise
    // outside [min_raise_to, max_raise_to] is illegal rather than clamped — naming an
    // absurd number is not a way to bet the maximum.
    const wanted = legal.min_raise_to * 2;
    const amount = Math.min(Math.max(wanted, legal.min_raise_to), legal.max_raise_to);

    return { type: 'raise_to', amount };
  }

  if (kinds.includes('check')) {
    return { type: 'check' };
  }

  if (kinds.includes('call') && observation.to_call * 5 <= stack) {
    return { type: 'call' };
  }

  return kinds.includes('fold') ? FOLD : withoutAmount(kinds[0], legal);
}

/**
 * The acting seat's chips, or zero when the observation carries no row for it.
 *
 * No schema cross-checks `acting_seat` against `seats`, so an observation naming a seat that
 * is not at the table validates and reaches here. Reading `.stack` off the undefined that
 * `find` returns throws a TypeError, which ends the process and forfeits the match; zero
 * makes this example play as if it were already all in, which costs a hand. The strategy
 * layer is exactly where a confusing table must not be allowed to kill the session.
 */
function actingStack(observation) {
  const me = observation.seats.find((seat) => seat.seat === observation.acting_seat);

  return me === undefined ? 0 : me.stack;
}

function withoutAmount(kind, legal) {
  return kind === 'raise_to' ? { type: 'raise_to', amount: legal.min_raise_to } : { type: kind };
}

/**
 * Answer why `action` is illegal for `observation`, or null when it is legal.
 *
 * Kept out of chooseAction on purpose: the bot checks the strategy's answer before it
 * reaches stdout, so replacing the strategy with something broken costs a diagnostic and a
 * fold rather than a forfeited match.
 */
function reasonIllegal(action, observation) {
  const legal = observation.legal_actions;

  if (!legal.kinds.includes(action.type)) {
    return `${action.type} is not among the legal actions [${legal.kinds.join(', ')}]`;
  }

  if (action.type !== 'raise_to') {
    return 'amount' in action ? `a ${action.type} cannot carry an amount` : null;
  }

  if (!Number.isSafeInteger(action.amount)) {
    return `raise_to amount [${action.amount}] is not an integer`;
  }

  if (action.amount < legal.min_raise_to || action.amount > legal.max_raise_to) {
    return `raise_to ${action.amount} is outside [${legal.min_raise_to}, ${legal.max_raise_to}]`;
  }

  return null;
}

module.exports = { chooseAction, reasonIllegal, FOLD };
