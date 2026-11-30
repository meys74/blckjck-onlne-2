import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, SINS } from '../src/engine.js';
import { makeBot, BOT_TYPES } from '../src/bots.js';
import { makeCard } from '../src/cards.js';
import { evaluate, score } from '../src/hand.js';

const card = (rank, kind = 'normal', suit = '♠') => makeCard(rank, suit, kind);
const hand = (cards, extra = {}) => ({ cards, adj: 0, limit: 21, ...extra });

function makeGame(seed, { n = 5, types = ['steady'], config = {}, onEvent = null, tweak = null } = {}) {
  const g = new Game({
    players: Array.from({ length: n }, (_, i) => ({ name: `p${i}`, bot: makeBot(types[i % types.length]) })),
    seed,
    config,
    log: true,
    onEvent,
  });
  if (tweak) for (const p of g.players) tweak(p, g);
  return g;
}

// a bare game for rule unit tests
function bare(config = {}) {
  const g = makeGame(1, { config });
  g.dealerId = 0;
  g.round = 1;
  return g;
}

test('seven sins exist', () => {
  assert.deepEqual([...SINS].sort(), ['envy', 'gluttony', 'greed', 'lust', 'pride', 'sloth', 'wrath']);
});

test('hand: a split hand never counts as a natural blackjack', () => {
  assert.equal(evaluate(hand([card('A'), card('K')])).natural, true);
  assert.equal(evaluate(hand([card('A'), card('K')], { split: true })).natural, false);
  assert.equal(evaluate(hand([card('A'), card('K')], { split: true })).total, 21);
});

// ---------- coloured cards ----------
test('Yeşil papaz: drawing another card loses it; receiving one from Şehvet does not', async () => {
  const g = bare();
  const p = g.players[1];
  const h = hand([card('K', 'green_king'), card('5')]);
  assert.equal(evaluate(h).total, 15);
  await g.addCard(p, h, card('3', 'normal', '♥'), 'lust');
  assert.equal(h.cards.some((c) => c.kind === 'green_king'), true, 'lust card keeps it');
  await g.addCard(p, h, card('2'), 'hit');
  assert.equal(h.cards.some((c) => c.kind === 'green_king'), false, 'own draw loses it');
  assert.equal(evaluate(h).total, 5 + 3 + 2);
});

test('Mavi kız: vanishes when another 10-value card joins the hand', async () => {
  const g = bare();
  const p = g.players[1];
  const h = hand([card('Q', 'blue_queen'), card('4')]);
  await g.addCard(p, h, card('5'), 'hit');
  assert.equal(h.cards.some((c) => c.kind === 'blue_queen'), true, 'a 5 does not hurt her');
  await g.addCard(p, h, card('K'), 'hit');
  assert.equal(h.cards.some((c) => c.kind === 'blue_queen'), false, 'a king makes her cry away');
  assert.equal(evaluate(h).total, 4 + 5 + 10);
});

test('Mor vale: another 10-value card that arrives vanishes instead', async () => {
  const g = bare();
  const p = g.players[1];
  const h = hand([card('J', 'purple_jack'), card('4')]);
  assert.equal(await g.addCard(p, h, card('K'), 'hit'), false);
  assert.equal(h.cards.length, 2, 'the king is gone, the hand is unchanged');
  assert.equal(await g.addCard(p, h, card('6'), 'hit'), true);
  assert.equal(evaluate(h).total, 20);
});

// ---------- payouts ----------
test('settleHand: Açgözlülük pays +40% on a win and costs +25% on a loss', () => {
  const g = bare();
  const p = g.players[1];
  p.bet = 100;
  p.greed = true;
  const dealer18 = hand([card('K'), card('8')]);
  const dev = evaluate(dealer18);
  const ds = score(dev);
  p.hand = hand([card('K'), card('9')]);
  assert.equal(g.settleHand(p, p.hand, dev, ds), 140);
  p.hand = hand([card('K'), card('7')]);
  assert.equal(g.settleHand(p, p.hand, dev, ds), -125);
  p.hand = hand([card('K'), card('8')]);
  assert.equal(g.settleHand(p, p.hand, dev, ds), 0);
});

test('settleHand: Kibir pays 5x only for a blackjack, loses the bet otherwise', () => {
  const g = bare();
  const p = g.players[1];
  p.bet = 250;
  p.pride = true;
  const dealer = hand([card('K'), card('8')]);
  const dev = evaluate(dealer);
  p.hand = hand([card('A'), card('K')]);
  assert.equal(g.settleHand(p, p.hand, dev, score(dev)), 1250);
  p.hand = hand([card('K'), card('9')]); // 19 beats 18, but pride only pays blackjacks
  assert.equal(g.settleHand(p, p.hand, dev, score(dev)), -250);
  const dbj = evaluate(hand([card('A'), card('K')]));
  p.hand = hand([card('A'), card('Q')]);
  assert.equal(g.settleHand(p, p.hand, dbj, score(dbj)), 0, 'blackjack vs blackjack is a push');
});

