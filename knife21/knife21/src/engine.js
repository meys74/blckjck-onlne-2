import { Rng } from './rng.js';
import { CONFIG as DEFAULT_CONFIG, deepMerge } from './config.js';
import { newDeck, makeCard, rankValue, RANKS } from './cards.js';
import { evaluate, score } from './hand.js';

export const SINS = ['lust', 'sloth', 'wrath', 'envy', 'greed', 'gluttony', 'pride'];
export const CHEATS = ['peek', 'artist']; // Dikiz, Sanatsever

// declared blind in the hidden phase. Pride is declared before the bet, Gluttony is an action on your own turn.
const HIDDEN_SINS = new Set(['lust', 'sloth', 'wrath', 'envy', 'greed']);
// cards a Pride player never receives
const NEGATIVE_KINDS = new Set(['bloody', 'green_king', 'blue_queen']);
const isTen = (c) => c.kind !== 'joker' && ['10', 'J', 'Q', 'K'].includes(c.rank);

// Every chip movement goes through adjust(), so sum(player chips) + house is constant.
export class Game {
  constructor({ players, seed = 1, config = {}, log = false, onEvent = null }) {
    this.cfg = deepMerge(DEFAULT_CONFIG, config);
    this.rng = new Rng(seed);
    this.log = log;
    this.onEvent = onEvent; // async-friendly hook: the UI can await here to pace the game
    this.events = [];
    this.players = players.map((p, i) => ({
      id: i,
      name: p.name ?? `P${i + 1}`,
      bot: p.bot,
      chips: this.cfg.startChips,
      sin: null,
      sinReadyRound: Infinity, // no sin yet; becomes the round it was granted, back to Infinity once spent
      hand: null,
      hand2: null,
      cur: null,
      bet: 0,
      status: 'idle',
    }));
    this.initialTotal = this.cfg.startChips * this.players.length;
    this.house = 0;
    this.round = 0;
    this.deck = [];
    this.dealerId = null;
    this.lastDealerId = null;
    this.lastCheat = null; // the dealer's most recent cheat; it stays locked until they use the other one
    this.undetected = 0; // consecutive uncaught cheating rounds of the current dealer
    this.lastStabbedBy = new Map();
    this.stats = this._newStats();
  }

  _newStats() {
    const per = () => ({ dealerRounds: 0, dealerDelta: 0, playerRounds: 0, playerDelta: 0, sin: null });
    const sinUses = {};
    for (const s of SINS) sinUses[s] = 0;
    return {
      per: this.players.map(per),
      cheats: 0,
      cheatKinds: {},
      caught: 0,
      wrongAccusations: 0,
      falseHints: 0,
      stabs: { player21: 0, dealer21: 0, corrupt: 0 },
      noEscapeRounds: 0,
      duels: 0,
      slothCounters: 0,
      sinUses,
      jokers: { self: 0, table: 0 },
      bloody: { raised: 0, forfeited: 0 },
      specials: {}, // cards created, by kind
      effects: { green_lost: 0, blue_lost: 0, purple_block: 0, jack_swaps: 0, splits: 0, goldenQueenSplits: 0 },
      greedWon: 0,
      greedLost: 0,
      prideBlackjacks: 0,
      freeBetRounds: 0,
    };
  }

  async emit(type, data = {}) {
    const evt = { round: this.round, type, ...data };
    if (this.log) this.events.push(evt);
    if (this.onEvent) await this.onEvent(evt, this);
  }

  adjust(p, delta) {
    p.chips += delta;
    this.house -= delta;
  }

  // players in seat order starting from the dealer's left, dealer excluded
  seatOrder() {
    const n = this.players.length;
    const out = [];
    for (let i = 1; i < n; i++) out.push(this.players[(this.dealerId + i) % n]);
    return out;
  }

  availableCheats() {
    return CHEATS.filter((k) => k !== this.lastCheat);
  }

  // ---- cards -------------------------------------------------------------
  drawNormal() {
    if (this.deck.length === 0) this.deck = newDeck(this.rng);
    return this.deck.pop();
  }

