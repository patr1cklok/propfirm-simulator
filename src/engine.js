/**
 * PropFirm Simulator Mathematical Engine
 *
 * Computes exact probabilities via backward-by-high-water-mark Dynamic Programming
 * (Gauss-Seidel over absorbing Markov chains) and runs fast Monte Carlo cohort
 * simulations for both Evaluation and Funded (PA) payout stages.
 */

export const DRAWDOWN_MODES = {
  TRAILING_UNCAPPED: 'trailing_uncapped',
  TRAILING_CAPPED: 'trailing_capped',
  STATIC: 'static',
};

export const DEFAULT_CONFIG = {
  initialBalance: 50000,
  maxDrawdown: 2000,
  evalTargetProfit: 3000, // 53000
  payoutTargetBalance: 53000,
  minRemainingBalance: 52100, // max 1st payout = 900
  safetyNetOffset: 100, // Apex PA trailing locks at initialBalance + 100 = 50100
  evalDrawdownMode: DRAWDOWN_MODES.TRAILING_UNCAPPED,
  fundedDrawdownMode: DRAWDOWN_MODES.TRAILING_CAPPED,
  winRate: 0.45, // 45%
  rr: 2.0, // 1:2 Risk-Reward
  evalCost: 50,
  activationFee: 0,
  attempts: 100,
  payoutCycles: 1, // 1 = first payout only; >1 = multi-payout lifecycle
  selectedRisk: 400,
};

