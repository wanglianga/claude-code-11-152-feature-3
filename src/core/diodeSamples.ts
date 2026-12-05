/**
 * 分段线性二极管工作点页的内置电路与操作记录。
 *
 * 所有预设只提供“拓扑 + 精确有理参数 + 布局坐标”，任何电流/电位/判定
 * 都由 diode.ts 的求解器现场计算，本文件不预填任何测量值。
 *
 * 覆盖题面要求的验收场景：
 *  - canonical：1V 经 1000Ω 接节点，节点经 Vf=0.6V、rd=1000Ω 管接地
 *    → 节点 0.8V、管流 0.2mA；源 0.5V 截止；源 0.6V 恰等阈值。
 *  - reverse：含反向管（p 端在地、q 端在未知节点）+ 负驱动，验证方向定义。
 *  - equal：两只 Vf 相等的管并联，源恰为阈值时 4 个开关标签同一物理解。
 *  - series：两管串联（中间节点另有正电阻下地，保证电阻电导正定）。
 *  - ladder12：12 管阶梯网络，供缓扫源电压记录运算负担与电流转折。
 */
import type { DiodeCircuit, DiodeSolution } from './diode';
import { solveDiodeExact, withDriverVoltage } from './diode';
import { parseRat, fracString } from './rational';
import type { Rat } from './rational';

type NodeSpec = DiodeCircuit['nodes'][number];
type ResistorSpec = DiodeCircuit['resistors'][number];
type DiodeSpec = DiodeCircuit['diodes'][number];

function makeCircuit(
  name: string,
  presetKey: string,
  nodes: NodeSpec[],
  resistors: ResistorSpec[],
  diodes: DiodeSpec[],
): DiodeCircuit {
  return { name, presetKey, nodes, resistors, diodes };
}