  special(kind, rank, suit) {
    this.stats.specials[kind] = (this.stats.specials[kind] || 0) + 1;
    return makeCard(rank, suit, kind);
  }

  draw(owner, { initial = false } = {}) {
    const sp = this.cfg.special;
    const rng = this.rng;
    let card = this.drawNormal();
    if (owner.id === this.dealerId) {
      if (rng.chance(sp.pictureAce)) return this.special('picture_ace', 'A', card.suit);
      return card;
    }
    if (!initial && owner.bloodyRank && rng.chance(this.cfg.bloodyMatchBoost)) {
      card = makeCard(owner.bloodyRank, card.suit);
    }
    const table = [];
    if (initial) table.push(['joker', 'JK', '★', sp.joker], ['bloody', card.rank, card.suit, sp.bloody]);
    table.push(
      ['golden_king', 'K', card.suit, sp.goldenKing],
      ['golden_queen', 'Q', card.suit, sp.goldenQueen],
      ['golden_jack', 'J', card.suit, sp.goldenJack],
      ['green_king', 'K', card.suit, sp.greenKing],
      ['blue_queen', 'Q', card.suit, sp.blueQueen],
      ['purple_jack', 'J', card.suit, sp.purpleJack],
      ['picture_ace', 'A', card.suit, sp.pictureAce],
    );
    const u = rng.float();
    let t = 0;
    for (const [kind, rank, suit, chance] of table) {
      t += chance;
      if (u < t) {
        if (owner.pride && NEGATIVE_KINDS.has(kind)) return card; // pride players never get negative cards
        return this.special(kind, rank, suit);
      }
    }
    return card;
  }

  // Adds a card that arrives after the initial deal (hit, lust, envy, gluttony).
  // Coloured cards react here. Returns false if the card vanished.
  async addCard(p, hand, card, src) {
    const own = src === 'hit' || src === 'gluttony';
    if (own) {
      const had = hand.cards.length;
      hand.cards = hand.cards.filter((c) => c.kind !== 'green_king');
      if (hand.cards.length < had) {
        this.stats.effects.green_lost++;
        await this.emit('green_lost', { id: p.id });
      }
    }
    if (isTen(card)) {
      const pj = hand.cards.find((c) => c.kind === 'purple_jack');
      if (pj) {
        this.stats.effects.purple_block++;
        await this.emit('purple_block', { id: p.id });
        return false;
      }
      const bi = hand.cards.findIndex((c) => c.kind === 'blue_queen');
      if (bi >= 0) {
        hand.cards.splice(bi, 1);
        this.stats.effects.blue_lost++;
        await this.emit('blue_lost', { id: p.id });
      }
    }
    hand.cards.push(card);
    return true;
  }

  // ---- bot views ---------------------------------------------------------
  curHand(p) {
    return p.cur || p.hand;
  }

  // For a Pride player one of the two dealt cards is hidden from its owner the whole round.
  ownerCards(p, hand) {
    return hand.cards.map((c, i) => (p.pride && hand === p.hand && i === p.prideHide ? { rank: '?', suit: '?', kind: 'hidden' } : { ...c }));
  }

  ownerEval(p, hand) {
    if (p.pride && hand === p.hand) {
      return evaluate({ ...hand, cards: hand.cards.filter((_, i) => i !== p.prideHide) });
    }
    return evaluate(hand);
  }

  view(p, phase, extra = {}) {
    const dealer = this.players[this.dealerId];
    const open = phase === 'play' || phase === 'accuse' || phase === 'gluttony';
    const h = p.hand ? this.curHand(p) : null;
    return {
      rng: this.rng,
      cfg: this.cfg,
      round: this.round,
      rounds: this.cfg.rounds,
      phase,
      dealerId: this.dealerId,
      dealerUpValue: dealer.hand ? rankValue(dealer.hand.cards[0].rank) : null,
      me: {
        id: p.id,
        chips: p.chips,
        bet: p.bet,
        freeBet: !!p.freeBet,
        sin: p.sin,
        sinReady: this.round >= p.sinReadyRound,
        pride: !!p.pride,
        cards: h ? this.ownerCards(p, h) : [],
        ev: h ? this.ownerEval(p, h) : null,
        split: !!p.hand2,
        isDealer: p.id === this.dealerId,
        lastStabbedBy: this.lastStabbedBy.get(p.id) ?? null,
        undetected: this.undetected,
      },
      players: this.players.map((q) => ({
        id: q.id,
        chips: q.chips,
        bet: q.bet,
        status: q.status,
        isDealer: q.id === this.dealerId,
        untouchable: !!q.pride,
        ncards: q.hand ? q.hand.cards.length : 0,
        cards: open && q.id !== p.id && q.id !== this.dealerId && q.hand ? q.hand.cards.map((c) => ({ ...c })) : null,
      })),
      ...extra,
    };
  }

