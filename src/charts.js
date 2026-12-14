/**
 * Interactive SVG Chart Renderers for PropFirm Simulator
 */

const fmtDollar = (v) =>
  (v < 0 ? '-$' : '$') + Math.abs(Math.round(v)).toLocaleString('en-US');

const fmtPct = (v, digits = 1) => `${(v * 100).toFixed(digits)}%`;

/**
 * Renders the multi-curve Pass Rate & ROI vs Risk Amount ($R) chart.
 */
export function renderRiskCurveChart(
  container,
  { results, selectedRisk, bestRoiRisk, mode = 'all', onSelectRisk }
) {
  if (!container || !results || results.length === 0) return;

  const width = 680;
  const height = 290;
  const pad = { top: 24, right: 56, bottom: 38, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const minR = results[0].riskAmount;
  const maxR = results[results.length - 1].riskAmount;
  const xScale = (r) =>
    maxR === minR ? pad.left + plotW / 2 : pad.left + ((r - minR) / (maxR - minR)) * plotW;

  const yPct = (p) => pad.top + plotH - Math.max(0, Math.min(1, p)) * plotH;

  const roiValues = results.map((d) => d.roi);
  const rawMinRoi = Math.min(-0.5, ...roiValues);
  const rawMaxRoi = Math.max(0.5, ...roiValues);
  const roiPad = (rawMaxRoi - rawMinRoi) * 0.12 || 0.2;
  const minRoi = Math.floor((rawMinRoi - roiPad) * 10) / 10;
  const maxRoi = Math.ceil((rawMaxRoi + roiPad) * 10) / 10;
  const yRoi = (roi) =>
    pad.top + plotH - ((roi - minRoi) / (maxRoi - minRoi || 1)) * plotH;

  const buildPath = (getter, yFn) =>
    results
      .map((d, i) => `${i === 0 ? 'M' : 'L'} ${xScale(d.riskAmount).toFixed(1)} ${yFn(getter(d)).toFixed(1)}`)
      .join(' ');

  const staticPath = buildPath((d) => d.evalStaticPassRate, yPct);
  const trailingPath = buildPath((d) => d.evalTrailingPassRate, yPct);
  const payoutPath = buildPath((d) => d.overallFirstPayoutRate, yPct);
  const roiPath = buildPath((d) => d.roi, yRoi);

  const selectedPoint =
    results.find((d) => d.riskAmount === selectedRisk) ||
    results.reduce((a, b) =>
      Math.abs(b.riskAmount - selectedRisk) < Math.abs(a.riskAmount - selectedRisk) ? b : a
    );
  const bestPoint = results.find((d) => d.riskAmount === bestRoiRisk) || selectedPoint;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const roiZeroY = minRoi < 0 && maxRoi > 0 ? yRoi(0) : null;

  // Pick readable x-axis ticks
  const xTickCandidates = [100, 250, 400, 500, 750, 1000, 1500, 2000].filter(
    (v) => v >= minR && v <= maxR
  );
  const xTicks = xTickCandidates.length >= 3 ? xTickCandidates : results.filter((_, i) => i % 2 === 0).map((d) => d.riskAmount);

  const showRates = mode === 'all' || mode === 'rates';
  const showRoi = mode === 'all' || mode === 'roi';

  container.innerHTML = `
    <div class="chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Pass rate and ROI by risk amount">
        <defs>
          <linearGradient id="roiFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent-amber)" stop-opacity="0.22" />
            <stop offset="100%" stop-color="var(--accent-amber)" stop-opacity="0.0" />
          </linearGradient>
        </defs>

        <!-- Grid lines -->
        ${yTicks
          .map((t) => {
            const y = yPct(t).toFixed(1);
            return `
              <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="chart-grid" />
              ${
                showRates
                  ? `<text x="${pad.left - 8}" y="${Number(y) + 3}" text-anchor="end" class="chart-axis-text">${Math.round(
                      t * 100
                    )}%</text>`
                  : ''
              }
            `;
          })
          .join('')}

        ${
          showRoi && roiZeroY !== null
            ? `<line x1="${pad.left}" y1="${roiZeroY.toFixed(1)}" x2="${width - pad.right}" y2="${roiZeroY.toFixed(
                1
              )}" class="chart-zero-line" />`
            : ''
        }

        <!-- Right axis ticks for ROI -->
        ${
          showRoi
            ? [0, 0.25, 0.5, 0.75, 1]
                .map((f) => {
                  const val = minRoi + f * (maxRoi - minRoi);
                  const y = yRoi(val).toFixed(1);
                  return `<text x="${width - pad.right + 8}" y="${Number(y) + 3}" text-anchor="start" class="chart-axis-text chart-axis-roi">${Math.round(
                    val * 100
                  )}%</text>`;
                })
                .join('')
            : ''
        }

        <!-- X-axis labels -->
        ${xTicks
          .map((v) => {
            const x = xScale(v).toFixed(1);
            return `
              <line x1="${x}" y1="${pad.top}" x2="${x}" y2="${height - pad.bottom}" class="chart-grid-v" />
              <text x="${x}" y="${height - pad.bottom + 16}" text-anchor="middle" class="chart-axis-text">$${v}</text>
            `;
          })
          .join('')}
        <text x="${pad.left + plotW / 2}" y="${height - 4}" text-anchor="middle" class="chart-axis-title">單筆風險金額 ($R)</text>

        <!-- Best ROI marker line -->
        <line
          x1="${xScale(bestPoint.riskAmount).toFixed(1)}"
          y1="${pad.top}"
          x2="${xScale(bestPoint.riskAmount).toFixed(1)}"
          y2="${height - pad.bottom}"
          class="chart-marker-best"
        />
        <text
          x="${xScale(bestPoint.riskAmount).toFixed(1)}"
          y="${pad.top - 7}"
          text-anchor="middle"
          class="chart-marker-label"
        >最佳 $${bestPoint.riskAmount}</text>

        <!-- Selected R marker line -->
        <line
          x1="${xScale(selectedPoint.riskAmount).toFixed(1)}"
          y1="${pad.top}"
          x2="${xScale(selectedPoint.riskAmount).toFixed(1)}"
          y2="${height - pad.bottom}"
          class="chart-marker-selected"
        />

        <!-- Curves -->
        ${
          showRates
            ? `
          <path d="${staticPath}" fill="none" stroke="var(--accent-cyan)" stroke-width="2" stroke-dasharray="5 4" opacity="0.88" />
          <path d="${trailingPath}" fill="none" stroke="var(--accent-indigo)" stroke-width="2.5" />
          <path d="${payoutPath}" fill="none" stroke="var(--accent-emerald)" stroke-width="2.5" />
        `
            : ''
        }

        ${
          showRoi
            ? `<path d="${roiPath}" fill="none" stroke="var(--accent-amber)" stroke-width="2.5" />`
            : ''
        }

        <!-- Interactive points -->
        ${results
          .map((d) => {
            const x = xScale(d.riskAmount).toFixed(1);
            const isSel = d.riskAmount === selectedPoint.riskAmount;
            return `
              <g class="chart-hit-group" data-risk="${d.riskAmount}">
                <rect x="${Number(x) - 10}" y="${pad.top}" width="20" height="${plotH}" fill="transparent" />
                ${
                  showRates
                    ? `<circle cx="${x}" cy="${yPct(d.evalTrailingPassRate).toFixed(1)}" r="${
                        isSel ? 5 : 2.5
                      }" fill="var(--accent-indigo)" class="chart-dot" />
                       <circle cx="${x}" cy="${yPct(d.overallFirstPayoutRate).toFixed(1)}" r="${
                        isSel ? 5 : 2.5
                      }" fill="var(--accent-emerald)" class="chart-dot" />`
                    : ''
                }
                ${
                  showRoi
                    ? `<circle cx="${x}" cy="${yRoi(d.roi).toFixed(1)}" r="${
                        isSel ? 5.5 : 2.5
                      }" fill="var(--accent-amber)" class="chart-dot" />`
                    : ''
                }
              </g>
            `;
          })
          .join('')}
      </svg>
      <div class="chart-tooltip" hidden></div>
    </div>
  `;

  const svg = container.querySelector('.chart-svg');
  const tooltip = container.querySelector('.chart-tooltip');
  const groups = container.querySelectorAll('.chart-hit-group');

  groups.forEach((g) => {
    const risk = Number(g.dataset.risk);
    const d = results.find((r) => r.riskAmount === risk);
    if (!d) return;

    g.addEventListener('mouseenter', () => {
      tooltip.hidden = false;
      tooltip.innerHTML = `
        <div class="tt-head">R = ${fmtDollar(d.riskAmount)} <span class="tt-sub">(容錯 ${d.toleranceTrades.toFixed(1)} 次)</span></div>
        <div class="tt-row"><span class="dot cyan"></span>Static 過關率: <b>${fmtPct(d.evalStaticPassRate)}</b></div>
        <div class="tt-row"><span class="dot indigo"></span>Trailing 過關率: <b>${fmtPct(d.evalTrailingPassRate)}</b></div>
        <div class="tt-row"><span class="dot emerald"></span>綜合出金率: <b>${fmtPct(d.overallFirstPayoutRate)}</b></div>
        <div class="tt-row"><span class="dot amber"></span>預期 ROI: <b>${fmtPct(d.roi, 0)}</b> (${fmtDollar(d.netProfit)})</div>
      `;
      const rect = svg.getBoundingClientRect();
      const xPct = (xScale(d.riskAmount) / width) * rect.width;
      const left = Math.min(Math.max(8, xPct - 90), Math.max(8, rect.width - 210));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `8px`;
    });

    g.addEventListener('mouseleave', () => {
      tooltip.hidden = true;
    });

    g.addEventListener('click', () => {
      if (onSelectRisk) onSelectRisk(risk);
    });
  });
}