function gcdInt(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * Computes exact (or high-resolution quantized) pass probability and expected trades
 * for a single phase using backward-by-peak Dynamic Programming.
 *
 * State space:
 *   x = balance - baseFloor (where baseFloor = initialFloor)
 *   h = highWaterMark - baseFloor (non-decreasing!)
 *
 * Because h never decreases, layers h = targetX - 1 down to startX form a DAG,
 * and each layer h is a small 1D absorbing Markov chain solved via Gauss-Seidel.
 */
export function solveExactPhase({
  startBalance,
  initialFloor,
  targetBalance,
  maxDrawdown,
  drawdownMode = DRAWDOWN_MODES.TRAILING_UNCAPPED,
  lockFloorBalance = null,
  winRate,
  rr,
  riskAmount,
  mcTrials = 24000,
}) {
  if (targetBalance <= startBalance) {
    return { passProb: 1, expectedTrades: 0, expectedPassTrades: 0, gridUnit: 1, exactGrid: true };
  }
  if (startBalance <= initialFloor || riskAmount <= 0 || maxDrawdown <= 0) {
    return { passProb: 0, expectedTrades: 0, expectedPassTrades: 0, gridUnit: 1, exactGrid: true };
  }
  if (winRate <= 0) {
    return { passProb: 0, expectedTrades: 1, expectedPassTrades: 0, gridUnit: 1, exactGrid: true };
  }
  if (winRate >= 1) {
    const winAmt = riskAmount * rr;
    const trades = Math.ceil((targetBalance - startBalance) / winAmt);
    return { passProb: 1, expectedTrades: trades, expectedPassTrades: trades, gridUnit: 1, exactGrid: true };
  }

  const startOffset = startBalance - initialFloor;
  const targetOffset = targetBalance - initialFloor;
  const winDollar = riskAmount * rr;
  const lossDollar = riskAmount;

  // Check if exact integer grid fits within MAX_GRID_T for zero-error Markov DP
  const scale = 100;
  const g = gcdInt(
    gcdInt(Math.round(winDollar * scale), Math.round(lossDollar * scale)),
    gcdInt(Math.round(startOffset * scale), Math.round(targetOffset * scale))
  );
  const g2 = gcdInt(g, Math.round(maxDrawdown * scale));
  const lockOffset =
    lockFloorBalance !== null ? Math.max(0, lockFloorBalance - initialFloor) : null;
  const g3 = lockOffset !== null ? gcdInt(g2, Math.round(lockOffset * scale)) : g2;

  const exactUnit = g3 / scale;
  const MAX_GRID_T = 140;

  if (targetOffset / exactUnit > MAX_GRID_T) {
    // High-speed deterministic Monte Carlo preserves exact continuous/boundary thresholds
    // (e.g. floor(2000 / 333) = 6 losses) without grid-smearing bias.
    let s = 2463534242;
    let passes = 0;
    let totalTrades = 0;
    let totalPassTrades = 0;
    const lockFloor =
      drawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED && lockFloorBalance !== null
        ? lockFloorBalance
        : Infinity;

    for (let i = 0; i < mcTrials; i++) {
      let bal = startBalance;
      let peak = startBalance;
      let floor = initialFloor;
      let trades = 0;
      while (trades < 2500) {
        trades++;
        // Xorshift32
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        const u = (s >>> 0) / 4294967296;
        if (u < winRate) {
          bal += winDollar;
          if (bal > peak) {
            peak = bal;
            if (drawdownMode !== DRAWDOWN_MODES.STATIC) {
              const raw = peak - maxDrawdown;
              const capped = raw < lockFloor ? raw : lockFloor;
              if (capped > floor) floor = capped;
            }
          }
          if (bal >= targetBalance) {
            passes++;
            totalPassTrades += trades;
            break;
          }
        } else {
          bal -= lossDollar;
          if (bal <= floor) break;
        }
      }
      totalTrades += trades;
    }

    return {
      passProb: passes / mcTrials,
      expectedTrades: totalTrades / mcTrials,
      expectedPassTrades: passes > 0 ? totalPassTrades / passes : 0,
      gridUnit: exactUnit,
      exactGrid: false,
    };
  }

  const unit = exactUnit;
  const T = Math.max(1, Math.round(targetOffset / unit));
  const S = Math.max(1, Math.min(T - 1, Math.round(startOffset / unit)));
  const D = Math.max(1, Math.round(maxDrawdown / unit));
  const W = Math.max(1, Math.round(winDollar / unit));
  const L = Math.max(1, Math.round(lossDollar / unit));
  const lockUnits = lockOffset !== null ? Math.round(lockOffset / unit) : null;

  const p = winRate;
  const q = 1 - p;

  const floorAtPeak = (h) => {
    if (drawdownMode === DRAWDOWN_MODES.STATIC) {
      return 0;
    }
    const rawTrail = Math.max(0, h - D);
    if (drawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED && lockUnits !== null) {
      return Math.min(rawTrail, lockUnits);
    }
    return rawTrail;
  };

  if (drawdownMode === DRAWDOWN_MODES.STATIC) {
    const prob = new Float64Array(T + 1);
    const trades = new Float64Array(T + 1);
    const passWeight = new Float64Array(T + 1);
    prob[T] = 1;

    for (let iter = 0; iter < 600; iter++) {
      let maxDiff = 0;
      for (let x = 1; x < T; x++) {
        const winNext = x + W >= T ? 1 : prob[x + W];
        const lossNext = x - L <= 0 ? 0 : prob[x - L];
        const np = p * winNext + q * lossNext;

        const winT = x + W >= T ? 0 : trades[x + W];
        const lossT = x - L <= 0 ? 0 : trades[x - L];
        const nt = 1 + p * winT + q * lossT;

        const winW = x + W >= T ? 0 : passWeight[x + W];
        const lossW = x - L <= 0 ? 0 : passWeight[x - L];
        const nw = np + p * winW + q * lossW;

        const diff = Math.max(Math.abs(np - prob[x]), Math.abs(nw - passWeight[x]) * 0.01);
        if (diff > maxDiff) maxDiff = diff;
        prob[x] = np;
        trades[x] = nt;
        passWeight[x] = nw;
      }
      if (maxDiff < 1e-11) break;
    }

    return {
      passProb: prob[S],
      expectedTrades: trades[S],
      expectedPassTrades: prob[S] > 1e-9 ? passWeight[S] / prob[S] : 0,
      gridUnit: unit,
      exactGrid: true,
    };
  }

  const diagProb = new Float64Array(T + 1);
  const diagTrades = new Float64Array(T + 1);
  const diagPassWeight = new Float64Array(T + 1);
  diagProb[T] = 1;
  diagTrades[T] = 0;
  diagPassWeight[T] = 0;

  let prevProb = new Float64Array(T + 1);
  let prevTrades = new Float64Array(T + 1);
  let prevPassWeight = new Float64Array(T + 1);
  let resultProb = 0;
  let resultTrades = 0;
  let resultPassWeight = 0;

  const capH =
    drawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED && lockUnits !== null
      ? lockUnits + D
      : T + 1;

  for (let h = T - 1; h >= S; h--) {
    const fl = floorAtPeak(h);
    const curProb = new Float64Array(T + 1);
    const curTrades = new Float64Array(T + 1);
    const curPassWeight = new Float64Array(T + 1);

    if (h < T - 1) {
      for (let x = fl + 1; x <= h; x++) {
        curProb[x] = prevProb[x];
        curTrades[x] = prevTrades[x];
        curPassWeight[x] = prevPassWeight[x];
      }
    }

    const maxIter = h >= capH ? 400 : 280;
    for (let iter = 0; iter < maxIter; iter++) {
      let maxDiff = 0;
      for (let x = fl + 1; x <= h; x++) {
        const nxWin = x + W;
        let wp;
        let wt;
        let ww;
        if (nxWin >= T) {
          wp = 1;
          wt = 0;
          ww = 0;
        } else if (nxWin > h) {
          wp = diagProb[nxWin];
          wt = diagTrades[nxWin];
          ww = diagPassWeight[nxWin];
        } else {
          wp = curProb[nxWin];
          wt = curTrades[nxWin];
          ww = curPassWeight[nxWin];
        }

        const nxLoss = x - L;
        const lp = nxLoss <= fl ? 0 : curProb[nxLoss];
        const lt = nxLoss <= fl ? 0 : curTrades[nxLoss];
        const lw = nxLoss <= fl ? 0 : curPassWeight[nxLoss];

        const np = p * wp + q * lp;
        const nt = 1 + p * wt + q * lt;
        const nw = np + p * ww + q * lw;

        const diff = Math.max(Math.abs(np - curProb[x]), Math.abs(nw - curPassWeight[x]) * 0.01);
        if (diff > maxDiff) maxDiff = diff;
        curProb[x] = np;
        curTrades[x] = nt;
        curPassWeight[x] = nw;
      }
      if (maxDiff < 1e-10) break;
    }

    diagProb[h] = curProb[h];
    diagTrades[h] = curTrades[h];
    diagPassWeight[h] = curPassWeight[h];
    prevProb = curProb;
    prevTrades = curTrades;
    prevPassWeight = curPassWeight;

    if (h === S) {
      resultProb = curProb[S];
      resultTrades = curTrades[S];
      resultPassWeight = curPassWeight[S];
    }
  }

  const clampedProb = Math.max(0, Math.min(1, resultProb));
  return {
    passProb: clampedProb,
    expectedTrades: resultTrades,
    expectedPassTrades: clampedProb > 1e-9 ? resultPassWeight / clampedProb : 0,
    gridUnit: unit,
    exactGrid: true,
  };
}

/**
 * Evaluates full two-stage propfirm metrics (Eval + Funded Payouts) for a given riskAmount.
 */
export function evaluateRiskPoint(config, riskAmount, options = {}) {
  const { fastMode = false, mcTrials = 20000 } = options;
  const {
    initialBalance,
    maxDrawdown,
    evalTargetProfit,
    payoutTargetBalance,
    minRemainingBalance,
    safetyNetOffset,
    evalDrawdownMode,
    fundedDrawdownMode,
    winRate,
    rr,
    evalCost,
    activationFee,
    attempts,
    payoutCycles,
  } = config;

  const evalTargetBalance = initialBalance + evalTargetProfit;
  const evalInitialFloor = initialBalance - maxDrawdown;
  const lockFloorBalance = initialBalance + safetyNetOffset;

  // Stage 1: Evaluation
  const evalRes = solveExactPhase({
    startBalance: initialBalance,
    initialFloor: evalInitialFloor,
    targetBalance: evalTargetBalance,
    maxDrawdown,
    drawdownMode: evalDrawdownMode,
    lockFloorBalance,
    winRate,
    rr,
    riskAmount,
    mcTrials,
  });

  // Also compute Static vs Trailing comparison for Eval (skip in fastMode)
  const evalStaticRes = fastMode
    ? evalRes
    : evalDrawdownMode === DRAWDOWN_MODES.STATIC
      ? evalRes
      : solveExactPhase({
          startBalance: initialBalance,
          initialFloor: evalInitialFloor,
          targetBalance: evalTargetBalance,
          maxDrawdown,
          drawdownMode: DRAWDOWN_MODES.STATIC,
          lockFloorBalance,
          winRate,
          rr,
          riskAmount,
          mcTrials,
        });

  const evalTrailingRes = fastMode
    ? evalRes
    : evalDrawdownMode === DRAWDOWN_MODES.TRAILING_UNCAPPED
      ? evalRes
      : solveExactPhase({
          startBalance: initialBalance,
          initialFloor: evalInitialFloor,
          targetBalance: evalTargetBalance,
          maxDrawdown,
          drawdownMode: DRAWDOWN_MODES.TRAILING_UNCAPPED,
          lockFloorBalance,
          winRate,
          rr,
          riskAmount,
          mcTrials,
        });

  // Stage 2: Funded 1st Payout (starts at initialBalance -> payoutTargetBalance)
  const funded1Res = solveExactPhase({
    startBalance: initialBalance,
    initialFloor: evalInitialFloor,
    targetBalance: payoutTargetBalance,
    maxDrawdown,
    drawdownMode: fundedDrawdownMode,
    lockFloorBalance,
    winRate,
    rr,
    riskAmount,
    mcTrials,
  });

  const payoutPerCycle = Math.max(0, payoutTargetBalance - minRemainingBalance);

  // Subsequent payout cycles (Cycle 2..payoutCycles)
  // After withdrawing payoutPerCycle, account sits at minRemainingBalance, targeting payoutTargetBalance
  let subsequentCycleProb = 0;
  if (payoutCycles > 1 && payoutPerCycle > 0) {
    let cycleFloor;
    let cycleMode = fundedDrawdownMode;
    if (fundedDrawdownMode === DRAWDOWN_MODES.STATIC) {
      cycleFloor = evalInitialFloor;
    } else if (fundedDrawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED) {
      // Floor locked at max(initialFloor, min(payoutTargetBalance - maxDrawdown, lockFloorBalance))
      const reachedFloor = Math.max(evalInitialFloor, payoutTargetBalance - maxDrawdown);
      cycleFloor = Math.min(reachedFloor, lockFloorBalance);
      cycleMode = DRAWDOWN_MODES.STATIC; // Floor is already locked at safety net
    } else {
      // Uncapped trailing: floor reached payoutTargetBalance - maxDrawdown
      cycleFloor = Math.max(evalInitialFloor, payoutTargetBalance - maxDrawdown);
      cycleMode = DRAWDOWN_MODES.STATIC; // HWM is already at payoutTargetBalance, so floor stays there until new high
    }

    if (minRemainingBalance > cycleFloor) {
      const subRes = solveExactPhase({
        startBalance: minRemainingBalance,
        initialFloor: cycleFloor,
        targetBalance: payoutTargetBalance,
        maxDrawdown,
        drawdownMode: cycleMode,
        lockFloorBalance: cycleFloor,
        winRate,
        rr,
        riskAmount,
      });
      subsequentCycleProb = subRes.passProb;
    }
  }

  // Expected total payouts per funded account that passes 1st payout
  let expectedPayoutsGivenFirst = 1;
  if (payoutCycles > 1 && subsequentCycleProb > 0) {
    // Geometric sum: 1 + s + s^2 + ... + s^(k-1)
    let term = 1;
    for (let c = 2; c <= payoutCycles; c++) {
      term *= subsequentCycleProb;
      expectedPayoutsGivenFirst += term;
    }
  }

  const evalPassRate = evalRes.passProb;
  const fundedFirstPayoutGivenPass = funded1Res.passProb;
  const overallFirstPayoutRate = evalPassRate * fundedFirstPayoutGivenPass;

  const expectedEvalPasses = attempts * evalPassRate;
  const expectedFirstPayoutAccounts = attempts * overallFirstPayoutRate;
  const expectedTotalPayoutCount = expectedFirstPayoutAccounts * expectedPayoutsGivenFirst;

  const totalCost = attempts * evalCost + expectedEvalPasses * activationFee;
  const expectedGrossPayout = expectedTotalPayoutCount * payoutPerCycle;
  const expectedFirstPayoutGross = expectedFirstPayoutAccounts * payoutPerCycle;
  const netProfit = expectedGrossPayout - totalCost;
  const roi = totalCost > 0 ? netProfit / totalCost : 0;

  return {
    riskAmount,
    toleranceTrades: maxDrawdown / riskAmount,
    evalPassRate,
    evalStaticPassRate: evalStaticRes.passProb,
    evalTrailingPassRate: evalTrailingRes.passProb,
    trailingPenalty: evalStaticRes.passProb - evalTrailingRes.passProb,
    evalExpectedTrades: evalRes.expectedTrades,
    evalExpectedPassTrades: evalRes.expectedPassTrades,
    fundedFirstPayoutGivenPass,
    subsequentCycleProb,
    overallFirstPayoutRate,
    expectedEvalPasses,
    expectedFirstPayoutAccounts,
    expectedTotalPayoutCount,
    payoutPerCycle,
    totalCost,
    expectedGrossPayout,
    expectedFirstPayoutGross,
    netProfit,
    roi,
  };
}

/**
 * Generates candidate R values based on maxDrawdown and evalTargetProfit,
 * ensuring key clean divisors (like DD/2, DD/4, DD/5, DD/8, DD/10) are included.
 */
export function generateRiskSweep(config) {
  const { maxDrawdown, selectedRisk } = config;
  const baseCandidates = [
    50, 75, 100, 125, 150, 200, 250, 300, 333, 400, 500, 600, 667, 750, 800, 1000, 1250,
    1500, 2000,
  ];

  // Filter within reasonable bounds relative to maxDrawdown
  const set = new Set(
    baseCandidates.filter((r) => r >= Math.max(25, maxDrawdown * 0.02) && r <= maxDrawdown)
  );

  // Add clean divisors of maxDrawdown
  for (const div of [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20]) {
    const val = Math.round(maxDrawdown / div);
    if (val >= 25 && val <= maxDrawdown) set.add(val);
  }

  if (selectedRisk >= 10 && selectedRisk <= maxDrawdown) {
    set.add(Math.round(selectedRisk));
  }

  const sorted = Array.from(set).sort((a, b) => a - b);
  const results = sorted.map((r) => evaluateRiskPoint(config, r));

  // Find optimal points
  let bestRoi = results[0];
  let bestPass = results[0];
  let bestPayout = results[0];
  for (const row of results) {
    if (row.roi > bestRoi.roi) bestRoi = row;
    if (row.evalPassRate > bestPass.evalPassRate) bestPass = row;
    if (row.overallFirstPayoutRate > bestPayout.overallFirstPayoutRate) bestPayout = row;
  }

  return {
    results,
    bestRoi,
    bestPass,
    bestPayout,
  };
}

/**
 * Deterministic-seedable PRNG (Mulberry32) so Monte Carlo runs are reproducible or re-rollable.
 */
export function createRng(seed = Date.now()) {
  let t = seed >>> 0;
  return function rng() {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Simulates a single phase path and optionally records balance & floor history.
 */
function simulateSinglePhase({
  startBalance,
  initialFloor,
  targetBalance,
  maxDrawdown,
  drawdownMode,
  lockFloorBalance,
  winRate,
  rr,
  riskAmount,
  rng,
  recordPath = false,
  maxTrades = 2000,
}) {
  let balance = startBalance;
  let peak = startBalance;
  let floor = initialFloor;
  const winAmt = riskAmount * rr;
  const path = recordPath ? [{ balance, floor, peak }] : null;
  let trades = 0;

  const updateFloor = () => {
    if (drawdownMode === DRAWDOWN_MODES.STATIC) return;
    const raw = Math.max(initialFloor, peak - maxDrawdown);
    if (drawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED && lockFloorBalance !== null) {
      floor = Math.min(raw, lockFloorBalance);
    } else {
      floor = raw;
    }
  };

  while (trades < maxTrades) {
    trades++;
    if (rng() < winRate) {
      balance += winAmt;
      if (balance > peak) {
        peak = balance;
        updateFloor();
      }
      if (recordPath) path.push({ balance, floor, peak });
      if (balance >= targetBalance) {
        return { passed: true, trades, endBalance: balance, peak, floor, path };
      }
    } else {
      balance -= riskAmount;
      if (recordPath) path.push({ balance, floor, peak });
      if (balance <= floor) {
        return { passed: false, trades, endBalance: balance, peak, floor, path };
      }
    }
  }

  return { passed: false, trades, endBalance: balance, peak, floor, path };
}

/**
 * Runs a concrete Monte Carlo cohort simulation for `attempts` accounts (default 100)
 * at a given `riskAmount`, returning funnel counts, ROI, and sample equity paths.
 */
export function runCohortSimulation(config, riskAmount, seed = 42, samplePathsCount = 36) {
  const {
    initialBalance,
    maxDrawdown,
    evalTargetProfit,
    payoutTargetBalance,
    minRemainingBalance,
    safetyNetOffset,
    evalDrawdownMode,
    fundedDrawdownMode,
    winRate,
    rr,
    evalCost,
    activationFee,
    attempts,
    payoutCycles,
  } = config;

  const rng = createRng(seed);
  const evalTargetBalance = initialBalance + evalTargetProfit;
  const initialFloor = initialBalance - maxDrawdown;
  const lockFloorBalance = initialBalance + safetyNetOffset;
  const payoutPerCycle = Math.max(0, payoutTargetBalance - minRemainingBalance);

  let evalPasses = 0;
  let firstPayoutPasses = 0;
  let totalPayoutEvents = 0;
  let totalTradesPassedEval = 0;
  const samplePaths = [];
  const payoutCountsHistogram = new Array(payoutCycles + 1).fill(0);

  for (let i = 0; i < attempts; i++) {
    const record = i < samplePathsCount;
    const evalSim = simulateSinglePhase({
      startBalance: initialBalance,
      initialFloor,
      targetBalance: evalTargetBalance,
      maxDrawdown,
      drawdownMode: evalDrawdownMode,
      lockFloorBalance,
      winRate,
      rr,
      riskAmount,
      rng,
      recordPath: record,
    });

    if (record) {
      samplePaths.push({
        passed: evalSim.passed,
        points: evalSim.path,
      });
    }

    if (!evalSim.passed) {
      payoutCountsHistogram[0]++;
      continue;
    }

    evalPasses++;
    totalTradesPassedEval += evalSim.trades;

    // Funded Cycle 1
    const funded1 = simulateSinglePhase({
      startBalance: initialBalance,
      initialFloor,
      targetBalance: payoutTargetBalance,
      maxDrawdown,
      drawdownMode: fundedDrawdownMode,
      lockFloorBalance,
      winRate,
      rr,
      riskAmount,
      rng,
      recordPath: false,
    });

    if (!funded1.passed) {
      payoutCountsHistogram[0]++;
      continue;
    }

    firstPayoutPasses++;
    totalPayoutEvents++;
    let acctPayouts = 1;

    if (payoutCycles > 1 && payoutPerCycle > 0) {
      let cycleFloor;
      let cycleMode = fundedDrawdownMode;
      if (fundedDrawdownMode === DRAWDOWN_MODES.STATIC) {
        cycleFloor = initialFloor;
      } else if (fundedDrawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED) {
        const reachedFloor = Math.max(initialFloor, payoutTargetBalance - maxDrawdown);
        cycleFloor = Math.min(reachedFloor, lockFloorBalance);
        cycleMode = DRAWDOWN_MODES.STATIC;
      } else {
        cycleFloor = Math.max(initialFloor, payoutTargetBalance - maxDrawdown);
        cycleMode = DRAWDOWN_MODES.STATIC;
      }

      if (minRemainingBalance > cycleFloor) {
        for (let c = 2; c <= payoutCycles; c++) {
          const sub = simulateSinglePhase({
            startBalance: minRemainingBalance,
            initialFloor: cycleFloor,
            targetBalance: payoutTargetBalance,
            maxDrawdown,
            drawdownMode: cycleMode,
            lockFloorBalance: cycleFloor,
            winRate,
            rr,
            riskAmount,
            rng,
            recordPath: false,
          });
          if (!sub.passed) break;
          acctPayouts++;
          totalPayoutEvents++;
        }
      }
    }

    payoutCountsHistogram[acctPayouts]++;
  }

  const totalCost = attempts * evalCost + evalPasses * activationFee;
  const grossPayout = totalPayoutEvents * payoutPerCycle;
  const netProfit = grossPayout - totalCost;
  const roi = totalCost > 0 ? netProfit / totalCost : 0;

  return {
    attempts,
    evalPasses,
    firstPayoutPasses,
    totalPayoutEvents,
    totalCost,
    grossPayout,
    netProfit,
    roi,
    avgTradesToPassEval: evalPasses > 0 ? totalTradesPassedEval / evalPasses : 0,
    payoutCountsHistogram,
    samplePaths,
  };
}

/**
 * Computes analytical strategy metrics (Expectancy, Breakeven Win Rate, Kelly Fraction).
 */
export function computeStrategyStats(winRate, rr) {
  const p = winRate;
  const q = 1 - p;
  const expectancyR = p * rr - q;
  const breakevenWinRate = 1 / (1 + rr);
  const fullKelly = p - q / rr;
  return {
    expectancyR,
    breakevenWinRate,
    fullKelly,
    halfKelly: fullKelly * 0.5,
  };
}

/**
 * Generates a Win Rate x R:R sensitivity heatmap around the current strategy.
 */
export function generateSensitivityMatrix(config) {
  const baseWR = config.winRate;
  const baseRR = config.rr;

  const wrOffsets = [-0.1, -0.05, 0, 0.05, 0.1];
  const wrValues = wrOffsets
    .map((d) => Math.round((baseWR + d) * 100) / 100)
    .map((v) => Math.max(0.15, Math.min(0.85, v)));
  // Deduplicate if clamped
  const uniqueWRs = Array.from(new Set(wrValues));

  const rrOffsets = [-0.5, -0.25, 0, 0.5, 1.0];
  const rrValues = rrOffsets
    .map((d) => Math.round((baseRR + d) * 100) / 100)
    .map((v) => Math.max(0.5, Math.min(6.0, v)));
  const uniqueRRs = Array.from(new Set(rrValues));

  // Clean risk grid for fast sensitivity matrix calculation
  const quickRisks = [100, 200, 250, 400, 500, 1000, 1500, 2000].filter(
    (r) => r <= config.maxDrawdown
  );

  const cells = [];
  for (const wr of uniqueWRs) {
    const row = [];
    for (const rr of uniqueRRs) {
      let best = null;
      for (const r of quickRisks) {
        const res = evaluateRiskPoint(
          { ...config, winRate: wr, rr },
          r,
          { fastMode: true, mcTrials: 5000 }
        );
        if (!best || res.roi > best.roi) {
          best = res;
        }
      }
      row.push({
        winRate: wr,
        rr,
        bestRisk: best.riskAmount,
        bestRoi: best.roi,
        evalPassRate: best.evalPassRate,
        overallPayoutRate: best.overallFirstPayoutRate,
      });
    }
    cells.push(row);
  }

  return {
    winRates: uniqueWRs,
    rrs: uniqueRRs,
    cells,
  };
}