  // ---- game --------------------------------------------------------------
  async play() {
    // first dealer: lowest card drawn (ace low)
    const draws = this.players.map((p) => {
      const c = this.drawNormal();
      return { p, v: c.rank === 'A' ? 1 : rankValue(c.rank) };
    });
    const low = Math.min(...draws.map((d) => d.v));
    this.dealerId = this.rng.pick(draws.filter((d) => d.v === low)).p.id;
    await this.emit('first_dealer', { dealer: this.dealerId });

    for (let r = 1; r <= this.cfg.rounds; r++) {
      this.round = r;
      await this.playRound();
    }
    await this.emit('game_end', {});
    const ranking = this.players
      .map((p) => ({ id: p.id, name: p.name, chips: p.chips }))
      .sort((a, b) => b.chips - a.chips);
    return { ranking, chips: this.players.map((p) => p.chips), stats: this.stats, house: this.house };
  }

  // Sins are single-use. Choice: 2 random options, pick one (sinChoiceRound). Reroll: everyone gets 1 random sin (sinRerollRound).
  async grantSins(mode) {
    for (const p of this.players) {
      if (mode === 'choose') {
        const options = this.rng.shuffle(SINS).slice(0, 2);
        const pick = p.bot.chooseSin ? await p.bot.chooseSin(options, { rng: this.rng }) : options[0];
        p.sin = options.includes(pick) ? pick : options[0];
        this.stats.per[p.id].sin = p.sin;
      } else {
        p.sin = this.rng.pick(SINS);
        this.stats.per[p.id].sin2 = p.sin;
        await this.emit('sin_reroll', { id: p.id, sin: p.sin });
      }
      p.sinReadyRound = this.round; // held (even by the dealer) until used
    }
  }

  spend(p) {
    p.sinReadyRound = Infinity;
    this.stats.sinUses[p.sin]++;
  }

