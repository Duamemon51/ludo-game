const {
  SAFE,
  BASE,
  LAST_TRACK,
  FINISH,
  CAPTURES_TO_UNLOCK_HOME,
  toAbs,
  isDoubleAt,
  getMoveDestination,
  getValidMoves,
  applyMove,
  nextTurn,
} = require('./engine');

// Expert bot time budget.
const EXPERT_MS = Number(process.env.LUDO_BOT_MS) || 350;

/* -------------------------------------------------- */
/* Difficulty settings                                */
/* -------------------------------------------------- */

const LEVEL_STRENGTH = {
  expert: 1,
  hard: 1,
  medium: 1,
  easy: 0.25,
  takeover: 0.10,
};

const QUICK_LEVEL_STRENGTH = {
  expert: 1,
  hard: 1,
  medium: 1,
  easy: 0.23,
  takeover: 0.10,
};

const NORMAL_LEVEL_STRENGTH = {
  expert: 1,
  hard: 1,
  medium: 1,
  easy: 0.25,
  takeover: 0.10,
};

function normalizeLevel(level = 'medium') {
  return LEVEL_STRENGTH[level] !== undefined ? level : 'medium';
}

/*
 * With the configured probability, select the highest-scoring move.
 * Otherwise, select a random alternative.
 *
 * These are move-selection probabilities, not guaranteed match win rates.
 */
function selectPlan(candidates, level = 'medium', strengthOverride) {
  if (!candidates || candidates.length === 0) return null;

  candidates.sort((a, b) => b.value - a.value);

  const best = candidates[0];
  const strength = strengthOverride ?? LEVEL_STRENGTH[normalizeLevel(level)];

  if (candidates.length === 1 || strength >= 1 || Math.random() < strength) {
    return best;
  }

  const alternatives = candidates.slice(1);

  return alternatives[
    Math.floor(Math.random() * alternatives.length)
  ];
}

/* -------------------------------------------------- */
/* Threat and capture detection                       */
/* -------------------------------------------------- */

function isThreatened(state, color, rel, maxDistance = 6) {
  if (rel < 0 || rel > LAST_TRACK) return false;

  const abs = toAbs(color, rel);

  if (SAFE.includes(abs) || isDoubleAt(state, color, abs)) return false;

  for (const other of state.colors) {
    if (other === color) continue;

    for (const p of state.tokens[other]) {
      if (p < 0 || p > LAST_TRACK) continue;

      const distance =
        (abs - toAbs(other, p) + 52) % 52;

      if (distance >= 1 && distance <= maxDistance) {
        return true;
      }
    }
  }

  return false;
}

function captureValueAt(state, color, to) {
  if (to > LAST_TRACK || to < 0) return 0;

  const abs = toAbs(color, to);

  if (
    SAFE.includes(abs)
    || state.colors.some((other) => other !== color && isDoubleAt(state, other, abs))
  ) return 0;

  let value = 0;

  for (const other of state.colors) {
    if (other === color) continue;

    for (const p of state.tokens[other]) {
      if (
        p >= 0 &&
        p <= LAST_TRACK &&
        toAbs(other, p) === abs
      ) {
        value += 50 + tokenValue(p) * 0.9;
      }
    }
  }

  return value;
}

/* -------------------------------------------------- */
/* Move scoring                                       */
/* -------------------------------------------------- */

function scoreMove(state, color, tokenIdx, dice) {
  const from = state.tokens[color][tokenIdx];

  const to = getMoveDestination(
    state,
    color,
    from,
    dice
  );

  let score = 0;

  // Prefer capturing opponents who have made more progress.
  score += captureValueAt(state, color, to);

  // Favor advancing the token closest to finishing.
  score += (tokenValue(to) - tokenValue(from)) * 0.75;

  // Finish a token.
  if (to === FINISH) {
    score += 40;
  }

  // Bring a token out of base.
  if (from === BASE) {
    score += 30;
  }

  // Reach a safe square.
  if (
    to >= 0 &&
    to <= LAST_TRACK &&
    SAFE.includes(toAbs(color, to))
  ) {
    score += 20;
  }

  // Move into home lane.
  if (to > LAST_TRACK && to < FINISH) {
    score += 15;
  }

  const riskImprovement = hitRisk(state, color, from) - hitRisk(state, color, to);
  score += riskImprovement * Math.max(10, from + 10) * 8;

  score += dice;

  return score;
}