test('settleHand: Altın papaz doubles the win of a doubled hand', () => {
  const g = bare();
  const p = g.players[1];
  p.bet = 200; // already doubled
  p.doubled = true;
  p.hand = hand([card('K', 'golden_king'), card('5'), card('4')]);
  const dev = evaluate(hand([card('K'), card('8')]));
  assert.equal(g.settleHand(p, p.hand, dev, score(dev)), 400);
  p.doubled = false;
  p.bet = 100;
  assert.equal(g.settleHand(p, p.hand, dev, score(dev)), 100);
});

// ---------- cheats ----------
test('cheats: Eli çabuk is gone, only Dikiz and Sanatsever exist', async () => {
  let swapCheats = 0;
  for (let s = 1; s <= 60; s++) {
    const g = makeGame(s, { tweak: (p) => (p.bot.cheat = () => 'swap') });
    await g.play();
    swapCheats += g.stats.cheats;
  }
  assert.equal(swapCheats, 0, 'asking for a removed cheat does nothing');
});

test('cheats: a used cheat is locked until the other one is used (per dealer stint)', async () => {
  let cheats = 0;
  for (let s = 1; s <= 150; s++) {
    const g = makeGame(s, {
      tweak: (p) => {
        p.bot.cheat = (v) => v.available[0]; // always cheat with the first open cheat
        p.bot.accuse = () => false;
      },
    });
    await g.play();
    let last = null;
    for (const e of g.events) {
      if (e.type === 'stab') last = null; // a new dealer starts with both open
      if (e.type === 'cheat') {
        cheats++;
        assert.notEqual(e.kind, last, `seed ${s}: ${e.kind} used twice in a row by one dealer`);
        assert.ok(['peek', 'artist'].includes(e.kind));
        last = e.kind;
      }
    }
  }
  assert.ok(cheats > 300);
});

test('cheats: only the unlocked cheat is offered to the dealer', async () => {
  const seen = new Set();
  for (let s = 1; s <= 60; s++) {
    const g = makeGame(s, {
      tweak: (p) => {
        p.bot.cheat = (v) => {
          seen.add(v.available.join('+'));
          return v.rng.chance(0.6) ? v.rng.pick(v.available) : false; // sometimes skip, so the dealer is not forced to flee
        };
        p.bot.accuse = () => false;
      },
    });
    await g.play();
  }
  assert.ok(seen.has('peek+artist'), 'both open at the start of a stint');
  assert.ok(seen.has('artist') && seen.has('peek'), 'then only the other one');
  assert.ok(![...seen].some((x) => x === ''), 'never an empty list while a cheat is open');
});

// ---------- split & golden jack ----------
test('split: works with pairs and (via Altın kız) with any two cards; chips stay consistent', async () => {
  let splits = 0;
  let gold = 0;
  for (let s = 1; s <= 200; s++) {
    const g = makeGame(s, {
      config: { special: { goldenQueen: 0.2 } },
      tweak: (p) => {
        const base = p.bot.act;
        p.bot.act = (v) => (v.canSplit ? 'split' : base(v));
      },
    });
    const res = await g.play();
    splits += g.stats.effects.splits;
    gold += g.stats.effects.goldenQueenSplits;
    const total = res.chips.reduce((a, b) => a + b, 0) + res.house;
    assert.equal(total, g.initialTotal);
    for (const c of res.chips) assert.ok(c >= 0);
  }
  assert.ok(splits > 200);
  assert.ok(gold > 100, 'Altın kız splits unequal cards');
});

test('split: without a pair or Altın kız you cannot split; a split hand cannot double', async () => {
  for (let s = 1; s <= 150; s++) {
    const g = makeGame(s, {
      config: { special: { goldenQueen: 0.1 } },
      tweak: (p) => {
        const base = p.bot.act;
        p.bot.act = (v) => {
          if (v.canSplit) {
            const [a, b] = v.me.cards;
            assert.ok(a.rank === b.rank || v.me.cards.some((c) => c.kind === 'golden_queen'));
          }
          if (v.me.split) assert.equal(v.canDouble, false);
          return base(v);
        };
      },
    });
    await g.play();
  }
});

test('Altın vale: swaps the neighbouring card, once', async () => {
  let swaps = 0;
  for (let s = 1; s <= 150; s++) {
    const g = makeGame(s, {
      config: { special: { goldenJack: 0.2 } },
      tweak: (p) => {
        const base = p.bot.act;
        p.bot.act = (v) => {
          if (v.canJack) {
            assert.equal(v.me.cards.length, 2);
            assert.ok(v.me.cards.some((c) => c.kind === 'golden_jack'));
            return 'jack';
          }
          return base(v);
        };
      },
    });
    await g.play();
    swaps += g.stats.effects.jack_swaps;
  }
  assert.ok(swaps > 100);
});

