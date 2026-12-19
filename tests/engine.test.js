import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  DRAWDOWN_MODES,
  solveExactPhase,
  evaluateRiskPoint,
  generateRiskSweep,
  runCohortSimulation,
  generateSensitivityMatrix,
  createRng,
  computeDailyStats,
  simulateDaysPhase,
  runDaysSimulation,
} from '../src/engine.js';

function mcPhase(params, trials = 40000, seed = 12345) {
  const rng = createRng(seed);
  let passes = 0;
  const winAmt = params.riskAmount * params.rr;
  for (let i = 0; i < trials; i++) {
    let bal = params.startBalance;
    let peak = params.startBalance;
    let floor = params.initialFloor;
    while (true) {
      if (rng() < params.winRate) {
        bal += winAmt;
        if (bal > peak) {
          peak = bal;
          if (params.drawdownMode !== DRAWDOWN_MODES.STATIC) {
            const raw = Math.max(params.initialFloor, peak - params.maxDrawdown);
            floor =
              params.drawdownMode === DRAWDOWN_MODES.TRAILING_CAPPED &&
              params.lockFloorBalance !== null
                ? Math.min(raw, params.lockFloorBalance)
                : raw;
          }
        }
        if (bal >= params.targetBalance) {
          passes++;
          break;
        }
      } else {
        bal -= params.riskAmount;
        if (bal <= floor) {
          break;
        }
      }
    }
  }
  return passes / trials;
}

test('Static Gambler Ruin exact closed-form probability (p=0.5, RR=1)', () => {
  const res = solveExactPhase({
    startBalance: 50000,
    initialFloor: 48000,
    targetBalance: 53000,
    maxDrawdown: 2000,
    drawdownMode: DRAWDOWN_MODES.STATIC,
    winRate: 0.5,
    rr: 1.0,
    riskAmount: 500,
  });
  // Start = 4 steps above floor, Target = 10 steps above floor -> exact = 4/10 = 0.4
  assert.ok(Math.abs(res.passProb - 0.4) < 1e-6, `Expected 0.4, got ${res.passProb}`);
  // Expected trades for symmetric ruin = 4 * 6 = 24
  assert.ok(
    Math.abs(res.expectedTrades - 24) < 1e-4,
    `Expected 24 trades, got ${res.expectedTrades}`
  );
  // Conditional expected trades given pass = (N^2 - k^2) / 3 = (100 - 16) / 3 = 28
  assert.ok(
    Math.abs(res.expectedPassTrades - 28) < 1e-4,
    `Expected 28 pass trades, got ${res.expectedPassTrades}`
  );
});

test('Conditional expected pass trades matches Monte Carlo under Trailing Drawdown', () => {
  const params = {
    startBalance: 50000,
    initialFloor: 48000,
    targetBalance: 53000,
    maxDrawdown: 2000,
    drawdownMode: DRAWDOWN_MODES.TRAILING_UNCAPPED,
    winRate: 0.45,
    rr: 2.0,
    riskAmount: 400,
  };
  const exact = solveExactPhase(params);
  const rng = createRng(777);
  let passes = 0;
  let passTrades = 0;
  for (let i = 0; i < 40000; i++) {
    let bal = 50000;
    let peak = 50000;
    let floor = 48000;
    let t = 0;
    while (true) {
      t++;
      if (rng() < 0.45) {
        bal += 800;
        if (bal > peak) {
          peak = bal;
          floor = Math.max(48000, peak - 2000);
        }
        if (bal >= 53000) {
          passes++;
          passTrades += t;
          break;
        }
      } else {
        bal -= 400;
        if (bal <= floor) break;
      }
    }
  }
  const mcPassTrades = passTrades / passes;
  assert.ok(
    Math.abs(exact.expectedPassTrades - mcPassTrades) < 0.35,
    `Expected ~${mcPassTrades.toFixed(2)}, got ${exact.expectedPassTrades.toFixed(2)}`
  );
});

