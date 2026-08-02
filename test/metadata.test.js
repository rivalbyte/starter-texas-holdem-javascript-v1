'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test, describe } = require('node:test');

const { HAS_CORPUS, NO_CORPUS, FIXTURES, REPOSITORY, KIT } = require('./fixtures');

// The corpus is the repository's, not the kit's. Absent, every case here has nothing to run
// against, so the suite skips itself with the reason rather than throwing at require time.
if (!HAS_CORPUS) {
  test('the shared bot protocol corpus is not beside this kit', { skip: NO_CORPUS }, () => {});

  return;
}

const { SCHEMAS } = require('../lib/schemas');

/**
 * starter.json claims a runtime pack. This checks the claim against the registry that owns
 * it, so a kit cannot name a pack that was renamed, retired, or never existed — and cannot
 * ship an entrypoint the pack's argv template would refuse to run.
 */

const starter = JSON.parse(fs.readFileSync(path.join(KIT, 'starter.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8'));

const packs = JSON.parse(
  fs.readFileSync(path.join(REPOSITORY, 'packages', 'source-intake', 'runtime-packs.json'), 'utf8'),
);

const registry = JSON.parse(fs.readFileSync(path.join(FIXTURES, '..', 'schemas', 'registry.json'), 'utf8'));

describe('starter version metadata', () => {
  const pack = packs.packs.find((one) => one.reference === starter.runtime_pack);

  test('names a pack the registry offers', () => {
    assert.notEqual(pack, undefined, `no runtime pack [${starter.runtime_pack}]`);
    assert.equal(pack.status, 'available');
  });

  test('agrees with the pack about the language it targets', () => {
    assert.equal(starter.language, pack.language);
    assert.equal(starter.language_version, pack.language_version);
    assert.equal(pack.reference, `${pack.language}-${pack.language_version}`);
  });

  test('ships an entrypoint the pack accepts', () => {
    const extension = starter.entrypoint.split('.').pop();

    assert.ok(
      pack.entrypoint_extensions.includes(extension),
      `[${extension}] is not one of ${pack.entrypoint_extensions.join(', ')}`,
    );
    assert.ok(fs.existsSync(path.join(KIT, starter.entrypoint)));
  });

  test('the name the handshake announces is the name this file declares', () => {
    // bot.js hard-codes its client identity instead of requiring this file, so that a bundle
    // missing starter.json fails with a named diagnostic rather than a module-load stack
    // trace. That trade only holds while something keeps the two in step; this is it.
    const bot = spawnSync(process.execPath, ['--', path.join(KIT, 'bot.js')], {
      input: fs.readFileSync(path.join(FIXTURES, 'valid', 'session-start-v2-heads-up.json')),
      timeout: 10000,
    });

    const handshake = JSON.parse(bot.stdout.toString('utf8').split('\n')[0]);

    assert.equal(handshake.client.name, starter.name);
    assert.equal(handshake.client.version, starter.version);
  });

  test('depends on nothing', () => {
    assert.deepEqual(starter.dependencies, []);
    assert.equal(manifest.dependencies, undefined);
    assert.equal(manifest.devDependencies, undefined);
  });

  test('the transport bounds this kit carries still match the schema registry', () => {
    for (const [id, schema] of Object.entries(SCHEMAS)) {
      const row = registry.schemas.find((one) => one.id === id);

      assert.notEqual(row, undefined, `no registry row for [${id}]`);
      assert.equal(schema.maxBytes, row.max_bytes, `the bound for [${id}] has drifted`);
      assert.equal(row.status, 'active');
    }
  });
});
