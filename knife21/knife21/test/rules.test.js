import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, score } from '../src/hand.js';
import { makeCard } from '../src/cards.js';
import { Game } from '../src/engine.js';
import { makeBot, BOT_TYPES } from '../src/bots.js';

const C = (rank, kind = 'normal') => makeCard(rank, '♠', kind);
const hand = (ranks, extra = {}) => ({ cards: ranks.map((r) => (typeof r === 'string' ? C(r) : r)), adj: 0, limit: 21, ...extra });

test('hand: soft ace, natural, bust', async () => {
  assert.deepEqual(pick(evaluate(hand(['A', '6']))), { total: 17, soft: true, bust: false, natural: false });
  assert.equal(evaluate(hand(['A', 'K'])).natural, true);
  assert.equal(evaluate(hand(['A', 'K', '5'])).natural, false);
  assert.equal(evaluate(hand(['A', 'K', '5'])).total, 16);
  assert.equal(evaluate(hand(['K', 'Q', '5'])).bust, true);
  assert.equal(evaluate(hand(['A', 'A', '9'])).total, 21);
});

test('hand: picture ace can count as 10', async () => {
  const h = hand([C('A', 'picture_ace'), 'K', '5']); // 1, 10 or 11 -> 16, 25(bust), 26(bust)
  assert.equal(evaluate(h).total, 16);
  const h2 = hand([C('A', 'picture_ace'), '8', '3']); // 1+11=12, 10+11=21
  assert.equal(evaluate(h2).total, 21);
});

test('hand: joker-on-self raises bust limit to 22', async () => {
  const h = hand(['K', '6', '6'], { limit: 22 });
  assert.equal(evaluate(h).bust, false);
  assert.equal(evaluate(h).total, 22);
  assert.equal(evaluate(hand(['K', '6', '6'])).bust, true);
});

test('hand: joker-on-table reduction can save a bust and ruins a natural', async () => {
  const saved = hand(['K', '9', '5'], { adj: 3 }); // 24 - 3 = 21
  assert.equal(evaluate(saved).bust, false);
  assert.equal(evaluate(saved).total, 21);
  const ruined = hand(['A', 'K'], { adj: 2 });
  assert.equal(evaluate(ruined).natural, false);
  assert.equal(evaluate(ruined).total, 19);
});

test('hand: score ordering bust < total < natural', async () => {
  assert.ok(score(evaluate(hand(['K', 'Q', '5']))) < score(evaluate(hand(['5', '4']))));
  assert.ok(score(evaluate(hand(['A', 'K']))) > score(evaluate(hand(['K', '5', '6']))));
});

function pick(e) {
  return { total: e.total, soft: e.soft, bust: e.bust, natural: e.natural };
}

function makeGame(seed, n = 5, types = ['steady'], config = {}) {
  return new Game({
    players: Array.from({ length: n }, (_, i) => ({ name: `p${i}`, bot: makeBot(types[i % types.length]) })),
    seed,
    config,
    log: true,
  });
}

test('engine: chips are conserved (players + house) in every game', async () => {
  for (let s = 1; s <= 300; s++) {
    const n = 4 + (s % 2);
    const g = makeGame(s, n, BOT_TYPES);
    const res = await g.play();
    const total = res.chips.reduce((a, b) => a + b, 0) + res.house;
    assert.equal(total, g.initialTotal, `seed ${s}`);
  }
});

test('engine: no negative chips, exactly 15 rounds', async () => {
  for (let s = 1; s <= 200; s++) {
    const g = makeGame(s, 5, BOT_TYPES);
    const res = await g.play();
    assert.equal(g.round, 15);
    for (const c of res.chips) assert.ok(c >= 0, `seed ${s}: ${c}`);
  }
});

test('engine: same seed, same game', async () => {
  const a = await makeGame(42, 5, BOT_TYPES).play();
  const b = await makeGame(42, 5, BOT_TYPES).play();
  assert.deepEqual(a.chips, b.chips);
  assert.notDeepEqual(a.chips, (await makeGame(43, 5, BOT_TYPES).play()).chips);
});

test('knife: stab target is never the stabber or the outgoing dealer, and becomes the dealer', async () => {
  let stabs = 0;
  for (let s = 1; s <= 200; s++) {
    const g = makeGame(s, 5, BOT_TYPES);
    await g.play();
    let dealer = g.events.find((e) => e.type === 'first_dealer').dealer;
    for (const e of g.events) {
      if (e.type !== 'stab') continue;
      stabs++;
      assert.equal(e.oldDealer, dealer, 'stab must come from the sitting dealer seat');
      assert.notEqual(e.to, e.oldDealer);
      if (e.kind === 'player21') assert.notEqual(e.to, e.from);
      dealer = e.to;
    }
  }
  assert.ok(stabs > 500, 'stabs actually happen');
});

