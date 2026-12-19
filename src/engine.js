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
  // Daily (Days metric) trading rules:
  // max 2 trades/day, stop after first win, win = +1.5R, loss = -1R
  // -> daily outcomes range from -2R (two losses) to +1.5R (first-trade win)
  dailyMaxTrades: 2,
  dailyWinR: 1.5,
  dailyLossR: 1,
  dailyStopAfterWin: true,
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
 * Quasi-static analytics for the daily trading rule:
 * per-trade win = +winR, loss = -lossR, up to maxTradesPerDay trades, stop for the
 * day after the first win.
 */
export function computeDailyStats({
  winRate,
  winR = 1.5,
  lossR = 1,
  maxTradesPerDay = 2,
  stopAfterWin = true,
  riskAmount = 1,
}) {
  const p = Math.max(0, Math.min(1, winRate));
  const q = 1 - p;
  const k = Math.max(1, Math.round(maxTradesPerDay));
  const outcomes = [];
  let expectancyR = 0;

  const walk = (tradesDone, prob, rSum) => {
    if (prob <= 0) return;
    if (tradesDone >= k) {
      expectancyR += prob * rSum;
      outcomes.push({ r: rSum, prob });
      return;
    }
    const winTotal = rSum + winR;
    if (stopAfterWin) {
      const wp = prob * p;
      expectancyR += wp * winTotal;
      if (wp > 0) outcomes.push({ r: winTotal, prob: wp });
    } else {
      walk(tradesDone + 1, prob * p, winTotal);
    }
    walk(tradesDone + 1, prob * q, rSum - lossR);
  };
  walk(0, 1, 0);

  // Merge identical daily outcomes (e.g. loss-then-win is always winR - lossR)
  const merged = new Map();
  for (const o of outcomes) {
    const key = o.r.toFixed(6);
    const cur = merged.get(key) || { r: o.r, prob: 0 };
    cur.prob += o.prob;
    merged.set(key, cur);
  }
  const distribution = Array.from(merged.values()).sort((a, b) => b.r - a.r);

  return {
    expectancyR,
    expectancyDollar: expectancyR * riskAmount,
    maxDailyR: stopAfterWin ? winR : k * winR,
    minDailyR: -k * lossR,
    distribution,
  };
}

/**
 * Simulates one phase day-by-day using the personal daily rule:
 *   - at most `maxTradesPerDay` trades per day
 *   - stop for the day immediately after a winning trade (if stopAfterWin)
 *   - each win = +winR * R, each loss = -lossR * R
 *   - "static" drawdown is recalculated at end of day:
 *       floor = max(floor, EOD balance - maxDrawdown)
 *     e.g. balance reaches 50,300 at EOD with $2,000 DD -> floor becomes 48,300.
 * Intraday, a trade that takes balance <= current floor is a breach.
 */
export function simulateDaysPhase({
  startBalance,
  initialFloor,
  targetBalance,
  maxDrawdown,
  winRate,
  riskAmount,
  winR = 1.5,
  lossR = 1,
  maxTradesPerDay = 2,
  stopAfterWin = true,
  rng = Math.random,
  maxDays = 2000,
  recordPath = false,
}) {
  const k = Math.max(1, Math.round(maxTradesPerDay));
  const winAmt = riskAmount * winR;
  const lossAmt = riskAmount * lossR;
  let balance = startBalance;
  let floor = initialFloor;
  let days = 0;
  let trades = 0;
  const path = recordPath ? [{ day: 0, balance, floor, trades: 0 }] : null;

  if (targetBalance <= startBalance) {
    return { passed: true, blown: false, timedOut: false, days: 0, trades: 0, endBalance: balance, floor, path };
  }
  if (startBalance <= floor || riskAmount <= 0 || winAmt <= 0 || lossAmt <= 0) {
    const blown = startBalance <= floor && maxDrawdown > 0;
    return { passed: false, blown, timedOut: !blown, days: 0, trades: 0, endBalance: balance, floor, path };
  }
  if (winRate <= 0 || maxDays <= 0) {
    return { passed: false, blown: false, timedOut: true, days: 0, trades: 0, endBalance: balance, floor, path };
  }

  while (days < maxDays) {
    days++;
    let dayTrades = 0;

    while (dayTrades < k) {
      dayTrades++;
      trades++;
      if (rng() < winRate) {
        balance += winAmt;
        if (balance >= targetBalance) {
          if (recordPath) path.push({ day: days, balance, floor, trades });
          return { passed: true, blown: false, timedOut: false, days, trades, endBalance: balance, floor, path };
        }
        if (stopAfterWin) break;
      } else {
        balance -= lossAmt;
        if (balance <= floor) {
          if (recordPath) path.push({ day: days, balance, floor, trades });
          return { passed: false, blown: true, timedOut: false, days, trades, endBalance: balance, floor, path };
        }
      }
    }

    // End-of-day static drawdown recalculation (floor only ratchets up)
    const eodFloor = balance - maxDrawdown;
    if (eodFloor > floor) floor = eodFloor;
    if (recordPath) path.push({ day: days, balance, floor, trades });
  }

  return { passed: false, blown: false, timedOut: true, days, trades, endBalance: balance, floor, path };
}