// ---------- sins ----------
function forceSin(sin) {
  return (p) => {
    p.bot.chooseSin = (options) => (options.includes(sin) ? sin : options[0]);
  };
}

test('Oburluk: pick one of three cards; after using it you cannot double that round', async () => {
  let uses = 0;
  for (let s = 1; s <= 200; s++) {
    const used = new Map();
    const g = makeGame(s, {
      tweak: (p) => {
        forceSin('gluttony')(p);
        const base = p.bot.act;
        p.bot.act = (v) => {
          const key = v.me.id + ':' + v.round;
          if (used.has(key)) assert.equal(v.canDouble, false, 'no double after Oburluk');
          if (v.canGluttony) {
            used.set(key, true);
            return 'gluttony';
          }
          return base(v);
        };
        const pick = p.bot.pickCard;
        p.bot.pickCard = (v) => {
          assert.equal(v.candidates.length, 3);
          return pick(v);
        };
      },
    });
    await g.play();
    uses += g.stats.sinUses.gluttony;
  }
  assert.ok(uses > 100);
});

test('Kibir: max bet, no double/split, one own card hidden, untouchable, pays only blackjacks', async () => {
  let prides = 0;
  for (let s = 1; s <= 250; s++) {
    const prideNow = new Set();
    const check = async (e, g) => {
      if (e.type === 'round_start') prideNow.clear();
      if (e.type === 'pride') prideNow.add(e.by);
      if (['lust', 'envy'].includes(e.type)) assert.ok(!prideNow.has(e.target), `${e.type} hit a Kibir player`);
      if (e.type === 'duel') assert.ok(!prideNow.has(e.a) && !prideNow.has(e.b));
      if (e.type === 'stab' && prideNow.has(e.to)) {
        assert.ok(e.candidates.every((id) => prideNow.has(id)), 'a Kibir player is stabbed only if every candidate is one');
      }
      if (e.type === 'payout') {
        for (const id of prideNow) {
          const p = g.players[id];
          assert.equal(p.hand.adj, 0, 'joker on the table does not touch Kibir');
          const ok = p.lastDelta === 0 || p.lastDelta === p.bet * 5 || (p.lastDelta < 0 && p.lastDelta >= -p.bet); // a loss can be capped by the chips left
          assert.ok(ok, `pride result ${p.lastDelta} for bet ${p.bet}`);
        }
      }
    };
    const g = makeGame(s, {
      onEvent: check,
      config: { special: { joker: 0.05, bloody: 0.05, greenKing: 0.05, blueQueen: 0.05 } },
      tweak: (p) => {
        forceSin('pride')(p);
        p.bot.pride = () => true;
        const base = p.bot.act;
        p.bot.act = (v) => {
          if (v.me.pride) {
            assert.equal(v.me.bet, Math.min(v.cfg.maxBet, v.me.chips), 'forced max bet');
            assert.equal(v.canDouble, false);
            assert.equal(v.canSplit, false);
            assert.equal(v.me.cards.filter((c) => c.kind === 'hidden').length, 1, 'exactly one hidden card');
            assert.ok(!v.me.cards.some((c) => ['bloody', 'green_king', 'blue_queen'].includes(c.kind)), 'no negative cards');
          }
          return base(v);
        };
      },
    });
    await g.play();
    prides += g.stats.sinUses.pride;
  }
  assert.ok(prides > 100);
});

test('Açgözlülük is declared blind and only counts against the dealer', async () => {
  let greeds = 0;
  for (let s = 1; s <= 150; s++) {
    const g = makeGame(s, { tweak: (p) => {
      forceSin('greed')(p);
      p.bot.hidden = (v) => (v.me.sin === 'greed' ? { use: true } : null);
    } });
    await g.play();
    greeds += g.stats.sinUses.greed;
    assert.ok(g.stats.greedWon + g.stats.greedLost <= g.stats.sinUses.greed * 2);
  }
  assert.ok(greeds > 100);
});

test('all seven sins work together in mixed games (chips conserved, never negative)', async () => {
  for (let s = 1; s <= 250; s++) {
    const g = makeGame(s, { n: 4 + (s % 2), types: BOT_TYPES, config: { special: { joker: 0.03, bloody: 0.04, goldenQueen: 0.04, goldenJack: 0.04, greenKing: 0.04, blueQueen: 0.04, purpleJack: 0.04 } } });
    const res = await g.play();
    assert.equal(res.chips.reduce((a, b) => a + b, 0) + res.house, g.initialTotal, `seed ${s}`);
    for (const c of res.chips) assert.ok(c >= 0);
  }
});

test('Tembellik is a free fold: the whole bet is refunded', () => {
  const g = bare();
  assert.equal(g.cfg.slothLossShare, 0);
});
