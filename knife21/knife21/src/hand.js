import { rankValue } from './cards.js';

// All raw totals a set of cards can make (aces 1/11, picture ace 1/10/11, joker 0).
function rawTotals(cards) {
  let sums = new Set([0]);
  for (const c of cards) {
    let opts;
    if (c.kind === 'joker') opts = [0];
    else if (c.kind === 'picture_ace') opts = [1, 10, 11];
    else if (c.rank === 'A') opts = [1, 11];
    else opts = [rankValue(c.rank)];
    const next = new Set();
    for (const s of sums) for (const o of opts) next.add(s + o);
    sums = next;
  }
  return [...sums];
}

// hand = { cards, adj (joker-on-table reduction), limit (21, or 22 after joker-on-self) }
export function evaluate(hand) {
  const adj = hand.adj || 0;
  const limit = hand.limit || 21;
  const raws = rawTotals(hand.cards);
  const minRaw = Math.min(...raws);
  const opts = raws.map((raw) => ({ raw, eff: Math.max(0, raw - adj) }));
  const ok = opts.filter((o) => o.eff <= limit);
  let pick;
  let bust = false;
  if (ok.length) {
    pick = ok.reduce((a, b) => (b.eff > a.eff || (b.eff === a.eff && b.raw < a.raw) ? b : a));
  } else {
    pick = opts.reduce((a, b) => (b.eff < a.eff ? b : a));
    bust = true;
  }
  return {
    total: pick.eff,
    bust,
    soft: !bust && pick.raw > minRaw,
    natural: !hand.split && hand.cards.length === 2 && adj === 0 && pick.eff === 21,
    limit,
  };
}

// Single comparable score: bust < totals < natural blackjack.
export function score(ev) {
  if (ev.bust) return -1;
  return ev.natural ? 100 : ev.total;
}
