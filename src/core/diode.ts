/**
 * 分段线性（PL）二极管工作点核心。
 *
 * 器件模型（本模式唯一器件语义，不接外部真实器件模型）：
 *   每只管 k 的电流以 p→q 为正方向，精确定义为
 *       i_k = max((Vp - Vq - Vf_k) / rd_k, 0)
 *   其中 Vf_k 为非负有理阈值（V），rd_k 为正有理斜率电阻（Ω），管数 ≤ 12。
 *
 * 电路组织：
 *   - 节点分三类：ground（全局参考 0V，可多个同名参考端口）、
 *     driver（电位相对地已知的驱动端，等价于对地理想电压源给定的固定电位）、
 *     unknown（待求节点）。
 *   - 所有基础电阻均为正有理电阻；未知节点必须经电阻网络连到地/驱动端，
 *     因此仅由电阻构成的未知节点电导矩阵 G_R 对称正定（SPD）。
 *   - 本模式不接入浮动理想电压源；驱动端是“电位已知”的边界条件而非待求源电流。
 *
 * 两种求法（均在本文件落实，结果可互相核对）：
 *  1. 开关组合枚举 + 精确有理线性求解 + 全不等式筛选（solveDiodeExact /
 *     solveDiodeEnumNumeric）：每只管二态，至多 2^12=4096 个组合；
 *     导通组合要求 Δ=Vp−Vq ≥ Vf（电流非负），截止组合要求 Δ ≤ Vf。
 *     恰等阈值时两标签对应同一物理解，按电压向量去重，绝不报告虚假双稳态。
 *  2. 严格凸势函数 + 阻尼牛顿（solveDiodeConvex）：
 *       Φ(V) = ½ Vᵀ G_R V − bᵀ V
 *              + Σ_k (1/(2 rd_k)) · max(Vp−Vq−Vf_k, 0)²
 *     其中 ½VᵀG_RV−bᵀV 是“电阻能量 − 源做功（已知驱动电位的线性项）”，
 *     第二项是二极管分段关系对应的平方铰链势。Φ 严格凸（G_R SPD + 凸铰链），
 *     唯一最小点；∇Φ 即未知节点 KCL 流出电流残差。该势函数只是数值求解工具，
 *     不是器件储能。求解后必须给出能量下降序列、最终 KCL 尺度化残差与分段残差，
 *     不以迭代次数到了作为收敛依据。
 *
 * 数值发布门槛（测试与 UI 共用）：相对尺度化 KCL 残差 ≤ 1e-9；
 * 小例节点电位相对精确参考偏差 ≤ 1e-7（精确枚举路径直接给出 BigInt 有理真值）。
 */
import {
  Rat, R0, R1, add, sub, mul, div, neg, cmp, isZero, parseRat, fracString, toNumber,
} from './rational';

export const MAX_DIODES = 12;

/** 发布精度门槛。 */
export const KCL_SCALED_TOL = 1e-9;
export const VOLTAGE_REF_TOL = 1e-7;
/** 数值枚举筛选不等式时的电压容差（远小于物理量尺度，仅吸收浮点误差）。 */
const INEQ_EPS_V = 1e-9;
const VOLT_DEDUP_EPS = 1e-9;

// ============================== 领域模型 ==============================

export type DiodeNodeKind = 'ground' | 'driver' | 'unknown';

export interface DiodeNode {
  id: string;
  label: string;
  kind: DiodeNodeKind;
  /** driver 的已知对地电位（精确有理）；ground 恒为 0。 */
  voltage?: Rat;
  voltageText?: string;
  /** 页面 SVG 布局坐标（仅渲染使用，绝不参与电气求解）。 */
  x?: number;
  y?: number;
}

export interface DiodeResistor {
  id: string;
  name: string;
  /** 电阻无方向；p/q 仅用于按 p→q 约定记录电流。 */
  p: string;
  q: string;
  r: Rat;
  rText: string;
}

export interface DiodeDevice {
  id: string;
  name: string;
  /** 电流正方向 p→q；符号朝哪个方向画由 p/q 坐标决定。 */
  p: string;
  q: string;
  vf: Rat;
  vfText: string;
  rd: Rat;
  rdText: string;
}

export interface DiodeCircuit {
  name: string;
  presetKey: string;
  nodes: DiodeNode[];
  resistors: DiodeResistor[];
  diodes: DiodeDevice[];
}

export interface DiodeIssue {
  level: 'error' | 'warning';
  message: string;
}

/** 校验模型并返回问题列表；error 级问题存在时求解器拒绝给出结果。 */
export function validateDiodeCircuit(m: DiodeCircuit): DiodeIssue[] {
  const issues: DiodeIssue[] = [];
  const nodeIds = new Set(m.nodes.map((n) => n.id));
  if (m.diodes.length > MAX_DIODES) {
    issues.push({ level: 'error', message: `二极管数量 ${m.diodes.length} 超过上限 ${MAX_DIODES}（本模式至多 12 管）。` });
  }
  if (m.nodes.length === 0) issues.push({ level: 'error', message: '电路没有任何节点。' });
  if (!m.nodes.some((n) => n.kind === 'ground')) {
    issues.push({ level: 'error', message: '缺少接地参考节点（本模式必须有地，电位相对地定义）。' });
  }
  for (const n of m.nodes) {
    if (n.kind === 'driver') {
      if (n.voltage === undefined) issues.push({ level: 'error', message: `驱动端 ${n.label} 缺少已知电位。` });
    }
  }
  const checkEndpoints = (kind: string, id: string, p: string, q: string) => {
    if (!nodeIds.has(p)) issues.push({ level: 'error', message: `${kind} ${id} 的 p 端引用了不存在的节点 ${p}。` });
    if (!nodeIds.has(q)) issues.push({ level: 'error', message: `${kind} ${id} 的 q 端引用了不存在的节点 ${q}。` });
    if (p === q) issues.push({ level: 'error', message: `${kind} ${id} 的 p、q 接在同一节点，不符合本模式支路定义。` });
  };
  for (const r of m.resistors) {
    checkEndpoints('电阻', r.id, r.p, r.q);
    if (r.r.n <= 0n) issues.push({ level: 'error', message: `电阻 ${r.name} 阻值必须为正有理电阻，当前 ${r.rText}。` });
  }
  for (const d of m.diodes) {
    checkEndpoints('二极管', d.id, d.p, d.q);
    if (d.vf.n < 0n) issues.push({ level: 'error', message: `二极管 ${d.name} 的阈值 Vf 必须非负，当前 ${d.vfText}。` });
    if (d.rd.n <= 0n) issues.push({ level: 'error', message: `二极管 ${d.name} 的斜率电阻 rd 必须为正，当前 ${d.rdText}。` });
  }
  // 电阻电导正定性 / 连通性：仅由正电阻构成的图必须把每个 unknown 连到固定集（地或驱动）。
  const fixed = new Set(m.nodes.filter((n) => n.kind !== 'unknown').map((n) => n.id));
  const adj = new Map<string, string[]>();
  for (const r of m.resistors) {
    if (!nodeIds.has(r.p) || !nodeIds.has(r.q)) continue;
    if (!adj.has(r.p)) adj.set(r.p, []);
    if (!adj.has(r.q)) adj.set(r.q, []);
    adj.get(r.p)!.push(r.q);
    adj.get(r.q)!.push(r.p);
  }
  const reached = new Set<string>();
  const queue = [...fixed];
  for (const f of fixed) reached.add(f);
  while (queue.length) {
    const u = queue.shift()!;
    for (const v of adj.get(u) ?? []) {
      if (!reached.has(v)) {
        reached.add(v);
        queue.push(v);
      }
    }
  }
  for (const n of m.nodes) {
    if (n.kind === 'unknown' && !reached.has(n.id)) {
      issues.push({
        level: 'error',
        message: `未知节点 ${n.label}（${n.id}）没有经正电阻连到地或已知驱动端；` +
          '电阻电导矩阵不正定/存在浮动未知节点，本模式不允许仅靠二极管或悬空连接。',
      });
    }
  }
  return issues;
}

