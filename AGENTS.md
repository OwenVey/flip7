# Flip 7 agent instructions

Use the [README](README.md) for setup, game rules, and deployment. Before exploring the game domain, follow [Domain docs](docs/agents/domain.md) and use the terms in [GLOSSARY.md](GLOSSARY.md).

## Code map

| When working on | Start here |
| --- | --- |
| Deck, scoring, round progression, and action cards | `src/game/cards.ts`, `src/game/engine.ts`, `src/game/action-card-resolution.ts` |
| Move permissions and whose move is next | `src/game/moves.ts` |
| Room identity, seats, presence, eviction, and clocks | `src/game/room.ts` (each Room step: plan, save, commit Seats, deliver, departures and request limits, behind the storage and connections ports), `src/game/room-admission.ts` (preflight, capacity, rejoin reservations, token resolution, and Seat/Spectator transitions), `src/game/room-plan.ts` (what one step changes and sends), `src/game/stored-room.ts`, `src/game/timers.ts`. Room tests drive `createRoom` with the memory adapters in `src/test/room-adapters.ts` |
| WebSocket messages and command validation | `src/game/protocol.ts`, `src/game/client-message.ts` |
| Cloudflare routing, WebSocket transport, and persistence | `worker/index.ts`, `worker/room.ts` (maps PartyServer callbacks onto the Room and adapts sockets to its connections port), `worker/room-store.ts` (Durable Object storage adapter), `cloudflare.config.ts` |
| Room creation and existence checks | `src/lib/room-functions.ts` |
| Browser identity, reconnects, and pending moves | `src/lib/room-connection.ts`, `src/lib/room-client.ts` |
| Lobby, table, and deal playback | `src/routes/room/[code].tsx`, `src/components/table.tsx`, `src/lib/room-table.ts` (feeds confirmed Room updates to Deal playback, the Table prompt and the Move alert; its tests cover them together), `src/lib/table-sheets.ts` (which sheet is open on small screens: Chat & Log or Scores), `src/lib/deal-playback.ts` (pacing), `src/lib/deal-beats.ts` (what each Room update shows, sounds and vibrates), `src/lib/deal-plan.ts` |
| Move alert and Chat & Log | `src/lib/move-alert.ts`, `src/lib/room-chat-log.ts` |
| What the action bar says and offers (Table prompt) | `src/lib/table-prompt.ts`, `src/components/action-bar.tsx` |
| Installable app (PWA): service worker, manifest, icons, offline page | `pwa.config.ts` (vite-plugin-pwa; icons and iOS startup images are generated from `src/assets/favicon.svg`), `public/offline.html` (self-contained; `src/styles/theme-color.test.ts` keeps its colors in step with the tokens), `src/document.tsx` (renders the generated links from `virtual:pwa-assets/head`, since there is no `index.html`), `src/lib/pwa-updates.tsx` (holds service worker updates while a Room is open; the route registers its hold with `holdUpdatesInRoom`), `src/lib/service-worker-updates.ts`, `src/lib/install-prompt.ts`, `src/lib/wake-lock.ts`, `src/lib/app-badge.ts`, `src/lib/home-shortcuts.ts` |
| Styles | `src/styles/index.css` imports the area files in cascade order. `src/styles/tokens.css` defines the shared tokens; a variable one area reads stays in that file. `src/app.css` holds only the layer order, `@layer ui-sdk, base, components;` |

## Room and game changes