function scoringMove(state, color, dice, moves) {
  let best = moves[0];
  let bestScore = -Infinity;

  for (const tokenIdx of moves) {
    const score = scoreMove(state, color, tokenIdx, dice);

    if (score > bestScore) {
      bestScore = score;
      best = tokenIdx;
    }
  }

  return best;
}

/* -------------------------------------------------- */
/* State cloning                                      */
/* -------------------------------------------------- */

function cloneState(state) {
  const tokens = {};

  for (const color of state.colors) {
    tokens[color] = state.tokens[color].slice();
  }

  return {
    colors: state.colors,
    tokens,
    captures: { ...state.captures },
    tokensToWin: state.tokensToWin,
    turn: state.turn,
    winner: state.winner,
  };
}

/* -------------------------------------------------- */
/* Opponent capture risk                               */
/* -------------------------------------------------- */

function hitRisk(state, color, rel) {
  if (rel < 0 || rel > LAST_TRACK) return 0;

  const abs = toAbs(color, rel);

  if (SAFE.includes(abs) || isDoubleAt(state, color, abs)) return 0;

  const hits = new Set();

  for (const other of state.colors) {
    if (other === color) continue;

    for (const p of state.tokens[other]) {
      if (p < 0 || p > LAST_TRACK) continue;

      const distance =
        (abs - toAbs(other, p) + 52) % 52;

      if (
        distance >= 1 &&
        distance <= 6 &&
        getMoveDestination(state, other, p, distance) <= LAST_TRACK
      ) {
        hits.add(distance);
      }
    }
  }

  const oneDieChance = hits.size / 6;
  return 1 - ((1 - oneDieChance) ** 2);
}

/* -------------------------------------------------- */
/* Position evaluation                                */
/* -------------------------------------------------- */

function tokenValue(pos) {
  if (pos === BASE) return 0;

  if (pos === FINISH) {
    return 190;
  }

  return pos + 8 + pos * pos * 0.02;
}

function captureSetupValue(state, color, rel) {
  if (
    state.captures[color] >= CAPTURES_TO_UNLOCK_HOME ||
    rel < 0 ||
    rel > LAST_TRACK
  ) {
    return 0;
  }

  const abs = toAbs(color, rel);
  let value = 0;

  for (const other of state.colors) {
    if (other === color) continue;

    for (const pos of state.tokens[other]) {
      if (pos < 0 || pos > LAST_TRACK) continue;

      const target = toAbs(other, pos);
      if (SAFE.includes(target) || isDoubleAt(state, other, target)) continue;

      const distance = (target - abs + 52) % 52;
      if (distance >= 1 && distance <= 6) {
        value += 45 + Math.min(tokenValue(pos) * 0.2, 30) + (7 - distance) * 6;
      }
    }
  }

  return value;
}

function captureSetupScore(state, color) {
  return state.tokens[color].reduce(
    (total, pos) => total + captureSetupValue(state, color, pos),
    0
  );
}

function sideScore(state, color) {
  let score = state.captures[color] * 8;

  for (const pos of state.tokens[color]) {
    const value = tokenValue(pos);

    score += value;

    if (pos >= 0 && pos < FINISH) {
      // Home lane is safe.
      if (pos > LAST_TRACK) {
        score += 4 + (pos - LAST_TRACK) * 1.5;
      }

      // Safe square.
      else if (SAFE.includes(toAbs(color, pos))) {
        score += 3;
      }

      // Possible opponent capture.
      else {
        score -= value * hitRisk(state, color, pos) * 2;
      }
    }
  }

  return score;
}