export function assertDiodeValid(m: DiodeCircuit): void {
  const errs = validateDiodeCircuit(m).filter((i) => i.level === 'error');
  if (errs.length) throw new Error(errs.map((e) => e.message).join('\n'));
}

/** 生成模型参数签名：任何影响解的参数变化都会改变签名，用于“旧结果标注对应源值”。 */
export function modelSignature(m: DiodeCircuit): string {
  const drv = m.nodes
    .filter((n) => n.kind === 'driver')
    .map((n) => `${n.id}=${fracString(n.voltage ?? R0)}`)
    .sort()
    .join(',');
  const rs = m.resistors.map((r) => `${r.id}:${fracString(r.r)}`).sort().join(',');
  const ds = m.diodes.map((d) => `${d.id}:${fracString(d.vf)}/${fracString(d.rd)}`).sort().join(',');
  return `驱动{${drv}}|电阻{${rs}}|二极管{${ds}}`;
}

/** 返回把某驱动端电位替换为新值的模型副本（扫源逐点使用）。 */
export function withDriverVoltage(
  m: DiodeCircuit,
  driverId: string,
  value: Rat | string,
): DiodeCircuit {
  const v = typeof value === 'string' ? parseRat(value) : value;
  return {
    ...m,
    nodes: m.nodes.map((n) =>
      n.id === driverId
        ? { ...n, voltage: v, voltageText: typeof value === 'string' ? value : fracString(v) }
        : n,
    ),
  };
}

/** 文本参数编辑：解析失败抛错，由 UI 捕获并提示，绝不保留旧结果冒充新参数。 */
export function updateDiodeParam(
  m: DiodeCircuit,
  diodeId: string,
  patch: { vfText?: string; rdText?: string },
): DiodeCircuit {
  return {
    ...m,
    diodes: m.diodes.map((d) => {
      if (d.id !== diodeId) return d;
      const next = { ...d };
      if (patch.vfText !== undefined) {
        const vf = parseRat(patch.vfText);
        if (vf.n < 0n) throw new Error('阈值 Vf 必须是非负有理数');
        next.vf = vf;
        next.vfText = patch.vfText.trim();
      }
      if (patch.rdText !== undefined) {
        const rd = parseRat(patch.rdText);
        if (rd.n <= 0n) throw new Error('斜率电阻 rd 必须是正有理数');
        next.rd = rd;
        next.rdText = patch.rdText.trim();
      }
      return next;
    }),
  };
}

export function updateResistorParam(m: DiodeCircuit, resistorId: string, rText: string): DiodeCircuit {
  const r = parseRat(rText);
  if (r.n <= 0n) throw new Error('电阻阻值必须是正有理数');
  return {
    ...m,
    resistors: m.resistors.map((x) => (x.id === resistorId ? { ...x, r, rText: rText.trim() } : x)),
  };
}

export function updateDriverVoltage(m: DiodeCircuit, driverId: string, text: string): DiodeCircuit {
  const v = parseRat(text);
  return {
    ...m,
    nodes: m.nodes.map((n) =>
      n.id === driverId && n.kind === 'driver' ? { ...n, voltage: v, voltageText: text.trim() } : n,
    ),
  };
}

// ============================== 求解结果类型 ==============================

export type DiodeMethod = 'exact-enum' | 'numeric-enum' | 'convex';
export type DiodeStateLabel = 'on' | 'critical' | 'off';

export interface DiodeNodeView {
  id: string;
  label: string;
  kind: DiodeNodeKind;
  vNum: number;
  vRat: Rat | null;
}

export interface DiodeBranchView {
  id: string;
  name: string;
  kind: 'R' | 'D';
  p: string;
  q: string;
  vNum: number;
  vRat: Rat | null;
  /** p→q 方向电流（A）；二极管严格等于分段定义 max((Vp−Vq−Vf)/rd, 0)。 */
  iNum: number;
  iRat: Rat | null;
}

export interface DiodeKclItem {
  branchId: string;
  name: string;
  kind: 'R' | 'D';
  /** 离开所在节点的电流（A）。 */
  outNum: number;
  outRat: Rat | null;
  /** +1：支路正方向 p→q 即离开本节点（本节点为 p）；−1 反之。 */
  dir: 1 | -1;
}

export interface DiodeKclRow {
  nodeId: string;
  label: string;
  kind: DiodeNodeKind;
  vNum: number;
  vRat: Rat | null;
  items: DiodeKclItem[];
  residualNum: number;
  residualRat: Rat | null;
  /** 尺度 = max(1, 该节点各支路离开电流绝对值之和)，无量纲化残差。 */
  scale: number;
  scaled: number;
  /** 地/驱动是参考或已知电位端，其 KCL 差额由参考网络/驱动源电流承担。 */
  isReference: boolean;
}

export interface DiodeConduction {
  diodeId: string;
  state: DiodeStateLabel;
  deltaNum: number;
  deltaRat: Rat | null;
  currentNum: number;
  currentRat: Rat | null;
  /** 严格导通（电流 > 0）对应的开关位。 */
  maskBit: 0 | 1;
  /** 获胜枚举组合给该管的标签（等阈值时可能与 maskBit 不同）。 */
  comboLabel?: 0 | 1;
}

export interface DiodeWorkload {
  combosTotal: number;
  /** 实际执行线性求解的组合数（枚举路径 = 全部组合）。 */
  combosSolved: number;
  /** 通过全部不等式筛选的组合数（含等阈值等价标签）。 */
  combosPassed: number;
  linearSolves: number;
  objectiveEvals?: number;
  gradientEvals?: number;
  newtonSolves?: number;
  iterations?: number;
  energyDecreased?: boolean;
  energyStart?: number;
  energyEnd?: number;
  /** 每次被接受迭代的 Φ 值，用于展示能量单调下降。 */
  energyHistory?: number[];
  solveMs: number;
}

export interface DiodeCrossCheck {
  other: string;
  maxVoltageDiff: number;
  maxScaledKcl: number;
}

export interface DiodeSolution {
  ok: boolean;
  error?: string;
  method: DiodeMethod;
  signature: string;
  nodes: DiodeNodeView[];
  branches: DiodeBranchView[];
  kcl: DiodeKclRow[];
  conduction: Record<string, DiodeConduction>;
  /** 按严格导通状态重建的开关掩码。 */
  activeMask: number;
  /** 通过筛选且电压向量相同的全部组合掩码（等阈值时 >1，代表同一物理解）。 */
  equivalentMasks: number[];
  maxScaledKcl: number;
  maxAbsKclA: number;
  /** 分段关系残差（A）：获胜标签线性电流 vs 分段定义电流的最大偏差。 */
  maxPiecewiseResidualA: number;
  /** 获胜组合的不等式最大违规量（V），筛选容差内应为 0 量级。 */
  maxIneqViolationV: number;
  conductorCount: number;
  criticalCount: number;
  workload: DiodeWorkload;
  crossCheck?: DiodeCrossCheck;
  converged: boolean;
  notes: string[];
}

