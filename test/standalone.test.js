'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const KIT = path.resolve(__dirname, '..');
const SESSION_START = Buffer.from(
  '{"schema":"codesports.session_start.v2","session_id":"01JQ8Z9K3M4N5P6Q7R8S9T1VWX","game":"texas-holdem","competitive_ruleset":{"key":"texas-holdem-nl-heads-up","revision":1},"seat":0,"player_id":"01JQ8Z9K3M4N5P6Q7R8S9TAAAA","table":[{"seat":0,"player_id":"01JQ8Z9K3M4N5P6Q7R8S9TAAAA"},{"seat":1,"player_id":"01JQ8Z9K3M4N5P6Q7R8S9TBBBB"}],"configuration":{"starting_stack":20000,"small_blind":50,"big_blind":100,"hand_cap":200},"action_timeout_millis":2000}\n',
);
const SESSION_END = Buffer.from(
  '{"schema":"codesports.session_end.v2","session_id":"01JQ8Z9K3M4N5P6Q7R8S9T1VWX","reason":"completed","standings":[{"seat":0,"player_id":"01JQ8Z9K3M4N5P6Q7R8S9TAAAA","final_stack":40000},{"seat":1,"player_id":"01JQ8Z9K3M4N5P6Q7R8S9TBBBB","final_stack":0}]}\n',
);

function runBot(input) {
  const completed = spawnSync(process.execPath, ['--', path.join(KIT, 'bot.js')], {
    input,
    timeout: 10000,
  });

  assert.equal(completed.error, undefined);

  return completed;
}

test('standalone bot completes a protocol handshake without the monorepo corpus', () => {
  const completed = runBot(Buffer.concat([SESSION_START, SESSION_END]));

  assert.equal(completed.status, 0);
  const lines = completed.stdout.toString('utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).schema, 'codesports.session_ready.v2');
});

test('standalone bot is silent when the controller never starts a session', () => {
  const completed = runBot(Buffer.alloc(0));

  assert.equal(completed.status, 0);
  assert.equal(completed.stdout.length, 0);
});

test('standalone bot refuses malformed input without polluting stdout', () => {
  const completed = runBot(Buffer.from('{"schema":\n'));

  assert.notEqual(completed.status, 0);
  assert.equal(completed.stdout.length, 0);
  assert.match(completed.stderr.toString('utf8'), /json\.syntax/);
});