  async playRound() {
    const cfg = this.cfg;
    const rng = this.rng;
    const dealer = this.players[this.dealerId];
    const order = this.seatOrder();
    this.deck = newDeck(rng);
    this.stats.per[dealer.id].dealerRounds++;
    await this.emit('round_start', { dealer: dealer.id });
    if (this.round === cfg.sinChoiceRound) await this.grantSins('choose');
    if (this.round === cfg.sinRerollRound) await this.grantSins('reroll');

    // 1. bets (Kibir is declared first: forced max bet)
    for (const p of order) {
      p.hand = { cards: [], adj: 0, limit: 21 };
      p.hand2 = null;
      p.cur = null;
      p.status = 'playing';
      p.doubled = false;
      p.duelWith = null;
      p.bloodyRank = null;
      p.pride = false;
      p.prideHide = null;
      p.greed = false;
      p.gluttonUsed = false;
      p.noDouble = false;
      p.freeBet = p.chips <= 0;
      p.lastDelta = 0;
      if (p.freeBet) {
        p.bet = cfg.minBet;
        this.stats.freeBetRounds++;
      } else {
        if (p.sin === 'pride' && this.round >= p.sinReadyRound && p.bot.pride) {
          if (await p.bot.pride(this.view(p, 'pride'))) {
            p.pride = true;
            this.spend(p);
            await this.emit('pride', { by: p.id });
          }
        }
        if (p.pride) {
          p.bet = Math.min(cfg.maxBet, p.chips);
        } else {
          const want = p.bot.bet ? await p.bot.bet(this.view(p, 'bet')) : cfg.minBet;
          const hi = Math.min(cfg.maxBet, p.chips);
          const lo = Math.min(cfg.minBet, p.chips);
          p.bet = Math.max(lo, Math.min(hi, Math.round(want)));
        }
      }
      this.stats.per[p.id].playerRounds++;
    }
    await this.emit('bets', { dealer: dealer.id });

    // 2. deal (face down). The initial deal is exempt from the coloured-card reactions.
    dealer.hand = { cards: [], adj: 0, limit: 21 };
    dealer.status = 'dealer';
    dealer.bet = 0;
    for (const p of order) for (let i = 0; i < 2; i++) p.hand.cards.push(this.draw(p, { initial: true }));
    for (let i = 0; i < 2; i++) dealer.hand.cards.push(this.draw(dealer, { initial: true }));

    // pride: one of your own two cards stays hidden from you all round
    for (const p of order) if (p.pride) p.prideHide = rng.int(2);

    // jokers: forced use, joker is replaced by a normal card
    for (const p of order) {
      for (let idx = p.hand.cards.findIndex((c) => c.kind === 'joker'); idx >= 0; idx = p.hand.cards.findIndex((c) => c.kind === 'joker')) {
        p.hand.cards[idx] = this.drawNormal();
        const mode = p.bot.joker ? await p.bot.joker(this.view(p, 'joker')) : 'self';
        if (mode === 'table') {
          this.stats.jokers.table++;
          const [lo, hi] = cfg.jokerTableRange;
          for (const q of this.players) {
            if (q.id === p.id || !q.hand || q.pride) continue; // pride players are untouchable
            q.hand.adj += rng.range(lo, hi);
          }
          await this.emit('joker', { by: p.id, mode });
        } else {
          this.stats.jokers.self++;
          p.hand.limit = 22;
          await this.emit('joker', { by: p.id, mode: 'self' });
        }
      }
    }

    // bloody cards: raise the bet to at least 2x or forfeit the round
    for (const p of order) {
      const b = p.hand.cards.find((c) => c.kind === 'bloody');
      if (!b) continue;
      p.bloodyRank = b.rank;
      const canRaise = p.freeBet || p.chips >= p.bet * 2;
      let choice = p.bot.bloody ? await p.bot.bloody(this.view(p, 'bloody')) : 'raise';
      if (!canRaise) choice = 'forfeit';
      if (choice === 'raise') {
        p.bet *= 2;
        this.stats.bloody.raised++;
        await this.emit('bloody', { by: p.id, choice });
      } else {
        p.status = 'forfeit';
        this.stats.bloody.forfeited++;
        await this.emit('bloody', { by: p.id, choice: 'forfeit' });
      }
    }

    await this.emit('dealt', { dealer: dealer.id });

    // 3. hidden phase: sins are declared blind, then resolved in seat order
    await this.hiddenPhase(order);

    // 4/5. open phase: everyone's cards are visible, dealer's left plays first
    await this.emit('open', { dealer: dealer.id });
    for (const p of order) if (p.status === 'playing') await this.playHand(p);

    // 6. dealer: cheat, hints, accusations, then plays out
    const { cheated, caught } = await this.dealerPhase(dealer, order);

    // 7. payout
    await this.payout(dealer, order);

    // knife
    await this.knifePhase(dealer, order, cheated, caught);
    await this.emit('round_end', {});
  }