// ============================== 索引与线性求解 ==============================

interface ModelIndex {
  unknownIds: string[];
  uIndex: Map<string, number>;
  fixedVoltageRat: Map<string, Rat>;
  fixedVoltageNum: Map<string, number>;
}

function buildIndex(m: DiodeCircuit): ModelIndex {
  const unknownIds = m.nodes.filter((n) => n.kind === 'unknown').map((n) => n.id);
  const uIndex = new Map(unknownIds.map((id, i) => [id, i]));
  const fixedVoltageRat = new Map<string, Rat>();
  const fixedVoltageNum = new Map<string, number>();
  for (const n of m.nodes) {
    if (n.kind === 'ground') {
      fixedVoltageRat.set(n.id, R0);
      fixedVoltageNum.set(n.id, 0);
    } else if (n.kind === 'driver') {
      const v = n.voltage ?? R0;
      fixedVoltageRat.set(n.id, v);
      fixedVoltageNum.set(n.id, toNumber(v));
    }
  }
  return { unknownIds, uIndex, fixedVoltageRat, fixedVoltageNum };
}

/** 浮点高斯消元（部分主元），失败返回 null。 */
function gaussSolveNum(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  if (n === 0) return [];
  const M: number[][] = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) {
        best = v;
        piv = r;
      }
    }
    if (best < 1e-14) return null;
    if (piv !== col) {
      const tmp = M[piv];
      M[piv] = M[col];
      M[col] = tmp;
    }
    const pv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / pv;
      if (f === 0) continue;
      M[r][col] = 0;
      for (let c = col + 1; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/** 精确 BigInt 有理高斯消元（前向消元 + 回代），奇异返回 null。 */
function gaussSolveRat(A: Rat[][], b: Rat[]): Rat[] | null {
  const n = b.length;
  if (n === 0) return [];
  const M: Rat[][] = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = -1;
    for (let r = col; r < n; r++) {
      if (!isZero(M[r][col])) {
        piv = r;
        break;
      }
    }
    if (piv === -1) return null;
    if (piv !== col) {
      const tmp = M[piv];
      M[piv] = M[col];
      M[col] = tmp;
    }
    const pv = M[col][col];
    for (let r = col + 1; r < n; r++) {
      if (isZero(M[r][col])) continue;
      const f = div(M[r][col], pv);
      M[r][col] = R0;
      for (let c = col + 1; c <= n; c++) {
        M[r][c] = sub(M[r][c], mul(f, M[col][c]));
      }
    }
  }
  const x: Rat[] = new Array(n).fill(R0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s = sub(s, mul(M[i][j], x[j]));
    x[i] = div(s, M[i][i]);
  }
  return x;
}

interface BranchDescriptor {
  id: string;
  kind: 'R' | 'D';
  a: string;
  b: string;
  g: Rat;
  /** 电流 a→b = g·(Va − Vb − E)；电阻 E=0，导通二极管 E=Vf。 */
  e: Rat;
  gNum: number;
  eNum: number;
}

function resistorDescriptors(m: DiodeCircuit): BranchDescriptor[] {
  return m.resistors.map((r) => ({
    id: r.id,
    kind: 'R' as const,
    a: r.p,
    b: r.q,
    g: div(R1, r.r),
    e: R0,
    gNum: 1 / toNumber(r.r),
    eNum: 0,
  }));
}

function diodeDescriptor(d: DiodeDevice, on: boolean): BranchDescriptor | null {
  if (!on) return null;
  return {
    id: d.id,
    kind: 'D',
    a: d.p,
    b: d.q,
    g: div(R1, d.rd),
    e: d.vf,
    gNum: 1 / toNumber(d.rd),
    eNum: toNumber(d.vf),
  };
}

/**
 * 按开关掩码组装 KCL 线性系统（未知电位）。
 * 支路电流 i_ab = g(Va−Vb−E)；对每个未知节点行累加“离开该节点电流”，
 * 写成 A·V_u + c = 0，求解 A·V_u = −c。
 */
function assembleRat(
  idx: ModelIndex,
  descs: BranchDescriptor[],
): { A: Rat[][]; rhs: Rat[] } {
  const n = idx.unknownIds.length;
  const A: Rat[][] = Array.from({ length: n }, () => new Array<Rat>(n).fill(R0));
  const c: Rat[] = new Array(n).fill(R0);

  const addCoef = (rowNode: string, colNode: string, coef: Rat) => {
    const ri = idx.uIndex.get(rowNode);
    if (ri === undefined) return; // 参考节点不写 KCL 行
    const ci = idx.uIndex.get(colNode);
    if (ci !== undefined) {
      A[ri][ci] = add(A[ri][ci], coef);
    } else {
      const vf = idx.fixedVoltageRat.get(colNode);
      if (vf) c[ri] = add(c[ri], mul(coef, vf));
    }
  };
  const addConst = (rowNode: string, k: Rat) => {
    const ri = idx.uIndex.get(rowNode);
    if (ri !== undefined) c[ri] = add(c[ri], k);
  };

  for (const br of descs) {
    // 行 a：离开电流 = i_ab = g Va − g Vb − gE
    addCoef(br.a, br.a, br.g);
    addCoef(br.a, br.b, neg(br.g));
    addConst(br.a, neg(mul(br.g, br.e)));
    // 行 b：离开电流 = −i_ab = −g Va + g Vb + gE
    addCoef(br.b, br.a, neg(br.g));
    addCoef(br.b, br.b, br.g);
    addConst(br.b, mul(br.g, br.e));
  }
  return { A, rhs: c.map((k) => neg(k)) };
}

/** 数值版组装，返回可直接高斯求解的 A 与 rhs（A·V = rhs）。 */
function assembleNum(
  idx: ModelIndex,
  descs: BranchDescriptor[],
): { A: number[][]; rhs: number[] } {
  const n = idx.unknownIds.length;
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const c: number[] = new Array(n).fill(0);

  const addCoef = (rowNode: string, colNode: string, coef: number) => {
    const ri = idx.uIndex.get(rowNode);
    if (ri === undefined) return;
    const ci = idx.uIndex.get(colNode);
    if (ci !== undefined) A[ri][ci] += coef;
    else c[ri] += coef * (idx.fixedVoltageNum.get(colNode) ?? 0);
  };
  const addConst = (rowNode: string, k: number) => {
    const ri = idx.uIndex.get(rowNode);
    if (ri !== undefined) c[ri] += k;
  };

  for (const br of descs) {
    const g = br.gNum;
    const ge = g * br.eNum;
    addCoef(br.a, br.a, g);
    addCoef(br.a, br.b, -g);
    addConst(br.a, -ge);
    addCoef(br.b, br.a, -g);
    addCoef(br.b, br.b, g);
    addConst(br.b, ge);
  }
  return { A, rhs: c.map((k) => -k) };
}

// ============================== 解的统一装配与校验 ==============================

interface VoltageMaps {
  num: Map<string, number>;
  rat?: Map<string, Rat>;
}

function hingeNum(d: DiodeDevice, v: Map<string, number>): { delta: number; i: number } {
  const delta = (v.get(d.p) ?? 0) - (v.get(d.q) ?? 0) - toNumber(d.vf);
  return { delta, i: delta > 0 ? delta / toNumber(d.rd) : 0 };
}