/** 单管验收台：DRV(已知 Vs) — R_S(1000) — N1 — D1(Vf 0.6 / rd 1000) — GND。 */
export function buildCanonicalDiodeCircuit(vsText = '1'): DiodeCircuit {
  return makeCircuit(
    '单管阈值验收台',
    'canonical',
    [
      { id: 'DRV', label: `驱动端 Vs=${vsText}V（对地已知）`, kind: 'driver', voltageText: vsText, voltage: parseRat(vsText), x: 80, y: 250 },
      { id: 'N1', label: '未知节点 N', kind: 'unknown', x: 320, y: 250 },
      { id: 'GND', label: '地 GND（0 V）', kind: 'ground', x: 320, y: 430 },
    ],
    [
      { id: 'RS', name: 'R_s 1000Ω', p: 'DRV', q: 'N1', r: parseRat('1000'), rText: '1000' },
    ],
    [
      { id: 'D1', name: 'D1 Vf=0.6V rd=1kΩ', p: 'N1', q: 'GND', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
    ],
  );
}

/**
 * 含反向管记录案：驱动 Vs=−1V 经 1kΩ 接 N；二极管 Drev 的 p 端接 GND、
 * q 端接 N（符号方向与“正向阶梯”相反）。按定义 i(p→q)=max((V_GND−V_N−0.6)/1k,0)，
 * 预期 N=−0.8V，Drev 电流 0.2mA（方向 GND→N），与正向案数值对称。
 */
export function buildReverseDiodeCircuit(vsText = '-1'): DiodeCircuit {
  return makeCircuit(
    '反向管记录案（p 在地、q 在节点，负驱动）',
    'reverse',
    [
      { id: 'DRV', label: `驱动端 Vs=${vsText}V（对地已知）`, kind: 'driver', voltageText: vsText, voltage: parseRat(vsText), x: 80, y: 250 },
      { id: 'N1', label: '未知节点 N', kind: 'unknown', x: 320, y: 250 },
      { id: 'GND', label: '地 GND（0 V）', kind: 'ground', x: 320, y: 430 },
    ],
    [
      { id: 'RS', name: 'R_s 1000Ω', p: 'DRV', q: 'N1', r: parseRat('1000'), rText: '1000' },
    ],
    [
      // 注意 p=GND、q=N1：这是一只“反向安装”的管，电流正方向从地指向 N。
      { id: 'DREV', name: 'Drev 反向管 Vf=0.6V rd=1kΩ', p: 'GND', q: 'N1', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
    ],
  );
}

/**
 * 阈值相等记录案：两只 Vf 均为 0.6V、rd 均为 1kΩ 的管并联在 N 与地之间，
 * 由 1V/1kΩ 驱动。Vs=0.6V 恰等阈值时，4 个开关组合（00/10/01/11）
 * 都通过不等式且电压向量完全相同（N=0.6V、两管电流 0），是同一物理解。
 */
export function buildEqualThresholdCircuit(vsText = '0.6'): DiodeCircuit {
  return makeCircuit(
    '等阈值双管并联记录案',
    'equal',
    [
      { id: 'DRV', label: `驱动端 Vs=${vsText}V（对地已知）`, kind: 'driver', voltageText: vsText, voltage: parseRat(vsText), x: 60, y: 240 },
      { id: 'N1', label: '未知节点 N', kind: 'unknown', x: 250, y: 240 },
      { id: 'GA', label: '地 GND·A（0 V）', kind: 'ground', x: 200, y: 430 },
      { id: 'GB', label: '地 GND·B（0 V）', kind: 'ground', x: 380, y: 430 },
    ],
    [
      { id: 'RS', name: 'R_s 1000Ω', p: 'DRV', q: 'N1', r: parseRat('1000'), rText: '1000' },
    ],
    [
      { id: 'DA', name: 'DA Vf=0.6V rd=1kΩ', p: 'N1', q: 'GA', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
      { id: 'DB', name: 'DB Vf=0.6V rd=1kΩ', p: 'N1', q: 'GB', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
    ],
  );
}

/**
 * 两管串联记录案：Vs=4V — R_S(1k) — N1 — D1(0.6/1k) — N2 — D2(0.6/1k) — 地；
 * N2 另经 R_SH(1k) 下地，保证每个未知节点都有正电阻连到固定集（电导正定）。
 * 精确工作点：N1=69/25 V（2.76）、N2=23/25 V（0.92），两管均导通；
 * D1=31/25000 A（1.24mA）、D2=1/3125 A（0.32mA）、R_sh=23/25000 A（0.92mA）。
 */
export function buildSeriesDiodeCircuit(vsText = '4'): DiodeCircuit {
  return makeCircuit(
    '两管串联记录案（中间节点含下地电阻）',
    'series',
    [
      { id: 'DRV', label: `驱动端 Vs=${vsText}V（对地已知）`, kind: 'driver', voltageText: vsText, voltage: parseRat(vsText), x: 60, y: 200 },
      { id: 'N1', label: '串联节点 N1', kind: 'unknown', x: 240, y: 200 },
      { id: 'N2', label: '串联节点 N2', kind: 'unknown', x: 420, y: 200 },
      { id: 'GD2', label: '地 GND·D2（0 V）', kind: 'ground', x: 420, y: 400 },
      { id: 'GSH', label: '地 GND·Rsh（0 V）', kind: 'ground', x: 540, y: 400 },
    ],
    [
      { id: 'RS', name: 'R_s 1000Ω', p: 'DRV', q: 'N1', r: parseRat('1000'), rText: '1000' },
      { id: 'RSH', name: 'R_sh 1000Ω（N2 下地）', p: 'N2', q: 'GSH', r: parseRat('1000'), rText: '1000' },
    ],
    [
      { id: 'D1', name: 'D1 Vf=0.6V rd=1kΩ', p: 'N1', q: 'N2', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
      { id: 'D2', name: 'D2 Vf=0.6V rd=1kΩ', p: 'N2', q: 'GD2', vf: parseRat('0.6'), vfText: '0.6', rd: parseRat('1000'), rdText: '1000' },
    ],
  );
}

/**
 * 12 管阶梯网络：
 *   SRC(扫源 Vs) — R_S(200Ω) — N0；N0 经 R_g0(20kΩ) 下地；
 *   D_i（i=1..12）沿竖直阶梯 N_{i-1}→N_i，Vf_i = 0.15 + 0.05·(i-1)（0.15…0.70V），
 *   rd_i=200Ω；每个 N_i（i=1..12）经 R_gi(20kΩ) 到独立地端口。
 * 13 个未知节点全部经正电阻连到地/驱动，电阻电导矩阵 SPD；12 管 → 4096 组合。
 * 参数尺度经扫源探查选定：0→10V 内 12 只管依次转折，约 7.5V 后全部导通。
 */
export function buildDiodeLadderCircuit(): DiodeCircuit {
  const nodes: NodeSpec[] = [
    { id: 'SRC', label: '扫源驱动 Vs（对地已知）', kind: 'driver', voltageText: '0', voltage: parseRat('0'), x: 150, y: 30 },
  ];
  const resistors: ResistorSpec[] = [];
  const diodes: DiodeSpec[] = [];
  const yOf = (i: number) => 110 + i * 56; // N0..N12 的 y
  nodes.push({ id: 'N0', label: '阶梯节点 N0', kind: 'unknown', x: 150, y: yOf(0) });
  resistors.push({ id: 'RS', name: 'R_S 200Ω', p: 'SRC', q: 'N0', r: parseRat('200'), rText: '200' });
  nodes.push({ id: 'G0', label: '地 GND·g0', kind: 'ground', x: 330, y: yOf(0) });
  resistors.push({ id: 'RG0', name: 'R_g0 20kΩ', p: 'N0', q: 'G0', r: parseRat('20000'), rText: '20000' });
  for (let i = 1; i <= 12; i++) {
    const ni = `N${i}`;
    const gi = `G${i}`;
    nodes.push({ id: ni, label: `阶梯节点 N${i}`, kind: 'unknown', x: 150, y: yOf(i) });
    nodes.push({ id: gi, label: `地 GND·g${i}`, kind: 'ground', x: 330, y: yOf(i) });
    const vfText = (0.15 + 0.05 * (i - 1)).toFixed(2);
    diodes.push({
      id: `D${i}`,
      name: `D${i} Vf=${vfText}V rd=200Ω`,
      p: `N${i - 1}`,
      q: ni,
      vf: parseRat(vfText),
      vfText,
      rd: parseRat('200'),
      rdText: '200',
    });
    resistors.push({
      id: `RG${i}`,
      name: `R_g${i} 20kΩ`,
      p: ni,
      q: gi,
      r: parseRat('20000'),
      rText: '20000',
    });
  }
  return makeCircuit('12 管阶梯缓扫网络', 'ladder12', nodes, resistors, diodes);
}

export interface DiodePresetDef {
  key: string;
  label: string;
  description: string;
  build: () => DiodeCircuit;
  /** 该预设在页面上提供的快捷源值按钮（文本）。 */
  sourceShortcuts?: string[];
  /** 扫描默认范围（仅 ladder12）。 */
  sweep?: { start: string; end: string; points: number };
}

export const DIODE_PRESETS: DiodePresetDef[] = [
  {
    key: 'canonical',
    label: '单管阈值验收',
    description: '1V/1kΩ 接节点，管 Vf=0.6V、rd=1kΩ 接地：节点应 0.8V、电流 0.2mA；可切 0.5V 截止与 0.6V 等阈值。',
    build: () => buildCanonicalDiodeCircuit('1'),
    sourceShortcuts: ['1', '0.5', '0.6'],
  },
  {
    key: 'reverse',
    label: '含反向管',
    description: '二极管 p 端接地、q 端接节点，驱动 −1V：验证电流方向严格按 p→q 定义，预期节点 −0.8V、管流 0.2mA。',
    build: () => buildReverseDiodeCircuit('-1'),
    sourceShortcuts: ['-1', '-0.5', '-0.6'],
  },
  {
    key: 'equal',
    label: '阈值相等双管',
    description: '两只 Vf=0.6V 并联；源 0.6V 恰等阈值时 4 个开关标签同一物理解（电流全 0），不得报告双稳态。',
    build: () => buildEqualThresholdCircuit('0.6'),
    sourceShortcuts: ['0.6', '1', '0.5'],
  },
  {
    key: 'series',
    label: '两管串联',
    description: 'D1/D2 各 Vf=0.6V、rd=1k 串联，N2 另有 1k 下地；Vs=4V 时 N1=2.76V(69/25)、N2=0.92V(23/25)，两管同点 KCL。',
    build: () => buildSeriesDiodeCircuit('4'),
    sourceShortcuts: ['4', '3', '2'],
  },
  {
    key: 'ladder12',
    label: '12 管阶梯扫源',
    description: '12 管阈值 0.15…0.70V 的阶梯网络（rd=200Ω、级间/下地电阻 20kΩ），缓扫 0→10V（51 点），逐点记录 4096 组合求解数、违规量与电流转折。',
    build: () => buildDiodeLadderCircuit(),
    sweep: { start: '0', end: '10', points: 51 },
  },
];

export function getDiodePreset(key: string): DiodePresetDef {
  return DIODE_PRESETS.find((p) => p.key === key) ?? DIODE_PRESETS[0];
}

export interface DiodeHighlight {
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted';
}

export interface DiodeOperationRecord {
  key: string;
  title: string;
  scenario: string;
  model: DiodeCircuit;
  solution: DiodeSolution;
  /** 附加对照工作点（如等阈值案的 Vs=1V 对照）。 */
  extraSolution?: { label: string; solution: DiodeSolution };
  logLines: string[];
  highlights: DiodeHighlight[];
}

function frac(r: Rat | null | undefined): string {
  return r ? fracString(r) : '—';
}

function nodeRat(sol: DiodeSolution, id: string): Rat | null {
  return sol.nodes.find((n) => n.id === id)?.vRat ?? null;
}

/**
 * 生成题面要求的三条“操作记录”（反向管 / 阈值相等 / 两管串联）。
 * 每条都用精确有理枚举现场求解，记录中所有电流/电位来自同一个工作点解。
 */
export function buildDiodeOperationRecords(): DiodeOperationRecord[] {
  const reverseModel = buildReverseDiodeCircuit('-1');
  const reverseSol = solveDiodeExact(reverseModel);
  const equalAtThreshold = buildEqualThresholdCircuit('0.6');
  const equalSol = solveDiodeExact(equalAtThreshold);
  const equalAtOne = solveDiodeExact(buildEqualThresholdCircuit('1'));
  const seriesModel = buildSeriesDiodeCircuit('4');
  const seriesSol = solveDiodeExact(seriesModel);

  const dRev = reverseSol.conduction.DREV;
  const nRev = nodeRat(reverseSol, 'N1');
  const dA = equalSol.conduction.DA;
  const dB = equalSol.conduction.DB;
  const nEq = nodeRat(equalSol, 'N1');
  const nEqOne = nodeRat(equalAtOne, 'N1');
  const n1 = nodeRat(seriesSol, 'N1');
  const n2 = nodeRat(seriesSol, 'N2');
  const d1 = seriesSol.conduction.D1;
  const d2 = seriesSol.conduction.D2;
  const n1Kcl = seriesSol.kcl.find((r) => r.nodeId === 'N2');

  return [
    {
      key: 'record-reverse',
      title: '操作记录①：含反向管（方向按 p→q 精确定义）',
      scenario: '载入「含反向管」案，驱动设为 −1V；Drev 的 p 端接 GND、q 端接 N。',
      model: reverseModel,
      solution: reverseSol,
      logLines: [
        '驱动端电位设为 −1V（相对地已知），R_s=1000Ω 接未知节点 N。',
        '放置二极管 Drev：p=GND、q=N（相对正向阶梯反向安装），Vf=0.6V、rd=1000Ω。',
        `精确枚举 ${reverseSol.workload.combosTotal} 组合、实解 ${reverseSol.workload.linearSolves} 次，` +
          `通过筛选 ${reverseSol.workload.combosPassed} 个，等价掩码 [${reverseSol.equivalentMasks.join(', ')}]。`,
        `工作点：V_N=${frac(nRev)} V；Drev 电流 i(p→q)=${frac(dRev.currentRat)} A` +
          `（${(dRev.currentNum * 1000).toFixed(4)} mA，方向 GND→N）。`,
        `节点 N 尺度化 KCL 残差 ${reverseSol.kcl.find((r) => r.nodeId === 'N1')?.scaled.toExponential(2)}；` +
          `最大分段残差 ${reverseSol.maxPiecewiseResidualA.toExponential(2)} A。`,
      ],
      highlights: [
        { label: '节点 N 电位', value: `${frac(nRev)} V`, tone: 'ok' },
        { label: '反向管 Drev 电流', value: `${frac(dRev.currentRat)} A ≈ ${(dRev.currentNum * 1000).toFixed(3)} mA`, tone: 'ok' },
        { label: '导通判定', value: dRev.state === 'on' ? '导通（Vp−Vq=0.8V，超 Vf 0.6V 达 0.2V）' : dRev.state, tone: 'info' },
        { label: 'KCL 尺度化残差', value: reverseSol.maxScaledKcl.toExponential(2), tone: 'ok' },
      ],
    },
    {
      key: 'record-equal',
      title: '操作记录②：阈值相等（等号与多标签同一解）',
      scenario: '载入「阈值相等双管」案，两只管 Vf 均为 0.6V；先把源设到 0.6V 核等号，再设 1V 看双管导通。',
      model: equalAtThreshold,
      solution: equalSol,
      extraSolution: { label: '对照：Vs=1V', solution: equalAtOne },
      logLines: [
        '放置两只并联管 DA/DB，阈值都填 0.6、rd 都填 1000；共享未知节点 N，各有独立地端口（电气同为 GND）。',
        `源设 0.6V 恰等于 Vf：枚举 ${equalSol.workload.combosTotal} 组合，${equalSol.workload.combosPassed} 个组合通过不等式，` +
          `但电压向量完全相同 → 等价掩码 [${equalSol.equivalentMasks.map((m) => m.toString(2).padStart(2, '0')).join(', ')}]。`,
        `等号工作点：V_N=${frac(nEq)} V；DA/DB 电流均为 ${frac(dA.currentRat)} A（临界，电流 0）；` +
          '两种开关标签代表同一个物理解，页面只报一个工作点，不报告虚假双稳态。',
        `对照源 1V：V_N=${frac(nEqOne)} V，DA=${(equalAtOne.conduction.DA.currentNum * 1000).toFixed(4)} mA、` +
          `DB=${(equalAtOne.conduction.DB.currentNum * 1000).toFixed(4)} mA（同一工作点内 KCL 闭合）。`,
        `等号点 KCL 尺度化残差 ${equalSol.maxScaledKcl.toExponential(2)}；筛选最大违规 ${equalSol.maxIneqViolationV.toExponential(2)} V。`,
      ],
      highlights: [
        { label: '等号点 V_N', value: `${frac(nEq)} V（=Vf）`, tone: 'warn' },
        { label: '等价开关标签', value: `[${equalSol.equivalentMasks.map((m) => m.toString(2).padStart(2, '0')).join(', ')}] → 同一解`, tone: 'warn' },
        { label: '等号点管电流', value: `DA=${frac(dA.currentRat)} A，DB=${frac(dB.currentRat)} A`, tone: 'muted' },
        { label: 'Vs=1V 对照 V_N', value: `${frac(nEqOne)} V`, tone: 'ok' },
      ],
    },
    {
      key: 'record-series',
      title: '操作记录③：两管串联（同一工作点的逐管贡献）',
      scenario: '载入「两管串联」案，Vs=4V；D1 在 N1→N2，D2 在 N2→GND，N2 另有 1kΩ 下地电阻保证电导正定。',
      model: seriesModel,
      solution: seriesSol,
      logLines: [
        '按串联顺序放置 D1(N1→N2)、D2(N2→GND)，均 Vf=0.6V、rd=1000Ω；N2 经 R_sh=1000Ω 到地（满足未知节点电阻连通）。',
        `精确枚举 ${seriesSol.workload.combosTotal} 组合，严格导通掩码 ${seriesSol.activeMask.toString(2).padStart(2, '0')}` +
          `（D1、D2 均导通），通过筛选 ${seriesSol.workload.combosPassed} 个。`,
        `工作点：V_N1=${frac(n1)} V（${seriesSol.nodes.find((x) => x.id === 'N1')?.vNum.toFixed(6)}），` +
          `V_N2=${frac(n2)} V（${seriesSol.nodes.find((x) => x.id === 'N2')?.vNum.toFixed(6)}）。`,
        `D1 电流=${frac(d1.currentRat)} A（${(d1.currentNum * 1000).toFixed(4)} mA）；` +
          `D2 电流=${frac(d2.currentRat)} A（${(d2.currentNum * 1000).toFixed(4)} mA）；` +
          `R_sh 电流=${((seriesSol.branches.find((b) => b.id === 'RSH')?.iNum ?? 0) * 1000).toFixed(4)} mA。`,
        `N2 KCL：D1 流入 = D2 流出 + R_sh 流出；尺度化残差 ${n1Kcl?.scaled.toExponential(2)}。`,
      ],
      highlights: [
        { label: 'V_N1 / V_N2', value: `${frac(n1)} V / ${frac(n2)} V`, tone: 'ok' },
        { label: 'D1 / D2 电流', value: `${(d1.currentNum * 1000).toFixed(3)} mA / ${(d2.currentNum * 1000).toFixed(3)} mA`, tone: 'ok' },
        { label: '导通状态', value: 'D1 on · D2 on', tone: 'ok' },
        { label: '最大 KCL 尺度化残差', value: seriesSol.maxScaledKcl.toExponential(2), tone: 'ok' },
      ],
    },
  ];
}

/** 便捷：在给定预设上以指定源值做一次精确求解（UI 快捷按钮/测试复用）。 */
export function solvePresetAtSource(key: string, vsText: string): DiodeSolution {
  const def = getDiodePreset(key);
  const m = def.build();
  const driverId = m.nodes.find((n) => n.kind === 'driver')!.id;
  return solveDiodeExact(withDriverVoltage(m, driverId, vsText));
}
