import { evaluate } from './hand.js';

// Simple heuristic bots. They exist to stress-test balance, not to play perfectly.
// Every decision uses only what a human would see in that phase (the view object).

const TRAITS = {
  // balanced, textbook-ish play
  steady: {
    standVs: 6, // stands on 12-16 when dealer upcard <= this
    betLevel: 0.4, // 0..1 inside [minBet, maxBet]
    sinRate: 0.5,
    cheatKind: 'mixed',
    cheatRate: 0.6,
    accuseOnHint: 0.7,
    paranoia: 0.03,
    stab: 'leader',
    jokerTable: 0.5,
  },
  // takes risks: bigger bets, cheats more, hits more
  bold: {
    standVs: 4,
    betLevel: 0.75,
    sinRate: 0.8,
    cheatKind: 'artist',
    cheatRate: 0.9,
    accuseOnHint: 0.6,
    paranoia: 0.02,
    stab: 'leader',
    jokerTable: 0.7,
  },
  // careful, suspicious, holds grudges
  vengeful: {
    standVs: 7,
    betLevel: 0.25,
    sinRate: 0.35,
    cheatKind: 'peek',
    cheatRate: 0.35,
    accuseOnHint: 0.9,
    paranoia: 0.08,
    stab: 'revenge',
    jokerTable: 0.4,
  },
};

export const BOT_TYPES = Object.keys(TRAITS);

