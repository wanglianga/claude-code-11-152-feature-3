/**
 * 二极管页图表（纯 SVG，无第三方图表库）：
 * - CurrentSweepChart：扫源电流（源支路粗线 + 12 管电流细线）与实际状态转折标记，
 *   点击/点选任意点即把扫源探针切到该点（该点自带源值标签）。
 * - WorkloadChart：逐点通过不等式的组合数柱 + 凸牛顿迭代次数线（真实工作量记录）。
 * - EnergySparkline：凸势函数每次接受迭代的 Φ 下降序列。
 */
import type { DiodeSweepResult, DiodeSweepPoint, DiodeWorkload } from '../../core/diode';
import { fmtNum } from '../../core/diode';

const PALETTE = [
  '#b45309', '#0e7490', '#7c3aed', '#be123c', '#15803d', '#a16207',
  '#0369a1', '#9d174d', '#4d7c0f', '#78350f', '#1d4ed8', '#0f766e',
];

function sourceResistorId(result: DiodeSweepResult): string {
  const m = result.model;
  const r = m.resistors.find((x) => x.p === result.driverId || x.q === result.driverId);
  return r?.id ?? m.resistors[0]?.id ?? '';
}

function pathOf(points: { x: number; y: number }[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
}

export function CurrentSweepChart({
  result,
  probeIndex,
  onSelect,
}: {
  result: DiodeSweepResult;
  probeIndex: number | null;
  onSelect: (index: number) => void;
}) {
  const W = 460;
  const H = 250;
  const ml = 46;
  const mr = 12;
  const mt = 16;
  const mb = 30;
  const pw = W - ml - mr;
  const ph = H - mt - mb;
  const pts = result.points;
  const rsId = sourceResistorId(result);

  const srcMA = (p: DiodeSweepPoint) => (p.solution.branches.find((b) => b.id === rsId)?.iNum ?? 0) * 1000;
  const diodeMA = (p: DiodeSweepPoint, did: string) => (p.solution.conduction[did]?.currentNum ?? 0) * 1000;

  const xMin = pts[0]?.vs ?? 0;
  const xMax = pts[pts.length - 1]?.vs ?? 1;
  let yMax = 1e-9;
  for (const p of pts) {
    yMax = Math.max(yMax, Math.abs(srcMA(p)));
    for (const d of result.model.diodes) yMax = Math.max(yMax, Math.abs(diodeMA(p, d.id)));
  }
  yMax *= 1.12;

  const X = (v: number) => ml + ((v - xMin) / Math.max(1e-12, xMax - xMin)) * pw;
  const Y = (ma: number) => mt + ph - (Math.max(0, ma) / yMax) * ph;

  const xTicks = Array.from({ length: 6 }, (_, i) => xMin + ((xMax - xMin) * i) / 5);
  const yTicks = Array.from({ length: 5 }, (_, i) => (yMax * i) / 4);
  const srcPath = pathOf(pts.map((p) => ({ x: X(p.vs), y: Y(srcMA(p)) })));
  const areaPath = `${srcPath} L${X(xMax)},${mt + ph} L${X(xMin)},${mt + ph} Z`;
  const probe = probeIndex !== null ? pts[probeIndex] : null;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="diode-chart" role="img" aria-label="扫源电流与转折图">
      {/* 网格与坐标 */}
      {yTicks.map((t, i) => (
        <g key={`y${i}`}>
          <line x1={ml} x2={W - mr} y1={Y(t)} y2={Y(t)} stroke="#e2e8f0" strokeWidth={1} />
          <text x={ml - 6} y={Y(t) + 3.5} textAnchor="end" fontSize={9.5} fill="#64748b" fontFamily="ui-monospace, monospace">
            {fmtNum(t, 2)}
          </text>
        </g>
      ))}
      {xTicks.map((t, i) => (
        <g key={`x${i}`}>
          <line x1={X(t)} x2={X(t)} y1={mt} y2={mt + ph} stroke="#f1f5f9" strokeWidth={1} />
          <text x={X(t)} y={H - 10} textAnchor="middle" fontSize={9.5} fill="#64748b" fontFamily="ui-monospace, monospace">
            {fmtNum(t, 2)}
          </text>
        </g>
      ))}
      <text x={ml - 34} y={mt + 4} fontSize={10} fill="#475569" fontWeight={700}>mA</text>
      <text x={W - mr} y={H - 0} textAnchor="end" fontSize={10} fill="#475569" fontWeight={700}>源电压 Vs (V)</text>

      {/* 12 管电流细线 */}
      {result.model.diodes.map((d, di) => (
        <path
          key={d.id}
          d={pathOf(pts.map((p) => ({ x: X(p.vs), y: Y(diodeMA(p, d.id)) })))}
          fill="none"
          stroke={PALETTE[di % PALETTE.length]}
          strokeWidth={1.1}
          opacity={0.5}
        >
          <title>{`${d.name} 电流（同一点工作点）`}</title>
        </path>
      ))}

      {/* 源电流面积+粗线 */}
      <path d={areaPath} fill="#1d4ed8" opacity={0.08} />
      <path d={srcPath} fill="none" stroke="#1d4ed8" strokeWidth={2.6} strokeLinejoin="round" />

      {/* 转折标记（实际状态变化点） */}
      {result.transitions.map((t, i) => {
        const p = pts[t.index];
        if (!p) return null;
        const cx = X(t.vs);
        const cy = Y(srcMA(p));
        return (
          <g key={`tr${i}-${t.diodeId}`}>
            <line x1={cx} x2={cx} y1={mt} y2={mt + ph} stroke="#d97706" strokeWidth={1} strokeDasharray="3 3" opacity={0.5} />
            <circle cx={cx} cy={cy} r={3.4} fill="#d97706" stroke="#fff" strokeWidth={1.2}>
              <title>{`Vs=${t.vsText}V：${t.diodeName} ${t.from}→${t.to}`}</title>
            </circle>
          </g>
        );
      })}

      {/* 探针竖线 */}
      {probe && (
        <g>
          <line x1={X(probe.vs)} x2={X(probe.vs)} y1={mt} y2={mt + ph} stroke="#0284c7" strokeWidth={1.8} />
          <circle cx={X(probe.vs)} cy={Y(srcMA(probe))} r={5} fill="#0284c7" stroke="#fff" strokeWidth={2} />
          <rect x={Math.min(W - 78, Math.max(ml, X(probe.vs) - 38))} y={2} width={76} height={15} rx={4} fill="#0284c7" />
          <text x={Math.min(W - 40, Math.max(ml + 38, X(probe.vs)))} y={12.5} textAnchor="middle" fontSize={9.5} fontWeight={800} fill="#fff" fontFamily="ui-monospace, monospace">
            探针 {probe.vsRatText}V
          </text>
        </g>
      )}

      {/* 点选命中区 */}
      {pts.map((p, i) => (
        <circle
          key={`hit${i}`}
          cx={X(p.vs)}
          cy={Y(srcMA(p))}
          r={9}
          fill="transparent"
          style={{ cursor: 'pointer' }}
          onClick={() => onSelect(i)}
        >
          <title>{`第 ${i + 1}/${pts.length} 点 Vs=${p.vsRatText}V；源电流 ${fmtNum(srcMA(p), 4)} mA；点击设为扫源探针`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function WorkloadChart({ result }: { result: DiodeSweepResult }) {
  const W = 460;
  const H = 150;
  const ml = 40;
  const mr = 40;
  const mt = 18;
  const mb = 26;
  const pw = W - ml - mr;
  const ph = H - mt - mb;
  const pts = result.points;
  const n = pts.length;
  const maxPassed = Math.max(4, ...pts.map((p) => p.solution.workload.combosPassed));
  const maxIter = Math.max(1, ...pts.map((p) => p.convexWorkload?.iterations ?? 0));
  const bw = Math.max(2, pw / n - 1.5);

  const X = (i: number) => ml + (i + 0.5) * (pw / n);
  const Yb = (v: number) => mt + ph - (v / maxPassed) * ph;
  const Yl = (v: number) => mt + ph - (v / maxIter) * ph;
  const iterPath = pathOf(pts.map((p, i) => ({ x: X(i), y: Yl(p.convexWorkload?.iterations ?? 0) })));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="diode-chart" role="img" aria-label="逐点运算工作量图">
      <line x1={ml} x2={W - mr} y1={mt + ph} y2={mt + ph} stroke="#94a3b8" strokeWidth={1} />
      <text x={ml - 5} y={mt + 4} textAnchor="end" fontSize={9} fill="#b45309" fontWeight={700}>组合通过</text>
      <text x={W - mr + 5} y={mt + 4} textAnchor="start" fontSize={9} fill="#15803d" fontWeight={700}>凸迭代</text>
      <text x={ml - 5} y={mt + ph} textAnchor="end" fontSize={9} fill="#64748b">{maxPassed}</text>
      <text x={ml - 5} y={mt + ph - (ph * 0.5)} textAnchor="end" fontSize={9} fill="#64748b">{Math.round(maxPassed / 2)}</text>
      <text x={W - mr + 5} y={mt + ph} textAnchor="start" fontSize={9} fill="#64748b">0</text>
      <text x={W - mr + 5} y={mt + 6} textAnchor="start" fontSize={9} fill="#64748b">{maxIter}</text>
      {pts.map((p, i) => (
        <rect
          key={`b${i}`}
          x={X(i) - bw / 2}
          y={Yb(p.solution.workload.combosPassed)}
          width={bw}
          height={mt + ph - Yb(p.solution.workload.combosPassed)}
          fill="#f59e0b"
          opacity={0.75}
        >
          <title>{`Vs=${p.vsRatText}V：枚举 ${p.solution.workload.combosTotal} 组合、实解 ${p.solution.workload.linearSolves} 次、通过 ${p.solution.workload.combosPassed} 个`}</title>
        </rect>
      ))}
      {result.convexEveryPoint && (
        <path d={iterPath} fill="none" stroke="#15803d" strokeWidth={1.8} />
      )}
      {pts.map((p, i) =>
        i % Math.max(1, Math.round(n / 10)) === 0 ? (
          <text key={`t${i}`} x={X(i)} y={H - 8} textAnchor="middle" fontSize={9} fill="#64748b" fontFamily="ui-monospace, monospace">
            {fmtNum(p.vs, 1)}
          </text>
        ) : null,
      )}
    </svg>
  );
}

export function EnergySparkline({ history, width = 220, height = 44 }: { history: number[]; width?: number; height?: number }) {
  if (history.length < 2) return null;
  const min = Math.min(...history);
  const max = Math.max(...history);
  const span = max - min || Math.abs(max) || 1;
  const pts = history.map((v, i) => ({
    x: (i / (history.length - 1)) * (width - 4) + 2,
    y: 4 + (1 - (v - min) / span) * (height - 10),
  }));
  const d = pathOf(pts);
  const area = `${d} L${width - 2},${height - 4} L2,${height - 4} Z`;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} className="energy-spark" aria-label="能量下降序列">
      <path d={area} fill="#15803d" opacity={0.1} />
      <path d={d} fill="none" stroke="#15803d" strokeWidth={1.8} />
      <circle cx={pts[0].x} cy={pts[0].y} r={2.6} fill="#15803d" />
      <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r={2.6} fill="#065f46" />
    </svg>
  );
}

export function WorkloadSummary({ w }: { w: DiodeWorkload }) {
  return (
    <span className="mono small">
      组合 {w.combosTotal}（实解 {w.linearSolves}）
      {w.iterations !== undefined ? ` · 牛顿 ${w.iterations} 次 / Φ 求值 ${w.objectiveEvals} 次` : ''}
      {w.solveMs > 0 ? ` · ${w.solveMs} ms` : ''}
    </span>
  );
}