/**
 * Renders Monte Carlo sample equity curves + one highlighted trailing drawdown floor path.
 */
export function renderEquityFanChart(container, cohort, config) {
  if (!container || !cohort || !cohort.samplePaths) return;

  const width = 520;
  const height = 250;
  const pad = { top: 20, right: 20, bottom: 30, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const targetBal = config.initialBalance + config.evalTargetProfit;
  const minFloor = config.initialBalance - config.maxDrawdown;
  const yMin = minFloor - config.maxDrawdown * 0.15;
  const yMax = targetBal + config.evalTargetProfit * 0.12;

  const paths = cohort.samplePaths;
  const maxLen = Math.max(
    6,
    ...paths.map((p) => (p.points ? Math.min(p.points.length, 60) : 1))
  );

  const xScale = (i) => pad.left + (i / (maxLen - 1)) * plotW;
  const yScale = (bal) =>
    pad.top + plotH - ((Math.max(yMin, Math.min(yMax, bal)) - yMin) / (yMax - yMin)) * plotH;

  const refLines = [
    { val: targetBal, label: `目標 ${fmtDollar(targetBal)}`, cls: 'ref-target' },
    { val: config.initialBalance, label: `本金 ${fmtDollar(config.initialBalance)}`, cls: 'ref-start' },
    { val: minFloor, label: `初始爆倉線 ${fmtDollar(minFloor)}`, cls: 'ref-floor' },
  ];

  // Pick one representative path (preferring a passed or long path) to draw its trailing floor
  const spotlight =
    paths.find((p) => p.passed && p.points.length >= 4) ||
    paths.reduce((a, b) => (b.points.length > a.points.length ? b : a), paths[0]);

  const toPolyline = (pts, key) =>
    pts
      .slice(0, maxLen)
      .map((pt, idx) => `${xScale(idx).toFixed(1)},${yScale(pt[key]).toFixed(1)}`)
      .join(' ');

  container.innerHTML = `
    <div class="chart-wrap">
      <svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Monte Carlo equity paths">
        ${refLines
          .map((r) => {
            const y = yScale(r.val).toFixed(1);
            return `
              <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}" class="fan-ref ${r.cls}" />
              <text x="${pad.left - 6}" y="${Number(y) + 3}" text-anchor="end" class="chart-axis-text">${fmtDollar(
              r.val
            )}</text>
            `;
          })
          .join('')}

        <!-- Background paths -->
        ${paths
          .map((p) => {
            const pts = toPolyline(p.points, 'balance');
            return `<polyline points="${pts}" fill="none" class="${
              p.passed ? 'fan-path-pass' : 'fan-path-fail'
            }" />`;
          })
          .join('')}

        <!-- Spotlight trailing floor & balance -->
        ${
          spotlight
            ? `
          <polyline points="${toPolyline(
            spotlight.points,
            'floor'
          )}" fill="none" class="fan-spotlight-floor" />
          <polyline points="${toPolyline(
            spotlight.points,
            'balance'
          )}" fill="none" class="fan-spotlight-bal" />
        `
            : ''
        }

        <text x="${pad.left + plotW / 2}" y="${height - 6}" text-anchor="middle" class="chart-axis-text">交易筆數 (Trade #)</text>
      </svg>
    </div>
  `;
}
