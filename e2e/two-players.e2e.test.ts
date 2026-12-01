import { expect, test } from "@playwright/test";
import type { Browser, Locator, Page } from "@playwright/test";

interface Player {
  name: string;
  page: Page;
}

const MAX_MOVES = 12;

const NEXT_ROUND = "next round";

const clientAddress = () => {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint8Array(2));

  return `198.18.${high}.${low}`;
};

const openBrowser = async (browser: Browser) => {
  // WARNING: Room creation is rate limited per cf-connecting-ip, so each player gets its own address or repeated runs hit the limit.
  const context = await browser.newContext({
    extraHTTPHeaders: { "cf-connecting-ip": clientAddress() },
  });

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

const startTwoPlayerGame = async (browser: Browser) => {
  const host: Player = { name: "Ada", page: await openBrowser(browser) };
  const guest: Player = { name: "Bo", page: await openBrowser(browser) };
  const roomUrl = await createRoom(host.page);

  await takeSeat(host.page, host.name);
  await guest.page.goto(roomUrl);
  await takeSeat(guest.page, guest.name);
  await expect(playerList(host.page)).toContainText(guest.name);
  await host.page.getByRole("button", { name: "Start game" }).click();

  return { guest, host, roomUrl };
};

const yourMove = (page: Page) =>
  page.getByRole("region", { name: "Your move" });

const gameLog = (page: Page) => page.getByRole("log", { name: "Chat & Log" });

const startNextRound = (page: Page) =>
  page.getByRole("button", { name: "Start next round" });

const waitForNextStep = async (host: Player, players: Player[]) => {
  let step = "";

  await expect
    .poll(async () => {
      for (const player of players) {
        // oxlint-disable-next-line no-await-in-loop -- check each page in turn until one is waited on
        if (await yourMove(player.page).isVisible()) {
          step = player.name;

          return step;
        }
      }

      step = (await startNextRound(host.page).isVisible()) ? NEXT_ROUND : "";

      return step;
    })
    .not.toBe("");

  return step;
};

const expectEveryLog = async (players: Player[], entry: RegExp) => {
  for (const player of players) {
    // oxlint-disable-next-line no-await-in-loop -- each page must show the same entry
    await expect(gameLog(player.page)).toContainText(entry);
  }
};

const moveControls = (page: Page) =>
  yourMove(page)
    .getByRole("button", { name: /^(?:Hit|Stay)/u })
    .or(
      page.getByRole("button", {
        name: /^(?:Freeze|Play Flip Three on|Give Second Chance to) /u,
      })
    );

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

interface Choice {
  label: (target: string) => string;
  entry: (receiver: string, self: boolean) => string;
}

const CHOICES: Choice[] = [
  {
    entry: (receiver, self) =>
      self ? `${receiver}\\s*froze themselves` : `${receiver}\\s*was frozen`,
    label: (target) => `Freeze ${target}`,
  },
  {
    entry: (receiver) => `${receiver}\\s*must flip three`,
    label: (target) => `Play Flip Three on ${target}`,
  },
  {
    entry: (receiver) => `${receiver}\\s*got Second Chance`,
    label: (target) => `Give Second Chance to ${target}`,
  },
];

const chooseTarget = async (
  mover: Player,
  other: Player,
  players: Player[]
) => {
  const targets = [
    { receiver: other.name, self: false, target: other.name },
    { receiver: mover.name, self: true, target: "yourself" },
  ];

  for (const { receiver, self, target } of targets) {
    for (const choice of CHOICES) {
      const button = mover.page.getByRole("button", {
        exact: true,
        name: choice.label(target),
      });

      // oxlint-disable-next-line no-await-in-loop -- try each offered choice in order
      if (await button.isVisible()) {
        // oxlint-disable-next-line no-await-in-loop -- try each offered choice in order
        await button.click();
        // oxlint-disable-next-line no-await-in-loop -- try each offered choice in order
        await expectEveryLog(
          players,
          new RegExp(choice.entry(receiver, self), "u")
        );

        return;
      }
    }
  }

  throw new Error(`${mover.name} was waited on with no Move offered.`);
};

test("a Move made by one player reaches both players", async ({ browser }) => {
  const { guest, host } = await startTwoPlayerGame(browser);
  const players = [host, guest];

  for (let move = 0; move < MAX_MOVES; move += 1) {
    // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
    const step = await waitForNextStep(host, players);

    if (step === NEXT_ROUND) {
      // oxlint-disable-next-line no-await-in-loop -- moves happen one after another
      await startNextRound(host.page).click();
      continue;
    }

    const mover = step === host.name ? host : guest;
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
      : chooseTarget(mover, other, players));
  }

  throw new Error(`No player could Stay within ${MAX_MOVES} moves.`);
});

test("a player who reopens the room rejoins their seat by token", async ({
  browser,
}) => {
  const { guest, roomUrl } = await startTwoPlayerGame(browser);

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