function hingeRat(d: DiodeDevice, v: Map<string, Rat>): { delta: Rat; i: Rat } {
  const vp = v.get(d.p) ?? R0;
  const vq = v.get(d.q) ?? R0;
  const delta = sub(sub(vp, vq), d.vf);
  const i = cmp(delta, R0) > 0 ? div(delta, d.rd) : R0;
  return { delta, i };
}

function classifyState(
  deltaNum: number,
  deltaRat: Rat | null,
  vfRat: Rat,
  vfNum: number,
): DiodeStateLabel {
  // 判据是真实压差 Δ=Vp−Vq 与阈值 Vf 的关系，不是 Δ 与 0。
  if (deltaRat) {
    const c = cmp(deltaRat, vfRat);
    if (c === 0) return 'critical';
    return c > 0 ? 'on' : 'off';
  }
  if (Math.abs(deltaNum - vfNum) <= INEQ_EPS_V) return 'critical';
  return deltaNum > vfNum ? 'on' : 'off';
}

interface BuildMeta {
  method: DiodeMethod;
  workload: DiodeWorkload;
  /** 枚举获胜掩码中每管的标签位（用于分段残差对照）。 */
  comboLabels?: Map<string, 0 | 1>;
  winningMasks?: number[];
  notes?: string[];
  crossCheck?: DiodeCrossCheck;
}

/** 由节点电位统一计算支路电流、逐节点 KCL、导通判定与全部残差。 */
function buildSolution(m: DiodeCircuit, voltages: VoltageMaps, meta: BuildMeta): DiodeSolution {
  const vNum = voltages.num;
  const vRat = voltages.rat;

  const nodeViews: DiodeNodeView[] = m.nodes.map((n) => ({
    id: n.id,
    label: n.label,
    kind: n.kind,
    vNum: vNum.get(n.id) ?? 0,
    vRat: vRat?.get(n.id) ?? (n.kind === 'ground' ? R0 : n.voltage ?? null),
  }));

  // 支路电压/电流（二极管电流严格来自分段定义）。
  const branchViews: DiodeBranchView[] = [];
  const diodeCurrentNum = new Map<string, number>();
  const diodeCurrentRat = new Map<string, Rat>();
  const diodeDeltaNum = new Map<string, number>();
  const diodeDeltaRat = new Map<string, Rat>();

  for (const r of m.resistors) {
    const vp = vNum.get(r.p) ?? 0;
    const vq = vNum.get(r.q) ?? 0;
    const iNum = (vp - vq) / toNumber(r.r);
    let vRatV: Rat | null = null;
    let iRatV: Rat | null = null;
    if (vRat) {
      const rp = vRat.get(r.p) ?? R0;
      const rq = vRat.get(r.q) ?? R0;
      vRatV = sub(rp, rq);
      iRatV = div(vRatV, r.r);
    }
    branchViews.push({
      id: r.id, name: r.name, kind: 'R', p: r.p, q: r.q,
      vNum: vp - vq, vRat: vRatV, iNum, iRat: iRatV,
    });
  }
  for (const d of m.diodes) {
    const hn = hingeNum(d, vNum);
    diodeCurrentNum.set(d.id, hn.i);
    diodeDeltaNum.set(d.id, hn.delta + toNumber(d.vf)); // 真实 Δ=Vp−Vq（未减 Vf）
    let deltaRat: Rat | null = null;
    let iRat: Rat | null = null;
    if (vRat) {
      const hr = hingeRat(d, vRat);
      deltaRat = add(hr.delta, d.vf); // 真实 Vp−Vq
      iRat = hr.i;
      diodeCurrentRat.set(d.id, hr.i);
      diodeDeltaRat.set(d.id, deltaRat);
    }
    const vp = vNum.get(d.p) ?? 0;
    const vq = vNum.get(d.q) ?? 0;
    branchViews.push({
      id: d.id, name: d.name, kind: 'D', p: d.p, q: d.q,
      vNum: vp - vq, vRat: deltaRat, iNum: hn.i, iRat,
    });
  }

  // 逐节点 KCL（电流一律取“同一工作点”的支路电流）。
  const kclRows: DiodeKclRow[] = m.nodes.map((node) => {
    const items: DiodeKclItem[] = [];
    let resNum = 0;
    let resRat: Rat | null = vRat ? R0 : null;
    let scaleSum = 0;
    for (const b of branchViews) {
      if (b.p !== node.id && b.q !== node.id) continue;
      const dir: 1 | -1 = b.p === node.id ? 1 : -1;
      const outNum = dir === 1 ? b.iNum : -b.iNum;
      items.push({
        branchId: b.id, name: b.name, kind: b.kind, outNum,
        outRat: b.iRat !== null ? (dir === 1 ? b.iRat : neg(b.iRat)) : null,
        dir,
      });
      resNum += outNum;
      scaleSum += Math.abs(outNum);
      if (resRat && b.iRat !== null) resRat = add(resRat, dir === 1 ? b.iRat : neg(b.iRat));
    }
    const scale = Math.max(1, scaleSum);
    return {
      nodeId: node.id,
      label: node.label,
      kind: node.kind,
      vNum: vNum.get(node.id) ?? 0,
      vRat: vRat?.get(node.id) ?? (node.kind === 'ground' ? R0 : node.voltage ?? null),
      items,
      residualNum: resNum,
      residualRat: resRat,
      scale,
      scaled: Math.abs(resNum) / scale,
      isReference: node.kind !== 'unknown',
    };
  });

  const unknownRows = kclRows.filter((r) => !r.isReference);
  const maxScaledKcl = unknownRows.reduce((mx, r) => Math.max(mx, r.scaled), 0);
  const maxAbsKclA = unknownRows.reduce((mx, r) => Math.max(mx, Math.abs(r.residualNum)), 0);

  // 导通判定（由统一工作点电流/压差导出，而非直接采信组合标签）。
  const conduction: Record<string, DiodeConduction> = {};
  let activeMask = 0;
  let conductorCount = 0;
  let criticalCount = 0;
  let maxIneqViolationV = 0;
  let maxPiecewiseResidualA = 0;

  m.diodes.forEach((d, i) => {
    const deltaNum = diodeDeltaNum.get(d.id) ?? 0;
    const deltaRat = diodeDeltaRat.get(d.id) ?? null;
    const state = classifyState(deltaNum, deltaRat, d.vf, toNumber(d.vf));
    const currentNum = diodeCurrentNum.get(d.id) ?? 0;
    const currentRat = diodeCurrentRat.get(d.id) ?? null;
    const maskBit: 0 | 1 = state === 'on' ? 1 : 0;
    if (state === 'on') {
      activeMask |= 1 << i;
      conductorCount += 1;
    } else if (state === 'critical') {
      criticalCount += 1;
    }
    const comboLabel = meta.comboLabels?.get(d.id);
    // 分段残差：获胜组合线性模型电流（ON: (Δ−Vf)/rd；OFF: 0）与分段定义电流对照。
    if (comboLabel !== undefined) {
      const linearI = comboLabel === 1 ? Math.max(deltaNum - toNumber(d.vf), 0) / toNumber(d.rd) : 0;
      maxPiecewiseResidualA = Math.max(maxPiecewiseResidualA, Math.abs(linearI - currentNum));
      // 不等式违规量（按获胜标签）。
      if (comboLabel === 1) maxIneqViolationV = Math.max(maxIneqViolationV, Math.max(0, toNumber(d.vf) - deltaNum));
      else maxIneqViolationV = Math.max(maxIneqViolationV, Math.max(0, deltaNum - toNumber(d.vf)));
    } else {
      // 凸路径：分段残差用“_active 线性化电流”与定义式对照（由调用方在 notes 外补充也可）。
      const expected = Math.max(deltaNum - toNumber(d.vf), 0) / toNumber(d.rd);
      maxPiecewiseResidualA = Math.max(maxPiecewiseResidualA, Math.abs(currentNum - expected));
    }
    conduction[d.id] = {
      diodeId: d.id, state, deltaNum, deltaRat, currentNum, currentRat,
      maskBit, comboLabel,
    };
  });

  const converged = maxScaledKcl <= KCL_SCALED_TOL;
  return {
    ok: true,
    method: meta.method,
    signature: modelSignature(m),
    nodes: nodeViews,
    branches: branchViews,
    kcl: kclRows,
    conduction,
    activeMask,
    equivalentMasks: meta.winningMasks ?? [meta.workload.combosPassed > 0 ? activeMask : 0],
    maxScaledKcl,
    maxAbsKclA,
    maxPiecewiseResidualA,
    maxIneqViolationV,
    conductorCount,
    criticalCount,
    workload: meta.workload,
    crossCheck: meta.crossCheck,
    converged,
    notes: meta.notes ?? [],
  };
}