  async hiddenPhase(order) {
    const cfg = this.cfg;
    const used = new Set();
    const decl = [];
    for (const p of order) {
      if (p.status !== 'playing') continue;
      if (!p.sin || !HIDDEN_SINS.has(p.sin) || this.round < p.sinReadyRound) continue;
      if (!p.bot.hidden) continue;
      const a = await p.bot.hidden(this.view(p, 'hidden'));
      if (a && a.use) decl.push({ p, a });
    }
    const validTarget = (p, id) => {
      const t = this.players[id];
      return t && t.id !== p.id && t.id !== this.dealerId && t.status === 'playing' && !t.pride;
    };
    const spend = (p) => {
      used.add(p.id);
      this.spend(p);
    };
    for (const d of decl) used.add(d.p.id);

    // wrath first, so sloth can counter it
    for (const { p, a } of decl) {
      if (p.sin !== 'wrath' || p.status !== 'playing' || !validTarget(p, a.target)) continue;
      const t = this.players[a.target];
      if (p.duelWith || t.duelWith) continue;
      this.spend(p);
      const canCounter = t.sin === 'sloth' && this.round >= t.sinReadyRound && !declaredBy(decl, t.id);
      if (canCounter && t.bot.slothCounter && (await t.bot.slothCounter(this.view(t, 'hidden', { threatBy: p.id })))) {
        t.status = 'fold';
        this.spend(t);
        this.stats.slothCounters++;
        await this.emit('sloth_counter', { by: t.id, against: p.id });
      } else {
        p.duelWith = t.id;
        t.duelWith = p.id;
        this.stats.duels++;
        await this.emit('duel', { a: p.id, b: t.id });
      }
    }

    for (const { p, a } of decl) {
      if (p.sin === 'wrath' || p.status !== 'playing') continue;
      if (p.sin === 'sloth') {
        if (p.duelWith) continue;
        spend(p);
        p.status = 'fold';
        await this.emit('sloth', { by: p.id });
      } else if (p.sin === 'greed') {
        if (p.duelWith) continue; // greed only counts against the dealer
        spend(p);
        p.greed = true;
        await this.emit('greed', { by: p.id });
      } else if (p.sin === 'lust' && validTarget(p, a.target)) {
        spend(p);
        const t = this.players[a.target];
        await this.addCard(t, t.hand, makeCard(rng_pick(this.rng, RANKS), '♥'), 'lust');
        await this.emit('lust', { by: p.id, target: t.id });
      } else if (p.sin === 'envy' && validTarget(p, a.target)) {
        spend(p);
        const t = this.players[a.target];
        const src = this.rng.pick(t.hand.cards);
        await this.addCard(p, p.hand, makeCard(src.rank, src.suit), 'envy');
        await this.emit('envy', { by: p.id, target: t.id });
      }
    }
    void cfg;
  }

  // Plays one player's turn; a split player plays both hands.
  async playHand(p) {
    p.cur = p.hand;
    await this.playOne(p, p.hand);
    if (p.hand2) {
      p.cur = p.hand2;
      await this.emit('split_second', { id: p.id });
      await this.playOne(p, p.hand2);
    }
    p.cur = null;
    const hands = p.hand2 ? [p.hand, p.hand2] : [p.hand];
    p.status = hands.every((h) => evaluate(h).bust) ? 'bust' : 'stand';
  }

