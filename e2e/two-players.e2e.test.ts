import { expect, test as base } from "@playwright/test";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";

interface Player {
  name: string;
  page: Page;
}

interface TwoPlayerGame {
  guest: Player;
  host: Player;
  roomUrl: string;
}

type NextStep = { kind: "next-round" } | { kind: "move"; mover: Player };

const MAX_MOVES = 12;

const clientAddress = () => {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint8Array(2));

  return `198.18.${high}.${low}`;
};

const openBrowser = async (browser: Browser, contexts: BrowserContext[]) => {
  // WARNING: Room creation is rate limited per cf-connecting-ip, so each player gets its own address or repeated runs hit the limit.
  const context = await browser.newContext({
    extraHTTPHeaders: { "cf-connecting-ip": clientAddress() },
  });

  contexts.push(context);

  return await context.newPage();
};

const createRoom = async (page: Page) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Create room" }).click();
  await page.waitForURL(/\/room\/[A-Z0-9]+$/u);

  return page.url();
};

const playerList = (page: Page) => page.getByRole("list", { name: "Players" });

const takeSeat = async (page: Page, name: string) => {
  await page.getByRole("textbox", { name: "Your name" }).fill(name);
  await page.getByRole("button", { name: "Join room" }).click();
  await expect(playerList(page)).toContainText(name);
};

const startTwoPlayerGame = async (
  browser: Browser,
  contexts: BrowserContext[]
) => {
  const host: Player = {
    name: "Ada",
    page: await openBrowser(browser, contexts),
  };

  const guest: Player = {
    name: "Bo",
    page: await openBrowser(browser, contexts),
  };

  const roomUrl = await createRoom(host.page);

  await takeSeat(host.page, host.name);
  await guest.page.goto(roomUrl);
  await takeSeat(guest.page, guest.name);
  await expect(playerList(host.page)).toContainText(guest.name);
  await host.page.getByRole("button", { name: "Start game" }).click();

  return { guest, host, roomUrl };
};

const test = base.extend<{ game: TwoPlayerGame }>({
  game: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];

    try {
      await use(await startTwoPlayerGame(browser, contexts));
    } finally {
      await Promise.all(
        contexts.map(async (context) => {
          await context.close();
        })
      );
    }
  },
});

const yourMove = (page: Page) =>
  page.getByRole("region", { name: "Your move" });

const gameLog = (page: Page) => page.getByRole("log", { name: "Chat & Log" });

const startNextRound = (page: Page) =>
  page.getByRole("button", { name: "Start next round" });

const waitForNextStep = async (host: Player, players: Player[]) => {
  let step: NextStep | undefined;

  await expect
    .poll(async () => {
      for (const player of players) {
        // oxlint-disable-next-line no-await-in-loop -- check each page in turn until one is waited on
        if (await yourMove(player.page).isVisible()) {
          step = { kind: "move", mover: player };

          return true;
        }
      }

      if (await startNextRound(host.page).isVisible()) {
        step = { kind: "next-round" };

        return true;
      }

      return false;
    })
    .toBe(true);

  if (!step) {
    throw new Error("Expected a Move or next-round prompt.");
  }

  return step;
};

const expectEveryLog = async (players: Player[], entry: RegExp) => {
  for (const player of players) {
    // oxlint-disable-next-line no-await-in-loop -- each page must show the same entry
    await expect(gameLog(player.page)).toContainText(entry);
  }
};

interface Choice {
  card?: "Freeze" | "Flip Three";
  prefix: string;
  effect: (receiver: string, self: boolean) => string;
}

const CHOICES: Choice[] = [
  {
    card: "Freeze",
    effect: (receiver, self) =>
      self ? `${receiver}\\s*froze themselves` : `${receiver}\\s*was frozen`,
    prefix: "Freeze",
  },
  {
    card: "Flip Three",
    effect: (receiver) => `${receiver}\\s*must flip three`,
    prefix: "Play Flip Three on",
  },
  {
    effect: (receiver) => `${receiver}\\s*got Second Chance`,
    prefix: "Give Second Chance to",
  },
];

const CHOICE_BUTTON_PATTERN = new RegExp(
  `^(?:${CHOICES.map((choice) => choice.prefix).join("|")}) `,
  "u"
);