function numVoltageMapFromSolve(idx: ModelIndex, x: number[]): Map<string, number> {
  const v = new Map<string, number>(idx.fixedVoltageNum);
  idx.unknownIds.forEach((id, i) => v.set(id, x[i]));
  return v;
}

function ratVoltageMapFromSolve(idx: ModelIndex, x: Rat[]): Map<string, Rat> {
  const v = new Map<string, Rat>(idx.fixedVoltageRat);
  idx.unknownIds.forEach((id, i) => v.set(id, x[i]));
  return v;
}

function voltageKeyRat(v: Map<string, Rat>, ids: string[]): string {
  return ids.map((id) => {
    const r = v.get(id) ?? R0;
    return `${r.n}/${r.d}`;
  }).join('|');
}

function voltageClose(a: Map<string, number>, b: Map<string, number>, ids: string[]): boolean {
  return ids.every((id) => Math.abs((a.get(id) ?? 0) - (b.get(id) ?? 0)) <= VOLT_DEDUP_EPS);
}

// ============================== 求法 1a：精确有理枚举 ==============================

export interface ExactEnumResult extends DiodeSolution {
  candidates: { mask: number; key: string }[];
}

/**
 * 遍历全部 2^d 开关组合，每组合用 BigInt 精确求解线性系统，
 * 再用精确有理数筛选全部不等式；按电压向量去重得到唯一物理工作点。
 * 适用于小网络与所有验收小例（给出精确参考值）。
 */
export function solveDiodeExact(m: DiodeCircuit): DiodeSolution {
  assertDiodeValid(m);
  const t0 = nowMs();
  const idx = buildIndex(m);
  const d = m.diodes.length;
  const total = 1 << d;
  const baseRes = resistorDescriptors(m);
  const combosSolved = { n: 0 };
  const passed: { mask: number; vRat: Map<string, Rat>; labels: Map<string, 0 | 1> }[] = [];
  let combosPassedCount = 0;

  for (let mask = 0; mask < total; mask++) {
    const descs: BranchDescriptor[] = [...baseRes];
    const labels = new Map<string, 0 | 1>();
    m.diodes.forEach((dio, i) => {
      const on = ((mask >> i) & 1) === 1;
      labels.set(dio.id, on ? 1 : 0);
      const desc = diodeDescriptor(dio, on);
      if (desc) descs.push(desc);
    });
    const { A, rhs } = assembleRat(idx, descs);
    const x = gaussSolveRat(A, rhs);
    combosSolved.n += 1;
    if (!x) continue;
    const vRat = ratVoltageMapFromSolve(idx, x);
    // 精确筛选全部不等式。
    let okAll = true;
    for (const dio of m.diodes) {
      const delta = sub(sub(vRat.get(dio.p) ?? R0, vRat.get(dio.q) ?? R0), dio.vf);
      const on = labels.get(dio.id) === 1;
      if (on) {
        if (cmp(delta, R0) < 0) { okAll = false; break; } // 导通需 Δ ≥ Vf（i≥0）
      } else if (cmp(delta, R0) > 0) {
        okAll = false;
        break; // 截止需 Δ ≤ Vf
      }
    }
    if (!okAll) continue;
    combosPassedCount += 1;
    passed.push({ mask, vRat, labels });
  }

  if (passed.length === 0) {
    return failureSolution(m, '枚举全部开关组合后没有任何组合满足全部不等式（模型/参数可能使网络无解）。', t0);
  }

  // 按精确电压向量去重：等阈值时多个掩码是同一物理解。
  const groups: { key: string; members: typeof passed }[] = [];
  for (const cand of passed) {
    const key = voltageKeyRat(cand.vRat, idx.unknownIds);
    const g = groups.find((gr) => gr.key === key);
    if (g) g.members.push(cand);
    else groups.push({ key, members: [cand] });
  }
  if (groups.length > 1) {
    // 严格凸性保证不应出现；若出现，取 KCL 残差（精确为 0 时比电压尺度）...
    // 这里保守地选择第一个并在 notes 显式报告，而不是掩盖。
  }
  const group = groups[0];
  const rep = group.members[0];
  const equivalentMasks = group.members.map((c) => c.mask).sort((a, b) => a - b);

  // 数值电压图（由精确 Rat 转换），供统一装配做数值校验/展示。
  const vNum = new Map<string, number>();
  for (const [id, r] of rep.vRat) vNum.set(id, toNumber(r));

  const workload: DiodeWorkload = {
    combosTotal: total,
    combosSolved: combosSolved.n,
    combosPassed: combosPassedCount,
    linearSolves: combosSolved.n,
    solveMs: msSince(t0),
  };
  const sol = buildSolution(m, { num: vNum, rat: rep.vRat }, {
    method: 'exact-enum',
    workload,
    comboLabels: rep.labels,
    winningMasks: equivalentMasks,
    notes: [
      `精确有理枚举：遍历 ${total} 个开关组合，实解线性系统 ${combosSolved.n} 次，` +
      `通过不等式筛选 ${combosPassedCount} 个；按电压向量去重后 ${groups.length} 个物理工作点。`,
      equivalentMasks.length > 1
        ? `等阈值等价标签：掩码 [${equivalentMasks.map((x) => x.toString(2).padStart(d, '0')).join(', ')}] ` +
          `给出完全相同的节点电位与电流（恰在 Vf 等号，管电流 0），是同一个物理解，不构成双稳态。`
        : '唯一组合标签对应唯一物理工作点。',
    ],
  });
  sol.equivalentMasks = equivalentMasks;
  return sol;
}

// ============================== 求法 1b：数值枚举（扫源/拖阈值用） ==============================

/**
 * 浮点枚举全部组合 + 高斯求解 + 不等式筛选 + 电压去重。
 * 每个组合都真实求解线性系统（工作量可审计）；用于 12 管缓扫与交互拖阈值。
 */
