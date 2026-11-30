// Balance simulator.
//   node src/sim.js --games 5000 --players 5 --bots steady
//   node src/sim.js --games 5000 --bots steady,bold,vengeful,steady,bold
//   node src/sim.js --set dealerProfitShare=0.3 --set cheat.catchPenalty=150
import { Game, SINS } from './engine.js';
import { makeBot } from './bots.js';

function parseArgs(argv) {
  const opts = { games: 3000, players: 5, bots: ['steady'], seed: 1, set: {} };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--games') opts.games = Number(argv[++i]);
    else if (a === '--players') opts.players = Number(argv[++i]);
    else if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a === '--bots') opts.bots = argv[++i].split(',');
    else if (a === '--set') {
      const [k, v] = argv[++i].split('=');
      const path = k.split('.');
      let o = opts.set;
      while (path.length > 1) o = o[path.shift()] ??= {};
      o[path[0]] = Number(v);
    }
  }
  return opts;
}

export async function runSim({ games, players, bots, seed, set }) {
  const types = Array.from({ length: players }, (_, i) => bots[i % bots.length]);
  const agg = {
    wins: new Array(players).fill(0),
    chips: new Array(players).fill(0),
    sinWins: {},
    sinCount: {},
    dealerRounds: 0,
    dealerDelta: 0,
    playerRounds: 0,
    playerDelta: 0,
    cheats: 0,
    caught: 0,
    wrong: 0,
    falseHints: 0,
    stabs: { player21: 0, dealer21: 0, corrupt: 0 },
    noEscape: 0,
    duels: 0,
    slothCounters: 0,
    sinUses: Object.fromEntries(SINS.map((x) => [x, 0])),
    jokers: 0,
    bloodyRaised: 0,
    bloodyForfeit: 0,
    specials: {},
    effects: {},
    greedWon: 0,
    greedLost: 0,
    prideBlackjacks: 0,
    cheatKinds: {},
    freeBetRounds: 0,
    spread: 0,
    brokeEnd: 0,
    conservationErrors: 0,
  };

  for (let g = 0; g < games; g++) {
    const game = new Game({
      players: types.map((t, i) => ({ name: `${t}-${i + 1}`, bot: makeBot(t) })),
      seed: seed * 100003 + g,
      config: set,
    });
    const res = await game.play();
    const best = Math.max(...res.chips);
    const winners = res.chips.map((c, i) => (c === best ? i : -1)).filter((i) => i >= 0);
    for (const w of winners) {
      agg.wins[w] += 1 / winners.length;
      const sin = res.stats.per[w].sin;
      agg.sinWins[sin] = (agg.sinWins[sin] || 0) + 1 / winners.length;
    }
    for (let i = 0; i < players; i++) {
      agg.chips[i] += res.chips[i];
      const s = res.stats.per[i];
      agg.sinCount[s.sin] = (agg.sinCount[s.sin] || 0) + 1;
      agg.dealerRounds += s.dealerRounds;
      agg.dealerDelta += s.dealerDelta;
      agg.playerRounds += s.playerRounds;
      agg.playerDelta += s.playerDelta;
      if (res.chips[i] === 0) agg.brokeEnd++;
    }
    const st = res.stats;
    agg.cheats += st.cheats;
    agg.caught += st.caught;
    agg.wrong += st.wrongAccusations;
    agg.falseHints += st.falseHints;
    for (const k of Object.keys(agg.stabs)) agg.stabs[k] += st.stabs[k];
    agg.noEscape += st.noEscapeRounds;
    agg.duels += st.duels;
    agg.slothCounters += st.slothCounters;
    for (const k of Object.keys(agg.sinUses)) agg.sinUses[k] += st.sinUses[k];
    agg.jokers += st.jokers.self + st.jokers.table;
    agg.bloodyRaised += st.bloody.raised;
    agg.bloodyForfeit += st.bloody.forfeited;
    for (const [k, v] of Object.entries(st.specials)) agg.specials[k] = (agg.specials[k] || 0) + v;
    for (const [k, v] of Object.entries(st.effects)) agg.effects[k] = (agg.effects[k] || 0) + v;
    for (const [k, v] of Object.entries(st.cheatKinds)) agg.cheatKinds[k] = (agg.cheatKinds[k] || 0) + v;
    agg.greedWon += st.greedWon;
    agg.greedLost += st.greedLost;
    agg.prideBlackjacks += st.prideBlackjacks;
    agg.freeBetRounds += st.freeBetRounds;
    agg.spread += best - Math.min(...res.chips);
    const total = res.chips.reduce((a, b) => a + b, 0) + res.house;
    if (total !== game.initialTotal) agg.conservationErrors++;
  }
  return { agg, types, games, players };
}