const moveControls = (page: Page) =>
  yourMove(page)
    .getByRole("button", { name: /^(?:Hit|Stay)/u })
    .or(page.getByRole("button", { name: CHOICE_BUTTON_PATTERN }));

const DECK_COUNT = /(?<count>\d+)\s*cards? left in the deck/u;

const cardsLeft = async (page: Page) => {
  const status = await page
    .getByRole("region", { name: /^(?:Your move|Game status)$/u })
    .textContent();

  return Number(DECK_COUNT.exec(status ?? "")?.groups?.count ?? Number.NaN);
};

const hitAndWait = async (hit: Locator, players: Player[]) => {
  const before = await Promise.all(
    players.map(async (player) => await cardsLeft(player.page))
  );

  await hit.click();

  for (const [index, player] of players.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each page must show the card the Hit drew
    await expect
      .poll(async () => await cardsLeft(player.page))
      .toBeLessThan(before[index] ?? Number.NaN);
  }
};

const chooseAndWait = async (
  button: Locator,
  players: Player[],
  entry: RegExp
) => {
  const matchingEntries = players.map((player) =>
    gameLog(player.page).getByRole("listitem").filter({ hasText: entry })
  );

  const before = await Promise.all(
    matchingEntries.map(async (row) => await row.count())
  );

  await button.click();

  for (const [index, row] of matchingEntries.entries()) {
    // oxlint-disable-next-line no-await-in-loop -- both players must see a new log entry
    await expect
      .poll(async () => await row.count())
      .toBeGreaterThan(before[index] ?? 0);
  }
};

const chooseTarget = async (mover: Player, other: Player) => {
  const players = [mover, other];

  const targets = [
    { receiver: other.name, self: false, target: other.name },
    { receiver: mover.name, self: true, target: "yourself" },
  ];

  for (const { receiver, self, target } of targets) {
    for (const choice of CHOICES) {
      const button = mover.page.getByRole("button", {
        exact: true,
        name: `${choice.prefix} ${target}`,
      });

      // oxlint-disable-next-line no-await-in-loop -- try each offered choice in order
      if (await button.isVisible()) {
        const effect = choice.effect(receiver, self);
        const recipient = self ? "themselves" : receiver;

        const entry = choice.card
          ? `(?:${effect}|${mover.name}\\s*assigned ${choice.card}\\s*to\\s*${recipient})`
          : effect;

        // oxlint-disable-next-line no-await-in-loop -- try each offered choice in order
        await chooseAndWait(button, players, new RegExp(entry, "u"));

        return;
      }
    }
  }

  throw new Error(`${mover.name} was waited on with no Move offered.`);
};

test("a Move made by one player reaches both players", async ({ game }) => {
  const { guest, host } = game;
  const players = [host, guest];

  for (let move = 0; move < MAX_MOVES; move += 1) {
    // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
    const step = await waitForNextStep(host, players);

    if (step.kind === "next-round") {
      // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
      await startNextRound(host.page).click();
      continue;
    }

    const { mover } = step;
    const other = mover === host ? guest : host;
    const stay = yourMove(mover.page).getByRole("button", { name: /^Stay/u });

    const hit = yourMove(mover.page).getByRole("button", {
      exact: true,
      name: "Hit",
    });

    // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
    await expect(moveControls(mover.page).first()).toBeVisible();

    // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
    if (await stay.isVisible()) {
      // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
      await stay.click();
      // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
      await expectEveryLog(players, new RegExp(`${mover.name}\\s*stayed`, "u"));

      return;
    }

    // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
    await ((await hit.isVisible())
      ? hitAndWait(hit, players)
      : chooseTarget(mover, other));
  }

  throw new Error(`No player could Stay within ${MAX_MOVES} moves.`);
});

test("a player who reopens the Room rejoins by token", async ({ game }) => {
  const { guest, roomUrl } = game;

  const ownRow = (page: Page) =>
    page.getByRole("rowheader", { name: `${guest.name} (You)` });

  await expect(ownRow(guest.page)).toBeVisible();

  const context = guest.page.context();

  await guest.page.close();

  const reopened = await context.newPage();

  await reopened.goto(roomUrl);

  await expect(ownRow(reopened)).toBeVisible();
  await expect(
    reopened.getByRole("heading", { name: "Take a seat" })
  ).toBeHidden();
});
