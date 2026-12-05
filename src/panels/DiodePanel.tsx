/**
 * 分段线性二极管工作点页。
 *
 * 三类状态严格分开持有，杜绝“旧点结果配新标尺”：
 *  1. model：电路模型（拓扑 + Vf/rd/R/驱动电位文本参数），编辑即改模型；
 *  2. activeSolution：当前导通判定——简单预设用精确有理枚举现场求解（useMemo），
 *     12 管阶梯用扫源探针所在源值、按当前模型防抖重算的数值枚举工作点；
 *  3. sweep/probeIndex：扫源结果快照（每点自带源值与全部工作量/残差）+ 探针选中点。
 * 所有示意图、表格、KCL 追踪、图表数字都取自同一个 DiodeSolution。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Section, Badge, DataTable } from '../components/ui';
import DiodeSchematic from './diode/DiodeSchematic';
import { CurrentSweepChart, WorkloadChart, EnergySparkline } from './diode/DiodeCharts';
import {
  solveDiodeExact,
  solveDiodeEnumNumeric,
  solveDiodeConvex,
  runDiodeSweep,
  updateDiodeParam,
  updateResistorParam,
  updateDriverVoltage,
  withDriverVoltage,
  modelSignature,
  fmtNum,
  fmtVolts,
  fmtAmps,
  KCL_SCALED_TOL,
  type DiodeCircuit,
  type DiodeSolution,
  type DiodeSweepResult,
  type DiodeStateLabel,
} from '../core/diode';
import {
  DIODE_PRESETS,
  getDiodePreset,
  buildDiodeOperationRecords,
  type DiodeOperationRecord,
} from '../core/diodeSamples';
import { fracString } from '../core/rational';

interface LogEntry {
  id: number;
  time: string;
  text: string;
  tone: 'info' | 'ok' | 'warn' | 'bad';
}

const SOURCE_RANGE: Record<string, { min: number; max: number; step: number }> = {
  canonical: { min: 0, max: 2, step: 0.01 },
  reverse: { min: -2, max: 0, step: 0.01 },
  equal: { min: 0, max: 2, step: 0.01 },
  series: { min: 0, max: 6, step: 0.05 },
};

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

/** 数值文本输入：内部草稿，提交（失焦/回车）时解析；失败内联报错且不改模型。 */
function NumField({
  value,
  onCommit,
  title,
  className,
}: {
  value: string;
  onCommit: (text: string) => string | null;
  title?: string;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const e = onCommit(text);
    setErr(e);
    if (!e) setText(value);
  };
  return (
    <span className="num-field" title={title}>
      <input
        className={`input num-input ${className ?? ''} ${err ? 'input-error' : ''}`}
        value={text}
        aria-label={title}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
      {err && <span className="num-err">{err}</span>}
    </span>
  );
}

function StateBadge({ state }: { state: 'on' | 'critical' | 'off' }) {
  if (state === 'on') return <Badge tone="ok">导通</Badge>;
  if (state === 'critical') return <Badge tone="warn">临界·等阈值 i=0</Badge>;
  return <Badge tone="muted">截止</Badge>;
}

function ResidualBadge({ value }: { value: number }) {
  return <Badge tone={value <= KCL_SCALED_TOL ? 'ok' : 'bad'}>{value.toExponential(2)}</Badge>;
}