function report({ agg, types, games, players }) {
  const rounds = games * 15;
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  const fair = 1 / players;
  console.log(`\n=== ${games} games, ${players} players, bots: ${types.join(', ')} ===`);
  console.log('\nWin rate by seat (fair = ' + pct(fair) + ')');
  agg.wins.forEach((w, i) => {
    console.log(`  seat ${i + 1} (${types[i]}): ${pct(w / games)}   avg final chips ${(agg.chips[i] / games).toFixed(0)}`);
  });
  const dAvg = agg.dealerDelta / agg.dealerRounds;
  const pAvg = agg.playerDelta / agg.playerRounds;
  console.log('\nDealer seat vs player seat (avg chip change per round)');
  console.log(`  as dealer: ${dAvg.toFixed(1)}   as player: ${pAvg.toFixed(1)}   (dealer should be <= player; "avoided" seat)`);
  console.log(`  avg dealer stint: ${(rounds / (agg.stabs.player21 + agg.stabs.dealer21 + agg.stabs.corrupt + games)).toFixed(2)} rounds`);

  const stabs = agg.stabs.player21 + agg.stabs.dealer21 + agg.stabs.corrupt;
  console.log('\nKnife / dealer seat');
  console.log(`  rounds where the dealer seat changed: ${pct(stabs / rounds)}  (player21 ${pct(agg.stabs.player21 / rounds)}, dealer21 ${pct(agg.stabs.dealer21 / rounds)}, corrupt ${pct(agg.stabs.corrupt / rounds)})`);
  console.log(`  rounds with no escape (dealer stuck): ${pct(agg.noEscape / rounds)}`);

  console.log('\nCheating');
  console.log(`  dealer cheats per round: ${pct(agg.cheats / rounds)}   caught when cheating: ${pct(agg.cheats ? agg.caught / agg.cheats : 0)}`);
  console.log(`  wrong accusations per round: ${(agg.wrong / rounds).toFixed(3)}   false hints per round: ${(agg.falseHints / rounds).toFixed(3)}`);

  console.log('\nSins (win share of players holding it vs fair ' + pct(fair) + ')');
  for (const s of Object.keys(agg.sinCount)) {
    console.log(`  ${s.padEnd(6)} held ${String(agg.sinCount[s]).padStart(6)}   win rate ${pct((agg.sinWins[s] || 0) / agg.sinCount[s])}   uses/game ${(agg.sinUses[s] / games).toFixed(2)}`);
  }
  console.log(`  duels/game ${(agg.duels / games).toFixed(2)}   sloth counters/game ${(agg.slothCounters / games).toFixed(2)}`);

  const per = (x) => (x / games).toFixed(2);
  console.log('\nSpecial cards per game (all players, 15 rounds)');
  const names = { joker: 'joker', bloody: 'kanlı', golden_king: 'altın papaz', golden_queen: 'altın kız', golden_jack: 'altın vale', green_king: 'yeşil papaz', blue_queen: 'mavi kız', purple_jack: 'mor vale', picture_ace: 'resimli as' };
  const jk = per(agg.jokers);
  console.log('  ' + [`joker ${jk}`, ...Object.keys(names).filter((k) => k !== 'joker' && k !== 'bloody').map((k) => `${names[k]} ${per(agg.specials[k] || 0)}`), `kanlı ${per(agg.specials.bloody || 0)} (teslim ${per(agg.bloodyForfeit)})`].join(' · '));
  const e = agg.effects;
  console.log(`  split ${per(e.splits || 0)} (altın kız ile ${per(e.goldenQueenSplits || 0)}) · altın vale takası ${per(e.jack_swaps || 0)} · yeşil kayıp ${per(e.green_lost || 0)} · mavi kayıp ${per(e.blue_lost || 0)} · mor engel ${per(e.purple_block || 0)}`);
  console.log(`  Açgözlülük: kazanılan ${per(agg.greedWon)} / kaybedilen ${per(agg.greedLost)} el   Kibir: blackjack ${per(agg.prideBlackjacks)} / kullanım ${per(agg.sinUses.pride)} per game`);
  console.log(`  hileler per game: ${Object.entries(agg.cheatKinds).map(([k, v]) => `${k} ${per(v)}`).join(', ')}`);

  console.log('\nGame shape');
  console.log(`  avg gap between 1st and last: ${(agg.spread / games).toFixed(0)} chips`);
  console.log(`  players ending at 0 chips: ${(agg.brokeEnd / games).toFixed(3)} per game   free-bet rounds/game: ${(agg.freeBetRounds / games).toFixed(2)}`);
  console.log(`  chip conservation errors: ${agg.conservationErrors}`);
}

if (process.argv[1] && process.argv[1].endsWith('sim.js')) {
  const opts = parseArgs(process.argv);
  report(await runSim(opts));
}