test('One-shot max risk (R = MaxDD = 2000, RR = 2) equals winRate', () => {
  for (const mode of [
    DRAWDOWN_MODES.STATIC,
    DRAWDOWN_MODES.TRAILING_UNCAPPED,
    DRAWDOWN_MODES.TRAILING_CAPPED,
  ]) {
    const res = solveExactPhase({
      startBalance: 50000,
      initialFloor: 48000,
      targetBalance: 53000,
      maxDrawdown: 2000,
      drawdownMode: mode,
      lockFloorBalance: 50100,
      winRate: 0.45,
      rr: 2.0,
      riskAmount: 2000,
    });
    assert.ok(Math.abs(res.passProb - 0.45) < 1e-6, `Mode ${mode}: got ${res.passProb}`);
  }
});

test('DP matches 40,000-trial Monte Carlo across Static, Trailing Uncapped, and Trailing Capped', () => {
  const cases = [
    { mode: DRAWDOWN_MODES.STATIC, risk: 400, wr: 0.45, rr: 2.0 },
    { mode: DRAWDOWN_MODES.TRAILING_UNCAPPED, risk: 400, wr: 0.45, rr: 2.0 },
    { mode: DRAWDOWN_MODES.TRAILING_CAPPED, risk: 400, wr: 0.45, rr: 2.0 },
    { mode: DRAWDOWN_MODES.TRAILING_UNCAPPED, risk: 333, wr: 0.52, rr: 1.7 },
    { mode: DRAWDOWN_MODES.TRAILING_CAPPED, risk: 250, wr: 0.4, rr: 2.5 },
  ];

  for (const c of cases) {
    const params = {
      startBalance: 50000,
      initialFloor: 48000,
      targetBalance: 53000,
      maxDrawdown: 2000,
      drawdownMode: c.mode,
      lockFloorBalance: 50100,
      winRate: c.wr,
      rr: c.rr,
      riskAmount: c.risk,
    };
    const exact = solveExactPhase(params);
    const mc = mcPhase(params, 40000, 999);
    const diff = Math.abs(exact.passProb - mc);
    assert.ok(
      diff < 0.012,
      `Mismatch for ${c.mode} R=${c.risk}: exact=${exact.passProb.toFixed(4)}, mc=${mc.toFixed(4)}`
    );
  }
});

test('Trailing Drawdown penalizes pass rate compared to Static Drawdown', () => {
  const pt = evaluateRiskPoint(DEFAULT_CONFIG, 400);
  assert.ok(
    pt.evalStaticPassRate > pt.evalTrailingPassRate,
    `Static (${pt.evalStaticPassRate}) should exceed Trailing (${pt.evalTrailingPassRate})`
  );
  assert.equal(pt.payoutPerCycle, 900);
});

test('100-account cohort simulation and sweep performance', () => {
  const t0 = performance.now();
  const sweep = generateRiskSweep(DEFAULT_CONFIG);
  const cohort = runCohortSimulation(DEFAULT_CONFIG, sweep.bestRoi.riskAmount, 42, 30);
  const matrix = generateSensitivityMatrix(DEFAULT_CONFIG);
  const elapsed = performance.now() - t0;

  assert.ok(sweep.results.length >= 10);
  assert.ok(cohort.attempts === 100);
  assert.ok(cohort.evalPasses >= cohort.firstPayoutPasses);
  assert.equal(cohort.totalCost, 100 * DEFAULT_CONFIG.evalCost);
  assert.equal(cohort.grossPayout, cohort.firstPayoutPasses * 900);
  assert.ok(matrix.cells.length > 0);
  assert.ok(elapsed < 500, `Full computation took too long: ${elapsed.toFixed(1)}ms`);
});

test('Daily rule: max 2 trades/day, stop after first win, win +1.5R, loss -1R', () => {
  const stats = computeDailyStats({ winRate: 0.45, winR: 1.5, lossR: 1, riskAmount: 400 });
  // p*1.5 + q*p*(1.5 - 1) + q^2*(-2) = 0.45*1.5 + 0.55*0.45*0.5 - 0.55^2*2 = 0.19375
  assert.ok(Math.abs(stats.expectancyR - 0.19375) < 1e-9, `EV=${stats.expectancyR}`);
  assert.equal(stats.maxDailyR, 1.5);
  assert.equal(stats.minDailyR, -2);
  assert.ok(Math.abs(stats.expectancyDollar - 77.5) < 1e-9);

  const probs = Object.fromEntries(stats.distribution.map((o) => [o.r.toFixed(1), o.prob]));
  assert.ok(Math.abs(probs['1.5'] - 0.45) < 1e-9);
  assert.ok(Math.abs(probs['0.5'] - 0.2475) < 1e-9);
  assert.ok(Math.abs(probs['-2.0'] - 0.3025) < 1e-9);
});

