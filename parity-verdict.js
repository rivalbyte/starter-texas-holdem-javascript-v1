#!/usr/bin/env node
'use strict';

/**
 * The verdict adapter for the cross-language parity harness.
 *
 * CS-03 Resolved Question 5: a starter-kit parser that no harness covers is exactly the
 * divergence STOP Condition 1 exists to catch, so the kit's own parser — not a copy of it —
 * is judged against the shared fixture corpus alongside Go, PHP and Python. It lives in the
 * kit rather than in packages/protocol/parity/adapters because this is the code being
 * compared; the harness only needs a path to it.
 *
 * The contract, from packages/protocol/parity/adapters.json:
 *
 *   invocation  <command...> --stdout <path> --session-id <ulid> --requests <ids, possibly empty>
 *   stdout      exactly one line: `accept`, or `reject <bot.failure_code>`
 *   exit        0 when a verdict was printed; non-zero with stderr and NOTHING on stdout
 *               when the adapter could not run, so the harness can tell "this language
 *               rejects" from "this language did not answer"
 *
 * An adapter parses arguments and prints. Every decision comes from lib/session.js.
 */

const fs = require('node:fs');
const { BotProtocolError } = require('./lib/errors');
const { runSession } = require('./lib/session');

function argument(name) {
  const at = process.argv.indexOf(`--${name}`);

  if (at < 0 || at + 1 >= process.argv.length) {
    throw new Error(`missing required argument --${name}`);
  }

  return process.argv[at + 1];
}

function main() {
  const stdout = fs.readFileSync(argument('stdout'));
  const sessionId = argument('session-id');
  const requests = argument('requests')
    .split(',')
    .filter((one) => one.length > 0)
    .map((one) => BigInt(one));

  try {
    runSession(sessionId, requests, stdout);
  } catch (error) {
    if (error instanceof BotProtocolError) {
      return `reject ${error.code}`;
    }

    throw error;
  }

  return 'accept';
}

try {
  process.stdout.write(`${main()}\n`);
} catch (error) {
  process.stderr.write(`${error.stack ?? error.message}\n`);
  process.exitCode = 2;
}