export function solveDiodeEnumNumeric(m: DiodeCircuit): DiodeSolution {
  assertDiodeValid(m);
  const t0 = nowMs();
  const idx = buildIndex(m);
  const d = m.diodes.length;
  const total = 1 << d;
  const baseRes = resistorDescriptors(m);
  let solvedCount = 0;
  let passedCount = 0;
  interface Cand { mask: number; v: Map<string, number>; labels: Map<string, 0 | 1>; viol: number }
  const cands: Cand[] = [];

  for (let mask = 0; mask < total; mask++) {
    const descs: BranchDescriptor[] = [...baseRes];
    const labels = new Map<string, 0 | 1>();
    m.diodes.forEach((dio, i) => {
      const on = ((mask >> i) & 1) === 1;
      labels.set(dio.id, on ? 1 : 0);
      const desc = diodeDescriptor(dio, on);
      if (desc) descs.push(desc);
    });
    const { A, rhs } = assembleNum(idx, descs);
    const x = gaussSolveNum(A, rhs);
    solvedCount += 1;
    if (!x) continue;
    const v = numVoltageMapFromSolve(idx, x);
    let okAll = true;
    let viol = 0;
    for (const dio of m.diodes) {
      const delta = (v.get(dio.p) ?? 0) - (v.get(dio.q) ?? 0);
      const vf = toNumber(dio.vf);
      const on = labels.get(dio.id) === 1;
      if (on) {
        if (delta < vf - INEQ_EPS_V) { okAll = false; viol = Math.max(viol, vf - delta); break; }
        viol = Math.max(viol, Math.max(0, vf - delta));
      } else {
        if (delta > vf + INEQ_EPS_V) { okAll = false; viol = Math.max(viol, delta - vf); break; }
        viol = Math.max(viol, Math.max(0, delta - vf));
      }
    }
    if (!okAll) continue;
    passedCount += 1;
    cands.push({ mask, v, labels, viol });
  }

  if (cands.length === 0) {
    return failureSolution(m, '数值枚举未找到满足全部不等式的组合。', t0);
  }

  // 按电压向量聚类去重（等阈值等价）。
  const groups: Cand[][] = [];
  for (const c of cands) {
    const g = groups.find((gr) => voltageClose(gr[0].v, c.v, idx.unknownIds));
    if (g) g.push(c);
    else groups.push([c]);
  }
  // 选 KCL 复核最优的组（理论上只有一个物理解；多组时取残差最小）。
  let bestGroup = groups[0];
  let bestScore = Infinity;
  for (const g of groups) {
    const trial = buildSolution(m, { num: g[0].v }, {
      method: 'numeric-enum',
      workload: emptyWorkload(total, solvedCount, passedCount, t0),
      comboLabels: g[0].labels,
      winningMasks: g.map((c) => c.mask),
    });
    const score = trial.maxScaledKcl + trial.maxIneqViolationV * 1e6;
    if (score < bestScore) { bestScore = score; bestGroup = g; }
  }
  const rep = bestGroup[0];
  const masks = bestGroup.map((c) => c.mask).sort((a, b) => a - b);
  const maxViol = bestGroup.reduce((mx, c) => Math.max(mx, c.viol), 0);

  const workload: DiodeWorkload = {
    combosTotal: total,
    combosSolved: solvedCount,
    combosPassed: passedCount,
    linearSolves: solvedCount,
    solveMs: msSince(t0),
  };
  const sol = buildSolution(m, { num: rep.v }, {
    method: 'numeric-enum',
    workload,
    comboLabels: rep.labels,
    winningMasks: masks,
    notes: [
      `浮点枚举 ${total} 组合，实解线性系统 ${solvedCount} 次，通过筛选 ${passedCount} 个；` +
      `电压聚类得 ${groups.length} 个解组，采用 KCL/违规最小组。`,
      masks.length > 1
        ? `等阈值等价掩码 [${masks.map((x) => x.toString(2).padStart(d, '0')).join(', ')}] 同一物理解。`
        : `获胜掩码 ${rep.mask.toString(2).padStart(d, '0')}（位序对应模型二极管顺序）。`,
      `筛选最大不等式违规量 ${maxViol.toExponential(2)} V。`,
    ],
  });
  sol.equivalentMasks = masks;
  return sol;
}

// ============================== 求法 2：严格凸势函数 + 阻尼牛顿 ==============================

/** 仅电阻的二次型 Φ_R = ½ Vᵀ G_R V − bᵀ V（固定端点电位已消入 b）。 */
function buildResistorQuadratic(m: DiodeCircuit, idx: ModelIndex): { G: number[][]; b: number[] } {
  const n = idx.unknownIds.length;
  const G: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (const r of m.resistors) {
    const g = 1 / toNumber(r.r);
    const iu = idx.uIndex.get(r.p);
    const iv = idx.uIndex.get(r.q);
    const fp = idx.fixedVoltageNum.get(r.p);
    const fq = idx.fixedVoltageNum.get(r.q);
    if (iu !== undefined && iv !== undefined) {
      G[iu][iu] += g;
      G[iv][iv] += g;
      G[iu][iv] -= g;
      G[iv][iu] -= g;
    } else if (iu !== undefined && fq !== undefined) {
      G[iu][iu] += g;
      b[iu] += g * fq;
    } else if (iv !== undefined && fp !== undefined) {
      G[iv][iv] += g;
      b[iv] += g * fp;
    }
  }
  return { G, b };
}

function matVec(G: number[][], x: number[]): number[] {
  return G.map((row) => row.reduce((s, g, j) => s + g * x[j], 0));
}

/** Cholesky 风格 SPD 检查（对角主导不足时返回 false）。 */
function isSPD(G: number[][]): boolean {
  const n = G.length;
  const L: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = G[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) {
        if (s <= 1e-12) return false;
        L[i][j] = Math.sqrt(s);
      } else {
        L[i][j] = s / L[j][j];
      }
    }
  }
  return true;
}

/**
 * 最小化严格凸势函数。阻尼牛顿 + Armijo 回退保证每步能量下降；
 * 收敛判据是最终尺度化 KCL 残差 ≤ 1e-9（发布门槛），不是迭代次数。
 */