test('Days EOD static drawdown: EOD balance 50300 sets floor to 48300', () => {
  const res = simulateDaysPhase({
    startBalance: 50000,
    initialFloor: 48000,
    targetBalance: 53000,
    maxDrawdown: 2000,
    winRate: 1,
    riskAmount: 100,
    winR: 1.5,
    lossR: 1,
    maxTradesPerDay: 2,
    stopAfterWin: true,
    rng: () => 0,
    recordPath: true,
    maxDays: 50,
  });
  assert.equal(res.passed, true);
  assert.equal(res.path[1].balance, 50150);
  assert.equal(res.path[1].floor, 48150);
  assert.equal(res.path[2].balance, 50300);
  assert.equal(res.path[2].floor, 48300);
  // First-trade win stops the day: exactly 1 trade per day
  assert.equal(res.trades, res.days);
  assert.equal(res.days, 20); // 3000 / (1.5 * 100)
});

test('Days daily sequence: loss then win = +0.5R; two losses = -2R', () => {
  const seq = [0.9, 0.1];
  let idx = 0;
  const lw = simulateDaysPhase({
    startBalance: 50000,
    initialFloor: 48000,
    targetBalance: 53000,
    maxDrawdown: 2000,
    winRate: 0.45,
    riskAmount: 100,
    winR: 1.5,
    lossR: 1,
    maxTradesPerDay: 2,
    stopAfterWin: true,
    rng: () => seq[idx++ % seq.length],
    maxDays: 1,
  });
  assert.equal(lw.trades, 2);
  assert.equal(lw.endBalance, 50050); // -100 + 150
  assert.equal(lw.floor, 48050); // EOD: max(48000, 50050 - 2000)

  const ll = simulateDaysPhase({
    startBalance: 50000,
    initialFloor: 48000,
    targetBalance: 53000,
    maxDrawdown: 2000,
    winRate: 0.45,
    riskAmount: 100,
    winR: 1.5,
    lossR: 1,
    maxTradesPerDay: 2,
    stopAfterWin: true,
    rng: () => 0.99,
    maxDays: 1,
  });
  assert.equal(ll.trades, 2);
  assert.equal(ll.endBalance, 49800); // -2R
  assert.equal(ll.floor, 48000); // floor never decreases
});

test('Days to pass and payout deterministic when winRate = 100%', () => {
  const cfg = { ...DEFAULT_CONFIG, winRate: 1 };
  const d = runDaysSimulation(cfg, 100, { trials: 200, seed: 1 });
  assert.equal(d.evalPassRate, 1);
  assert.equal(d.overallPayoutRate, 1);
  assert.ok(Math.abs(d.evalMeanDaysToPass - 20) < 1e-9);
  assert.ok(Math.abs(d.fundedMeanDaysToPayout - 20) < 1e-9);
  assert.ok(Math.abs(d.totalMeanDaysToPayout - 40) < 1e-9);
  assert.equal(d.evalMeanTradesToPass, 20);
});

test('Days simulation returns coherent metrics for default config', () => {
  const d = runDaysSimulation(DEFAULT_CONFIG, 400, { trials: 4000, seed: 42 });
  assert.ok(d.evalPassRate > 0 && d.evalPassRate < 1);
  assert.ok(d.overallPayoutRate <= d.evalPassRate);
  assert.ok(d.evalMeanDaysToPass > 0);
  assert.ok(d.fundedMeanDaysToPayout > 0);
  assert.ok(
    Math.abs(d.totalMeanDaysToPayout - (d.evalMeanDaysToPass + d.fundedMeanDaysToPayout)) < 2,
    'Total days should be approximately eval days + funded days (within sampling noise)'
  );
  assert.ok(d.totalMedianDaysToPayout > 0);
  assert.ok(d.dailyStats.expectancyR > 0);
});
