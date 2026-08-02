# RivalByte JavaScript starter kit

> **OFFICIAL TEMPLATE — READ ONLY**
>
> This repository is generated from the
> [RivalByte monorepo](https://github.com/SanderMuller/rivalbyte). Report issues and propose
> changes there. Repositories created with GitHub's **Use this template** action are yours to edit.

## Edit for free in the browser

1. Open your repository at `https://github.dev/OWNER/REPOSITORY`.
2. Change the strategy file called out below.
3. Commit and push the change from the Source Control view.
4. Return to RivalByte and validate that exact pushed commit or run a practice match.
5. Submit the exact commit only when its remote validation is ready.

`github.dev` is an editor: it has no terminal and cannot run this bot, its tests, or a practice
match. RivalByte runs those remotely. Commit and push before validating or submitting; browser
storage and uncommitted changes are invisible to RivalByte. Codespaces is optional and uses your
GitHub allowance or your organization's configured billing.

## Develop locally

1. Clone with GitHub Desktop on macOS or Windows, or use Git:
   `git clone https://github.com/OWNER/REPOSITORY.git`.
2. Open the cloned directory in desktop VS Code.
3. Run `bin/rivalbyte doctor` (Windows: `bin\rivalbyte.cmd doctor`).
4. Run `bin/rivalbyte test`, then `bin/rivalbyte match baseline` when the local
   `codesports` runner is installed.
5. Commit and push, then validate the exact commit on RivalByte.

The four `.vscode/tasks.json` tasks wrap those commands for desktop VS Code. They do not run in
`github.dev`. Local results are advisory; RivalByte's remote validation is authoritative.

A complete, legal Texas Hold'em bot in about 900 lines of plain Node.js, most of which is the
protocol. It targets the `javascript-22` runtime pack and uses **only Node built-ins** — there
is nothing to install and `npm install` is never part of running it.

**Spec:** CS-03 — Bot Protocol, Local Runner, and Starter Kits.

## The one rule

Stdout carries protocol lines and nothing else.

`console.log` writes to stdout. One `console.log` — a startup banner, a debug dump, even an
accidental bare newline from `print`-style output — is unsolicited output, and unsolicited
output forfeits the match immediately. It is the single most common way a starter kit loses.

Use `diagnostic()` in `bot.js`. It writes to stderr, which the controller collects for you and
shows in the run artifacts. Logging too much is not a foul: stderr is truncated to the newest
64 KiB and flagged, never penalised.

## Requirements

Node.js 22 (the version the `javascript-22` pack pins). Nothing else.

```bash
node --version   # v22.x
```

## Run the tests

```bash
cd starter-kits/texas-holdem/v1/javascript
npm test                        # or: node --test "test/*.test.js"
```

No network access is needed or used. Every case reads the shared fixture corpus at
`packages/protocol/fixtures` — the same bytes the Go, PHP and Python implementations are
judged against — so "the tests pass" means this kit agrees with them, not with itself.

Outside a checkout the corpus is not there, so each suite skips itself with that reason and
the run exits zero rather than failing on a missing file. If the kit lives somewhere other
than `<repo>/starter-kits/texas-holdem/v1/javascript`, point the tests at the corpus explicitly:

```bash
RIVALBYTE_PROTOCOL_FIXTURES=/path/to/packages/protocol/fixtures node --test "test/*.test.js"
```

## Play a match locally

The local runner spawns the bot exactly the way production does, so a match that works here
works there.

```bash
cd services/local-runner
go run ./cmd/codesports run \
  --game texas-holdem \
  --bot '["node","--","../../starter-kits/texas-holdem/v1/javascript/bot.js"]' \
  --bot '["node","--","../../starter-kits/texas-holdem/v1/javascript/bot.js"]' \
  --mirrored
```

`--bot` takes a JSON array of argv elements, or a plain whitespace-separated string. Neither
form is a shell: quotes, `$`, backticks and `;` are ordinary characters in a path. `--mirrored`
replays the same seed with the seats swapped, which is how you tell a strategy change from a
lucky deal. Artifacts land in `codesports-run/` — `series.json`, then per-game
`accepted-actions.jsonl`, `events.jsonl`, `diagnostics.jsonl` and `metrics.json`. Your stderr
is in `diagnostics.jsonl`.

Run `go run ./cmd/codesports run` with no arguments to see the rest of the flags (`--seed`,
`--hands`, `--action-timeout`, `--out`).

## What is where

| Path | What it is |
|---|---|
| `strategy.js` | **The file to rewrite.** A pure function from an observation to one action. |
| `bot.js` | The process: read stdin, hand each request to the strategy, write one response. |
| `lib/framing.js` | One message is one line, bounded before it is parsed. |
| `lib/json.js` | A strict JSON scanner. `JSON.parse` is not strict enough to be a protocol reader. |
| `lib/schemas.js` | The five wire messages, their transport bounds, and their shapes. |
| `lib/messages.js` | Decoding, the action-shape rule, and encoding a response. |
| `lib/session.js` | The **controller's** side, used by the tests and the parity harness. |
| `lib/stdio.js` | Blocking file-descriptor reads and writes. |
| `bot.json` | Participant submission manifest consumed by RivalByte. |
| `.rivalbyte-template.json` | Official template identity and compatible protocol majors. |
| `starter.json` | Internal conformance metadata used while publishing. |
| `parity-verdict.js` | Adapter that lets the cross-language parity harness call this parser. |

## Writing a strategy

`chooseAction(observation)` receives a complete participant-visible snapshot. Every value a
decision needs is restated at its current value on every request, so you never accumulate
state from increments and a bot that restarted mid-match could still act.

Two rules the engine will not forgive:

- Only name an action in `observation.legal_actions.kinds`.
- A `raise_to` amount is your **total** commitment for this betting round, not the increment,
  and it must be inside `[min_raise_to, max_raise_to]`. An out-of-range raise is illegal, never
  clamped — naming an absurd number is not a way to bet the maximum.

`amount` is present if and only if the action is `raise_to`. A `check` carrying an amount is as
broken as a raise without one.

`bot.js` checks the strategy's answer against the legal actions before anything reaches stdout.
If your strategy returns something illegal, you get a loud stderr line and a fold rather than a
forfeited match — but fix it; a fold is not a strategy.

## Metadata

`bot.json` is the participant-facing submission manifest. `starter.json` names the runtime
pack for publishing conformance, and `test/metadata.test.js` checks that claim against
`packages/source-intake/runtime-packs.json` rather than against a copy of it. The pack owns the
argv template; the only thing this kit contributes to the command line is the entrypoint path,
which is why the entrypoint has to carry an extension the pack accepts (`js`, `mjs` or `cjs`).

`package.json` exists only to pin the module system. Without it Node adopts whatever the nearest
package.json up the tree says, and the same `bot.js` would be CommonJS in a bundle and an ES
module inside this repository. It declares no dependencies and it never will.

## Cross-language parity

`parity-verdict.js` is the adapter contract from
`packages/protocol/parity/adapters.json`: given a recorded bot stdout, a session id and the
requests that were issued, it prints one line — `accept` or `reject <bot.failure_code>`. Every
decision comes from `lib/session.js`, so the harness compares this kit's real parser against Go,
PHP and Python on one corpus rather than comparing four adapters.

```bash
node -- starter-kits/texas-holdem/v1/javascript/parity-verdict.js \
  --stdout packages/protocol/fixtures/bot-protocol/sessions/clean-heads-up.stdout \
  --session-id 01JQ8Z9K3M4N5P6Q7R8S9T1VWX \
  --requests 1,2,3
```

## Known limits

The example strategy raises with a pair or two broadway cards and otherwise checks, calls
cheaply, or folds. It reads no board texture, no position, and no opponent behaviour. It is a
legal opponent and a starting point, not a poker player.