function evaluate(state, me) {
  const opponents = state.colors.filter(
    (color) => color !== me
  );

  let total = 0;
  let strongestOpponent = -Infinity;

  for (const color of opponents) {
    const score = sideScore(state, color);

    total += score;

    if (score > strongestOpponent) {
      strongestOpponent = score;
    }
  }

  if (opponents.length === 0) {
    return sideScore(state, me);
  }

  return (
    sideScore(state, me) -
    0.6 * (total / opponents.length) -
    0.4 * strongestOpponent
  );
}

function evaluateExpertReply(state, me) {
  const opponents = state.colors.filter((color) => color !== me);
  if (opponents.length === 0) return evaluate(state, me);

  let worstReply = Infinity;

  for (const opponent of opponents) {
    let expectedReply = 0;

    for (let dice = 1; dice <= 6; dice++) {
      const moves = getValidMoves(state, opponent, dice);
      if (moves.length === 0) {
        expectedReply += evaluate(state, me);
        continue;
      }

      let opponentBest = Infinity;
      for (const tokenIdx of moves) {
        const reply = cloneState(state);
        applyMove(reply, opponent, tokenIdx, dice);
        const value = reply.winner === opponent
          ? -100000
          : evaluate(reply, me);
        opponentBest = Math.min(opponentBest, value);
      }
      expectedReply += opponentBest;
    }

    worstReply = Math.min(worstReply, expectedReply / 6);
  }

  return worstReply;
}

// Weighted representatives cover dice-total ranges; double-six keeps its exact 1/36 weight.
const EXPERT_OPPONENT_PAIR_SCENARIOS = [
  { dice: [1, 2], weight: 3 },
  { dice: [1, 4], weight: 7 },
  { dice: [1, 6], weight: 11 },
  { dice: [3, 6], weight: 9 },
  { dice: [5, 6], weight: 5 },
  { dice: [6, 6], weight: 1 },
];

// Sample non-double bonus pairs; the separate double-six branch keeps its exact 1/36 weight.
const EXPERT_BONUS_PAIR_SAMPLES = [
  [1, 1],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 6],
  [1, 6],
];

function evaluateExpertTurnReply(state, me) {
  const opponents = state.colors.filter((color) => color !== me);
  if (opponents.length === 0) return evaluate(state, me);

  const positionKey = (current) => current.colors.map((color) =>
    `${current.captures[color]}:${current.tokens[color].join(',')}`
  ).join(';') + `|${current.winner || ''}`;

  let worstReply = Infinity;

  for (const opponent of opponents) {
    const planCache = new Map();
    const bonusCache = new Map();

    function planOpponentDice(current, remainingDice) {
      if (current.winner) {
        return current.winner === me ? 100000 : -100000;
      }

      const diceKey = remainingDice.slice().sort((a, b) => a - b).join(',');
      const key = `${positionKey(current)}|${diceKey}`;
      if (planCache.has(key)) return planCache.get(key);

      let bestReply = Infinity;
      let hasMove = false;

      for (let dieIndex = 0; dieIndex < remainingDice.length; dieIndex++) {
        const die = remainingDice[dieIndex];
        for (const tokenIdx of getValidMoves(current, opponent, die)) {
          hasMove = true;
          const next = cloneState(current);
          const result = applyMove(next, opponent, tokenIdx, die);
          let value;

          if (next.winner === opponent) {
            value = -100000;
          } else {
            const nextDice = remainingDice.filter((_, index) => index !== dieIndex);
            value = result.captured.length > 0 || result.reachedFinish
              ? rollOpponentBonusPair(next, nextDice, 1)
              : planOpponentDice(next, nextDice);
          }

          bestReply = Math.min(bestReply, value);
        }
      }

      const value = hasMove ? bestReply : evaluate(current, me);
      planCache.set(key, value);
      return value;
    }

    function bestOpponentMove(current, availableDice) {
      let bestReply = Infinity;
      let hasMove = false;
      for (const die of availableDice) {
        for (const tokenIdx of getValidMoves(current, opponent, die)) {
          hasMove = true;
          const next = cloneState(current);
          applyMove(next, opponent, tokenIdx, die);
          const value = next.winner === opponent
            ? -100000
            : evaluate(next, me);
          bestReply = Math.min(bestReply, value);
        }
      }
      return hasMove ? bestReply : evaluate(current, me);
    }

    function rollOpponentBonusPair(current, remainingDice, chainedRollsRemaining) {
      const diceKey = remainingDice.slice().sort((a, b) => a - b).join(',');
      const key = `${positionKey(current)}|${diceKey}|${chainedRollsRemaining}`;
      if (bonusCache.has(key)) return bonusCache.get(key);

      const sampledReply = EXPERT_BONUS_PAIR_SAMPLES.reduce((total, [firstDie, secondDie]) =>
        total + bestOpponentMove(
          current,
          [...remainingDice, firstDie, secondDie]
        ), 0);
      const doubleSixDice = [...remainingDice, 6, 6];
      const doubleSixValue = chainedRollsRemaining > 0
        ? rollOpponentBonusPair(current, doubleSixDice, chainedRollsRemaining - 1)
        : bestOpponentMove(current, doubleSixDice);
      const value = (
        (sampledReply / EXPERT_BONUS_PAIR_SAMPLES.length) * 35
        + doubleSixValue
      ) / 36;
      bonusCache.set(key, value);
      return value;
    }

    let expectedReply = 0;
    for (const { dice, weight } of EXPERT_OPPONENT_PAIR_SCENARIOS) {
      const value = dice[0] === 6 && dice[1] === 6
        ? rollOpponentBonusPair(state, dice, 1)
        : planOpponentDice(state, dice);
      expectedReply += value * weight;
    }

    worstReply = Math.min(worstReply, expectedReply / 36);
  }

  return worstReply;
}