function summarizeSamples(values) {
  if (!values || values.length === 0) {
    return { mean: 0, median: 0, p90: 0, min: 0, max: 0, count: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const quantile = (q) => {
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    return sorted[base + 1] !== undefined
      ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
      : sorted[base];
  };
  return {
    mean,
    median: quantile(0.5),
    p90: quantile(0.9),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    count: values.length,
  };
}

/**
 * Runs a deterministic Monte Carlo simulation of the Days metric for a given $R:
 *   - Expected days to pass Evaluation (conditional on passing)
 *   - Expected days in Funded stage to first payout (conditional on passing)
 *   - Total days from starting Evaluation to receiving the payout
 *   - Evaluation / overall payout rates and average trades
 * Uses the EOD static drawdown update for both phases.
 */
export function runDaysSimulation(config, riskAmount, options = {}) {
  const { trials = 20000, seed = 20261219, maxDays = 2000 } = options;
  const {
    initialBalance,
    maxDrawdown,
    evalTargetProfit,
    payoutTargetBalance,
    minRemainingBalance,
    winRate,
    evalCost = 0,
    activationFee = 0,
    attempts = 100,
    dailyMaxTrades = 2,
    dailyWinR = 1.5,
    dailyLossR = 1,
    dailyStopAfterWin = true,
  } = config;

  const evalTargetBalance = initialBalance + evalTargetProfit;
  const initialFloor = initialBalance - maxDrawdown;
  const rng = createRng(seed);

  let evalPasses = 0;
  let evalBlown = 0;
  let evalTimedOut = 0;
  let payoutPasses = 0;
  let evalPassTradesSum = 0;
  let payoutTradesSum = 0;
  const evalPassDays = [];
  const evalAllDays = [];
  const fundedPassDays = [];
  const totalPayoutDays = [];

  for (let i = 0; i < trials; i++) {
    const evalSim = simulateDaysPhase({
      startBalance: initialBalance,
      initialFloor,
      targetBalance: evalTargetBalance,
      maxDrawdown,
      winRate,
      riskAmount,
      winR: dailyWinR,
      lossR: dailyLossR,
      maxTradesPerDay: dailyMaxTrades,
      stopAfterWin: dailyStopAfterWin,
      rng,
      maxDays,
    });
    evalAllDays.push(evalSim.days);

    if (!evalSim.passed) {
      if (evalSim.blown) evalBlown++;
      else evalTimedOut++;
      continue;
    }

    evalPasses++;
    evalPassDays.push(evalSim.days);
    evalPassTradesSum += evalSim.trades;

    // Funded stage: start again at initialBalance, target first payout balance
    const fundedSim = simulateDaysPhase({
      startBalance: initialBalance,
      initialFloor,
      targetBalance: payoutTargetBalance,
      maxDrawdown,
      winRate,
      riskAmount,
      winR: dailyWinR,
      lossR: dailyLossR,
      maxTradesPerDay: dailyMaxTrades,
      stopAfterWin: dailyStopAfterWin,
      rng,
      maxDays,
    });

    if (!fundedSim.passed) continue;

    payoutPasses++;
    fundedPassDays.push(fundedSim.days);
    totalPayoutDays.push(evalSim.days + fundedSim.days);
    payoutTradesSum += evalSim.trades + fundedSim.trades;
  }

  const evalDaysSummary = summarizeSamples(evalPassDays);
  const fundedDaysSummary = summarizeSamples(fundedPassDays);
  const totalDaysSummary = summarizeSamples(totalPayoutDays);
  const evalOverallDays = summarizeSamples(evalAllDays);
  const dailyStats = computeDailyStats({
    winRate,
    winR: dailyWinR,
    lossR: dailyLossR,
    maxTradesPerDay: dailyMaxTrades,
    stopAfterWin: dailyStopAfterWin,
    riskAmount,
  });

  const evalPassRate = trials > 0 ? evalPasses / trials : 0;
  const overallPayoutRate = trials > 0 ? payoutPasses / trials : 0;
  const payoutPerCycle = Math.max(0, (payoutTargetBalance ?? 0) - (minRemainingBalance ?? 0));
  const expectedEvalPasses = attempts * evalPassRate;
  const expectedPayoutAccounts = attempts * overallPayoutRate;
  const totalCost = attempts * evalCost + expectedEvalPasses * activationFee;
  const expectedGrossPayout = expectedPayoutAccounts * payoutPerCycle;
  const netProfit = expectedGrossPayout - totalCost;
  const roi = totalCost > 0 ? netProfit / totalCost : 0;

  return {
    trials,
    riskAmount,
    evalPassRate,
    evalBlownRate: trials > 0 ? evalBlown / trials : 0,
    evalTimedOutRate: trials > 0 ? evalTimedOut / trials : 0,
    evalMeanDaysToPass: evalDaysSummary.mean,
    evalMedianDaysToPass: evalDaysSummary.median,
    evalP90DaysToPass: evalDaysSummary.p90,
    evalMeanDaysOverall: evalOverallDays.mean,
    evalMeanTradesToPass: evalPasses > 0 ? evalPassTradesSum / evalPasses : 0,
    fundedPassGivenEvalPass: evalPasses > 0 ? payoutPasses / evalPasses : 0,
    overallPayoutRate,
    fundedMeanDaysToPayout: fundedDaysSummary.mean,
    fundedMedianDaysToPayout: fundedDaysSummary.median,
    fundedP90DaysToPayout: fundedDaysSummary.p90,
    totalMeanDaysToPayout: totalDaysSummary.mean,
    totalMedianDaysToPayout: totalDaysSummary.median,
    totalP90DaysToPayout: totalDaysSummary.p90,
    totalMeanTradesToPayout: payoutPasses > 0 ? payoutTradesSum / payoutPasses : 0,
    payoutPerCycle,
    expectedEvalPasses,
    expectedPayoutAccounts,
    totalCost,
    expectedGrossPayout,
    netProfit,
    roi,
    dailyStats,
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
