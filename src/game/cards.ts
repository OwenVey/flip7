export interface NumberCard {
  id: number;
  kind: "number";
  value: number;
}

export type ScoreModifierCard =
  | { id: number; kind: "modifier"; value: number }
  | { id: number; kind: "double" };

/** The action cards a Flip Three can set aside. */
export const HELD_ACTION_KINDS = ["freeze", "flipThree"] as const;

export type HeldActionKind = (typeof HELD_ACTION_KINDS)[number];

export type HeldActionCard = {
  [Kind in HeldActionKind]: { id: number; kind: Kind };
}[HeldActionKind];

export type ActionCard = HeldActionCard | { id: number; kind: "secondChance" };

export type Card = NumberCard | ScoreModifierCard | ActionCard;

export type CardKind = Card["kind"];

type WithoutId<C> = C extends Card ? Omit<C, "id"> : never;

type CardSpec = WithoutId<Card>;

export const HIGHEST_NUMBER = 12;
export const ADDITIVE_MODIFIER_VALUES = [2, 4, 6, 8, 10] as const;
const COPIES_OF_EACH_ACTION = 3;
export const FLIP_SEVEN_COUNT = 7;
export const FLIP_SEVEN_BONUS = 15;

export const buildDeck = () => {
  const deck: Card[] = [{ id: 0, kind: "number", value: 0 }];

  const add = (card: CardSpec) => {
    deck.push({ ...card, id: deck.length });
  };

  for (let value = 1; value <= HIGHEST_NUMBER; value += 1) {
    for (let copy = 0; copy < value; copy += 1) {
      add({ kind: "number", value });
    }
  }

  for (const value of ADDITIVE_MODIFIER_VALUES) {
    add({ kind: "modifier", value });
  }

  add({ kind: "double" });

  for (let copy = 0; copy < COPIES_OF_EACH_ACTION; copy += 1) {
    add({ kind: "freeze" });
    add({ kind: "flipThree" });
    add({ kind: "secondChance" });
  }

  return deck;
};

export type Random = () => number;

export const shuffle = (cards: readonly Card[], random: Random) => {
  const result = [...cards];

  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = result[i];
    const picked = result[j];

    if (current === undefined || picked === undefined) {
      throw new Error("Cannot shuffle a missing card.");
    }

    result[i] = picked;
    result[j] = current;
  }

  return result;
};

export const isActionCard = (card: Card): card is ActionCard =>
  card.kind === "freeze" ||
  card.kind === "flipThree" ||
  card.kind === "secondChance";

const heldActionKinds: ReadonlySet<CardKind> = new Set(HELD_ACTION_KINDS);

/** True for the action cards a Flip Three sets aside. */
export const isHeldActionCard = (card: Card): card is HeldActionCard =>
  heldActionKinds.has(card.kind);

export const isScoreModifierCard = (card: Card): card is ScoreModifierCard =>
  card.kind === "modifier" || card.kind === "double";

export const uniqueNumberValues = (cards: readonly Card[]) => {
  const values = new Set<number>();

  for (const card of cards) {
    if (card.kind === "number") {
      values.add(card.value);
    }
  }

  return values;
};

export const countUniqueNumberCards = (cards: readonly Card[]) =>
  uniqueNumberValues(cards).size;

export const calculateRoundScore = (cards: readonly Card[]) => {
  const numbers = new Set<number>();
  let numberCardPoints = 0;
  let modifierPoints = 0;
  let hasMultiplier = false;

  for (const card of cards) {
    if (card.kind === "number") {
      numbers.add(card.value);
      numberCardPoints += card.value;
    } else if (card.kind === "modifier") {
      modifierPoints += card.value;
    } else if (card.kind === "double") {
      hasMultiplier = true;
    }
  }

  const earnedFlipSevenBonus = numbers.size >= FLIP_SEVEN_COUNT;

  const total =
    numberCardPoints * (hasMultiplier ? 2 : 1) +
    modifierPoints +
    (earnedFlipSevenBonus ? FLIP_SEVEN_BONUS : 0);

  return {
    doubled: hasMultiplier,
    flipSeven: earnedFlipSevenBonus,
    modifiers: modifierPoints,
    numbers: numberCardPoints,
    total,
  };
};

/**
 * How a player's round score adds up. `numbers` is the Number subtotal before
 * ×2, `modifiers` is the additive Score Modifier subtotal, and `flipSeven`
 * indicates whether the player earned the Flip 7 bonus.
 */
export type RoundScore = ReturnType<typeof calculateRoundScore>;

const KIND_LABELS = {
  modifier: "Score Modifier card",
  double: "×2",
  flipThree: "Flip Three",
  freeze: "Freeze",
  number: "Number card",
  secondChance: "Second Chance",
} as const satisfies Record<CardKind, string>;

export const cardLabel = (card: Card) => {
  if (card.kind === "number") {
    return String(card.value);
  }

  if (card.kind === "modifier") {
    return `+${card.value}`;
  }

  return KIND_LABELS[card.kind];
};