function evaluatePlanPosition(state, me, level) {
  const positionValue = evaluate(state, me);
  if (level === 'expert') return evaluateExpertTurnReply(state, me);
  if (level === 'hard') return evaluateExpertReply(state, me);
  if (level === 'medium') {
    return positionValue * 0.65 + evaluateExpertReply(state, me) * 0.35;
  }
  return positionValue;
}

/* -------------------------------------------------- */
/* Look-ahead search                                  */
/* -------------------------------------------------- */

function chanceValue(state, depth, me, ctx) {
  if (state.winner) {
    return state.winner === me
      ? 100000 + depth
      : -100000 - depth;
  }

  if (depth === 0) {
    return evaluate(state, me);
  }

  if (Date.now() > ctx.deadline) {
    ctx.timedOut = true;
    return evaluate(state, me);
  }

  const color = state.turn;
  const maximizing = color === me;

  let total = 0;

  for (let dice = 1; dice <= 6; dice++) {
    if (Date.now() > ctx.deadline) {
      ctx.timedOut = true;
      return evaluate(state, me);
    }

    const moves = getValidMoves(state, color, dice);

    if (moves.length === 0) {
      const next = cloneState(state);

      nextTurn(next, false);

      total += chanceValue(
        next,
        depth - 1,
        me,
        ctx
      );

      continue;
    }

    let best = maximizing
      ? -Infinity
      : Infinity;

    for (const tokenIdx of moves) {
      const next = cloneState(state);

      const { extraTurn } = applyMove(
        next,
        color,
        tokenIdx,
        dice
      );

      nextTurn(next, extraTurn);

      const value = chanceValue(
        next,
        depth - 1,
        me,
        ctx
      );

      if (maximizing) {
        best = Math.max(best, value);
      } else {
        best = Math.min(best, value);
      }

      if (ctx.timedOut) {
        return evaluate(state, me);
      }
    }

    total += best;
  }

  return total / 6;
}

/* -------------------------------------------------- */
/* Iterative deepening                                */
/* -------------------------------------------------- */

function searchMove(
  state,
  color,
  dice,
  moves,
  maxDepth,
  budgetMs
) {
  const deadline = Date.now() + budgetMs;

  let bestMove = scoringMove(
    state,
    color,
    dice,
    moves
  );

  for (let depth = 1; depth <= maxDepth; depth++) {
    const ctx = {
      deadline,
      timedOut: false,
    };

    let depthBest = null;
    let depthBestValue = -Infinity;

    for (const tokenIdx of moves) {
      if (Date.now() > deadline) {
        ctx.timedOut = true;
        break;
      }

      const next = cloneState(state);

      const { extraTurn } = applyMove(
        next,
        color,
        tokenIdx,
        dice
      );

      nextTurn(next, extraTurn);

      const value = chanceValue(
        next,
        depth,
        color,
        ctx
      );

      if (value > depthBestValue) {
        depthBestValue = value;
        depthBest = tokenIdx;
      }

      if (ctx.timedOut) break;
    }

    // Keep only fully completed searches.
    if (ctx.timedOut || depthBest === null) {
      break;
    }

    bestMove = depthBest;
  }

  return bestMove;
}

