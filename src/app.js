import {
  DEFAULT_CONFIG,
  DRAWDOWN_MODES,
  computeStrategyStats,
  evaluateRiskPoint,
  generateRiskSweep,
  generateSensitivityMatrix,
  runCohortSimulation,
  solveExactPhase,
} from './engine.js';
import { renderEquityFanChart, renderRiskCurveChart } from './charts.js';

const STORAGE_KEY = 'propfirm_sim_config_v1';

const PRESETS = {
  apex_default: {
    ...DEFAULT_CONFIG,
  },
  apex_standard: {
    ...DEFAULT_CONFIG,
    initialBalance: 50000,
    maxDrawdown: 2500,
    evalTargetProfit: 3000,
    payoutTargetBalance: 54600,
    minRemainingBalance: 52600,
    safetyNetOffset: 100,
    evalDrawdownMode: DRAWDOWN_MODES.TRAILING_UNCAPPED,
    fundedDrawdownMode: DRAWDOWN_MODES.TRAILING_CAPPED,
    evalCost: 40,
    activationFee: 140,
    selectedRisk: 500,
  },
  static_50k: {
    ...DEFAULT_CONFIG,
    evalDrawdownMode: DRAWDOWN_MODES.STATIC,
    fundedDrawdownMode: DRAWDOWN_MODES.STATIC,
    selectedRisk: 400,
  },
};

let state = {
  config: loadConfig(),
  chartMode: 'all',
  seed: 20261214,
  deferredPrompt: null,
};

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
  } catch {
    // Ignore storage errors in private mode
  }
}