  async playOne(p, hand) {
    const cfg = this.cfg;
    const isFirst = hand === p.hand;
    for (let guard = 0; guard < 30; guard++) {
      const ev = evaluate(hand);
      if (ev.bust) {
        await this.emit('action', { id: p.id, act: 'bust' });
        return;
      }
      if (ev.total >= 21) {
        await this.emit('action', { id: p.id, act: 'stand', auto: true });
        return;
      }
      const two = hand.cards.length === 2;
      const canAfford = p.freeBet || p.chips >= p.bet * 2;
      const canDouble = two && !p.doubled && !hand.split && !p.pride && !p.noDouble && canAfford;
      const pair = two && hand.cards[0].rank === hand.cards[1].rank;
      const golden = hand.cards.some((c) => c.kind === 'golden_queen');
      const canSplit = isFirst && !p.hand2 && two && !p.doubled && !p.pride && !p.duelWith && canAfford && (pair || golden);
      const canJack = two && !hand.split && !p.pride && hand.cards.some((c) => c.kind === 'golden_jack') && !hand.jackUsed;
      const canGluttony = p.sin === 'gluttony' && this.round >= p.sinReadyRound && !p.gluttonUsed && !p.pride;
      let act = p.bot.act ? await p.bot.act(this.view(p, 'play', { canDouble, canSplit, canJack, canGluttony })) : 'stand';
      if (act === 'double' && !canDouble) act = 'hit';
      if (act === 'split' && !canSplit) act = 'hit';
      if (act === 'jack' && !canJack) act = 'hit';
      if (act === 'gluttony' && !canGluttony) act = 'hit';

      if (act === 'stand') {
        await this.emit('action', { id: p.id, act: 'stand' });
        return;
      }
      if (act === 'double') {
        p.doubled = true;
        p.bet *= 2;
        await this.addCard(p, hand, this.draw(p), 'hit');
        await this.emit('action', { id: p.id, act: 'double' });
        return;
      }
      if (act === 'split') {
        const [c1, c2] = hand.cards;
        const viaGold = !pair;
        this.stats.effects.splits++;
        if (viaGold) this.stats.effects.goldenQueenSplits++;
        p.hand2 = { cards: [c2], adj: hand.adj, limit: hand.limit, split: true, bet: p.bet };
        hand.cards = [c1];
        hand.split = true;
        hand.cards.push(this.draw(p));
        p.hand2.cards.push(this.draw(p));
        await this.emit('action', { id: p.id, act: 'split', viaGold });
        continue;
      }
      if (act === 'jack') {
        // Altın vale: replace the card next to it with a random one
        const ji = hand.cards.findIndex((c) => c.kind === 'golden_jack');
        const ni = ji === 0 ? 1 : 0;
        hand.cards[ni] = this.draw(p);
        hand.jackUsed = true;
        this.stats.effects.jack_swaps++;
        await this.emit('action', { id: p.id, act: 'jack' });
        continue;
      }
      if (act === 'gluttony') {
        // Oburluk: three random cards, you pick the next one. No double down this round.
        const cands = [this.draw(p), this.draw(p), this.draw(p)];
        let idx = p.bot.pickCard ? await p.bot.pickCard(this.view(p, 'gluttony', { candidates: cands.map((c) => ({ ...c })) })) : 0;
        if (!(idx >= 0 && idx < 3)) idx = 0;
        p.gluttonUsed = true;
        p.noDouble = true;
        this.spend(p);
        await this.addCard(p, hand, cands[idx], 'gluttony');
        await this.emit('action', { id: p.id, act: 'gluttony' });
        continue;
      }
      await this.addCard(p, hand, this.draw(p), 'hit');
      await this.emit('action', { id: p.id, act: 'hit' });
    }
    void cfg;
  }

  async dealerPhase(dealer, order) {
    const cfg = this.cfg;
    const rng = this.rng;
    let cheated = false;
    let caught = false;

    // Two cheats, one per round at most. A cheat that was just used is locked until the other one is used.
    //   peek   (Dikiz)      - dealer sees the next card and burns it if it would bust them
    //   artist (Sanatsever) - hole card becomes a face card
    const avail = this.availableCheats();
    const wants = dealer.bot.cheat ? await dealer.bot.cheat(this.view(dealer, 'dealer', { available: avail })) : false;
    let kind = wants === true ? avail[0] : wants;
    if (!kind || !avail.includes(kind)) kind = false;
    if (kind) {
      cheated = true;
      this.lastCheat = kind;
      this.stats.cheats++;
      this.stats.cheatKinds[kind] = (this.stats.cheatKinds[kind] || 0) + 1;
      if (kind === 'artist') dealer.hand.cards[1] = makeCard(rng.pick(['10', 'J', 'Q', 'K']), '♣');
      else if (kind === 'peek') dealer.peek = true;
      await this.emit('cheat', { dealer: dealer.id, kind });
    }

    // hints are private; a few false hints keep accusations a bluff game
    const hint = new Set();
    const watchers = order.filter((p) => p.status !== 'idle');
    if (cheated) {
      const x = cfg.cheat.hint[kind] ?? 1; // expected number of players who notice
      const n = Math.floor(x) + (rng.chance(x - Math.floor(x)) ? 1 : 0);
      for (const p of rng.shuffle(watchers).slice(0, n)) hint.add(p.id);
    } else if (watchers.length && rng.chance(cfg.cheat.falseHintChance)) {
      hint.add(rng.pick(watchers).id);
      this.stats.falseHints++;
    }

    // accusations
    let correct = 0;
    for (const p of watchers) {
      const acc = p.bot.accuse ? await p.bot.accuse(this.view(p, 'accuse', { hint: hint.has(p.id) })) : false;
      if (!acc) continue;
      if (cheated) {
        correct++;
        this.adjust(p, cfg.cheat.catchPenalty);
        await this.emit('accuse_ok', { by: p.id });
      } else {
        const pay = Math.min(p.chips, cfg.cheat.wrongAccusePenalty);
        this.adjust(p, -pay);
        this.stats.wrongAccusations++;
        await this.emit('accuse_wrong', { by: p.id });
      }
    }
    if (correct > 0) {
      caught = true;
      this.stats.caught++;
      const pay = Math.min(dealer.chips, cfg.cheat.catchPenalty * correct);
      this.adjust(dealer, -pay);
      this.stats.per[dealer.id].dealerDelta -= pay;
    }

    // dealer plays out by the fixed rule
    await this.emit('dealer_reveal', { dealer: dealer.id });
    for (let guard = 0; guard < 20; guard++) {
      const ev = evaluate(dealer.hand);
      if (ev.bust) break;
      const hit = ev.total < 17 || (ev.total === 17 && ev.soft && cfg.dealerHitsSoft17);
      if (!hit) break;
      if (dealer.peek) {
        dealer.peek = false; // one peek per round
        if (this.deck.length) {
          const next = this.deck[this.deck.length - 1];
          const probe = { ...dealer.hand, cards: [...dealer.hand.cards, next] };
          if (evaluate(probe).bust) this.deck.pop(); // burn the bad card
        }
      }
      dealer.hand.cards.push(this.draw(dealer));
      await this.emit('dealer_draw', { dealer: dealer.id });
    }
    dealer.peek = false;
    return { cheated, caught };
  }

