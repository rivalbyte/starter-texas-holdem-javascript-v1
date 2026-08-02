'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * The shared corpus at packages/protocol/fixtures is the ruling document.
 *
 * These tests read it and never write it. A test that compared this kit's output to this
 * kit's own expectation would prove only that the kit is self-consistent, which is exactly
 * the failure the cross-language corpus exists to end.
 *
 * RIVALBYTE_PROTOCOL_FIXTURES exists for a checkout where the kit is not sitting at its
 * usual depth below the repository root (a git worktree, a vendored copy). It is an
 * override, not the normal path.
 */
function findFixtures() {
  if (process.env.RIVALBYTE_PROTOCOL_FIXTURES) {
    return path.resolve(process.env.RIVALBYTE_PROTOCOL_FIXTURES);
  }

  let candidate = path.resolve(__dirname);

  while (path.dirname(candidate) !== candidate) {
    const fixtures = path.join(candidate, 'packages', 'protocol', 'fixtures');

    if (fs.existsSync(path.join(fixtures, 'bot-protocol', 'manifest.json'))) {
      return fixtures;
    }

    candidate = path.dirname(candidate);
  }

  return path.resolve(__dirname, '..', '..', '..', '..', '..', 'packages', 'protocol', 'fixtures');
}

const FIXTURES = findFixtures();

const REPOSITORY = path.resolve(FIXTURES, '..', '..', '..');

const KIT = path.resolve(__dirname, '..');

/**
 * Whether the shared corpus is reachable from here.
 *
 * A participant downloads this kit as a directory rather than as a checkout, so the corpus
 * can legitimately be absent. Every suite below skips itself with the reason stated instead
 * of throwing ENOENT at require time — a suite that cannot start tells its reader nothing.
 */
const HAS_CORPUS = fs.existsSync(path.join(FIXTURES, 'bot-protocol', 'manifest.json'));

const NO_CORPUS =
  'packages/protocol/fixtures is not above this kit. Set RIVALBYTE_PROTOCOL_FIXTURES to run the corpus-driven cases.';

function bytes(...parts) {
  return fs.readFileSync(path.join(FIXTURES, ...parts));
}

function json(...parts) {
  return JSON.parse(bytes(...parts).toString('utf8'));
}

const botProtocolManifest = () => json('bot-protocol', 'manifest.json');

const handshake = () => bytes('valid', 'session-ready-v2-minimal.json');

module.exports = {
  FIXTURES,
  REPOSITORY,
  KIT,
  HAS_CORPUS,
  NO_CORPUS,
  bytes,
  json,
  botProtocolManifest,
  handshake,
};