const fmtDollar = (v) =>
  (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');

const fmtPct = (v, digits = 1) => `${(v * 100).toFixed(digits)}%`;

const $ = (id) => document.getElementById(id);

function syncInputsFromConfig() {
  const c = state.config;
  const wrPct = Math.round(c.winRate * 1000) / 10;

  $('slider-winrate').value = wrPct;
  $('input-winrate').value = wrPct;
  $('readout-winrate').textContent = wrPct.toFixed(1);

  $('slider-rr').value = c.rr;
  $('input-rr').value = c.rr;
  $('readout-rr').textContent = Number(c.rr).toFixed(1);

  $('input-balance').value = c.initialBalance;
  $('input-dd').value = c.maxDrawdown;
  $('input-target').value = c.evalTargetProfit;
  $('select-eval-dd-mode').value = c.evalDrawdownMode;
  $('input-payout-threshold').value = c.payoutTargetBalance;
  $('input-min-remaining').value = c.minRemainingBalance;
  $('input-eval-cost').value = c.evalCost;
  $('input-pa-fee').value = c.activationFee;
  $('input-attempts').value = c.attempts;
  $('select-funded-dd-mode').value = c.fundedDrawdownMode;
  $('toggle-multicycle').checked = c.payoutCycles > 1;

  $('btn-apex-pa').classList.toggle('active', c.activationFee > 0);

  const inspectSlider = $('slider-inspect-r');
  inspectSlider.min = Math.max(25, Math.round(c.maxDrawdown * 0.025));
  inspectSlider.max = c.maxDrawdown;
  inspectSlider.step = c.maxDrawdown >= 1000 ? 25 : 10;
  c.selectedRisk = Math.max(Number(inspectSlider.min), Math.min(c.maxDrawdown, c.selectedRisk));
  inspectSlider.value = c.selectedRisk;
  $('readout-inspect-r').textContent = fmtDollar(c.selectedRisk);
}

function updatePresetHighlight() {
  const c = state.config;
  document.querySelectorAll('[data-preset]').forEach((btn) => {
    const p = PRESETS[btn.dataset.preset];
    const match =
      p &&
      p.maxDrawdown === c.maxDrawdown &&
      p.evalDrawdownMode === c.evalDrawdownMode &&
      p.fundedDrawdownMode === c.fundedDrawdownMode &&
      p.payoutTargetBalance === c.payoutTargetBalance &&
      p.minRemainingBalance === c.minRemainingBalance;
    btn.classList.toggle('active', Boolean(match));
  });
}

function renderAll() {
  const c = state.config;
  saveConfig();
  updatePresetHighlight();

  // 1. Strategy stats
  const strat = computeStrategyStats(c.winRate, c.rr);
  const expText = `${strat.expectancyR >= 0 ? '+' : ''}${strat.expectancyR.toFixed(2)}R`;
  $('stat-expectancy').textContent = expText;
  $('stat-expectancy').className = `mono ${strat.expectancyR > 0 ? 'accent-emerald' : strat.expectancyR < 0 ? 'accent-coral' : ''}`;
  $('stat-breakeven').textContent = fmtPct(strat.breakevenWinRate, 1);
  $('stat-kelly').textContent = strat.fullKelly > 0 ? fmtPct(strat.fullKelly, 1) : '0.0%';

  const edgeBadge = $('edge-badge');
  if (strat.expectancyR > 0.02) {
    edgeBadge.textContent = '正期望值策略';
    edgeBadge.className = 'status-badge positive';
  } else if (strat.expectancyR < -0.02) {
    edgeBadge.textContent = '負期望值 (靠高波動博弈)';
    edgeBadge.className = 'status-badge negative';
  } else {
    edgeBadge.textContent = '接近損益兩平';
    edgeBadge.className = 'status-badge neutral';
  }

  // Payout per cycle
  const payoutEach = Math.max(0, c.payoutTargetBalance - c.minRemainingBalance);
  $('stat-payout-amount').textContent = fmtDollar(payoutEach);

  // 2. Risk Sweep & Inspected R
  const sweep = generateRiskSweep(c);
  const inspected = evaluateRiskPoint(c, c.selectedRisk);
  const cohort = runCohortSimulation(c, c.selectedRisk, state.seed, 36);

  // 3. Optimal Recommendation Card
  $('opt-best-r').textContent = fmtDollar(sweep.bestRoi.riskAmount);
  $('opt-best-tol').textContent = `容錯 ${sweep.bestRoi.toleranceTrades.toFixed(1)} 筆虧損`;
  $('opt-best-roi').textContent = `${sweep.bestRoi.roi >= 0 ? '+' : ''}${fmtPct(sweep.bestRoi.roi, 0)}`;
  $('opt-best-roi').className = `mono ${sweep.bestRoi.roi >= 0 ? 'accent-emerald' : 'accent-coral'}`;
  $('opt-pass-r').textContent = `${fmtDollar(sweep.bestPass.riskAmount)} (${fmtPct(sweep.bestPass.evalPassRate, 1)})`;

  // High risk warning
  const warnEl = $('risk-warning');
  if (c.selectedRisk > c.maxDrawdown * 0.5) {
    warnEl.hidden = false;
    warnEl.textContent = `⚠️ 高波動風險：目前 $R 超過最大回撤 50%，實盤中若剩餘回撤不足 1R，可能在觸及止損前就被盤中強制平倉。`;
  } else {
    warnEl.hidden = true;
  }

  // Insight text
  const insightEl = $('math-insight-text');
  if (strat.expectancyR > 0.05) {
    insightEl.innerHTML = `在勝率 <b>${fmtPct(c.winRate, 1)}</b>、盈虧比 <b>1:${c.rr.toFixed(1)}</b> 的正期望值下，最佳 ROI 單筆風險為 <b>${fmtDollar(
      sweep.bestRoi.riskAmount
    )}</b>（約容錯 ${sweep.bestRoi.toleranceTrades.toFixed(
      1
    )} 次連續止損）：過小的 R 容易被 Trailing 回撤磨耗且交易過多；過大的 R 則降低存活至出金的複利效率。`;
  } else if (strat.expectancyR <= 0) {
    insightEl.innerHTML = `策略目前為負/零期望值（<b>${expText}</b>）。數學上大數法則對小 R 不利，較高的單筆風險（<b>${fmtDollar(
      sweep.bestPass.riskAmount
    )}</b>）雖能最大化單次過關率，但長期投資報酬率仍為 <b>${fmtPct(sweep.bestRoi.roi, 0)}</b>，建議優先提升勝率或盈虧比。`;
  } else {
    insightEl.innerHTML = `策略接近損益兩平（<b>${expText}</b>）。適度放大單筆風險至 <b>${fmtDollar(
      sweep.bestRoi.riskAmount
    )}</b> 利用不對稱帳戶成本結構（成本 ${fmtDollar(c.evalCost)} vs 出金 ${fmtDollar(payoutEach)}），可最大化期望 ROI。`;
  }

  // 4. Funnel Card
  $('funnel-attempts-title').textContent = c.attempts;
  $('funnel-r-chip').textContent = `R = ${fmtDollar(c.selectedRisk)}`;
  $('fn-start-count').textContent = c.attempts;
  $('fn-total-cost').textContent = fmtDollar(inspected.totalCost);
  $('fn-eval-target-lbl').textContent = fmtDollar(c.initialBalance + c.evalTargetProfit);
  $('fn-payout-target-lbl').textContent = fmtDollar(c.payoutTargetBalance);
  $('fn-payout-each').textContent = fmtDollar(payoutEach);

  $('fn-eval-pass-exp').textContent = inspected.expectedEvalPasses.toFixed(1);
  $('fn-eval-rate').textContent = fmtPct(inspected.evalPassRate, 1);
  $('fn-eval-pass-mc').textContent = cohort.evalPasses;
  $('bar-eval-pass').style.width = `${Math.min(100, inspected.evalPassRate * 100).toFixed(1)}%`;

  $('fn-payout-exp').textContent = inspected.expectedFirstPayoutAccounts.toFixed(1);
  $('fn-overall-rate').textContent = fmtPct(inspected.overallFirstPayoutRate, 1);
  $('fn-payout-mc').textContent = cohort.firstPayoutPasses;
  $('bar-payout-pass').style.width = `${Math.min(100, inspected.overallFirstPayoutRate * 100).toFixed(1)}%`;

  $('fn-gross-exp').textContent = fmtDollar(inspected.expectedGrossPayout);
  $('fn-gross-mc').textContent = `抽樣: ${fmtDollar(cohort.grossPayout)} (${cohort.totalPayoutEvents}次)`;
  $('fn-net-exp').textContent = fmtDollar(inspected.netProfit);
  $('fn-net-exp').className = `mono ${inspected.netProfit >= 0 ? 'accent-emerald' : 'accent-coral'}`;
  $('fn-net-mc').textContent = `抽樣: ${fmtDollar(cohort.netProfit)}`;

  $('fn-roi-exp').textContent = `${inspected.roi >= 0 ? '+' : ''}${fmtPct(inspected.roi, 0)}`;
  $('fn-roi-exp').className = `mono ${inspected.roi >= 0 ? 'accent-emerald' : 'accent-coral'}`;
  $('fn-roi-mc').textContent = `抽樣: ${cohort.roi >= 0 ? '+' : ''}${fmtPct(cohort.roi, 0)}`;

  $('fn-avg-trades').textContent =
    inspected.evalExpectedPassTrades > 0
      ? `${inspected.evalExpectedPassTrades.toFixed(1)} 筆`
      : '—';
  const evPerAttempt = inspected.netProfit / Math.max(1, c.attempts);
  $('fn-ev-per-attempt').textContent = `單次 EV: ${fmtDollar(evPerAttempt)}`;

  // 5. Trailing vs Static Comparison Card
  $('dd-r-chip').textContent = `R = ${fmtDollar(c.selectedRisk)}`;
  const evalTargetBal = c.initialBalance + c.evalTargetProfit;
  const evalInitialFloor = c.initialBalance - c.maxDrawdown;
  const lockBal = c.initialBalance + c.safetyNetOffset;
  const cappedRes = solveExactPhase({
    startBalance: c.initialBalance,
    initialFloor: evalInitialFloor,
    targetBalance: evalTargetBal,
    maxDrawdown: c.maxDrawdown,
    drawdownMode: DRAWDOWN_MODES.TRAILING_CAPPED,
    lockFloorBalance: lockBal,
    winRate: c.winRate,
    rr: c.rr,
    riskAmount: c.selectedRisk,
  });

  $('dd-static-floor').textContent = fmtDollar(evalInitialFloor);
  $('dd-capped-floor').textContent = fmtDollar(lockBal);
  $('dd-static-pct').textContent = fmtPct(inspected.evalStaticPassRate, 1);
  $('dd-capped-pct').textContent = fmtPct(cappedRes.passProb, 1);
  $('dd-trailing-pct').textContent = fmtPct(inspected.evalTrailingPassRate, 1);

  $('bar-dd-static').style.width = `${(inspected.evalStaticPassRate * 100).toFixed(1)}%`;
  $('bar-dd-capped').style.width = `${(cappedRes.passProb * 100).toFixed(1)}%`;
  $('bar-dd-trailing').style.width = `${(inspected.evalTrailingPassRate * 100).toFixed(1)}%`;

  const penalty = inspected.evalStaticPassRate - inspected.evalTrailingPassRate;
  $('dd-penalty-diff').textContent = `${penalty >= 0 ? '-' : '+'}${fmtPct(Math.abs(penalty), 1)}`;
  $('dd-penalty-explain').textContent =
    penalty > 0.01
      ? `在此 $R 下，Trailing 追蹤回撤使考核過關率下降 ${fmtPct(
          penalty,
          1
        )}（Apex PA 鎖定 ${fmtDollar(lockBal)} 後則可緩解部分壓力）。`
      : `在此大額 $R 下（幾乎單筆決勝負），Trailing 與 Static 過關率差異極小。`;

  // 6. Charts
  renderRiskCurveChart($('chart-risk-curve'), {
    results: sweep.results,
    selectedRisk: c.selectedRisk,
    bestRoiRisk: sweep.bestRoi.riskAmount,
    mode: state.chartMode,
    onSelectRisk: selectRiskAmount,
  });

  renderEquityFanChart($('chart-equity-fan'), cohort, c);

  // 7. Table
  renderTable(sweep);

  // 8. Sensitivity Matrix
  renderHeatmap(c);
}

function selectRiskAmount(risk) {
  state.config.selectedRisk = risk;
  $('slider-inspect-r').value = risk;
  $('readout-inspect-r').textContent = fmtDollar(risk);
  renderAll();
}

function renderTable(sweep) {
  const tbody = $('combo-table-body');
  const selR = state.config.selectedRisk;
  const bestR = sweep.bestRoi.riskAmount;

  tbody.innerHTML = sweep.results
    .map((row) => {
      const isSel = row.riskAmount === selR;
      const isBest = row.riskAmount === bestR;
      const roiCls = row.roi >= 0 ? 'accent-emerald' : 'accent-coral';
      const avgPassTradesText =
        row.evalExpectedPassTrades > 0 ? `${row.evalExpectedPassTrades.toFixed(1)} 筆` : '—';
      return `
        <tr data-risk="${row.riskAmount}" class="${isSel ? 'selected-row' : ''} ${isBest ? 'best-row' : ''}">
          <td>${fmtDollar(row.riskAmount)}</td>
          <td>${row.toleranceTrades.toFixed(1)}</td>
          <td>${fmtPct(row.evalStaticPassRate, 1)}</td>
          <td>${fmtPct(row.evalTrailingPassRate, 1)}</td>
          <td>${avgPassTradesText}</td>
          <td>${fmtPct(row.overallFirstPayoutRate, 1)}</td>
          <td>${row.expectedFirstPayoutAccounts.toFixed(1)}</td>
          <td class="${roiCls}">${row.roi >= 0 ? '+' : ''}${fmtPct(row.roi, 0)}</td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      selectRiskAmount(Number(tr.dataset.risk));
    });
  });
}

function renderHeatmap(config) {
  const matrix = generateSensitivityMatrix(config);
  const container = $('heatmap-container');

  const roiValues = matrix.cells.flat().map((c) => c.bestRoi);
  const maxRoi = Math.max(0.5, ...roiValues);

  const cellBg = (roi) => {
    if (roi >= 0) {
      const alpha = Math.min(0.45, 0.08 + (roi / maxRoi) * 0.37);
      return `rgba(16, 185, 129, ${alpha.toFixed(2)})`;
    }
    const alpha = Math.min(0.38, 0.08 + Math.abs(roi) * 0.3);
    return `rgba(244, 63, 94, ${alpha.toFixed(2)})`;
  };

  container.innerHTML = `
    <table class="heatmap-grid">
      <thead>
        <tr>
          <th>勝率 \\ R:R</th>
          ${matrix.rrs.map((rr) => `<th>1:${rr.toFixed(1)}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${matrix.cells
          .map((row, rIdx) => {
            const wr = matrix.winRates[rIdx];
            return `
              <tr>
                <th>${Math.round(wr * 100)}%</th>
                ${row
                  .map((cell) => {
                    const isCur =
                      Math.abs(cell.winRate - config.winRate) < 0.006 &&
                      Math.abs(cell.rr - config.rr) < 0.06;
                    return `
                      <td class="heatmap-cell ${isCur ? 'current-cell' : ''}" style="background: ${cellBg(
                      cell.bestRoi
                    )}" title="勝率 ${Math.round(cell.winRate * 100)}%, R:R 1:${cell.rr.toFixed(
                      1
                    )} -> 最佳 $${cell.bestRisk}, ROI ${fmtPct(cell.bestRoi, 0)}">
                        <span class="hm-r">$${cell.bestRisk}</span>
                        <span class="hm-roi">${cell.bestRoi >= 0 ? '+' : ''}${fmtPct(
                      cell.bestRoi,
                      0
                    )}</span>
                      </td>
                    `;
                  })
                  .join('')}
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

// Debounced scheduler for smooth slider interaction
let rafTimer = null;
function scheduleRender() {
  if (rafTimer) cancelAnimationFrame(rafTimer);
  rafTimer = requestAnimationFrame(() => {
    renderAll();
  });
}

function bindEvents() {
  // Win Rate sync
  const bindDual = (sliderId, inputId, getter, setter) => {
    const s = $(sliderId);
    const i = $(inputId);
    s.addEventListener('input', () => {
      i.value = s.value;
      setter(Number(s.value));
      scheduleRender();
    });
    i.addEventListener('input', () => {
      const val = Number(i.value);
      if (!Number.isFinite(val)) return;
      s.value = val;
      setter(val);
      scheduleRender();
    });
  };

  bindDual(
    'slider-winrate',
    'input-winrate',
    () => state.config.winRate * 100,
    (v) => {
      const clamped = Math.max(5, Math.min(95, v));
      state.config.winRate = clamped / 100;
      $('readout-winrate').textContent = clamped.toFixed(1);
    }
  );

  bindDual(
    'slider-rr',
    'input-rr',
    () => state.config.rr,
    (v) => {
      const clamped = Math.max(0.2, Math.min(15, v));
      state.config.rr = clamped;
      $('readout-rr').textContent = clamped.toFixed(1);
    }
  );

  // Rules numeric inputs
  const numMap = [
    ['input-balance', 'initialBalance', 1000],
    ['input-dd', 'maxDrawdown', 100],
    ['input-target', 'evalTargetProfit', 100],
    ['input-payout-threshold', 'payoutTargetBalance', 100],
    ['input-min-remaining', 'minRemainingBalance', 100],
    ['input-eval-cost', 'evalCost', 0],
    ['input-pa-fee', 'activationFee', 0],
    ['input-attempts', 'attempts', 1],
  ];

  numMap.forEach(([id, key, minVal]) => {
    $(id).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (!Number.isFinite(v) || v < minVal) return;
      state.config[key] = v;
      if (key === 'maxDrawdown') {
        syncInputsFromConfig();
      }
      if (key === 'activationFee') {
        $('btn-apex-pa').classList.toggle('active', v > 0);
      }
      scheduleRender();
    });
  });

  $('select-eval-dd-mode').addEventListener('change', (e) => {
    state.config.evalDrawdownMode = e.target.value;
    scheduleRender();
  });

  $('select-funded-dd-mode').addEventListener('change', (e) => {
    state.config.fundedDrawdownMode = e.target.value;
    scheduleRender();
  });

  $('toggle-multicycle').addEventListener('change', (e) => {
    state.config.payoutCycles = e.target.checked ? 4 : 1;
    scheduleRender();
  });

  $('btn-apex-pa').addEventListener('click', () => {
    state.config.activationFee = state.config.activationFee > 0 ? 0 : 140;
    syncInputsFromConfig();
    scheduleRender();
  });

  $('slider-inspect-r').addEventListener('input', (e) => {
    selectRiskAmount(Number(e.target.value));
  });

  $('btn-apply-best').addEventListener('click', () => {
    const sweep = generateRiskSweep(state.config);
    selectRiskAmount(sweep.bestRoi.riskAmount);
  });

  $('btn-reroll').addEventListener('click', () => {
    state.seed = Math.floor(Math.random() * 1e9);
    renderAll();
  });

  $('btn-reset').addEventListener('click', () => {
    state.config = { ...DEFAULT_CONFIG };
    syncInputsFromConfig();
    renderAll();
  });

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      state.config = {
        ...preset,
        winRate: state.config.winRate,
        rr: state.config.rr,
        attempts: state.config.attempts,
      };
      syncInputsFromConfig();
      renderAll();
    });
  });

  document.querySelectorAll('[data-chart-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.chartMode = btn.dataset.chartMode;
      document
        .querySelectorAll('[data-chart-mode]')
        .forEach((b) => b.classList.toggle('active', b === btn));
      renderAll();
    });
  });

  // Theme toggle
  $('btn-theme').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    html.setAttribute('data-theme', next);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', next === 'light' ? '#f1f5f9' : '#0b0f17');
  });

  // PWA install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    $('btn-install').hidden = false;
  });

  // Also show install helper button on iOS Safari if not standalone
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (!isStandalone) {
    $('btn-install').hidden = false;
  }

  $('btn-install').addEventListener('click', async () => {
    if (state.deferredPrompt) {
      state.deferredPrompt.prompt();
      await state.deferredPrompt.userChoice;
      state.deferredPrompt = null;
      $('btn-install').hidden = true;
    } else {
      $('ios-install-modal').hidden = false;
    }
  });

  $('btn-close-modal').addEventListener('click', () => {
    $('ios-install-modal').hidden = true;
  });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // SW registration optional in unsupported contexts
      });
    });
  }
}

syncInputsFromConfig();
bindEvents();
renderAll();
registerServiceWorker();