- Before changing or reviewing game behavior, including move eligibility, eviction, reconnects, or deal playback, read [Flip 7 rules](docs/flip-7-rules.md) and check the affected rules and fixtures. For behavior changes, run `pnpm test src/game/rules-acceptance.test.ts` and the relevant engine, room, or UI tests. Update the spec and regression coverage when a rule intentionally changes.
- Keep the Worker authoritative. Put move eligibility in `src/game/moves.ts` so the engine and UI use the same rules. Keep Cloudflare storage, alarms, and sockets in the Worker adapter so room behavior can be exercised in Vitest.
- **Pre-launch: one current format.** The site hasn't launched, so no stored rooms, browser data or clients exist in an older shape. Change persisted room state (`GameState`, `StoredRoom`), browser storage and the wire protocol in place: make new fields required, set them in the constructors (`createGame`, `newStoredRoom`, `addPlayer`, `addBot`), and update every reader and fixture to the new shape. Leave out "saved before" fallbacks, `??` defaults for old data, migrations and tests of old shapes. Keep validating everything from the network or browser storage, so corrupt data is rejected or reset. The deployment-preservation groundwork (`format`, `PROTOCOL_VERSION`, unsupported-record handling, and ADR 0003) is already in place; keep the single-format rule for all other changes until launch.
- Preserve rejoining by token, pending-move confirmation after reconnecting, and presence across multiple seats. Use `toRoomView` to project what the browser can see.
- When changing a rule, check the in-game rules in `src/components/rules-dialog.tsx` and the README for descriptions that need updating.
- Keep only the style imports in `src/styles/index.css`. Rule order across the files in `src/styles/` is the cascade order, so add a rule to the file and position where it belongs.
- Put a rule that selects by element name alone (`h2`, `main > p a`) in `@layer base`, and one that selects ui-sdk parts by `data-slot` or `data-variant` alone in `@layer components`. Leave every rule that names a class unlayered, so it beats both layers whatever its specificity and needs no `[data-slot]` added to win. A broad unlayered rule such as "every button in `.table-header`" also beats the base button rule's variants, so give it `:where(:not([data-icon]))` and similar exclusions. `src/styles/stylesheets.test.ts` checks where each rule sits.
- Fonts come from the `@fontsource` packages through Fontless, configured in `fonts.config.ts`. Name a family only in the `--font-*` stacks in `src/styles/tokens.css`. Fontless adds its `@font-face` rules and metric fallbacks there, so don't write fallback families by hand. When a family is set in a new weight, add it to that family's `fallbackInstances`; if `--font-numeral` ever renders a new character, add it to `Big Shoulders Display Variable`'s `glyphs` list. `src/styles/stylesheets.test.ts` checks both entry files and the fallback weights.
- Use the `@custom-media` breakpoints in `src/styles/tokens.css` in every `@media`: `--sm` (40rem) and `--lg` (64rem) from Tailwind's scale, and `--short` (30rem tall). Combine them, as in `not (--sm)` or `(--lg) and (not (--short))`, and don't add a size. Lightning CSS resolves them, which `css.config.ts` sets up for the app and Browser Mode. `SHEET_TABLE_QUERY` in `src/components/table-common.ts` repeats `--sheet-table` for `matchMedia`. `src/styles/breakpoints.test.ts` checks all of this. For a component's own width, use a `@container` query.
- Take values from the tokens in `src/styles/tokens.css`, which is the only file with hex colors, `@custom-media` or `:root` variables: colors, `--text-*` for interface text, `--tracking-*`, `--leading-*`, and `--duration-*` for transitions. Use font weights 400, 600, 700 and 800 for Inter and 600 and 900 for numerals. Spacing follows Tailwind's steps: 0.125rem up to 1rem, then 0.25rem. Give a choreographed animation's timing a named local property. `src/styles/design-scale.test.ts` checks these.
- Keep the app and Worker TypeScript configurations separate. The Worker types are generated under `.cloudflare/types` by `pnpm typecheck`.

## Solid 2.0

Read the Solid 2.0 skill before writing or reviewing Solid code. Check unfamiliar APIs against `node_modules/solid-js/CHEATSHEET.md`.

- Read reactive props through `props` and pass values to components. Read signals in JSX or tracked computations, or use `untrack` for a deliberate one-time read.
- Use `createEffect(compute, apply)`, `onSettled` for setup and cleanup, and draft setters for stores. Write from event handlers, effect apply callbacks, `onSettled`, or actions.
- Use `solid-js` for reactive primitives and `@solidjs/web` for DOM APIs. In tests, use `flush()` before asserting on batched updates when needed.
- For a Solid diagnostic code, use the reactivity-diagnostics skill or the installed diagnostic reference named in the console footer. Use the agent-loops skill when you need to verify reactive behavior with a diagnostics capture.
- When a test asserts `expectNoDiagnostics`, capture with `captureScenario` from `src/test/diagnostics.ts`. It turns off HOT_SCOPE_TIME and WASTED_RECOMPUTE, which measure wall-clock time and fail on a busy machine.

## ui-sdk

Before using ui-sdk, follow the [ui-sdk skill](.agents/skills/ui-sdk/SKILL.md) and read `node_modules/@ui-sdk/solid/docs/llms.txt`. For new components, also look up the relevant heading in `core.md` and read `rendering.md` in the same directory.

Button-like parts share the base `:is(...)` rule in `@layer components` in `src/styles/controls.css`. Add the `data-slot` for any new trigger or close part to that rule. Use `data-variant` (`solid`, `destructive`), `data-tone="danger"` for a red paper button, and `data-size="sm"` for variations. Leave `data-variant` off for the default paper button. Keep sizing, padding, borders, and font in the shared rule.

## Verification

- Follow the [Ultracite code standards](.agents/skills/ultracite/references/code-standards.md), using the Solid conventions above for framework code. Use `pnpm check` (`vp check`: format, lint and type-aware checks) to verify and `pnpm exec vp check --fix <paths>` for targeted fixes.
- The toolchain is Vite+ (`vp`). `vite.config.ts` holds the Vite, Vitest (`test`), oxlint (`lint`), oxfmt (`fmt`) and pre-commit (`staged`) config; the lint and format blocks extend the Ultracite presets. Import test APIs from `vite-plus/test`, and Browser Mode's `page` and `userEvent` from `vite-plus/test/browser/context`, not `vite-plus/test/browser`, whose matcher types override jest-dom's.
- When adding, pruning, or debugging tests, follow the [test workflow](docs/agents/testing.md). Start with `pnpm test:agent <path>`.
- Run `pnpm typecheck` for TypeScript changes and `pnpm build` for changes that affect Worker setup, SSR, routing, or bundling.

## Project workflow

- **Issues and specs** follow the [GitHub issue tracker workflow](docs/agents/issue-tracker.md).
- **Triage** uses the [project label mapping](docs/agents/triage-labels.md).
