'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test, describe } = require('node:test');

const { HAS_CORPUS, NO_CORPUS, KIT, bytes, botProtocolManifest } = require('./fixtures');

// The corpus is the repository's, not the kit's. Absent, every case here has nothing to run
// against, so the suite skips itself with the reason rather than throwing at require time.
if (!HAS_CORPUS) {
  test('the shared bot protocol corpus is not beside this kit', { skip: NO_CORPUS }, () => {});

  return;
}

const { runSession } = require('../lib/session');
const { encodeSessionReady } = require('../lib/messages');

/**
 * The kit as the runtime pack runs it: `node -- <bundle>/bot.js`, one process, pipes only.
 *
 * Its stdout is then judged by lib/session.js — the controller's side of the same protocol —
 * so "the bot behaved" means "a controller accepted the session", not "the bytes looked
 * about right to this test".
 */

const manifest = botProtocolManifest();
const SESSION_ID = manifest.session_id;
const CLIENT = { name: 'javascript-starter', version: '1.0.0' };

const SESSION_START = () => bytes('valid', 'session-start-v2-heads-up.json');
const ACTION_REQUEST = () => bytes('valid', 'action-request-v2-preflop-heads-up.json');
const SESSION_END = () => bytes('valid', 'session-end-v2-completed.json');

function runBot(input) {
  const result = spawnSync(process.execPath, ['--', path.join(KIT, 'bot.js')], {
    input,
    timeout: 10000,
  });

  assert.equal(result.error, undefined);

  return { status: result.status, stdout: result.stdout, stderr: result.stderr.toString('utf8') };
}

describe('the starter bot as a process', () => {
  test('plays a clean session the controller accepts', () => {
    const bot = runBot(Buffer.concat([SESSION_START(), ACTION_REQUEST(), SESSION_END()]));

    assert.equal(bot.status, 0);

    const lines = bot.stdout.toString('utf8').split('\n');

    assert.equal(lines.length, 3, 'a handshake, one response, and a final newline');
    assert.equal(lines[2], '');

    // The verdict a controller would reach on these exact bytes.
    assert.equal(runSession(SESSION_ID, [1n], bot.stdout).length, 1);
  });

  test('exits zero and writes nothing further when the controller closes the stream', () => {
    const bot = runBot(SESSION_START());

    assert.equal(bot.status, 0);
    assert.deepEqual(bot.stdout, encodeSessionReady(SESSION_ID, CLIENT));
    assert.match(bot.stderr, new RegExp(SESSION_ID), 'diagnostics belong on stderr');
  });

  test('says nothing at all when the controller closes before the session starts', () => {
    const bot = runBot(Buffer.alloc(0));

    assert.equal(bot.status, 0);
    assert.equal(bot.stdout.length, 0);
  });

  test('refuses a line past the transport bound before parsing it', () => {
    const oversized = Buffer.concat([Buffer.alloc(9000, 0x31), Buffer.from('\n')]);
    const bot = runBot(oversized);

    assert.notEqual(bot.status, 0);
    assert.equal(bot.stdout.length, 0);
    assert.match(bot.stderr, /bot\.line_too_large/);
  });

  test('refuses a malformed line', () => {
    const bot = runBot(Buffer.from('{"schema":"codesports.session_start.v2"\n', 'utf8'));

    assert.notEqual(bot.status, 0);
    assert.equal(bot.stdout.length, 0);
    assert.match(bot.stderr, /json\.syntax/);
  });

  test('refuses a session start that never terminated its line', () => {
    const bot = runBot(SESSION_START().subarray(0, 200));

    assert.notEqual(bot.status, 0);
    assert.equal(bot.stdout.length, 0);
    assert.match(bot.stderr, /bot\.line_unterminated/);
  });

  // Framing rule 1 of fixtures/bot-protocol/manifest.json, asserted against the SHIPPED
  // entrypoint rather than against lib/session.js.
  //
  // isExactlyFramed lived in lib/framing.js and was called only from the controller-side
  // reader, so the parity harness and the conformance suite both reported agreement while
  // bot.js — the artifact a competitor actually runs — accepted every line below and
  // handshook on it. The PHP and Python kits refuse all four. A harness that exercises a
  // module the entrypoint never calls is a harness that lies about the artifact.
  for (const [what, mutate] of [
    ['a CRLF terminator', (line) => Buffer.concat([line, Buffer.from('\r\n')])],
    ['a leading space', (line) => Buffer.concat([Buffer.from(' '), line, Buffer.from('\n')])],
    ['a trailing tab', (line) => Buffer.concat([line, Buffer.from('\t\n')])],
    [
      'an interior carriage return',
      (line) => Buffer.concat([Buffer.from(line.toString('utf8').replace('","', '"\r,"')), Buffer.from('\n')]),
    ],
  ]) {
    test(`refuses an otherwise valid session start carrying ${what}`, () => {
      const document = SESSION_START().subarray(0, SESSION_START().length - 1);
      const bot = runBot(mutate(document));

      assert.notEqual(bot.status, 0);
      assert.equal(bot.stdout.length, 0, 'it must not handshake on a line it should refuse');
      assert.match(bot.stderr, /bot\.malformed_line/);
    });
  }

  test('reads the first line under the session_start bound, not the largest in the protocol', () => {
    // 4591 bytes is over session_start's 4096-byte registry row and under action_request's
    // 8192. Read under the wrong bound it reaches the parser and fails later as
    // payload.too_large — deciding after parsing exactly what the bound exists to prevent.
    const oversized = Buffer.concat([Buffer.alloc(4591, 0x31), Buffer.from('\n')]);
    const bot = runBot(oversized);

    assert.notEqual(bot.status, 0);
    assert.equal(bot.stdout.length, 0);
    assert.match(bot.stderr, /bot\.line_too_large/);
  });

  // Edge Cases row 8, as the manifest states it: a message the kit does not understand
  // exits non-zero with a clear stderr diagnostic and an empty stdout.
  for (const row of manifest.starter_kit_cases) {
    test(`${row.name} exits ${row.expected_exit} naming ${row.expected_stderr_names}`, () => {
      const bot = runBot(bytes(row.file));

      assert.notEqual(bot.status, 0);
      assert.equal(bot.stdout.length, 0, row.expected_stdout);
      assert.match(bot.stderr, new RegExp(row.expected_stderr_names.replace('.', '\\.')));
    });
  }
});
