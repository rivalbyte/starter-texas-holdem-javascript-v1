'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test, describe } = require('node:test');

const { HAS_CORPUS, NO_CORPUS, KIT, bytes, json, botProtocolManifest, handshake } = require('./fixtures');

// The corpus is the repository's, not the kit's. Absent, every case here has nothing to run
// against, so the suite skips itself with the reason rather than throwing at require time.
if (!HAS_CORPUS) {
  test('the shared bot protocol corpus is not beside this kit', { skip: NO_CORPUS }, () => {});

  return;
}

const { BotProtocolError } = require('../lib/errors');
const { runSession } = require('../lib/session');

/** The messages the trusted controller writes to a bot's stdin, plus the retired v1 id. */
const INBOUND = new Set([
  'codesports.session_start.v2',
  'codesports.action_request.v2',
  'codesports.action_request.v1',
  'codesports.session_end.v2',
]);

const inboundCases = () => json('manifest.json').cases.filter((row) => INBOUND.has(row.schema));

const sessionStart = () => bytes('valid', 'session-start-v2-heads-up.json');

/** Fixture bytes as exactly one protocol line: no padding, exactly one terminator. */
function line(document) {
  const body = document[document.length - 1] === 0x0a ? document.subarray(0, -1) : document;

  return Buffer.concat([body, Buffer.from('\n')]);
}

/**
 * Every case in fixtures/bot-protocol/manifest.json, judged by this kit's parser.
 *
 * Line cases and session cases are composed exactly as parity/run_parity.py composes them —
 * a line case is the handshake followed by the line, replayed with one request outstanding —
 * so a case that passes here is the same case the harness will run against Go, PHP and
 * Python. The expectations come from the manifest; nothing in this file states a code of
 * its own.
 */

const manifest = botProtocolManifest();

function verdict(sessionId, requests, stdout) {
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

function expected(row) {
  return row.outcome === 'accept' ? 'accept' : `reject ${row.error}`;
}

describe('the shared bot protocol corpus', () => {
  test('the manifest still carries the cases this suite claims to cover', () => {
    assert.equal(manifest.line_cases.length, 5);
    assert.equal(manifest.session_cases.length, 16);
    assert.equal(manifest.starter_kit_cases.length, 2);
  });

  for (const row of manifest.line_cases) {
    test(`line case ${row.name} is ${expected(row)}`, () => {
      const stdout = Buffer.concat([handshake(), bytes('bot-protocol', row.file)]);

      assert.equal(verdict(manifest.session_id, [1n], stdout), expected(row));
    });
  }

  for (const row of manifest.session_cases) {
    test(`session case ${row.name} is ${expected(row)}`, () => {
      const stdout = bytes('bot-protocol', row.stdout);
      const requests = row.requests.map((one) => BigInt(one));

      assert.equal(verdict(manifest.session_id, requests, stdout), expected(row));
    });
  }

  // Every INBOUND case in the repository-wide manifest, run against the shipped entrypoint
  // at the position that message occupies in a session, held to the code the manifest
  // declares.
  //
  // The cases above judge what a BOT wrote; these judge what the bot READS, and nothing
  // covered that until now. `session-end-v2-unknown-failure-code` was accepted here while
  // the PHP and Python kits refused it, because lib/schemas.js typed `failure.code` as any
  // 64-character string rather than the closed vocabulary common.schema.json declares.
  for (const row of inboundCases()) {
    test(`inbound case ${row.name} is ${expected(row)}`, () => {
      const atFirstPosition = row.schema === 'codesports.session_start.v2';
      const input = Buffer.concat([
        atFirstPosition ? Buffer.alloc(0) : line(sessionStart()),
        line(bytes(row.file)),
      ]);
      const bot = spawnSync(process.execPath, ['--', path.join(KIT, 'bot.js')], {
        input,
        timeout: 10000,
      });
      const handshakeLines = atFirstPosition ? 0 : 1;

      if (row.outcome === 'accept') {
        assert.equal(bot.status, 0, bot.stderr.toString('utf8'));

        return;
      }

      assert.notEqual(bot.status, 0, `[${row.name}] was accepted`);
      assert.match(bot.stderr.toString('utf8'), new RegExp(row.error.replace(/\./g, '\\.')));
      assert.equal(
        bot.stdout.toString('utf8').split('\n').filter(Boolean).length,
        handshakeLines,
        'nothing beyond the handshake reached stdout',
      );
    });
  }

  test('every failure code this kit can report is in the manifest vocabulary', () => {
    const { FAILURE_CODES } = require('../lib/errors');

    assert.deepEqual([...FAILURE_CODES].sort(), [...manifest.failure_codes].sort());
  });
});
