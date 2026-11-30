const assert = require('node:assert/strict');
const { createRandom, runMatch } = require('./bot-arena');

const firstRandom = createRandom(123);
const secondRandom = createRandom(123);
assert.deepStrictEqual(
  Array.from({ length: 10 }, () => firstRandom()),
  Array.from({ length: 10 }, () => secondRandom())
);

const firstMatch = runMatch('expert', 'random', 1, 456);
const repeatedMatch = runMatch('expert', 'random', 1, 456);
assert.deepStrictEqual(repeatedMatch, firstMatch, 'a fixed seed should repeat the same match');
assert.strictEqual(firstMatch.winsA + firstMatch.winsB + firstMatch.unfinished, 1);
assert.ok(firstMatch.dicePairs >= 1, 'matches should roll dice in pairs');
assert.ok(firstMatch.doubleSixPairs <= firstMatch.dicePairs);
assert.ok(firstMatch.bonusPairs <= firstMatch.dicePairs);

console.log('PASS: bot arena is reproducible and simulates paired dice and bonus rolls');
