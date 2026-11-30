// Every balance number lives here. Change numbers, not code, while tuning.
export const CONFIG = {
  startChips: 1000,
  minBet: 50,
  maxBet: 250,
  rounds: 15,

  dealerHitsSoft17: true,
  blackjackPays: 1.5,

  // Dealer seat economics: the dealer keeps only a share of the table's profit
  // and eats only a share of its losses; the rest goes to / comes from the house.
  dealerProfitShare: 0.3,
  dealerLossShare: 0.6,

  // Per-card chance of a special card (rolled for every card dealt to a player).
  // joker and bloody can only appear in the first two cards. The dealer can only get picture_ace.
  special: {
    joker: 0.008,
    bloody: 0.02,
    goldenKing: 0.007,
    goldenQueen: 0.005,
    goldenJack: 0.005,
    greenKing: 0.005, // poisoned: drawing another card loses it
    blueQueen: 0.005, // crying: another 10-value card in the hand makes it vanish
    purpleJack: 0.005, // warrior: another 10-value card arriving in the hand vanishes instead
    pictureAce: 0.006,
  },
  bloodyMatchBoost: 0.1, // chance a hit matches the bloody card's rank
  jokerTableRange: [1, 5],

  // Sins: single-use. Chosen (1 of 2 random) at sinChoiceRound; at sinRerollRound everyone gets 1 random sin,
  // replacing whatever is left. A dealer keeps an unused sin until the seat changes.
  sinChoiceRound: 3,
  sinRerollRound: 13,
  slothLossShare: 0, // Tembellik refunds the whole bet (0 = free fold, 0.5 = old half-bet cost)
  greed: { win: 0.4, lose: 0.25 }, // Açgözlülük: extra share of the bet won / lost
  pride: { multiplier: 5 }, // Kibir: payout multiplier for a blackjack; anything else loses the bet

  // Dealer cheating and accusations
  cheat: {
    // expected number of players who get a private hint, per cheat kind
    // (Dikiz is nearly invisible; Sanatsever is noticed by about one player)
    // A cheat that was just used is locked until the dealer uses the other one (reset when the seat changes).
    hint: { peek: 0.4, artist: 1 },
    falseHintChance: 0.15, // chance one player gets a false hint when the dealer did not cheat
    catchPenalty: 40, // dealer pays this per correct accuser (and the accuser receives it)
    wrongAccusePenalty: 40,
    corruptAfter: 2, // consecutive uncaught cheating rounds before the dealer may escape by stabbing
  },
};

export function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over || {})) {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])) {
      out[k] = deepMerge(base[k] || {}, over[k]);
    } else {
      out[k] = over[k];
    }
  }
  return out;
}
