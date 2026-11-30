const engine = require('./engine');
const { chooseTurnMove } = require('./bot');

const TURN_LIMIT = 20000;
const DEFAULT_GAMES = 30;
const DEFAULT_SEED = 20261130;
const MATCHUPS = [
  ['expert', 'random'],
  ['expert', 'medium'],
  ['expert', 'hard'],
  ['hard', 'medium'],
  ['medium', 'random'],
];

function createRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function randomMove(state, color, dice) {
  const moves = engine.getValidMoves(state, color, dice);
  return moves.length ? moves[Math.floor(Math.random() * moves.length)] : null;
}

function rollPair(metrics, isBonus = false) {
  const pair = [engine.rollDice(), engine.rollDice()];
  metrics.dicePairs++;
  if (isBonus) metrics.bonusPairs++;
  if (isDoubleSix(pair)) metrics.doubleSixPairs++;
  return pair;
}

function isDoubleSix(pair) {
  return pair[0] === 6 && pair[1] === 6;
}

function rollInitialDice(metrics) {
  const dice = rollPair(metrics);
  while (isDoubleSix(dice.slice(-2))) dice.push(...rollPair(metrics, true));
  return dice;
}

function addCaptureBonusDice(options, nextId, metrics) {
  let pair;
  do {
    pair = rollPair(metrics, true);
    pair.forEach((value) => options.push({ id: nextId++, value }));
  } while (isDoubleSix(pair));
  return nextId;
}

function play(levelA, levelB, aColor) {
  const game = engine.createGame(['red', 'yellow']);
  let turns = 0;
  let capturesByA = 0;
  let tokensLostByA = 0;
  const metrics = { dicePairs: 0, bonusPairs: 0, doubleSixPairs: 0 };

  while (!game.winner && turns < TURN_LIMIT) {
    const color = game.turn;
    const level = color === aColor ? levelA : levelB;
    let diceOptions = rollInitialDice(metrics).map((value, id) => ({ id, value }));
    let nextDiceId = diceOptions.length;

    while (!game.winner && diceOptions.length > 0) {
      let move;
      if (level === 'random') {
        const available = diceOptions.flatMap((option) =>
          engine.getValidMoves(game, color, option.value).map((tokenIdx) => ({
            tokenIdx,
            id: option.id,
          }))
        );
        move = available.length
          ? available[Math.floor(Math.random() * available.length)]
          : null;
      } else {
        move = chooseTurnMove(game, color, diceOptions, level);
      }

      if (!move) break;

      const option = diceOptions.find(({ id }) => id === move.id);
      if (!option) throw new Error(`Bot selected unavailable die ${move.id}`);

      const result = engine.applyMove(game, color, move.tokenIdx, option.value);
      diceOptions = diceOptions.filter(({ id }) => id !== move.id);
      if (color === aColor) {
        capturesByA += result.captured.length;
      } else {
        tokensLostByA += result.captured.filter((captured) => captured.color === aColor).length;
      }

      if (result.captured.length > 0 || result.reachedFinish) {
        nextDiceId = addCaptureBonusDice(diceOptions, nextDiceId, metrics);
      }
    }

    engine.nextTurn(game, false);
    turns++;
  }

  return { winner: game.winner, turns, capturesByA, tokensLostByA, ...metrics };
}

function runMatch(levelA, levelB, games, seed) {
  const originalRandom = Math.random;
  Math.random = createRandom(seed);

  try {
    const stats = {
      winsA: 0,
      winsB: 0,
      unfinished: 0,
      turns: 0,
      capturesByA: 0,
      tokensLostByA: 0,
      dicePairs: 0,
      bonusPairs: 0,
      doubleSixPairs: 0,
    };

    for (let index = 0; index < games; index++) {
      const aColor = index % 2 === 0 ? 'red' : 'yellow';
      const result = play(levelA, levelB, aColor);
      if (result.winner === aColor) stats.winsA++;
      else if (result.winner) stats.winsB++;
      else stats.unfinished++;

      stats.turns += result.turns;
      stats.capturesByA += result.capturesByA;
      stats.tokensLostByA += result.tokensLostByA;
      stats.dicePairs += result.dicePairs;
      stats.bonusPairs += result.bonusPairs;
      stats.doubleSixPairs += result.doubleSixPairs;
    }

    return stats;
  } finally {
    Math.random = originalRandom;
  }
}

function formatAverage(total, games) {
  return (total / games).toFixed(2);
}

function main(args) {
  const games = args[0] === undefined ? DEFAULT_GAMES : Number(args[0]);
  const seed = args[1] === undefined ? DEFAULT_SEED : Number(args[1]);
  if (!Number.isInteger(games) || games < 1 || !Number.isInteger(seed)) {
    throw new Error('Usage: node server/game/bot-arena.js [games>=1] [integer-seed]');
  }

  const normalizedSeed = seed >>> 0;
  console.log(`Fixed-seed bot arena | games/matchup: ${games} | seed: ${normalizedSeed}`);
  console.log('Fair dice pairs with double-six and capture bonus rolls; strategy comparison excludes live room dice odds.');

  for (let index = 0; index < MATCHUPS.length; index++) {
    const [levelA, levelB] = MATCHUPS[index];
    const stats = runMatch(levelA, levelB, games, (normalizedSeed + index) >>> 0);
    const winRate = (stats.winsA / games) * 100;
    console.log(
      `${levelA} vs ${levelB}: ${stats.winsA}/${games} wins (${winRate.toFixed(1)}%), `
      + `${stats.winsB} opponent wins, ${stats.unfinished} unfinished | `
      + `avg turns ${formatAverage(stats.turns, games)} | `
      + `dice pairs/game ${formatAverage(stats.dicePairs, games)} `
      + `(${formatAverage(stats.doubleSixPairs, games)} double-six, `
      + `${formatAverage(stats.bonusPairs, games)} bonus) | `
      + `captures/game ${formatAverage(stats.capturesByA, games)} | `
      + `tokens lost/game ${formatAverage(stats.tokensLostByA, games)}`
    );
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { createRandom, play, runMatch };
