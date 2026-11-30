export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SUITS = ['♠', '♥', '♦', '♣'];

// kind: normal | bloody | joker | golden_king | picture_ace
export function makeCard(rank, suit, kind = 'normal') {
  return { rank, suit, kind };
}

export function rankValue(rank) {
  if (rank === 'A') return 11;
  if (rank === 'J' || rank === 'Q' || rank === 'K') return 10;
  return Number(rank);
}

export function newDeck(rng) {
  const cards = [];
  for (const s of SUITS) for (const r of RANKS) cards.push(makeCard(r, s));
  return rng.shuffle(cards);
}
