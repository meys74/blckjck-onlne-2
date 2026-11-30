# Knife 21 — rule engine + balance simulator (v0.3)

4–5 player online blackjack. **Making 21 lets you stab a rival into the dealer seat, and the dealer seat is the one nobody wants.**
This package is the rules only (no UI, no network): one engine, three heuristic bots, a playable page (`node ui/build.js` → `dist/`), and a simulator that plays
thousands of games to measure balance. The future web UI and the server will both use `src/engine.js`.

```
npm test                      # 36 rule tests
npm run sim                   # 3000 games, 5 identical bots
node src/sim.js --games 10000 --players 5 --bots steady,bold,vengeful,steady,bold
node src/sim.js --set dealerLossShare=0.8 --set cheat.catchPenalty=60     # try other numbers
```

All balance numbers live in `src/config.js`.

## Rules implemented in v0.1

**Goal.** 15 rounds, 1000 chips each, bet 50–250. Most chips at the end wins. Nobody is eliminated: at 0 chips you play a free minimum bet (you keep winnings, lose nothing).

**Round.** bet → deal face down (you only see your own cards) → **hidden phase** (joker, bloody card, sins are decided blind) → cards open, dealer shows one card → players act from the dealer's left → dealer cheats / is accused → dealer plays (hits soft 17) → payout → knife.

**Knife / dealer seat.**
- A player who ends on exactly 21 *must* stab someone. The target becomes the dealer. The stabbed player cannot be the stabber or the dealer being replaced. Several 21s: highest bet stabs.
- No player 21 but the dealer makes 21: the dealer escapes by stabbing a player (not whoever dealt just before them).
- A dealer who cheated 2 rounds in a row without being caught is *corrupt* and also escapes by stabbing.
- The first dealer is whoever draws the lowest card.

**Dealer seat is a penalty.** No sins, no special cards except Picture Ace, and the dealer keeps only 30% of the table's profit but pays 70% of its losses (config). Their only weapon is cheating.

**Dealer cheats (one per round, two kinds).** Eli çabuk was removed. A cheat that was just used is locked until the dealer uses the other one (the lock resets whenever the dealer seat changes). Streak mechanics are gone entirely; the only counter left is the "corrupt" one (2 consecutive uncaught cheating rounds let the dealer escape by stabbing). Because of the lock, those 2 rounds are necessarily both cheats.
| cheat | effect | how visible |
|---|---|---|
| Dikiz | sees the next card and burns it if it would bust them | ~0.4 players notice |
| Sanatsever | hole card becomes a face card (only good behind a 7+) | ~1 player notices |

A noticed cheat sends a private hint; a few false hints are also sent when the dealer is honest. Anyone can accuse: a correct accusation pays the accuser 40 chips out of the dealer's stack, a wrong one costs the accuser 40.

**Sins (all 7, single-use).** No sins in rounds 1–2. At round 3 each player is offered 2 random sins and keeps one; it can be used once. At round 13 everyone gets 1 random sin (no choice), replacing whatever was left unused. A dealer cannot use sins but keeps the unused one until the seat changes. Tembellik now refunds the whole bet (free fold; `slothLossShare` = 0) and is a free counter against Öfke.
- Şehvet: random ♥ card to a rival. Tembellik: fold for half the bet; also counters Öfke. Öfke: duel. Kıskançlık: copy a random card from a rival. (all declared blind)
- Açgözlülük (blind): this hand pays +40% on a win, costs +25% on a loss.
- Oburluk (on your turn): 3 random cards, you pick the one you draw; no double that round.
- Kibir (declared before the bet): max bet, one of your two cards stays hidden from you, no double/split, blackjack pays 5x, any other result loses the bet (push vs a dealer blackjack). Nobody can stab you that round (unless everyone else is also Kibir).

**Special cards (all 10).** Kanlı (bet ≥ 2× or forfeit; 10% chance later hits match its rank), Joker (first deal only, forced: bust limit 22, or every other hand loses 1–5), Resimli As (1/10/11; the only one the dealer can get), Altın papaz (won double = 2× payout), Altın kız (split without a pair), Altın vale (once, with 2 cards: replace the neighbouring card with a random one), Yeşil papaz (vanishes if you draw another card), Mavi kız (vanishes if another 10-value card joins the hand), Mor vale (a 10-value card that would join the hand vanishes instead). Coloured-card reactions only trigger on cards drawn after the initial deal. Kibir players never receive the negative cards.

**Split.** Pair or Altın kız, only as the first action, second hand gets an equal bet, no double or re-split afterwards, 21 after a split is not a blackjack.

## What the simulator says (6000 games, mixed bots, `balance-report-v0.3.txt`)

Seat win rates stay within about 19–21 % (fair 20 %), the dealer seat is still the worse one (≈ −38 vs −10 chips/round) and chip conservation holds. With single-use sins the spread between sins shrank (about 18.7–22.3 % for identical bots, Oburluk still highest). See the report file for the full table.

## Known weak spots / to decide next
- Kibir (×5) almost never lands for the bots (blackjack ~0.03 per game); Tembellik and Kıskançlık are weakest, Oburluk strongest. Numbers are first-pass; the bots are crude.
- Bold bots win more often than careful ones (most-chips-wins rewards variance).
- Not built yet: online rooms (the server must hold the deck and hidden cards; clients only get their own view).