export function makeBot(type = 'steady') {
  const t = TRAITS[type];
  if (!t) throw new Error(`unknown bot type: ${type}`);

  const rivals = (v) => v.players.filter((q) => !q.isDealer && q.id !== v.me.id && q.status === 'playing' && !q.untouchable);
  const leader = (list) => list.slice().sort((a, b) => b.chips - a.chips)[0];

  return {
    type,

    chooseSin(options, { rng }) {
      return rng.pick(options);
    },

    bet(v) {
      const { minBet, maxBet } = v.cfg;
      const ranked = v.players.filter((q) => !q.isDealer).sort((a, b) => b.chips - a.chips);
      const myRank = ranked.findIndex((q) => q.id === v.me.id);
      let level = t.betLevel;
      if (myRank === ranked.length - 1) level += 0.2; // trailing: push
      if (myRank === 0) level -= 0.15; // leading: protect
      level = Math.max(0, Math.min(1, level));
      const raw = minBet + (maxBet - minBet) * level;
      return Math.round(raw / 25) * 25;
    },

    bloody(v) {
      const e = v.me.ev;
      if (type === 'vengeful' && e.total <= 12 && v.rng.chance(0.5)) return 'forfeit';
      return 'raise';
    },

    joker(v) {
      return v.rng.chance(t.jokerTable) ? 'table' : 'self';
    },

    hidden(v) {
      if (!v.me.sinReady) return null;
      const deadline = v.round >= v.cfg.sinRerollRound ? v.rounds : v.cfg.sinRerollRound - 1; // unused sins get replaced / game ends
      if (!(v.round >= deadline - 1) && !v.rng.chance(t.sinRate)) return null;
      const e = v.me.ev;
      const targets = rivals(v);
      switch (v.me.sin) {
        case 'lust': {
          if (!targets.length) return null;
          const tgt = v.rng.chance(0.6) ? leader(targets) : v.rng.pick(targets);
          return { use: true, target: tgt.id };
        }
        case 'envy': {
          if (!targets.length || e.total > 12) return null;
          return { use: true, target: v.rng.pick(targets).id };
        }
        case 'wrath': {
          if (!targets.length || e.total < (type === 'bold' ? 16 : 18)) return null;
          const tgt = targets.slice().sort((a, b) => b.bet - a.bet)[0];
          return { use: true, target: tgt.id };
        }
        case 'sloth':
          return e.total <= 14 ? { use: true } : null; // free fold: bin a bad hand
        case 'greed':
          return e.total >= 17 ? { use: true } : null; // only worth it behind a strong hand
        default:
          return null;
      }
    },

    slothCounter(v) {
      return true; // Tembellik refunds the bet: always a free way out of a duel
    },

    // Kibir is declared before the bet: a late, desperate swing for whoever is behind
    pride(v) {
      const deadline = v.round >= v.cfg.sinRerollRound ? v.rounds : v.cfg.sinRerollRound - 1;
      if (v.round < deadline - 2) return false;
      const ranked = v.players.filter((q) => !q.isDealer).sort((a, b) => b.chips - a.chips);
      const myRank = ranked.findIndex((q) => q.id === v.me.id);
      if (myRank < ranked.length - 2) return false;
      return v.rng.chance(type === 'bold' ? 0.8 : 0.5);
    },

    // Oburluk: take the candidate that gets closest to the limit without busting
    pickCard(v) {
      const cards = v.me.cards.filter((c) => c.kind !== 'hidden');
      const limit = v.me.ev.limit;
      const adj = Math.max(0, evaluate({ cards, adj: 0, limit }).total - v.me.ev.total);
      let best = 0;
      let bestScore = -Infinity;
      v.candidates.forEach((c, i) => {
        const e = evaluate({ cards: [...cards, c], adj, limit });
        const sc = e.bust ? -100 + e.total : e.total;
        if (sc > bestScore) { bestScore = sc; best = i; }
      });
      return best;
    },

    act(v) {
      const e = v.me.ev;
      const d = v.dealerUpValue;
      const limit = e.limit;
      // a Kibir player cannot see one of its cards: assume it is worth about 7
      const total = v.me.pride ? e.total + 7 : e.total;
      const cards = v.me.cards;
      const val = (c) => (c.rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank));

      if (v.canSplit) {
        const pair = cards[0].rank === cards[1].rank;
        if (pair && (cards[0].rank === 'A' || cards[0].rank === '8')) return 'split';
        // Altın kız lets any two cards split: a poor 12-16 gets two fresh starts
        if (!pair && !e.soft && e.total >= 12 && e.total <= 16 && v.rng.chance(0.5)) return 'split';
      }
      if (v.canJack && !e.soft && e.total <= 13) {
        const jackIdx = cards.findIndex((c) => c.kind === 'golden_jack');
        const other = cards[jackIdx === 0 ? 1 : 0];
        if (other && val(other) <= 6) return 'jack'; // swap out a small neighbour for a random card
      }
      if (v.canGluttony && !e.soft && e.total >= 12 && e.total <= 16 && d >= 7) return 'gluttony';
      if (v.canDouble && !e.soft && limit === 21) {
        if (e.total === 11) return 'double';
        if (e.total === 10 && d <= 9) return 'double';
        if (type === 'bold' && e.total === 9 && d <= 6) return 'double';
      }
      if (e.soft && !v.me.pride) {
        if (e.total <= 17) return 'hit';
        if (e.total === 18 && d >= 9) return 'hit';
        return 'stand';
      }
      if (total <= 11) return 'hit';
      if (total >= 17) return limit === 22 && total === 17 && d >= 9 ? 'hit' : 'stand';
      return d <= t.standVs ? 'stand' : 'hit';
    },

    cheat(v) {
      // the dealer sees own two cards; cheating only helps a hand that must still draw.
      // A cheat that was just used is locked (v.available), so the dealer alternates.
      const e = v.me.ev;
      if (e.total >= 17) return false;
      if (!v.rng.chance(t.cheatRate)) return false;
      const up = v.dealerUpValue; // the dealer's face-up card
      const prefer =
        t.cheatKind === 'peek' ? ['peek', 'artist'] : t.cheatKind === 'artist' ? ['artist', 'peek'] : up >= 7 ? ['artist', 'peek'] : ['peek', 'artist'];
      for (const k of prefer) {
        if (!v.available.includes(k)) continue;
        if (k === 'artist' && up < 7) continue; // a face card only helps behind a 7+
        return k;
      }
      return false;
    },

    accuse(v) {
      return v.rng.chance(v.hint ? t.accuseOnHint : t.paranoia);
    },

    stab(v, candidates) {
      const list = v.players.filter((q) => candidates.includes(q.id));
      if (t.stab === 'revenge' && v.me.lastStabbedBy != null && candidates.includes(v.me.lastStabbedBy)) {
        return v.me.lastStabbedBy;
      }
      return leader(list).id;
    },
  };
}
