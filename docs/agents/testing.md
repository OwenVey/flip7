# Test workflow

## Pick the lowest layer that can fail for the right reason

| Behavior | Test placement | Runtime |
| --- | --- | --- |
| Rules, room state, clocks, protocol, pure projections, Worker helpers and the storage adapter (against `worker/fake-room-storage.ts`), stylesheet guardrails | Colocated `*.test.ts` | Vitest (`node`) |
| Room creation, joining, WebSocket delivery, hydration and rejoining across real browsers; axe accessibility scans (`@axe-core/playwright`) of the app with a dialog or sheet open | `e2e/*.e2e.test.ts` | Playwright Test against the built app in local workerd, run only by `pnpm test:e2e` |

The end-to-end tests run the built app and Worker in local workerd with each player in its own browser context, so keep them few and leave rules and state logic to the Vitest suite. The deck is random there, so assert what every player can see (the log, the deck count, the scores) rather than a particular card.

Property tests in `src/game/rules-properties.test.ts` use fast-check with a fixed, low `numRuns`. When one fails, rerun it with the printed `{ seed, path }` passed to `assert`, then turn the shrunk counterexample into a scripted fixture in the rules acceptance or engine tests.

Assert a rule, a user-visible outcome, or a boundary contract. Use public commands and views for Room tests and controlled decks and clocks rather than sleeps or randomness. Prune an assertion if it only repeats another test at the same boundary.

## Reproduce and verify

1. Run `pnpm test --reporter=agent <path>` for compact failures, optionally with `-t '<test name>'`. `pnpm exec vp test list --filesOnly` lists every Vitest file without executing its body.
2. For an end-to-end test, install Chromium with `pnpm exec playwright install --only-shell chromium` (on Linux CI, add `--with-deps`), then run `pnpm test:e2e`. It builds the app and serves it with `vp preview` on port 4173, reusing a server already running there outside CI, and saves traces under `test-artifacts/e2e/`. Inspect traces with `pnpm exec playwright show-trace <trace.zip>`. Each player sends its own `cf-connecting-ip`, since Room creation is rate limited per address. Run `pnpm exec playwright test --repeat-each 20` after changing a flow, to catch timing that only fails on some deals.
3. For a regression, show the test fails on the old behavior, fix it, and rerun it.
4. Run `pnpm test` before handoff. For rules changes, also follow the acceptance checks in [AGENTS.md](../../AGENTS.md#room-and-game-changes). Report the commands run and what passed; distinguish a missing browser or sandbox permission from a behavioral failure.

The Vitest config lives in the `test` block of `vite.config.ts`, which `pnpm test` (`vp test`) runs directly in Node. The app plugins are skipped under Vitest, so no browser download, Worker, or dev server is needed for `pnpm test`. If a failure depends on order, reproduce with `--sequence.shuffle --sequence.seed <seed>` and fix the leaked state. For machine consumers that require structured output, use `pnpm test --reporter=json --outputFile=<path>` and keep the exit status.