/* -------------------------------------------------- */
/* Full-turn planning                                 */
/* -------------------------------------------------- */

/*
 * Plans moves across all currently available dice options.
 *
 * Returns:
 * {
 *   tokenIdx: number,
 *   id: diceOptionId
 * }
 *
 * The server can continue calling this after each move.
 */

function chooseTurnMove(
  state,
  color,
  diceOptions,
  level = 'medium'
) {
  if (!Array.isArray(diceOptions) || diceOptions.length === 0) {
    return null;
  }

  level = normalizeLevel(level);

  const options = diceOptions.map(({ id, value }) => ({
    id,
    value,
  }));
  const captureMoveKeys = new Set();
  const priorityMoveKeys = new Set();
  const baseOpeningMoveKeys = new Set();
  const safeLandingMoveKeys = new Set();
  const safeDepartureMoveKeys = new Set();
  const lapMoveKeys = new Set();

  for (const { id, value } of options) {
    for (const tokenIdx of getValidMoves(state, color, value)) {
      const next = cloneState(state);
      const result = applyMove(next, color, tokenIdx, value);
      const moveKey = `${id}:${tokenIdx}`;
      const from = state.tokens[color][tokenIdx];
      const to = getMoveDestination(state, color, from, value);

      if (
        level === 'expert'
        && to >= 0
        && to <= LAST_TRACK
        && SAFE.includes(toAbs(color, to))
      ) {
        safeLandingMoveKeys.add(moveKey);
      }

      if (value === 6 && state.tokens[color][tokenIdx] === BASE) {
        baseOpeningMoveKeys.add(moveKey);
      }

      if (
        level === 'expert'
        && state.captures[color] < CAPTURES_TO_UNLOCK_HOME
        && from >= 0
        && from <= LAST_TRACK
        && SAFE.includes(toAbs(color, from))
        && to <= LAST_TRACK
        && !SAFE.includes(toAbs(color, to))
      ) {
        safeDepartureMoveKeys.add(moveKey);
      }

      if (
        level === 'expert'
        && state.captures[color] < CAPTURES_TO_UNLOCK_HOME
        && from >= 0
        && from <= LAST_TRACK
        && from + value > LAST_TRACK
        && to <= LAST_TRACK
      ) {
        lapMoveKeys.add(moveKey);
      }

      if (result.captured.length > 0) {
        captureMoveKeys.add(moveKey);
        priorityMoveKeys.add(moveKey);
      } else if (result.reachedFinish) {
        priorityMoveKeys.add(moveKey);
      }
    }
  }
  const canCaptureThisTurn = captureMoveKeys.size > 0;
  const planPositionCache = new Map();

  function getPlanPositionValue(current) {
    const key = current.colors
      .map((playerColor) =>
        `${current.captures[playerColor]}:${current.tokens[playerColor].join(',')}`
      )
      .join(';');
    if (planPositionCache.has(key)) return planPositionCache.get(key);

    const positionValue = evaluatePlanPosition(current, color, level);
    const captureSetup = level === 'expert' && !canCaptureThisTurn
      ? captureSetupScore(current, color)
      : 0;
    const value = positionValue + captureSetup;
    planPositionCache.set(key, value);
    return value;
  }

  // Keep the best complete-turn plan for each possible first move.
  const candidateMap = new Map();

  function saveCandidate(
    firstMove,
    value,
    isWinningPlan = false,
    hasCapture = false,
    homeStopViolation = false
  ) {
    if (!firstMove) return;

    const key = `${firstMove.id}:${firstMove.tokenIdx}`;

    const existing = candidateMap.get(key);

    if (
      !existing
      || (isWinningPlan && !existing.isWinningPlan)
      || (
        isWinningPlan === existing.isWinningPlan
        && hasCapture
        && !existing.hasCapture
      )
      || (
        isWinningPlan === existing.isWinningPlan
        && hasCapture === existing.hasCapture
        && !homeStopViolation
        && existing.homeStopViolation
      )
      || (
        isWinningPlan === existing.isWinningPlan
        && hasCapture === existing.hasCapture
        && homeStopViolation === existing.homeStopViolation
        && value > existing.value
      )
    ) {
      candidateMap.set(key, {
        firstMove,
        value,
        isWinningPlan,
        hasCapture,
        homeStopViolation,
      });
    }
  }

  function search(
    current,
    remaining,
    firstMove,
    tacticalScore,
    capturedInPlan = false,
    homeStopViolationInPlan = false
  ) {
    if (current.winner) {
      saveCandidate(
        firstMove,
        current.winner === color
          ? 100000 + tacticalScore
          : -100000 + tacticalScore,
        current.winner === color,
        capturedInPlan,
        homeStopViolationInPlan
      );

      return;
    }

    const choices = remaining.flatMap((option) =>
      getValidMoves(
        current,
        color,
        option.value
      ).map((tokenIdx) => ({
        ...option,
        tokenIdx,
      }))
    );

    // No remaining usable dice.
    if (choices.length === 0) {
      if (firstMove) {
        saveCandidate(
          firstMove,
          getPlanPositionValue(current) + tacticalScore,
          false,
          capturedInPlan,
          homeStopViolationInPlan
        );
      }

      return;
    }

    for (const choice of choices) {
      const next = cloneState(current);

      const result = applyMove(
        next,
        color,
        choice.tokenIdx,
        choice.value
      );

      const nextFirstMove = firstMove || {
        tokenIdx: choice.tokenIdx,
        id: choice.id,
      };
      const nextCapturedInPlan = capturedInPlan || result.captured.length > 0;
      const from = current.tokens[color][choice.tokenIdx];
      const hasOtherTokenMove = choices.some(
        (otherChoice) => otherChoice.tokenIdx !== choice.tokenIdx
      );
      const violatesHomeStopPreference = (
        current.captures[color] < CAPTURES_TO_UNLOCK_HOME
        && from >= LAST_TRACK - 1
        && from <= LAST_TRACK
        && hasOtherTokenMove
        && result.captured.length === 0
      );

      const moveScore = scoreMove(
        current,
        color,
        choice.tokenIdx,
        choice.value
      );

      const nextRemaining = remaining.filter(
        (option) => option.id !== choice.id
      );

      search(
        next,
        nextRemaining,
        nextFirstMove,
        tacticalScore + moveScore * 0.15,
        nextCapturedInPlan,
        homeStopViolationInPlan || violatesHomeStopPreference
      );
    }
  }

  search(
    state,
    options,
    null,
    0
  );

  const allCandidates = Array.from(candidateMap.values());
  const winningCandidates = allCandidates.filter(({ isWinningPlan }) => isWinningPlan);
  const immediateCaptureCandidates = level === 'expert'
    ? allCandidates.filter(({ firstMove }) =>
      captureMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const captureCandidates = level === 'expert'
    ? allCandidates.filter(({ hasCapture }) => hasCapture)
    : [];
  const priorityCandidates = level === 'expert'
    ? allCandidates.filter(({ firstMove }) =>
      priorityMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const baseOpeningCandidates = level === 'expert'
    ? allCandidates.filter(({ firstMove }) =>
      baseOpeningMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const homeStopRespectingCandidates = level === 'expert'
    ? allCandidates.filter(({ homeStopViolation }) => !homeStopViolation)
    : [];
  const safeLandingCandidates = level === 'expert'
    ? allCandidates.filter(({ firstMove }) =>
      safeLandingMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
      && !lapMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const safeHoldingCandidates = level === 'expert' && safeDepartureMoveKeys.size > 0
    ? allCandidates.filter(({ firstMove }) =>
      !safeDepartureMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const noLapCandidates = level === 'expert' && lapMoveKeys.size > 0
    ? allCandidates.filter(({ firstMove }) =>
      !lapMoveKeys.has(`${firstMove.id}:${firstMove.tokenIdx}`)
    )
    : [];
  const safeLapCandidates = level === 'expert'
    ? allCandidates.filter(({ firstMove }) => {
      const key = `${firstMove.id}:${firstMove.tokenIdx}`;
      return safeLandingMoveKeys.has(key) && lapMoveKeys.has(key);
    })
    : [];
  const candidates = winningCandidates.length > 0
    ? winningCandidates
    : immediateCaptureCandidates.length > 0
    ? immediateCaptureCandidates
    : captureCandidates.length > 0
    ? captureCandidates
    : priorityCandidates.length > 0
    ? priorityCandidates
    : baseOpeningCandidates.length > 0
    ? baseOpeningCandidates
    : homeStopRespectingCandidates.length > 0
    ? homeStopRespectingCandidates
    : safeLandingCandidates.length > 0
    ? safeLandingCandidates
    : safeHoldingCandidates.length > 0
    ? safeHoldingCandidates
    : noLapCandidates.length > 0
    ? noLapCandidates
    : safeLapCandidates.length > 0
    ? safeLapCandidates
    : allCandidates;
  const strength = state.tokensToWin === 1
    ? QUICK_LEVEL_STRENGTH[level]
    : NORMAL_LEVEL_STRENGTH[level];

  const selected = selectPlan(
    candidates,
    level,
    strength
  );

  return selected
    ? selected.firstMove
    : null;
}

function findCaptureDicePair(state, color) {
  let bestPair = null;
  let bestScore = -Infinity;

  for (let first = 1; first <= 6; first++) {
    for (let second = first; second <= 6; second++) {
      let pairScore = -Infinity;

      function search(current, remaining, captureScore) {
        const choices = remaining.flatMap(({ id, value }) =>
          getValidMoves(current, color, value).map((tokenIdx) => ({
            id,
            value,
            tokenIdx,
          }))
        );

        for (const choice of choices) {
          const next = cloneState(current);
          const moveScore = scoreMove(current, color, choice.tokenIdx, choice.value);
          const result = applyMove(next, color, choice.tokenIdx, choice.value);
          const nextCaptureScore = captureScore + (
            result.captured.length > 0 ? moveScore : 0
          );

          if (result.captured.length > 0) {
            pairScore = Math.max(pairScore, nextCaptureScore);
          }

          if (next.winner === color) continue;

          search(
            next,
            remaining.filter(({ id }) => id !== choice.id),
            nextCaptureScore
          );
        }
      }

      search(state, [{ id: 0, value: first }, { id: 1, value: second }], 0);

      if (pairScore > bestScore) {
        bestScore = pairScore;
        bestPair = [first, second];
      }
    }
  }

  return bestPair;
}

/* -------------------------------------------------- */
/* Single-dice move selection                         */
/* -------------------------------------------------- */

function chooseMove(
  state,
  color,
  dice,
  level = 'medium'
) {
  const moves = getValidMoves(
    state,
    color,
    dice
  );

  if (moves.length === 0) return null;

  if (moves.length === 1) {
    return moves[0];
  }

  level = normalizeLevel(level);

  if (level === 'expert' || level === 'hard') {
    return searchMove(
      state,
      color,
      dice,
      moves,
      8,
      EXPERT_MS
    );
  }

  const candidates = moves.map((tokenIdx) => ({
    tokenIdx,
    value: scoreMove(
      state,
      color,
      tokenIdx,
      dice
    ),
  }));

  const selected = selectPlan(
    candidates,
    level
  );

  return selected
    ? selected.tokenIdx
    : moves[0];
}

/* -------------------------------------------------- */
/* Exports                                            */
/* -------------------------------------------------- */

module.exports = {
  chooseMove,
  chooseTurnMove,
  findCaptureDicePair,
  scoreMove,
  isThreatened,
  evaluateExpertReply,
  evaluateExpertTurnReply,
  LEVEL_STRENGTH,
};