  // result of one hand against the dealer, in chips (positive = player wins)
  settleHand(p, hand, dev, ds) {
    const cfg = this.cfg;
    const ev = evaluate(hand);
    const bet = hand === p.hand ? p.bet : hand.bet;
    const ps = score(ev);
    if (p.pride) {
      // Kibir: only a blackjack wins (x5); anything else loses the bet
      if (ev.natural && dev.natural) return 0;
      if (ev.natural) {
        this.stats.prideBlackjacks++;
        return Math.round(bet * cfg.pride.multiplier);
      }
      return -bet;
    }
    let result;
    if (ps < 0) result = -1;
    else if (ds < 0) result = 1;
    else result = ps > ds ? 1 : ps < ds ? -1 : 0;
    if (result === 1) {
      let mult = ev.natural ? cfg.blackjackPays : 1;
      if (p.doubled && hand === p.hand && p.hand.cards.some((c) => c.kind === 'golden_king')) mult *= 2;
      if (p.greed) {
        mult *= 1 + cfg.greed.win;
        this.stats.greedWon++;
      }
      return Math.round(bet * mult);
    }
    if (result === -1) {
      const mult = p.greed ? 1 + cfg.greed.lose : 1;
      if (p.greed) this.stats.greedLost++;
      return -Math.round(bet * mult);
    }
    return 0;
  }

