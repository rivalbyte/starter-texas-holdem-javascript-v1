'use strict';

const fs = require('node:fs');

/**
 * Blocking, synchronous file-descriptor I/O.
 *
 * A bot answers exactly one outstanding request at a time and has nothing to do between
 * requests, so there is no concurrency here to model. Synchronous reads keep the whole kit
 * a straight line a beginner can follow, and — more importantly — keep the framing bound
 * honest: the reader asks for a bounded number of bytes and gets exactly those, with no
 * stream implementation buffering an unbounded amount behind its back.
 */

const READ_CHUNK = 65536;
const IDLE = new Int32Array(new SharedArrayBuffer(4));

/** Sleep without a timer, because a timer would need the event loop this code never enters. */
function pause() {
  Atomics.wait(IDLE, 0, 0, 1);
}

/** A byte source over a file descriptor, shaped for LineReader. */
function readFrom(fd) {
  const scratch = Buffer.allocUnsafe(READ_CHUNK);

  return {
    read(count) {
      const wanted = Math.min(count, scratch.length);

      for (;;) {
        try {
          const read = fs.readSync(fd, scratch, 0, wanted, null);

          return Buffer.from(scratch.subarray(0, read));
        } catch (error) {
          if (error.code === 'EAGAIN') {
            // A pipe left in non-blocking mode by whatever spawned this process. Waiting is
            // correct: an empty buffer here would be read as end of stream and the bot
            // would exit in the middle of a match.
            pause();

            continue;
          }

          if (error.code === 'EOF') {
            return Buffer.alloc(0);
          }

          throw error;
        }
      }
    },
  };
}

/** Write every byte, or throw. A partial write of a protocol line is a malformed line. */
function writeAll(fd, bytes) {
  let written = 0;

  while (written < bytes.length) {
    try {
      written += fs.writeSync(fd, bytes, written, bytes.length - written);
    } catch (error) {
      if (error.code === 'EAGAIN') {
        pause();

        continue;
      }

      throw error;
    }
  }
}

module.exports = { readFrom, writeAll };