export function solveDiodeConvex(m: DiodeCircuit, opts: { maxIter?: number; tol?: number } = {}): DiodeSolution {
  const t0 = nowMs();
  assertDiodeValid(m);
  const idx = buildIndex(m);
  const n = idx.unknownIds.length;
  const maxIter = opts.maxIter ?? 80;
  const tol = opts.tol ?? 1e-11;
  const { G, b } = buildResistorQuadratic(m, idx);
  if (n > 0 && !isSPD(G)) {
    return failureSolution(m, '电阻电导矩阵不是对称正定，凸势函数法不适用（请检查电阻连通性）。', t0);
  }

  const dNum = m.diodes.map((d) => ({
    d,
    gp: 1 / toNumber(d.rd),
    vf: toNumber(d.vf),
    pi: idx.uIndex.get(d.p),
    qi: idx.uIndex.get(d.q),
    fp: idx.fixedVoltageNum.get(d.p) ?? 0,
    fq: idx.fixedVoltageNum.get(d.q) ?? 0,
  }));

  // 目标与梯度/ Hessian；active 由当前 x 的铰链自变量 z_k>0 决定。
  const evalPhi = (x: number[]) => {
    let phi = 0.5 * x.reduce((s, xi, i) => s + xi * matVec(G, x)[i], 0) - b.reduce((s, bi, i) => s + bi * x[i], 0);
    const grad = new Array<number>(n).fill(0);
    const H: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) H[i][j] = G[i][j];
    const Gx = matVec(G, x);
    for (let i = 0; i < n; i++) grad[i] = Gx[i] - b[i];
    const activeFlags: boolean[] = [];
    for (const k of dNum) {
      const vp = k.pi !== undefined ? x[k.pi] : k.fp;
      const vq = k.qi !== undefined ? x[k.qi] : k.fq;
      const z = vp - vq - k.vf; // 铰链自变量
      const active = z > 0;
      activeFlags.push(active);
      phi += (k.gp / 2) * Math.max(z, 0) ** 2;
      // 梯度：g·max(z,0)·(e_p − e_q)
      if (active) {
        if (k.pi !== undefined) grad[k.pi] += k.gp * z;
        if (k.qi !== undefined) grad[k.qi] -= k.gp * z;
        // Hessian：g·w wᵀ
        if (k.pi !== undefined && k.qi !== undefined) {
          H[k.pi][k.pi] += k.gp;
          H[k.qi][k.qi] += k.gp;
          H[k.pi][k.qi] -= k.gp;
          H[k.qi][k.pi] -= k.gp;
        } else if (k.pi !== undefined) {
          H[k.pi][k.pi] += k.gp;
        } else if (k.qi !== undefined) {
          H[k.qi][k.qi] += k.gp;
        }
      }
    }
    return { phi, grad, H, activeFlags };
  };

  // 初值：纯电阻网络解 G x = b（二极管全部截止的松弛）。
  let x = gaussSolveNum(G, b) ?? new Array<number>(n).fill(0);
  let evals = 0;
  let gradEvals = 0;
  let newtonSolves = 0;
  const history: number[] = [];
  let energyDecreased = true;
  let lastPhi = Infinity;
  let iterations = 0;
  let converged = false;
  let finalScaled = Infinity;

  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    const cur = evalPhi(x);
    evals += 1;
    gradEvals += 1;
    history.push(cur.phi);
    if (Number.isFinite(lastPhi) && cur.phi > lastPhi + 1e-10 * Math.max(1, Math.abs(lastPhi))) {
      energyDecreased = false;
    }
    lastPhi = cur.phi;

    // 收敛判据：用当前梯度（= KCL 残差）的相对尺度。
    const gScale = Math.max(1, ...cur.grad.map((g) => Math.abs(g)));
    // 更严格的节点尺度在装配后计算；这里先用梯度无穷范数把关。
    if (Math.max(...cur.grad.map((g) => Math.abs(g))) <= tol * gScale + 1e-13) {
      // 再用统一装配做最终 KCL/分段校验。
      const vMap = numVoltageMapFromSolve(idx, x);
      const probe = buildSolution(m, { num: vMap }, {
        method: 'convex',
        workload: makeConvexWorkload(t0, evals, gradEvals, newtonSolves, iterations, history, energyDecreased),
      });
      finalScaled = probe.maxScaledKcl;
      if (probe.maxScaledKcl <= KCL_SCALED_TOL) {
        converged = true;
        break;
      }
    }

    // 牛顿方向 H Δ = −g（H 含当前活动二极管 Hessian，G_R SPD 保证 H SPD）。
    let delta = gaussSolveNum(cur.H, cur.grad.map((g) => -g));
    newtonSolves += 1;
    if (!delta) delta = cur.grad.map((g) => -g); // 退化时退回最速下降

    // Armijo 回退线搜索，保证能量下降。
    const gradDotDir = cur.grad.reduce((s, g, i) => s + g * delta![i], 0);
    let t = 1;
    let accepted = false;
    for (let ls = 0; ls < 40; ls++) {
      const trialX = x.map((xi, i) => xi + t * delta![i]);
      const trial = evalPhi(trialX);
      evals += 1;
      if (trial.phi <= cur.phi + 1e-4 * t * gradDotDir + 1e-14) {
        x = trialX;
        accepted = true;
        break;
      }
      t *= 0.5;
    }
    if (!accepted) {
      // 线搜索失败：沿负梯度做一次固定小步，仍失败则退出并如实标记未收敛。
      const step = 1e-3;
      const trialX = x.map((xi, i) => xi - step * cur.grad[i]);
      const trial = evalPhi(trialX);
      evals += 1;
      if (trial.phi < cur.phi) x = trialX;
      else break;
    }
  }

  const vMap = numVoltageMapFromSolve(idx, x);
  // 用最终点的活动集作为组合标签，独立对照分段线性电流（分段残差证据）。
  const finalLabels = new Map<string, 0 | 1>();
  for (const d of m.diodes) {
    const vp = vMap.get(d.p) ?? 0;
    const vq = vMap.get(d.q) ?? 0;
    finalLabels.set(d.id, vp - vq - toNumber(d.vf) > 0 ? 1 : 0);
  }
  const workload = makeConvexWorkload(t0, evals, gradEvals, newtonSolves, iterations, history, energyDecreased);
  const scaledText = Number.isFinite(finalScaled) ? finalScaled.toExponential(3) : '迭代末未触发梯度收敛判据';
  const sol = buildSolution(m, { num: vMap }, {
    method: 'convex',
    workload,
    comboLabels: finalLabels,
    notes: [
      `严格凸势函数阻尼牛顿：${iterations} 次迭代，Φ 求值 ${evals} 次、梯度构造 ${gradEvals} 次、` +
      `H 线性求解 ${newtonSolves} 次；Armijo 回退保证每接受步能量下降（${energyDecreased ? '全程单调下降' : '出现非下降'}）。`,
      `能量 Φ：${history[0]?.toExponential(6)} → ${history[history.length - 1]?.toExponential(6)}（数值势函数，非器件储能）。`,
      `梯度把关尺度化残差 ${scaledText}；最终 KCL 与分段残差见下方校验指标（统一装配独立复核）。` +
      (converged ? '达到 ≤ 1e-9 发布门槛。' : `未在 ${maxIter} 次迭代内达到门槛，结果标记为未收敛。`),
    ],
  });
  sol.notes.push(`最终统一装配：尺度化 KCL 残差 ${sol.maxScaledKcl.toExponential(3)}、分段残差 ${sol.maxPiecewiseResidualA.toExponential(3)} A。`);
  sol.converged = converged && sol.maxScaledKcl <= KCL_SCALED_TOL;
  if (!sol.converged) sol.ok = true; // 仍返回数值供诊断，但 converged=false
  return sol;
}

function makeConvexWorkload(
  t0: number,
  evals: number,
  gradEvals: number,
  newtonSolves: number,
  iterations: number,
  history: number[],
  energyDecreased: boolean,
): DiodeWorkload {
  return {
    combosTotal: 1 << Math.min(MAX_DIODES, 12),
    combosSolved: 0,
    combosPassed: 0,
    linearSolves: newtonSolves,
    objectiveEvals: evals,
    gradientEvals: gradEvals,
    newtonSolves,
    iterations,
    energyDecreased,
    energyStart: history[0],
    energyEnd: history[history.length - 1],
    energyHistory: history.slice(),
    solveMs: msSince(t0),
  };
}

function emptyWorkload(total: number, solved: number, passed: number, t0: number): DiodeWorkload {
  return { combosTotal: total, combosSolved: solved, combosPassed: passed, linearSolves: solved, solveMs: msSince(t0) };
}

