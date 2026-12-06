# Flip 7

![Flip 7 banner showing a fan of Number, Freeze, and Score Modifier cards on green felt](docs/readme-banner.jpg)

A multiplayer push-your-luck card game for **2–16 players**. Share a room link or code and join with a display name. No account is required.

**[Play Flip 7](https://flip7.owenvey.com/)** · [How to play](#how-to-play) · [Local development](#local-development) · [Deploy](#deploy-to-cloudflare)

## How to play

1. **Create a room** and share the invite link or room code.
2. **Join with a display name.** The host can start once two players have joined. Playing alone or short-handed? The host can **add bots** in the lobby. Bots count toward the 16-player limit and make their own moves after a short pause, or a shorter one if the host sets them to Fast.
3. **Set up the table.** In the lobby, the host picks the winning score (100, 200, or 300) and can **lock the room** to block new players and Spectators. Players already in the room can still rejoin. During a game, the host can still lock or unlock the room and change bot speed from **Settings** in the table header. The winning score only changes in the lobby.
4. **Hit or Stay.** Hit to draw another card, or Stay to bank your points and sit out the round. You need a card in front of you to Stay. Drawing a duplicate Number card makes you bust for zero points unless you have a Second Chance.

### Rounds and scoring

The dealer rotates each round and deals an opening card to each active player in order, starting on the dealer's left. Action cards interrupt the deal and resolve as soon as they appear. A player who already took cards from a Flip Three before their opening card chooses Hit or Stay instead. The round ends when everyone is out or a player **Flips 7** by collecting seven unique Number cards. A Flip 7 adds 15 bonus points and ends the round for everyone. Everyone who hasn't busted scores what they already have.

Add up your Number cards, apply the ×2 multiplier if you have it, then add any other Score Modifier points and the Flip 7 bonus. At the end of a round, the sole leader wins if they have at least the winning score: 200 points unless the host chose 100 or 300. Play continues on a tie for first. After a round, the host starts the next round. When the game ends, the host can **play again** with the same players and settings, or head back to the lobby to change them.

### Cards

When assigning **Freeze** or **Flip Three**, you can choose any eligible active player, including yourself.

- **Freeze** makes the receiving player bank their points and exit the round.
- **Flip Three** makes the receiving player take up to three cards in a row. A Freeze or Flip Three drawn during that sequence is held. If the player survives all three cards, they assign each held card in the order it was drawn. The cards then take effect in that order, after any effects already waiting. A held card whose target is no longer active is discarded.
- **Second Chance** saves you from the next duplicate Number card. Discard both cards and keep playing. If you already have a Second Chance, give the extra card to an active player without one, or discard it if nobody can take it.

When the deck runs out, the discard pile is shuffled into a new deck. Table cards stay out of the deck until round cleanup, even if a player leaves or is kicked. If the deck and the discard pile are both empty, the round ends and everyone who hasn't busted scores what they hold. The in-game **Rules** button has a quick reference.

<details>
<summary>See all 94 cards in the deck</summary>

| Cards                                            |     Count |
| ------------------------------------------------ | --------: |
| One 0, one 1, two 2s, and so on up to twelve 12s |        79 |
| Score Modifier cards +2, +4, +6, +8, +10, and ×2 |         6 |
| Freeze, Flip Three, and Second Chance            | 3 of each |
| **Total**                                        |    **94** |

</details>

### Watching a room

Open a room link or enter its code and choose **Watch without joining**. You can follow the table and scores, and read the chat, without a display name. Only players can send chat messages and react to them. A room can have up to 32 Spectators even when all 16 player slots are filled.

From the header, choose **Join** to take an available place or **Leave** to stop watching and return to the join screen. Before the game starts, a player can choose **Watch instead** and confirm to give up their seat and keep watching. It's unavailable when that would leave only bots at the table or when the Spectator limit is reached. If the host switches, another player takes over hosting. Join is unavailable while the table is full or locked. A locked room lets current Spectators keep watching, but blocks new watch connections, including after a refresh or disconnect. If all players go offline, Spectators can keep the room open while play pauses.

### Chat reactions

Use **Add reaction** or tap an existing emoji count on a message in **Chat & Log**. You can add one reaction per message. Pick a different emoji to replace yours, or pick the same one to remove it. Reactions don’t add unread messages or notifications.

When a player leaves or is kicked, their reactions disappear. Chat & Log drops its oldest entries and their reactions as it fills up. [Room resource limits](docs/room-resource-limits.md)

### Mobile haptics

On mobile browsers that support vibration, haptics are on by default. Feel taps on game controls, move alerts, and outcomes at your seat such as a bust, a Second Chance save, or a Flip 7. Open **Audio and haptics** to turn them off independently of sound. Your browser remembers the setting across rooms.

### Install as an app

Flip 7 installs to your home screen or desktop. On Android and desktop Chrome or Edge, choose **Install** under Play on the home page, or use the browser's install button. On iPhone and iPad, tap **Share**, then **Add to Home Screen**. The installed app opens full screen, keeps the screen awake during a game, and puts a dot on its icon when it's your move while you're in another app (where the system supports badges). Long-press the icon for **New room** and **Join room** shortcuts. Without a connection, it opens to an offline screen that reloads when you're back online.

### Rejoining and offline players

The browser remembers your display name and room identity. Refreshing or reopening the link in the same browser profile returns you to the same player while that player is still in the room. Use **Leave** to give up your place at any time, even mid-deal.

The host can tap another player's avatar, in the lobby's player list or at their seat during a game, to **remove** them or **make them host**. Only an online player can be made host. The host can also move for an offline player the game is waiting on. While someone else is online, the host role passes to a connected player after 20 seconds away. After a 30-second stall, the game makes the missing move automatically. Bots only play while at least one human player is online, and a room is deleted when the last person leaves a table of bots. A room expires after 24 hours of inactivity once no players or spectators are connected. Visitors who haven't joined or started watching don't keep it open, and their connection is refreshed after five minutes on the join screen. A room holds up to 48 Visitors and 144 connections in all; at either limit, it makes space by closing the longest-waiting Visitor. A validated token rejoin keeps its slot while the Seat is saved. If all 144 connections are already admitted, new connections see "This room is busy".

## Local development

Use Node.js 26.12+ on the 26.x line and pnpm (the exact version is pinned in [package.json](package.json)). Vite runs the Worker and its Durable Objects locally in workerd. Local development needs no Cloudflare credentials or environment variables.

```sh
pnpm install
pnpm dev
```

Open [localhost:3000](http://localhost:3000), create a room, and copy its link.

> **Test with two players.** Open a new tab directly at `http://localhost:3000/room/<code>?fresh`. The development-only `?fresh` flag stores the room identity per tab. Use a separate browser profile to test distinct players against a production build.

### Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Starts the local app and Worker |
| `pnpm test` | Runs the Node and jsdom suites once. Use `pnpm test --watch` for watch mode |
| `pnpm test:agent <path>` | Runs focused tests with compact failure output |
| `pnpm test:browser` | Runs native Chromium component tests. First run `pnpm exec playwright install --only-shell chromium` |
| `pnpm test:workers` | Runs SQLite GameRoom persistence and alarm tests in local workerd |
| `pnpm test:e2e` | Builds the app, plays a two-player Room in Chromium against the local Worker, and runs axe accessibility scans of open dialogs. Needs the same Chromium install |
| `pnpm check` | Checks formatting, lint and type-aware rules with Vite+ (`vp check`), using the Ultracite presets |
| `pnpm exec vp check --fix` | Applies format and lint fixes |
| `pnpm typecheck` | Regenerates Worker types and checks both TypeScript projects |
| `pnpm build` | Builds the client and Worker |
| `pnpm exec vp preview` | Previews the production build locally |

## Architecture

The app uses Solid 2.0, ui-sdk, and Vite. Cloudflare Workers serves the app and routes WebSockets to a SQLite-backed Durable Object for each room. The Durable Object owns room state, and the browser and Worker share the game rules. See [AGENTS.md](AGENTS.md) for the code map and [GLOSSARY.md](GLOSSARY.md) for game terminology.

## Deploy to Cloudflare

With access to a Cloudflare account, authenticate with the project's `cf` CLI, then build and deploy.

```sh
pnpm exec cf auth login
pnpm deploy
```

[cloudflare.config.ts](cloudflare.config.ts) defines the Worker and its `GAME_ROOM` binding. [pwa.config.ts](pwa.config.ts) configures the service worker, web app manifest, and the icons and iOS startup images generated from `src/assets/favicon.svg` at build time. The deployment script builds to `.cloudflare/output/v1` and deploys that prebuilt output.

## Contributing

Report bugs and propose changes in [GitHub Issues](https://github.com/OwenVey/flip7/issues). For player-facing bugs, include the steps to reproduce and what you expected to happen. Before opening a pull request, run `pnpm check`, `pnpm typecheck`, and the relevant commands in the [test workflow](docs/agents/testing.md). Installing dependencies also sets up the Vite+ pre-commit hook (`.vite-hooks/pre-commit`), which runs `vp staged` to format and fix staged files.

## License

Flip 7 is released under the [MIT License](LICENSE).