  async payout(dealer, order) {
    const cfg = this.cfg;
    const dev = evaluate(dealer.hand);
    const ds = score(dev);
    let dealerNet = 0; // positive = table profit for the dealer seat

    // duels: only against each other, loser's bet goes to the winner
    const done = new Set();
    for (const p of order) {
      if (!p.duelWith || done.has(p.id)) continue;
      const q = this.players[p.duelWith];
      done.add(p.id);
      done.add(q.id);
      const sp = score(evaluate(p.hand));
      const sq = score(evaluate(q.hand));
      let win = null;
      let lose = null;
      if (sp < 0 && sq < 0) {
        /* both bust: push */
      } else if (sp > sq) {
        win = p;
        lose = q;
      } else if (sq > sp) {
        win = q;
        lose = p;
      }
      if (win) {
        const amt = Math.min(lose.bet, lose.chips);
        this.adjust(win, amt);
        this.adjust(lose, -amt);
        win.lastDelta = amt;
        lose.lastDelta = -amt;
        this.stats.per[win.id].playerDelta += amt;
        this.stats.per[lose.id].playerDelta -= amt;
        await this.emit('duel_result', { winner: win.id, loser: lose.id, amount: amt });
      }
    }

    for (const p of order) {
      if (p.duelWith) continue;
      let delta = 0;
      if (p.status === 'forfeit') {
        delta = -p.bet;
      } else if (p.status === 'fold') {
        delta = -Math.round(p.bet * cfg.slothLossShare);
      } else {
        for (const h of p.hand2 ? [p.hand, p.hand2] : [p.hand]) delta += this.settleHand(p, h, dev, ds);
      }
      if (delta < 0 && p.freeBet) delta = 0; // free bet costs nothing
      delta = Math.max(delta, -p.chips);
      this.adjust(p, delta);
      this.stats.per[p.id].playerDelta += delta;
      p.lastDelta = delta;
      dealerNet -= delta;
    }

    const share = dealerNet > 0 ? cfg.dealerProfitShare : cfg.dealerLossShare;
    let dealerDelta = Math.round(dealerNet * share);
    dealerDelta = Math.max(dealerDelta, -dealer.chips);
    this.adjust(dealer, dealerDelta);
    this.stats.per[dealer.id].dealerDelta += dealerDelta;
    dealer.lastDelta = dealerDelta;
    await this.emit('payout', { dealerNet, dealerDelta });
  }

  async knifePhase(dealer, order, cheated, caught) {
    const cfg = this.cfg;
    const rng = this.rng;

    // consecutive uncaught cheats make the dealer "corrupt"
    if (cheated && !caught) this.undetected++;
    else this.undetected = 0;

    const eligible = order.filter((p) => {
      if (p.status !== 'stand') return false;
      const hands = p.hand2 ? [p.hand, p.hand2] : [p.hand];
      return hands.some((h) => {
        const ev = evaluate(h);
        return !ev.bust && ev.total === 21;
      });
    });
    const dev = evaluate(dealer.hand);
    const dealer21 = !dev.bust && dev.total === 21;
    const corrupt = this.undetected >= cfg.cheat.corruptAfter;

    let stabber = null;
    let kind = null;
    if (eligible.length) {
      const top = Math.max(...eligible.map((p) => p.bet));
      stabber = rng.pick(eligible.filter((p) => p.bet === top));
      kind = 'player21';
    } else if (dealer21) {
      stabber = dealer;
      kind = 'dealer21';
    } else if (corrupt) {
      stabber = dealer;
      kind = 'corrupt';
    }
    if (!stabber) {
      this.stats.noEscapeRounds++;
      return;
    }

    let candidates = this.players.filter((q) => q.id !== stabber.id && q.id !== dealer.id);
    if (kind !== 'player21') {
      // the dealer escapes: not back onto whoever dealt just before them
      candidates = this.players.filter((q) => q.id !== dealer.id && q.id !== this.lastDealerId);
      if (!candidates.length) candidates = this.players.filter((q) => q.id !== dealer.id);
    }
    // Kibir makes you untouchable: nobody can stab you that round (unless there is no one else)
    const touchable = candidates.filter((q) => !q.pride);
    if (touchable.length) candidates = touchable;
    if (!candidates.length) return;
    const ids = candidates.map((q) => q.id);
    const v = this.view(stabber, 'stab', { candidates: ids, kind });
    let target = stabber.bot.stab ? await stabber.bot.stab(v, ids) : rng.pick(ids);
    if (!ids.includes(target)) target = rng.pick(ids);

    this.stats.stabs[kind]++;
    this.lastStabbedBy.set(target, stabber.id);
    this.lastDealerId = dealer.id;
    this.dealerId = target;
    this.undetected = 0;
    this.lastCheat = null; // a new dealer starts with both cheats open
    await this.emit('stab', { from: stabber.id, to: target, kind, oldDealer: dealer.id, candidates: ids });
  }
}

function declaredBy(decl, id) {
  return decl.some((d) => d.p.id === id);
}

function rng_pick(rng, arr) {
  return rng.pick(arr);
}