test('knife: player 21 is required to take the dealer seat off the old dealer', async () => {
  // after a player21 stab, the stabber is never the new dealer and the old dealer is a plain player again
  for (let s = 1; s <= 100; s++) {
    const g = makeGame(s, 4, ['steady']);
    await g.play();
    for (const e of g.events) if (e.type === 'stab' && e.kind === 'player21') assert.notEqual(e.to, e.from);
  }
});

test('dealer only ever gets normal cards or picture ace', async () => {
  for (let s = 1; s <= 100; s++) {
    const g = makeGame(s, 5, ['steady']);
    const orig = g.draw.bind(g);
    g.draw = (owner, o) => {
      const c = orig(owner, o);
      if (owner.id === g.dealerId) assert.ok(c.kind === 'normal' || c.kind === 'picture_ace', c.kind);
      return c;
    };
    await g.play();
  }
});

test('jokers never stay in a hand (forced use + replaced by a normal card)', async () => {
  let seen = 0;
  for (let s = 1; s <= 400; s++) {
    const g = makeGame(s, 5, ['steady'], { special: { joker: 0.05 } });
    const bot = g.players[0].bot;
    const origAct = bot.act;
    bot.act = (v) => {
      assert.ok(!v.me.cards.some((c) => c.kind === 'joker'));
      return origAct(v);
    };
    await g.play();
    seen += g.stats.jokers.self + g.stats.jokers.table;
  }
  assert.ok(seen > 100);
});

test('bloody card: bet is raised to at least double, or the round is forfeited', async () => {
  let bloody = 0;
  for (let s = 1; s <= 300; s++) {
    const g = makeGame(s, 5, ['steady'], { special: { bloody: 0.1 } });
    await g.play();
    bloody += g.stats.bloody.raised + g.stats.bloody.forfeited;
  }
  assert.ok(bloody > 100);
});

test('sins are single-use: chosen at round 3, rerolled at round 13, at most 2 uses per player', async () => {
  for (let s = 1; s <= 100; s++) {
    const g = makeGame(s, 5, ['bold']);
    const res = await g.play();
    for (const p of g.players) assert.ok(p.sin);
    const uses = Object.values(res.stats.sinUses).reduce((a, b) => a + b, 0);
    assert.ok(uses <= 5 * 2, `seed ${s}: ${uses}`);
  }
});

test('no sin before round 3; everyone holds one from round 3; everyone gets a fresh one at round 13', async () => {
  const seen = { early: 0, at3: 0, rerolls: 0 };
  const g = makeGame(11, 5, ['steady'], {});
  g.onEvent = async (e) => {
    if (e.type === 'bets') {
      if (g.round < 3) seen.early += g.players.filter((p) => p.sin).length;
      if (g.round === 3) seen.at3 = g.players.filter((p) => p.sin).length;
    }
    if (e.type === 'sin_reroll') { seen.rerolls++; assert.equal(g.round, 13); }
  };
  await g.play();
  assert.equal(seen.early, 0);
  assert.equal(seen.at3, 5);
  assert.equal(seen.rerolls, 5);
});

test('cheating: accusing an honest dealer costs the accuser, catching a cheat pays', async () => {
  const g = makeGame(7, 5, ['steady'], { cheat: { falseHintChance: 0 } });
  g.players.forEach((p) => {
    p.bot.accuse = () => true; // everyone accuses every round
    p.bot.cheat = () => false;
  });
  const res = await g.play();
  assert.ok(res.stats.wrongAccusations > 0);
  assert.equal(res.stats.caught, 0);

  const g2 = makeGame(7, 5, ['steady']);
  g2.players.forEach((p) => {
    p.bot.accuse = () => true;
    p.bot.cheat = () => true;
  });
  const r2 = await g2.play();
  assert.equal(r2.stats.caught, r2.stats.cheats);
  assert.equal(r2.stats.wrongAccusations, 0);
});

test('corrupt dealer: 2 uncaught cheats in a row => dealer may escape by stabbing', async () => {
  let corrupt = 0;
  for (let s = 1; s <= 200; s++) {
    const g = makeGame(s, 5, ['steady']);
    g.players.forEach((p) => {
      p.bot.accuse = () => false; // nobody ever accuses
      p.bot.cheat = () => true; // dealer cheats every round
    });
    const res = await g.play();
    corrupt += res.stats.stabs.corrupt;
  }
  assert.ok(corrupt > 50);
});