export default function DiodePanel() {
  const [presetKey, setPresetKey] = useState<string>('canonical');
  const [model, setModel] = useState<DiodeCircuit>(() => getDiodePreset('canonical').build());
  const [selectedDiodeId, setSelectedDiodeId] = useState<string | null>('D1');
  const [paramNote, setParamNote] = useState<string | null>(null);

  // 扫源探针状态（与模型/当前判定分开）。
  const [sweep, setSweep] = useState<DiodeSweepResult | null>(null);
  const [sweepBusy, setSweepBusy] = useState(false);
  const [sweepProgress, setSweepProgress] = useState({ done: 0, total: 51 });
  const [probeIndex, setProbeIndex] = useState<number | null>(null);
  const [sweepCfg, setSweepCfg] = useState({ start: '0', end: '10', points: '51', convex: true });
  const [sweepError, setSweepError] = useState<string | null>(null);
  /** 最近一次扫源所基于的模型参数签名；与当前 model 不一致时提示图表为旧记录。 */
  const [sweepSig, setSweepSig] = useState<string | null>(null);
  const cancelRef = useRef(false);

  // 凸法对照（简单预设）。
  const [convexSol, setConvexSol] = useState<DiodeSolution | null>(null);
  const [convexBusy, setConvexBusy] = useState(false);

  const [logs, setLogs] = useState<LogEntry[]>([
    { id: 0, time: nowTime(), text: '二极管工作点页就绪：默认单管验收台（1V / 1kΩ / Vf=0.6V / rd=1kΩ），结果由精确有理枚举现场求解。', tone: 'info' },
  ]);
  const logId = useRef(1);
  const addLog = useCallback((text: string, tone: LogEntry['tone'] = 'info') => {
    const id = logId.current++;
    setLogs((ls) => [{ id, time: nowTime(), text, tone }, ...ls].slice(0, 40));
  }, []);

  const records = useMemo<DiodeOperationRecord[]>(() => buildDiodeOperationRecords(), []);
  const isLadder = presetKey === 'ladder12';
  const driverId = model.nodes.find((n) => n.kind === 'driver')?.id ?? '';

  // 状态片②：简单预设的当前导通判定（精确有理，参数变化即时重平衡）。
  const benchSolution = useMemo<DiodeSolution | null>(() => {
    if (isLadder) return null;
    try {
      return solveDiodeExact(model);
    } catch (e) {
      return null;
    }
  }, [model, isLadder]);

  // 状态片③的探针工作点：阶梯网络按“探针源值 + 当前模型参数”防抖数值重算，
  // 拖阈值后相连节点立即重新平衡；源值始终取探针点自身的 Vs。
  const [probeLive, setProbeLive] = useState<DiodeSolution | null>(null);
  const probeVs = probeIndex !== null ? sweep?.points[probeIndex]?.vs ?? null : null;
  const probeVsText = probeIndex !== null ? sweep?.points[probeIndex]?.vsRatText ?? null : null;
  useEffect(() => {
    if (!isLadder || probeVs === null) {
      setProbeLive(null);
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        setProbeLive(solveDiodeEnumNumeric(withDriverVoltage(model, driverId, String(probeVs))));
      } catch {
        setProbeLive(null);
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isLadder, probeVs, model, driverId]);

  const activeSolution: DiodeSolution | null = isLadder ? probeLive : benchSolution;
  const sweepStale = isLadder && sweep !== null && sweepSig !== null && sweepSig !== modelSignature(model);
  const selectedDiode = model.diodes.find((d) => d.id === selectedDiodeId) ?? model.diodes[0] ?? null;

  // ---------------- 预设切换 / 记录载入 ----------------

  const loadPreset = useCallback((key: string, opts?: { autoSweep?: boolean }) => {
    const def = getDiodePreset(key);
    const m = def.build();
    setPresetKey(key);
    setModel(m);
    setSelectedDiodeId(m.diodes[0]?.id ?? null);
    setSweep(null);
    setProbeIndex(null);
    setProbeLive(null);
    setConvexSol(null);
    setSweepError(null);
    setSweepSig(null);
    setParamNote(null);
    addLog(`载入预设「${def.label}」：${def.description}`, 'info');
    if (key === 'ladder12' && opts?.autoSweep !== false && def.sweep) {
      const cfg = { ...def.sweep, convex: true };
      setSweepCfg({ start: cfg.start, end: cfg.end, points: String(cfg.points), convex: true });
      void runSweepForModel(m, cfg);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addLog]);

  const loadRecord = useCallback((rec: DiodeOperationRecord) => {
    setPresetKey(rec.model.presetKey);
    setModel(rec.model);
    setSelectedDiodeId(rec.model.diodes[0]?.id ?? null);
    setSweep(null);
    setProbeIndex(null);
    setProbeLive(null);
    setConvexSol(null);
    setSweepSig(null);
    addLog(`载入操作记录「${rec.title}」的电路模型；页面电流与记录快照同源算法现场重算。`, 'ok');
  }, [addLog]);

  // ---------------- 扫源 ----------------

  const runSweepForModel = useCallback(async (m: DiodeCircuit, cfg: { start: string; end: string; points: number; convex?: boolean }) => {
    cancelRef.current = false;
    setSweepBusy(true);
    setSweepError(null);
    setSweepProgress({ done: 0, total: cfg.points });
    try {
      const res = await runDiodeSweep(m, {
        start: cfg.start,
        end: cfg.end,
        points: cfg.points,
        runConvex: cfg.convex ?? true,
        onProgress: (done, total) => setSweepProgress({ done, total }),
        isCancelled: () => cancelRef.current,
      });
      setSweep(res);
      setSweepSig(modelSignature(m));
      setProbeIndex(res.points.length > 0 ? Math.floor(res.points.length / 2) : null);
      addLog(
        `扫源${res.cancelled ? '（已取消，保留已完成点）' : '完成'}：${cfg.start}→${cfg.end}V 共 ${res.pointCount} 点；` +
        `每点实解 ${res.enumTotalCombosPerPoint} 个组合线性系统（合计 ${res.pointCount * res.enumTotalCombosPerPoint} 次）；` +
        `状态转折 ${res.transitions.length} 次；全扫最大尺度化 KCL 残差 ${res.maxScaledKcl.toExponential(2)}、` +
        `最大违规 ${res.maxViolationV.toExponential(2)} V；耗时 ${res.totalMs} ms。`,
        res.maxScaledKcl <= KCL_SCALED_TOL ? 'ok' : 'warn',
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSweepError(msg);
      addLog(`扫源失败：${msg}`, 'bad');
    } finally {
      setSweepBusy(false);
    }
  }, [addLog]);

  const startSweepFromForm = useCallback(() => {
    const points = Number(sweepCfg.points);
    if (!Number.isInteger(points) || points < 2 || points > 121) {
      setSweepError('扫源点数需为 2..121 的整数');
      return;
    }
    void runSweepForModel(model, { start: sweepCfg.start, end: sweepCfg.end, points, convex: sweepCfg.convex });
  }, [model, sweepCfg, runSweepForModel]);

  const cancelSweep = useCallback(() => {
    cancelRef.current = true;
    addLog('已请求取消扫源，将保留已完成的扫源点。', 'warn');
  }, [addLog]);

  const selectProbe = useCallback((i: number) => {
    setProbeIndex(i);
    const p = sweep?.points[i];
    if (p) addLog(`扫源探针切到第 ${i + 1}/${sweep!.points.length} 点：Vs=${p.vsRatText}V（该点全部显示值均来自此工作点）。`, 'info');
  }, [sweep, addLog]);

  // ---------------- 参数编辑 ----------------

  const commitDiodeVf = useCallback((id: string, text: string): string | null => {
    try {
      const next = updateDiodeParam(model, id, { vfText: text });
      setModel(next);
      setParamNote(`阈值已更新并重新求解相连节点（${id} Vf=${text}）`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [model]);

  const commitDiodeRd = useCallback((id: string, text: string): string | null => {
    try {
      const next = updateDiodeParam(model, id, { rdText: text });
      setModel(next);
      setParamNote(`斜率电阻已更新并重新平衡（${id} rd=${text}）`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [model]);

  const commitResistor = useCallback((id: string, text: string): string | null => {
    try {
      const next = updateResistorParam(model, id, text);
      setModel(next);
      setParamNote(`电阻已更新（${id} R=${text}Ω），工作点已重算`);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [model]);

  const commitDriver = useCallback((text: string): string | null => {
    try {
      const next = updateDriverVoltage(model, driverId, text);
      setModel(next);
      setConvexSol(null);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [model, driverId]);

  const setSourceSlider = useCallback((v: number) => {
    const text = v.toFixed(2);
    setModel((m) => updateDriverVoltage(m, driverId, text));
    setConvexSol(null);
  }, [driverId]);

  const runConvexCheck = useCallback(() => {
    setConvexBusy(true);
    window.setTimeout(() => {
      try {
        const sol = solveDiodeConvex(model);
        setConvexSol(sol);
        addLog(
          `凸势函数对照求解：${sol.workload.iterations} 次牛顿迭代、Φ 求值 ${sol.workload.objectiveEvals} 次、` +
          `能量${sol.workload.energyDecreased ? '单调下降' : '存在非下降'}；最终 KCL 残差 ${sol.maxScaledKcl.toExponential(2)}、` +
          `分段残差 ${sol.maxPiecewiseResidualA.toExponential(2)} A；收敛=${sol.converged}。`,
          sol.converged ? 'ok' : 'warn',
        );
      } catch (e) {
        addLog(`凸法求解失败：${e instanceof Error ? e.message : String(e)}`, 'bad');
      } finally {
        setConvexBusy(false);
      }
    }, 30);
  }, [model, addLog]);

  const driverNode = model.nodes.find((n) => n.kind === 'driver');
  const range = SOURCE_RANGE[presetKey] ?? { min: 0, max: 2, step: 0.01 };
  const driverNum = driverNode?.voltage ? Number(driverNode.voltage.n) / Number(driverNode.voltage.d) : 0;

  return (
    <div className="panel-scroll diode-panel">
      <Section title="分段线性二极管工作点" defaultOpen>
        <div className="pl-formula">
          每管 <b>k</b> 的 p→q 电流精确定义为
          <code>i<sub>k</sub> = max((Vp − Vq − Vf<sub>k</sub>) / rd<sub>k</sub>, 0)</code>
          ；Vf 为非负有理阈值、rd 为正有理斜率电阻，至多 12 管，不使用外部真实器件模型。
        </div>
        <p className="muted small">
          未知节点均经正电阻连到地或电位已知的驱动端，电阻电导矩阵对称正定；本模式不接浮动理想电压源。
          主求法为<b>开关组合枚举 + 精确有理线性求解 + 全不等式筛选</b>（≤2¹²=4096 组合），
          另用<b>严格凸势函数阻尼牛顿</b>交叉核对；发布门槛：尺度化 KCL 残差 ≤ 1e-9、小例电位偏差 ≤ 1e-7。
        </p>
        <div className="diode-preset-grid" role="tablist" aria-label="二极管预设电路">
          {DIODE_PRESETS.map((p) => (
            <button
              key={p.key}
              role="tab"
              aria-selected={presetKey === p.key}
              className={`btn small-btn diode-preset-btn ${presetKey === p.key ? 'primary' : 'secondary'}`}
              onClick={() => loadPreset(p.key, { autoSweep: true })}
              title={p.description}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p className="muted small diode-preset-desc">{getDiodePreset(presetKey).description}</p>
      </Section>

      <Section
        title="电路与当前工作点（点击管子追踪 KCL 贡献）"
        defaultOpen
        extra={
          isLadder ? (
            probeIndex !== null && probeVsText ? (
              <Badge tone="info">扫源探针 Vs={probeVsText}V · 第 {probeIndex + 1}/{sweep?.points.length} 点</Badge>
            ) : (
              <Badge tone="warn">阶梯网络：请运行扫源并点选探针</Badge>
            )
          ) : (
            <Badge tone="ok">精确有理枚举 · Vs={driverNode?.voltageText ?? '?'}V</Badge>
          )
        }
      >
        {!isLadder && (
          <div className="source-control">
            <div className="button-row">
              {(getDiodePreset(presetKey).sourceShortcuts ?? []).map((s) => (
                <button
                  key={s}
                  className={`btn tiny-btn ${driverNode?.voltageText === s ? 'primary' : 'ghost'}`}
                  onClick={() => {
                    const next = updateDriverVoltage(model, driverId, s);
                    setModel(next);
                    setConvexSol(null);
                    addLog(`驱动源快捷设为 ${s}V，相连节点已重新求解。`, 'info');
                  }}
                >
                  源 {s}V
                </button>
              ))}
            </div>
            <label className="source-slider-row">
              <span className="small muted">拖动源电压</span>
              <input
                type="range"
                min={range.min}
                max={range.max}
                step={range.step}
                value={Math.min(range.max, Math.max(range.min, driverNum))}
                onChange={(e) => setSourceSlider(Number(e.target.value))}
                aria-label="驱动源电压滑块"
              />
              <span className="mono small strong">{fmtNum(driverNum, 3)} V</span>
            </label>
          </div>
        )}

        <DiodeSchematic
          model={model}
          solution={activeSolution}
          selectedDiodeId={selectedDiode?.id ?? null}
          onSelectDiode={(id) => {
            setSelectedDiodeId(id);
            const d = model.diodes.find((x) => x.id === id);
            addLog(`点选二极管 ${d?.name ?? id}：下方追踪其电流对 p/q 两端 KCL 的贡献（当前工作点同源）。`, 'info');
          }}
          scroll={isLadder}
        />

        {activeSolution ? (
          <div className="diode-verdict-grid">
            <div className="verdict-cell">
              <span className="verdict-label">最大尺度化 KCL 残差</span>
              <ResidualBadge value={activeSolution.maxScaledKcl} />
            </div>
            <div className="verdict-cell">
              <span className="verdict-label">分段关系残差</span>
              <Badge tone={activeSolution.maxPiecewiseResidualA <= 1e-8 ? 'ok' : 'warn'}>
                {activeSolution.maxPiecewiseResidualA.toExponential(2)} A
              </Badge>
            </div>
            <div className="verdict-cell">
              <span className="verdict-label">不等式最大违规</span>
              <Badge tone={activeSolution.maxIneqViolationV <= 1e-7 ? 'ok' : 'warn'}>
                {activeSolution.maxIneqViolationV.toExponential(2)} V
              </Badge>
            </div>
            <div className="verdict-cell">
              <span className="verdict-label">开关组合 / 实解 / 通过</span>
              <span className="mono small">
                {activeSolution.workload.combosTotal} / {activeSolution.workload.linearSolves} / {activeSolution.workload.combosPassed}
              </span>
            </div>
            <div className="verdict-cell">
              <span className="verdict-label">导通 / 临界管数</span>
              <span className="mono small">{activeSolution.conductorCount} / {activeSolution.criticalCount}</span>
            </div>
            <div className="verdict-cell">
              <span className="verdict-label">收敛判定</span>
              <Badge tone={activeSolution.converged || activeSolution.method === 'exact-enum' ? 'ok' : 'bad'}>
                {activeSolution.method === 'exact-enum' ? '精确解（KCL 有理严格为 0）' : activeSolution.converged ? '数值收敛' : '未收敛'}
              </Badge>
            </div>
          </div>
        ) : (
          <p className="muted small">
            {isLadder ? '阶梯网络尚未选择探针点：请在下方「12 管阶梯扫源」点击运行，或点击图表/表格中的点。' : '模型校验未通过或求解失败，请检查参数。'}
          </p>
        )}
        {paramNote && <p className="param-note">✓ {paramNote}</p>}
      </Section>

      {selectedDiode && activeSolution && (
        <Section title={`点管 KCL 追踪 · ${selectedDiode.name}`} defaultOpen>
          <DiodeTrace model={model} solution={activeSolution} diodeId={selectedDiode.id} />
        </Section>
      )}

      <Section title="工作点数值表（电位 / 支路电流均来自同一解）" defaultOpen={false}>
        {activeSolution && (
          <>
            <div className="table-scroll max-h-180">
              <DataTable
                head={['节点', '类型', '电位（精确有理）', '近似值']}
                rows={activeSolution.nodes.map((n) => [
                  <span key="id" className="mono strong">{n.id}</span>,
                  <span key="k" className="small">{n.kind === 'ground' ? '地 0V' : n.kind === 'driver' ? '已知驱动' : '未知'}</span>,
                  <span key="r" className="mono small">{n.vRat ? fracString(n.vRat) : '—'}</span>,
                  <span key="n" className="mono small">{fmtVolts(n.vNum)}</span>,
                ])}
              />
            </div>
            <h4 className="subhead">支路电流（p→q 正方向；点击二极管行可追踪）</h4>
            <div className="table-scroll max-h-220">
              <DataTable
                head={['支路', '类型', 'Vp−Vq', '电流（精确 / 近似）', '判定']}
                rows={activeSolution.branches.map((b) => {
                  const cond = b.kind === 'D' ? activeSolution.conduction[b.id] : null;
                  return [
                    <button
                      key="b"
                      type="button"
                      className={`table-link ${b.kind === 'D' ? '' : 'table-link-static'}`}
                      onClick={() => b.kind === 'D' && setSelectedDiodeId(b.id)}
                    >
                      {b.name}
                    </button>,
                    <span key="k" className="small">{b.kind === 'R' ? '电阻' : '二极管'}</span>,
                    <span key="v" className="mono small">{fmtNum(b.vNum, 4)} V</span>,
                    <span key="i" className="mono small">
                      {b.iRat ? `${fracString(b.iRat)} A · ` : ''}{fmtAmps(b.iNum)}
                    </span>,
                    cond ? <StateBadge key="s" state={cond.state} /> : <span key="s" className="muted small">欧姆定律</span>,
                  ];
                })}
              />
            </div>
          </>
        )}
      </Section>

      <Section title="参数编辑（拖阈值/改阻值即时重平衡相连节点）" defaultOpen={false}>
        <div className="param-table">
          <div className="param-row param-head-row">
            <span>二极管</span><span>Vf 阈值 (V)</span><span>rd 斜率 (Ω)</span>
          </div>
          {model.diodes.map((d) => (
            <div className="param-row" key={d.id}>
              <button
                type="button"
                className={`param-name ${selectedDiodeId === d.id ? 'active' : ''}`}
                onClick={() => setSelectedDiodeId(d.id)}
                title="在示意图中高亮并追踪"
              >
                {d.id}
              </button>
              <span className="param-vf">
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.01}
                  value={Math.min(2, Math.max(0, Number(d.vf.n) / Number(d.vf.d)))}
                  onChange={(e) => commitDiodeVf(d.id, Number(e.target.value).toFixed(2))}
                  aria-label={`${d.name} 阈值滑块`}
                />
                <NumField value={d.vfText} onCommit={(t) => commitDiodeVf(d.id, t)} title={`${d.name} Vf`} />
              </span>
              <NumField value={d.rdText} onCommit={(t) => commitDiodeRd(d.id, t)} title={`${d.name} rd`} />
            </div>
          ))}
          <div className="param-row param-head-row">
            <span>电阻 / 驱动</span><span style={{ gridColumn: '2 / 4' }}>阻值 R (Ω) / 驱动电位 Vs (V)</span>
          </div>
          {model.resistors.map((r) => (
            <div className="param-row" key={r.id}>
              <span className="param-name">{r.id}</span>
              <span className="param-vf" style={{ gridColumn: '2 / 4' }}>
                <NumField value={r.rText} onCommit={(t) => commitResistor(r.id, t)} title={`${r.name} 阻值`} />
              </span>
            </div>
          ))}
          {!isLadder && driverNode && (
            <div className="param-row">
              <span className="param-name">{driverNode.id}</span>
              <span className="param-vf" style={{ gridColumn: '2 / 4' }}>
                <NumField value={driverNode.voltageText ?? '0'} onCommit={commitDriver} title="驱动端已知电位" />
              </span>
            </div>
          )}
        </div>
        <p className="muted small">
          阈值/电阻接受非负/正有理文本（支持 0.6、1/2、1e3 等）；非法输入仅在输入框内报错，不会用旧结果冒充新参数。
          阶梯网络的源电压由下方扫源探针逐点给定。
        </p>
      </Section>

      {!isLadder && (
        <Section title="严格凸势函数对照求解（能量下降证据）" defaultOpen={false}>
          <p className="muted small">
            势函数 Φ = ½VᵀG_RV − bᵀV + Σ max(Vp−Vq−Vf,0)²/(2rd)，严格凸、唯一最小点；
            它只是数值求解的势函数，不是器件储能。阻尼牛顿 + Armijo 回退保证每步能量下降，
            收敛以最终 KCL/分段残差为准，不以迭代次数判定。
          </p>
          <div className="button-row">
            <button className="btn secondary" disabled={convexBusy} onClick={runConvexCheck}>
              {convexBusy ? '凸优化求解中…' : '用凸势函数牛顿法求解当前电路'}
            </button>
          </div>
          {convexSol && activeSolution && (
            <>
              <div className="diode-verdict-grid" style={{ marginTop: 10 }}>
                <div className="verdict-cell">
                  <span className="verdict-label">牛顿迭代 / Φ 求值</span>
                  <span className="mono small">{convexSol.workload.iterations} / {convexSol.workload.objectiveEvals}</span>
                </div>
                <div className="verdict-cell">
                  <span className="verdict-label">能量单调下降</span>
                  <Badge tone={convexSol.workload.energyDecreased ? 'ok' : 'bad'}>{convexSol.workload.energyDecreased ? '是' : '否'}</Badge>
                </div>
                <div className="verdict-cell">
                  <span className="verdict-label">凸解 KCL 残差</span>
                  <ResidualBadge value={convexSol.maxScaledKcl} />
                </div>
                <div className="verdict-cell">
                  <span className="verdict-label">与精确枚举最大电位差</span>
                  <Badge tone="info">
                    {Math.max(...convexSol.nodes.map((n) => Math.abs(n.vNum - (activeSolution.nodes.find((x) => x.id === n.id)?.vNum ?? n.vNum)))).toExponential(2)} V
                  </Badge>
                </div>
              </div>
              <EnergySparkline history={convexSol.workload.energyHistory ?? []} />
              <ul className="fact-list log-list">
                {convexSol.notes.map((n, i) => <li key={i} className="small">{n}</li>)}
              </ul>
            </>
          )}
        </Section>
      )}

      {isLadder && (
        <Section title="12 管阶梯缓扫 · 运算负担与电流转折" defaultOpen>
          <div className="sweep-controls">
            <label className="sweep-field">起点 V
              <input className="input" value={sweepCfg.start} onChange={(e) => setSweepCfg((c) => ({ ...c, start: e.target.value }))} />
            </label>
            <label className="sweep-field">终点 V
              <input className="input" value={sweepCfg.end} onChange={(e) => setSweepCfg((c) => ({ ...c, end: e.target.value }))} />
            </label>
            <label className="sweep-field">点数
              <input className="input" value={sweepCfg.points} onChange={(e) => setSweepCfg((c) => ({ ...c, points: e.target.value }))} />
            </label>
            <label className="sweep-check">
              <input
                type="checkbox"
                checked={sweepCfg.convex}
                onChange={(e) => setSweepCfg((c) => ({ ...c, convex: e.target.checked }))}
              />
              每点凸法核对
            </label>
          </div>
          <div className="button-row">
            <button className="btn primary" disabled={sweepBusy} onClick={startSweepFromForm}>
              {sweepBusy ? `扫源中 ${sweepProgress.done}/${sweepProgress.total}` : '运行 12 管缓扫（每点 4096 组合）'}
            </button>
            {sweepBusy && <button className="btn danger" onClick={cancelSweep}>取消</button>}
          </div>
          {sweepBusy && (
            <div className="progress-bar" aria-label="扫源进度">
              <div style={{ width: `${(sweepProgress.done / Math.max(1, sweepProgress.total)) * 100}%` }} />
            </div>
          )}
          {sweepError && <p className="error-text small">{sweepError}</p>}
          {sweepStale && (
            <div className="stale-banner" role="status">
              电路参数在本次扫源记录之后被修改：下方图表/逐点表仍是<b>旧参数</b>的扫源快照（各点源值不变、自带记录）；
              上方电路图与 KCL 追踪的探针工作点已按<b>当前参数</b>在同一 Vs 重新平衡。
              点击「运行 12 管缓扫」可按新参数重新生成全扫记录。
            </div>
          )}

          {sweep && (
            <>
              <div className="stat-grid">
                <Stat2 label="扫源点数" value={String(sweep.pointCount)} sub={`${sweep.startText}→${sweep.endText} V`} />
                <Stat2 label="组合线性求解总数" value={String(sweep.pointCount * sweep.enumTotalCombosPerPoint)} sub={`每点 ${sweep.enumTotalCombosPerPoint} 次（全部实解）`} />
                <Stat2 label="状态转折次数" value={String(sweep.transitions.length)} sub="相邻点导通标签变化" />
                <Stat2 label="全扫最大 KCL 残差" value={sweep.maxScaledKcl.toExponential(1)} sub={`最大违规 ${sweep.maxViolationV.toExponential(1)} V`} />
                <Stat2 label="扫源核心耗时" value={`${sweep.totalMs} ms`} sub={sweep.cancelled ? '已取消（部分点）' : '含枚举/装配/筛选'} />
                <Stat2 label="凸法核对" value={sweep.convexEveryPoint ? '每点已跑' : '未启用'} sub={sweep.convexEveryPoint ? '电位差见图表/表格' : '仅枚举路径'} />
              </div>

              <h4 className="subhead">电流随源电压转折（粗蓝=源支路电流，细线=12 管电流，琥珀虚线=实际转折）</h4>
              <CurrentSweepChart result={sweep} probeIndex={probeIndex} onSelect={selectProbe} />
              <p className="muted small chart-hint">点击曲线或下方表格任意点，即把扫源探针切到该源值；示意图与追踪面板立即显示该点工作点，标题始终标注对应 Vs。</p>

              <h4 className="subhead">逐点运算负担（柱=通过不等式的组合数；绿线=凸牛顿迭代数）</h4>
              <WorkloadChart result={sweep} />

              <h4 className="subhead">电流转折记录</h4>
              <div className="transition-chips">
                {sweep.transitions.length === 0 && <span className="muted small">本次扫描未检测到导通标签变化。</span>}
                {sweep.transitions.map((t, i) => (
                  <button
                    key={`${t.index}-${t.diodeId}-${i}`}
                    type="button"
                    className="chip chip-warn transition-chip"
                    onClick={() => setProbeIndex(t.index)}
                    title={`跳到 Vs=${t.vsText}V 探针点`}
                  >
                    {t.vsText}V · {t.diodeId} {stateShort(t.from)}→{stateShort(t.to)}
                  </button>
                ))}
              </div>

              <h4 className="subhead">扫源逐点记录（点击行设为探针）</h4>
              <div className="table-scroll max-h-260">
                <DataTable
                  head={['点', 'Vs (V)', '导通', '通过组合', '最大违规(V)', 'KCL 尺度残差', '源电流(mA)', '凸迭代']}
                  rows={sweep.points.map((p) => {
                    const rs = sweep.model.resistors.find((r) => r.p === sweep.driverId || r.q === sweep.driverId);
                    const srcI = rs ? p.solution.branches.find((b) => b.id === rs.id)?.iNum ?? 0 : 0;
                    return [
                      <button key="i" type="button" className={`table-link ${probeIndex === p.index ? 'table-link-active' : ''}`} onClick={() => setProbeIndex(p.index)}>
                        {p.index + 1}
                      </button>,
                      <span key="v" className="mono small">{p.vsRatText}</span>,
                      <span key="c" className="mono small">{p.solution.conductorCount}</span>,
                      <span key="pa" className="mono small">{p.solution.workload.combosPassed}</span>,
                      <span key="vi" className="mono small">{p.solution.maxIneqViolationV.toExponential(1)}</span>,
                      <span key="k" className={`mono small ${p.solution.maxScaledKcl <= KCL_SCALED_TOL ? 'ok-text' : 'bad-text'}`}>{p.solution.maxScaledKcl.toExponential(1)}</span>,
                      <span key="i2" className="mono small">{fmtNum(srcI * 1000, 3)}</span>,
                      <span key="cv" className="mono small">{p.convexWorkload?.iterations ?? '—'}</span>,
                    ];
                  })}
                />
              </div>
            </>
          )}
        </Section>
      )}

      <Section title="规定操作记录：反向管 / 阈值相等 / 两管串联" defaultOpen>
        <div className="record-list">
          {records.map((rec) => (
            <details key={rec.key} className="diode-record">
              <summary>
                <span className="record-title">{rec.title}</span>
                <span className="record-load">
                  <button
                    type="button"
                    className="btn tiny-btn secondary"
                    onClick={(e) => {
                      e.preventDefault();
                      loadRecord(rec);
                    }}
                  >
                    载入工作台
                  </button>
                </span>
              </summary>
              <p className="small muted">{rec.scenario}</p>
              <div className="highlight-grid">
                {rec.highlights.map((h, i) => (
                  <div className="highlight-cell" key={i}>
                    <span className="highlight-label">{h.label}</span>
                    <Badge tone={h.tone}>{h.value}</Badge>
                  </div>
                ))}
              </div>
              {rec.extraSolution && (
                <p className="small">
                  <b>{rec.extraSolution.label}：</b>
                  V_N={rec.extraSolution.solution.nodes.find((n) => n.id === 'N1')?.vRat
                    ? fracString(rec.extraSolution.solution.nodes.find((n) => n.id === 'N1')!.vRat!)
                    : '—'} V，
                  DA={fmtAmps(rec.extraSolution.solution.conduction.DA.currentNum)}、
                  DB={fmtAmps(rec.extraSolution.solution.conduction.DB.currentNum)}。
                </p>
              )}
              <ol className="fact-list log-list record-log">
                {rec.logLines.map((line, i) => <li key={i} className="small">{line}</li>)}
              </ol>
            </details>
          ))}
        </div>
      </Section>

      <Section title="本页操作日志" defaultOpen={false}>
        <ul className="fact-list log-list action-log">
          {logs.map((l) => (
            <li key={l.id} className={`small log-${l.tone}`}>
              <span className="log-time mono">{l.time}</span> {l.text}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function stateShort(s: DiodeStateLabel): string {
  return s === 'on' ? '通' : s === 'critical' ? '临界' : '断';
}

function Stat2({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-cell">
      <div className="stat-label">{label}</div>
      <div className="stat-value mono">{value}</div>
      {sub && <div className="stat-sub small muted">{sub}</div>}
    </div>
  );
}

/** 选中二极管在 p/q 两端的 KCL 贡献明细（高亮本管条目）。 */
function DiodeTrace({ model, solution, diodeId }: { model: DiodeCircuit; solution: DiodeSolution; diodeId: string }) {
  const d = model.diodes.find((x) => x.id === diodeId);
  const cond = solution.conduction[diodeId];
  if (!d || !cond) return null;
  const endpoints = [d.p, d.q];
  return (
    <div className="trace-box">
      <div className="trace-def">
        <span className="mono small">
          {d.id}：Vf={d.vfText}V，rd={d.rdText}Ω；Δ=Vp−Vq={fmtNum(cond.deltaNum, 5)}V
          （精确 {cond.deltaRat ? fracString(cond.deltaRat) : '—'} V）；
          i=max((Δ−Vf)/rd,0)=<b>{fmtAmps(cond.currentNum)}</b>
          （精确 {cond.currentRat ? `${fracString(cond.currentRat)} A` : '—'}）。
        </span>
        <StateBadge state={cond.state} />
      </div>
      {endpoints.map((nodeId) => {
        const row = solution.kcl.find((k) => k.nodeId === nodeId);
        if (!row) return null;
        const isP = d.p === nodeId;
        return (
          <div className="trace-node" key={nodeId}>
            <div className="trace-node-head">
              <b>{nodeId}</b>
              <span className="small muted">{row.label}</span>
              <span className="mono small">V={fmtNum(row.vNum, 5)} V{row.vRat ? `（${fracString(row.vRat)}）` : ''}</span>
              {row.isReference && <Badge tone="info">参考/驱动端</Badge>}
            </div>
            <div className="trace-items">
              {row.items.map((it) => (
                <span
                  key={it.branchId}
                  className={`trace-item ${it.branchId === diodeId ? 'trace-item-selected' : ''}`}
                  title={`${it.name}：离开 ${nodeId} 电流 ${it.outNum.toExponential(3)} A`}
                >
                  {it.branchId}{it.branchId === diodeId ? ' ★本管' : ''}：
                  {it.dir === 1 ? 'p→q' : 'q→p'} 方向，对本节点流出 <b>{fmtAmps(it.outNum)}</b>
                </span>
              ))}
            </div>
            <div className="trace-residual">
              {row.isReference ? (
                <>
                  参考端（{row.kind === 'ground' ? '地' : '已知驱动'}）净电流（由参考网络/驱动源承担，不是 KCL 违例）：
                  <span className="mono">{row.residualNum.toExponential(3)} A</span>
                  <Badge tone="info">参考端电流</Badge>
                  {row.residualRat && <span className="mono small muted">（精确 {fracString(row.residualRat)} A）</span>}
                </>
              ) : (
                <>
                  该未知节点流出电流之和（KCL 残差）：
                  <span className="mono">{row.residualNum.toExponential(3)} A</span>
                  ；尺度化残差 <ResidualBadge value={row.scaled} />
                  {row.residualRat && <span className="mono small muted">（有理残差 {fracString(row.residualRat)}）</span>}
                </>
              )}
            </div>
            <p className="small muted trace-role">
              {isP
                ? `本管 p 端：电流正方向 p→q 即离开 ${nodeId}，贡献 +${fmtAmps(cond.currentNum)} 到该节点 KCL 流出和。`
                : `本管 q 端：电流从 p 流入 q，对 ${nodeId} 的“流出”贡献为 −${fmtAmps(cond.currentNum)}（即流入）。`}
            </p>
          </div>
        );
      })}
    </div>
  );
}
