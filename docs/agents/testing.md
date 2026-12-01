# Test workflow

## Pick the lowest layer that can fail for the right reason

| Behavior | Test placement | Runtime |
| --- | --- | --- |
| Rules, room state, clocks, protocol, pure projections, Worker helpers | Colocated `*.test.ts` | `node` project |
| Solid client reactivity, browser-client logic, route or component behavior, agent actions | Colocated `*.dom.test.ts` or `*.test.tsx` | `dom` project: jsdom and Solid Testing Library |
| Native focus, input, layout, or a browser API jsdom would have to fake | Colocated `*.browser.test.ts` or `*.browser.test.tsx` | `browser` project: headless Chromium, run only by `pnpm test:browser` |

Browser Mode mounts a component. It does not start the Flip 7 Worker or test room admission, WebSocket delivery, or hydration end to end.

Property tests in `src/game/rules-properties.test.ts` use fast-check with a fixed, low `numRuns`. When one fails, rerun it with the printed `{ seed, path }` passed to `assert`, then turn the shrunk counterexample into a scripted fixture in the rules acceptance or engine tests.

Assert a rule, a user-visible outcome, or a boundary contract. Use public commands and views for Room tests, role/name queries for UI, and `createAgent().act` when the contract is agent operation. Use controlled decks and clocks rather than sleeps or randomness. Keep DOM stubs out of Browser Mode. Prune an assertion if it only repeats another test at the same boundary or freezes incidental wording or markup. Preserve any unique failure it detects at the owning layer.

## Reproduce and verify

1. Run `pnpm test:agent <path>` for compact failures, optionally with `-t '<test name>'`. `pnpm test:agent --project node` and `--project dom` run one project. `pnpm exec vitest list --filesOnly` lists every test file, including the browser ones, without executing their bodies.
2. For a browser test, install its binary with `pnpm exec playwright install --only-shell chromium`, then run `pnpm test:browser --reporter=agent <path>`. On Linux CI, add `--with-deps` to the install command. Browser Mode needs loopback access. No browser download, Worker, or dev server is needed for the fast suite.
3. For a regression, show the test fails on the old behavior, fix it, and rerun it. Run both affected layers for shared changes. Browser failures save evidence under `test-artifacts/browser/`; inspect the trace with `pnpm exec playwright show-trace <trace.zip>`.
4. Run `pnpm test --run` before handoff. For rules changes, also follow the acceptance checks in [AGENTS.md](../../AGENTS.md#room-and-game-changes). Report the commands run and what passed; distinguish a missing browser or sandbox permission from a behavioral failure.

All three projects live in `vitest.config.ts`. `pnpm test` and `pnpm test:agent` skip the `browser` project with `--project=!browser`, while a bare `pnpm exec vitest` runs all three and needs Chromium. Keep test files isolated and retries off. `vitest.config.ts` sets `isolate: true` and the `dom` project's `pool: "forks"` on purpose, which also silences Vitest's speed hints: `vmThreads` broke ui-sdk, and a fresh jsdom per file is the cost of isolation, so don't switch to `isolate: false` to save time. If a failure depends on order, reproduce with `--sequence.shuffle --sequence.seed <seed>` and fix the leaked state. For machine consumers that require structured output, use `pnpm test --run --reporter=json --outputFile=<path>` and keep the exit status.