function failureSolution(m: DiodeCircuit, error: string, t0: number): DiodeSolution {
  const zero = new Map<string, number>();
  for (const n of m.nodes) zero.set(n.id, n.kind === 'ground' ? 0 : n.kind === 'driver' ? toNumber(n.voltage ?? R0) : 0);
  const w: DiodeWorkload = { combosTotal: 1 << m.diodes.length, combosSolved: 0, combosPassed: 0, linearSolves: 0, solveMs: msSince(t0) };
  const sol = buildSolution(m, { num: zero }, { method: 'numeric-enum', workload: w });
  sol.ok = false;
  sol.error = error;
  sol.converged = false;
  return sol;
}

function nowMs(): number {
  return (globalThis as { performance?: { now: () => number } }).performance?.now?.() ?? Date.now();
}
function msSince(t0: number): number {
  return Math.round(((nowMs() - t0) * 1000)) / 1000;
}

// ============================== 12 管阶梯网络与扫源 ==============================

export interface DiodeSweepPoint {
  index: number;
  vs: number;
  vsRatText: string;
  solution: DiodeSolution;
  /** 与上一点相比发生状态变化的管。 */
  transitions: { diodeId: string; diodeName: string; from: DiodeStateLabel; to: DiodeStateLabel }[];
  /** 该点凸法交叉核对的工作量（runConvex=true 时）。 */
  convexWorkload?: DiodeWorkload;
  convexVoltageDiff?: number;
}

export interface DiodeSweepResult {
  model: DiodeCircuit;
  driverId: string;
  startText: string;
  endText: string;
  pointCount: number;
  points: DiodeSweepPoint[];
  transitions: { index: number; vs: number; vsText: string; diodeId: string; diodeName: string; from: DiodeStateLabel; to: DiodeStateLabel }[];
  totalMs: number;
  maxScaledKcl: number;
  maxViolationV: number;
  maxPiecewiseResidualA: number;
  enumTotalCombosPerPoint: number;
  convexEveryPoint: boolean;
  cancelled: boolean;
}

export interface SweepOptions {
  start: string;
  end: string;
  points: number;
  runConvex?: boolean;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
}

const yieldToEventLoop = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof setTimeout === 'function') setTimeout(resolve, 0);
    else resolve();
  });

/**
 * 缓扫驱动源电压：每点实际执行 2^d 个组合线性求解（数值枚举），
 * 可选同时跑凸牛顿做交叉核对；逐点记录工作量、最大违规量与电流转折。
 * 每点之间让出事件循环，UI 可显示进度；支持取消。
 */
export async function runDiodeSweep(
  base: DiodeCircuit,
  opts: SweepOptions,
): Promise<DiodeSweepResult> {
  assertDiodeValid(base);
  const t0 = nowMs();
  const driver = base.nodes.find((n) => n.kind === 'driver');
  if (!driver) throw new Error('扫源需要至少一个 driver 已知驱动端。');
  const startRat = parseRat(opts.start);
  const endRat = parseRat(opts.end);
  if (opts.points < 2) throw new Error('扫源点数至少为 2。');
  if (cmp(endRat, startRat) <= 0) throw new Error('扫源终点必须大于起点。');
  const stepRat = div(sub(endRat, startRat), ratBig(opts.points - 1));

  const points: DiodeSweepPoint[] = [];
  const transitions: DiodeSweepResult['transitions'] = [];
  let prevState: Record<string, DiodeStateLabel> | null = null;
  let maxScaledKcl = 0;
  let maxViolationV = 0;
  let maxPw = 0;
  let cancelled = false;
  const runConvex = opts.runConvex ?? true;

  for (let i = 0; i < opts.points; i++) {
    if (opts.isCancelled?.()) { cancelled = true; break; }
    const vsRat = add(startRat, mul(stepRat, ratBig(i)));
    const modelAt = withDriverVoltage(base, driver.id, vsRat);
    const sol = solveDiodeEnumNumeric(modelAt);
    let pointConvex: { workload: DiodeWorkload; diff: number } | undefined;
    if (runConvex && sol.ok) {
      const conv = solveDiodeConvex(modelAt);
      if (conv.ok && conv.nodes.length === sol.nodes.length) {
        let maxDiff = 0;
        for (const nv of sol.nodes) {
          const cv = conv.nodes.find((x) => x.id === nv.id);
          if (cv) maxDiff = Math.max(maxDiff, Math.abs(cv.vNum - nv.vNum));
        }
        sol.crossCheck = {
          other: 'convex-newton',
          maxVoltageDiff: maxDiff,
          maxScaledKcl: conv.maxScaledKcl,
        };
        pointConvex = { workload: conv.workload, diff: maxDiff };
      }
    }
    const stateNow: Record<string, DiodeStateLabel> = {};
    const trs: DiodeSweepPoint['transitions'] = [];
    for (const d of modelAt.diodes) {
      const st = sol.conduction[d.id]?.state ?? 'off';
      stateNow[d.id] = st;
      if (prevState && prevState[d.id] !== st) {
        const from = prevState[d.id];
        trs.push({ diodeId: d.id, diodeName: d.name, from, to: st });
        transitions.push({ index: i, vs: toNumber(vsRat), vsText: fracString(vsRat), diodeId: d.id, diodeName: d.name, from, to: st });
      }
    }
    prevState = stateNow;
    maxScaledKcl = Math.max(maxScaledKcl, sol.maxScaledKcl);
    maxViolationV = Math.max(maxViolationV, sol.maxIneqViolationV);
    maxPw = Math.max(maxPw, sol.maxPiecewiseResidualA);
    points.push({
      index: i,
      vs: toNumber(vsRat),
      vsRatText: fracString(vsRat),
      solution: sol,
      transitions: trs,
      convexWorkload: pointConvex?.workload,
      convexVoltageDiff: pointConvex?.diff,
    });
    opts.onProgress?.(i + 1, opts.points);
    if (i % 2 === 1) await yieldToEventLoop();
  }

  return {
    model: base,
    driverId: driver.id,
    startText: opts.start,
    endText: opts.end,
    pointCount: points.length,
    points,
    transitions,
    totalMs: msSince(t0),
    maxScaledKcl,
    maxViolationV,
    maxPiecewiseResidualA: maxPw,
    enumTotalCombosPerPoint: 1 << base.diodes.length,
    convexEveryPoint: runConvex,
    cancelled,
  };
}

function ratBig(n: number): Rat {
  return { n: BigInt(n), d: 1n };
}

// ============================== 数值展示辅助 ==============================

/** 紧凑数字：保留足够有效位，去掉浮点噪声尾。 */
export function fmtNum(x: number, digits = 6): string {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const ax = Math.abs(x);
  if (ax >= 1e5 || ax < 1e-6) return x.toExponential(3);
  const s = x.toFixed(digits);
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

export function fmtVolts(x: number): string {
  return `${fmtNum(x, 6)} V`;
}

/** 电流自动 A/mA/µA（0.01mA 以上用 mA，保证 0.2mA 显示为 0.2 mA）。 */
export function fmtAmps(x: number): string {
  const ax = Math.abs(x);
  if (ax === 0) return '0 A';
  if (ax >= 1) return `${fmtNum(x, 6)} A`;
  if (ax >= 1e-5) return `${fmtNum(x * 1000, 5)} mA`;
  if (ax >= 1e-9) return `${fmtNum(x * 1e6, 4)} µA`;
  return `${x.toExponential(3)} A`;
}

export function fmtSignedAmps(x: number): string {
  return `${x > 0 ? '+' : ''}${fmtAmps(x)}`;
}
