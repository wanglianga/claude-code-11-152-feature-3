/**
 * 分段线性二极管工作点核心测试：
 * 题面三个精确验收点（1V→0.8V/0.2mA；0.5V 截止；0.6V 等阈值）、
 * 反向管、等阈值多标签同一解、两管串联、凸势函数能量下降与残差、
 * 12 管阶梯扫源的逐点工作量/违规量/KCL 门槛与转折。
 */
import { describe, it, expect } from 'vitest';
import {
  solveDiodeExact,
  solveDiodeEnumNumeric,
  solveDiodeConvex,
  runDiodeSweep,
  validateDiodeCircuit,
  KCL_SCALED_TOL,
} from './diode';
import {
  buildCanonicalDiodeCircuit,
  buildReverseDiodeCircuit,
  buildEqualThresholdCircuit,
  buildSeriesDiodeCircuit,
  buildDiodeLadderCircuit,
  buildDiodeOperationRecords,
  solvePresetAtSource,
} from './diodeSamples';
import { rat, fracString, isZero } from './rational';

const NUM_TOL = 1e-7;

describe('题面单管验收例（精确有理枚举）', () => {
  it('1V / 1000Ω / Vf=0.6V / rd=1000Ω → N=4/5 V，D1=1/5000 A（0.2mA）', () => {
    const sol = solvePresetAtSource('canonical', '1');
    expect(sol.ok).toBe(true);
    const n = sol.nodes.find((x) => x.id === 'N1')!;
    expect(fracString(n.vRat!)).toBe('4/5');
    expect(Math.abs(n.vNum - 0.8)).toBeLessThan(NUM_TOL);
    const d = sol.conduction.D1;
    expect(fracString(d.currentRat!)).toBe('1/5000');
    expect(Math.abs(d.currentNum - 0.0002)).toBeLessThan(NUM_TOL);
    expect(d.state).toBe('on');
    expect(sol.conductorCount).toBe(1);
    // 精确 KCL：未知节点残差有理严格为 0；数值尺度化残差低于发布门槛。
    const nKcl = sol.kcl.find((r) => r.nodeId === 'N1')!;
    expect(nKcl.residualRat).not.toBeNull();
    expect(isZero(nKcl.residualRat!)).toBe(true);
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
    expect(sol.maxPiecewiseResidualA).toBeLessThan(1e-12);
    // 2 个组合全部实解，恰 1 个通过（无等号）。
    expect(sol.workload.combosTotal).toBe(2);
    expect(sol.workload.linearSolves).toBe(2);
    expect(sol.workload.combosPassed).toBe(1);
    expect(sol.equivalentMasks).toEqual([1]);
  });

  it('源改 0.5V → 二极管截止，N=1/2 V，电流 0', () => {
    const sol = solvePresetAtSource('canonical', '0.5');
    expect(sol.ok).toBe(true);
    const n = sol.nodes.find((x) => x.id === 'N1')!;
    expect(fracString(n.vRat!)).toBe('1/2');
    expect(sol.conduction.D1.state).toBe('off');
    expect(fracString(sol.conduction.D1.currentRat!)).toBe('0');
    expect(sol.conduction.D1.currentNum).toBe(0);
    expect(sol.workload.combosPassed).toBe(1); // 仅截止组合
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
  });

  it('源改 0.6V → 恰等阈值：N=3/5 V、电流 0，两个标签同一物理解（不报告双稳态）', () => {
    const sol = solvePresetAtSource('canonical', '0.6');
    expect(sol.ok).toBe(true);
    const n = sol.nodes.find((x) => x.id === 'N1')!;
    expect(fracString(n.vRat!)).toBe('3/5');
    expect(sol.conduction.D1.state).toBe('critical');
    expect(fracString(sol.conduction.D1.currentRat!)).toBe('0');
    // 掩码 0（截止）与 1（导通但 i=0）都通过不等式，且电压向量相同 → 去重为一个解。
    expect(sol.workload.combosPassed).toBe(2);
    expect(sol.equivalentMasks).toEqual([0, 1]);
    expect(sol.activeMask).toBe(0); // 严格导通位为空
    expect(sol.conductorCount).toBe(0);
    expect(sol.criticalCount).toBe(1);
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
  });

  it('数值枚举与精确解一致且残差达标', () => {
    const exact = solveDiodeExact(buildCanonicalDiodeCircuit('1'));
    const num = solveDiodeEnumNumeric(buildCanonicalDiodeCircuit('1'));
    expect(num.ok).toBe(true);
    const en = exact.nodes.find((x) => x.id === 'N1')!.vNum;
    const nn = num.nodes.find((x) => x.id === 'N1')!.vNum;
    expect(Math.abs(en - nn)).toBeLessThan(1e-12);
    expect(num.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
    expect(num.workload.linearSolves).toBe(2);
  });

  it('凸势函数牛顿法：能量单调下降、收敛、KCL/分段残差达标、电位偏差 <1e-7', () => {
    const sol = solveDiodeConvex(buildCanonicalDiodeCircuit('1'));
    expect(sol.ok).toBe(true);
    expect(sol.converged).toBe(true);
    const n = sol.nodes.find((x) => x.id === 'N1')!;
    expect(Math.abs(n.vNum - 0.8)).toBeLessThan(NUM_TOL);
    expect(Math.abs(sol.conduction.D1.currentNum - 0.0002)).toBeLessThan(NUM_TOL);
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
    expect(sol.maxPiecewiseResidualA).toBeLessThan(1e-8);
    const hist = sol.workload.energyHistory!;
    expect(hist.length).toBeGreaterThanOrEqual(2);
    expect(sol.workload.energyDecreased).toBe(true);
    // 相邻迭代能量不上升（允许浮点相对噪声）。
    for (let i = 1; i < hist.length; i++) {
      expect(hist[i]).toBeLessThanOrEqual(hist[i - 1] + 1e-9 * Math.max(1, Math.abs(hist[i - 1])));
    }
    expect(sol.workload.objectiveEvals).toBeGreaterThan(0);
    expect(sol.workload.newtonSolves).toBeGreaterThan(0);
  });
});

describe('三个操作记录场景', () => {
  it('含反向管（−1V）：N=−4/5 V，Drev p→q 电流 +1/5000 A（GND→N）', () => {
    const sol = solveDiodeExact(buildReverseDiodeCircuit('-1'));
    expect(sol.ok).toBe(true);
    const n = sol.nodes.find((x) => x.id === 'N1')!;
    expect(fracString(n.vRat!)).toBe('-4/5');
    const d = sol.conduction.DREV;
    expect(fracString(d.currentRat!)).toBe('1/5000');
    expect(sol.conduction.DREV.state).toBe('on');
    // 反向安装但仍按 p→q 定义：真实 Δ=V_GND−V_N=0−(−0.8)=0.8V，
    // 铰链自变量 Δ−Vf=0.2V，电流 0.2mA。
    expect(d.deltaRat).not.toBeNull();
    expect(fracString(d.deltaRat!)).toBe('4/5');
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
  });

  it('阈值相等双管 @0.6V：4 个组合等价同一解；@1V 两管各 1/7500 A、N=11/15 V', () => {
    const eq = solveDiodeExact(buildEqualThresholdCircuit('0.6'));
    expect(eq.ok).toBe(true);
    expect(fracString(eq.nodes.find((x) => x.id === 'N1')!.vRat!)).toBe('3/5');
    expect(eq.equivalentMasks).toEqual([0, 1, 2, 3]);
    expect(eq.workload.combosPassed).toBe(4);
    expect(eq.conduction.DA.state).toBe('critical');
    expect(eq.conduction.DB.state).toBe('critical');
    expect(fracString(eq.conduction.DA.currentRat!)).toBe('0');
    expect(eq.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);

    const one = solveDiodeExact(buildEqualThresholdCircuit('1'));
    expect(fracString(one.nodes.find((x) => x.id === 'N1')!.vRat!)).toBe('11/15');
    expect(fracString(one.conduction.DA.currentRat!)).toBe('1/7500');
    expect(fracString(one.conduction.DB.currentRat!)).toBe('1/7500');
    // 源电阻电流 = 两管电流之和（同一工作点 KCL）；2/7500 归一化为 1/3750。
    const rsI = one.branches.find((b) => b.id === 'RS')!.iRat!;
    expect(fracString(rsI)).toBe('1/3750');
    expect(one.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);

    // 凸法在等号折点也收敛到同一电位。
    const conv = solveDiodeConvex(buildEqualThresholdCircuit('0.6'));
    expect(conv.converged).toBe(true);
    expect(Math.abs(conv.nodes.find((x) => x.id === 'N1')!.vNum - 0.6)).toBeLessThan(NUM_TOL);
  });

  it('两管串联 @4V：N1=69/25、N2=23/25；D1=31/25000 A、D2=1/3125 A；N2 KCL 精确闭合', () => {
    const sol = solveDiodeExact(buildSeriesDiodeCircuit('4'));
    expect(sol.ok).toBe(true);
    expect(fracString(sol.nodes.find((x) => x.id === 'N1')!.vRat!)).toBe('69/25');
    expect(fracString(sol.nodes.find((x) => x.id === 'N2')!.vRat!)).toBe('23/25');
    expect(fracString(sol.conduction.D1.currentRat!)).toBe('31/25000');
    expect(fracString(sol.conduction.D2.currentRat!)).toBe('1/3125');
    const rsh = sol.branches.find((b) => b.id === 'RSH')!;
    expect(fracString(rsh.iRat!)).toBe('23/25000');
    expect(sol.conduction.D1.state).toBe('on');
    expect(sol.conduction.D2.state).toBe('on');
    const n2 = sol.kcl.find((r) => r.nodeId === 'N2')!;
    expect(isZero(n2.residualRat!)).toBe(true);
    expect(n2.scaled).toBeLessThan(KCL_SCALED_TOL);
    // N2 的 KCL 贡献明细：D1 为流入（在 q 端，out 为 −i），D2/Rsh 为流出。
    const d1Item = n2.items.find((it) => it.branchId === 'D1')!;
    expect(d1Item.dir).toBe(-1);
    expect(Math.abs(d1Item.outNum + sol.conduction.D1.currentNum)).toBeLessThan(1e-15);
    expect(sol.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
  });

  it('buildDiodeOperationRecords 三条记录均成功且电流来自同一工作点', () => {
    const recs = buildDiodeOperationRecords();
    expect(recs.map((r) => r.key)).toEqual(['record-reverse', 'record-equal', 'record-series']);
    for (const r of recs) {
      expect(r.solution.ok).toBe(true);
      expect(r.solution.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
      expect(r.logLines.length).toBeGreaterThanOrEqual(4);
      expect(r.highlights.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('模型校验与正定条件', () => {
  it('超过 12 管被拒绝', () => {
    const m = buildDiodeLadderCircuit();
    m.diodes.push({ ...m.diodes[0], id: 'D13' });
    const issues = validateDiodeCircuit(m);
    expect(issues.some((i) => i.level === 'error' && i.message.includes('上限 12'))).toBe(true);
    expect(() => solveDiodeExact(m)).toThrow(/上限 12/);
  });

  it('未知节点只经二极管/悬空而无电阻连到固定集 → 报电导不正定', () => {
    const m = buildCanonicalDiodeCircuit('1');
    // 删掉 N1 到 DRV 的电阻 RS：N1 仅剩 D1 到地（二极管不是电阻电导骨架）。
    m.resistors = m.resistors.filter((r) => r.id !== 'RS');
    const issues = validateDiodeCircuit(m);
    expect(issues.some((i) => i.level === 'error' && i.message.includes('电阻电导矩阵'))).toBe(true);
    expect(() => solveDiodeExact(m)).toThrow(/电阻电导矩阵/);
  });

  it('负阈值/零电阻被拒绝', () => {
    const m = buildCanonicalDiodeCircuit('1');
    m.diodes[0].vf = rat(-1, 1);
    expect(validateDiodeCircuit(m).some((i) => i.message.includes('Vf 必须非负'))).toBe(true);
    const m2 = buildCanonicalDiodeCircuit('1');
    m2.resistors[0].r = rat(0, 1);
    expect(validateDiodeCircuit(m2).some((i) => i.message.includes('阻值必须为正'))).toBe(true);
  });
});

describe('12 管阶梯网络缓扫', () => {
  it('21 点扫源：每点 4096 组合实解、KCL≤1e-9、违规量极小、存在电流转折', async () => {
    const m = buildDiodeLadderCircuit();
    const t0 = Date.now();
    const sweep = await runDiodeSweep(m, { start: '0', end: '10', points: 21, runConvex: true });
    const wall = Date.now() - t0;
    //  eslint-disable-next-line no-console
    console.log(`[ladder sweep] 21 点含凸核对 总耗时 ${wall}ms，核心计时 ${sweep.totalMs}ms；` +
      `整体 maxScaledKcl=${sweep.maxScaledKcl.toExponential(2)}，maxViolation=${sweep.maxViolationV.toExponential(2)}V，` +
      `转折 ${sweep.transitions.length} 次；平均每点 enum ${(sweep.totalMs / sweep.points.length).toFixed(1)}ms`);

    expect(sweep.cancelled).toBe(false);
    expect(sweep.points.length).toBe(21);
    expect(sweep.enumTotalCombosPerPoint).toBe(4096);
    for (const p of sweep.points) {
      const s = p.solution;
      expect(s.ok).toBe(true);
      expect(s.workload.linearSolves).toBe(4096);
      expect(s.workload.combosTotal).toBe(4096);
      expect(s.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
      expect(s.maxIneqViolationV).toBeLessThan(1e-7);
      expect(s.maxPiecewiseResidualA).toBeLessThan(1e-8);
      // 凸牛顿交叉核对：电位差 < 1e-6，凸解自身 KCL 达标。
      expect(s.crossCheck).toBeDefined();
      expect(s.crossCheck!.maxVoltageDiff).toBeLessThan(1e-6);
      expect(s.crossCheck!.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
    }
    // 扫描起点 0V：所有管截止、源支路电流为 0。
    const p0 = sweep.points[0];
    expect(p0.vs).toBe(0);
    expect(p0.solution.conductorCount).toBe(0);
    const rs0 = p0.solution.branches.find((b) => b.id === 'RS')!.iNum;
    expect(Math.abs(rs0)).toBeLessThan(1e-10);
    // 终点 10V：至少 10 只管导通，源电流显著为正。
    const pEnd = sweep.points[sweep.points.length - 1];
    expect(pEnd.solution.conductorCount).toBeGreaterThanOrEqual(10);
    const rsEnd = pEnd.solution.branches.find((b) => b.id === 'RS')!.iNum;
    expect(rsEnd).toBeGreaterThan(0.001); // >1mA
    // 转折记录覆盖多只管，且最早转折属于低压阈值管 D1。
    expect(sweep.transitions.length).toBeGreaterThanOrEqual(8);
    expect(sweep.transitions.some((t) => t.diodeId === 'D1')).toBe(true);
    const firstTransition = sweep.transitions[0];
    expect(firstTransition.vs).toBeGreaterThan(0);
    expect(firstTransition.vs).toBeLessThan(3);
  }, 120000);

  it('51 点默认规格（UI 实际使用）工作量与残差全量达标', async () => {
    const sweep = await runDiodeSweep(buildDiodeLadderCircuit(), {
      start: '0', end: '10', points: 51, runConvex: false,
    });
    // eslint-disable-next-line no-console
    console.log(`[ladder sweep] 51 点纯枚举 总核心计时 ${sweep.totalMs}ms，` +
      `maxScaledKcl=${sweep.maxScaledKcl.toExponential(2)}，转折 ${sweep.transitions.length}`);
    expect(sweep.points.length).toBe(51);
    expect(sweep.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
    expect(sweep.maxViolationV).toBeLessThan(1e-7);
    for (const p of sweep.points) {
      expect(p.solution.maxScaledKcl).toBeLessThan(KCL_SCALED_TOL);
      expect(p.solution.workload.linearSolves).toBe(4096);
    }
  }, 180000);

  it('支持取消', async () => {
    let calls = 0;
    const sweep = await runDiodeSweep(buildDiodeLadderCircuit(), {
      start: '0', end: '10', points: 21, runConvex: false,
      isCancelled: () => {
        calls += 1;
        return calls > 3;
      },
    });
    expect(sweep.cancelled).toBe(true);
    expect(sweep.points.length).toBeLessThan(21);
  }, 60000);
});
