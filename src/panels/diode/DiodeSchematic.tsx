/**
 * 二极管工作点页的交互式 SVG 电路示意图：
 * 节点坐标只用于渲染与命中，电气连通/求解全部来自 diode.ts 模型。
 * 点击二极管可选中；选中后高亮其 p/q 两端节点，并在端点标出该管电流
 * 对两端 KCL 的流出贡献（全部数字来自同一个 DiodeSolution）。
 */
import type { DiodeCircuit, DiodeSolution, DiodeDevice } from '../../core/diode';
import { fmtAmps } from '../../core/diode';

const DIODE_COLOR: Record<string, string> = {
  on: '#15803d',
  critical: '#b45309',
  off: '#64748b',
};
const DIODE_FILL: Record<string, string> = {
  on: '#dcfce7',
  critical: '#fef3c7',
  off: '#f8fafc',
};

function rdShort(rdText: string): string {
  const n = Number(rdText);
  return Number.isFinite(n) && n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : rdText;
}

function diodeShortLabel(d: DiodeDevice): string {
  return `${d.id} Vf=${d.vfText}V/rd=${rdShort(d.rdText)}`;
}

interface Pt {
  x: number;
  y: number;
}

function nodePos(model: DiodeCircuit, id: string): Pt {
  const n = model.nodes.find((x) => x.id === id);
  return { x: n?.x ?? 0, y: n?.y ?? 0 };
}

function GroundGlyph({ x, y, label }: { x: number; y: number; label?: string }) {
  return (
    <g transform={`translate(${x},${y})`} style={{ pointerEvents: 'none' }}>
      <line x1={0} y1={0} x2={0} y2={8} stroke="#1f2937" strokeWidth={2.5} />
      <line x1={-11} y1={9} x2={11} y2={9} stroke="#1f2937" strokeWidth={3} strokeLinecap="round" />
      <line x1={-7} y1={16} x2={7} y2={16} stroke="#1f2937" strokeWidth={3} strokeLinecap="round" />
      <line x1={-3} y1={23} x2={3} y2={23} stroke="#1f2937" strokeWidth={3} strokeLinecap="round" />
      {label && (
        <text x={0} y={38} textAnchor="middle" fontSize={10} fill="#64748b" fontWeight={600}>
          {label}
        </text>
      )}
    </g>
  );
}

function DriverGlyph({ x, y, voltageText, id }: { x: number; y: number; voltageText: string; id: string }) {
  return (
    <g transform={`translate(${x},${y})`} style={{ pointerEvents: 'none' }}>
      <circle r={15} fill="#e0f2fe" stroke="#0369a1" strokeWidth={2.2} />
      <text x={0} y={4.5} textAnchor="middle" fontSize={13} fontWeight={800} fill="#075985" fontFamily="ui-monospace, monospace">
        V
      </text>
      <text x={0} y={-22} textAnchor="middle" fontSize={11.5} fontWeight={800} fill="#0c4a6e" fontFamily="ui-monospace, monospace">
        {voltageText} V 已知
      </text>
      <title>{`驱动端 ${id}：电位相对地已知`}</title>
    </g>
  );
}

/** 沿 p→q 方向的二极管符号（局部 +x 即 p→q），可点击选中。 */
function DiodeGlyph({
  d,
  a,
  b,
  state,
  currentText,
  selected,
  onSelect,
  showCurrent,
}: {
  d: DiodeDevice;
  a: Pt;
  b: Pt;
  state: 'on' | 'critical' | 'off';
  currentText: string;
  selected: boolean;
  onSelect: (id: string) => void;
  showCurrent: boolean;
}) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const color = DIODE_COLOR[state];
  const fill = DIODE_FILL[state];
  const vertical = Math.abs(dx) < Math.abs(dy);
  // 标签位置按方向自动摆放（名称用短标签，完整参数在表格/追踪面板）。
  const lx = vertical ? mx + 26 : mx;
  const ly = vertical ? my - 4 : my - 20;
  const anchor: 'start' | 'middle' = vertical ? 'start' : 'middle';

  return (
    <g>
      {/* 引线（端点到符号体） */}
      <line x1={a.x} y1={a.y} x2={mx - ux * 15} y2={my - uy * 15} stroke="#334155" strokeWidth={2.4} />
      <line x1={mx + ux * 13} y1={my + uy * 13} x2={b.x} y2={b.y} stroke="#334155" strokeWidth={2.4} />
      <g
        transform={`translate(${mx},${my}) rotate(${angle})`}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(d.id);
        }}
        style={{ cursor: 'pointer' }}
      >
        {selected && (
          <rect x={-27} y={-21} width={54} height={42} rx={9} fill="none" stroke="#0284c7" strokeWidth={1.8} strokeDasharray="5 4" />
        )}
        {/* 加大命中区域 */}
        <rect x={-26} y={-20} width={52} height={40} fill="transparent" />
        <polygon points="-12,-11 -12,11 9,0" fill={fill} stroke={color} strokeWidth={2.4} strokeLinejoin="round" />
        <line x1={11} y1={-12} x2={11} y2={12} stroke={color} strokeWidth={2.8} strokeLinecap="round" />
        {state === 'on' && <circle cx={-2} cy={0} r={2.4} fill={color} />}
        <title>{`${d.name}：${currentText}（点击追踪两端 KCL 贡献）`}</title>
      </g>
      {/* 名称/参数标签（保持水平） */}
      <text x={lx} y={ly} textAnchor={anchor} fontSize={10.5} fontWeight={700} fill="#0f172a"
        stroke="#ffffff" strokeWidth={3.2} paintOrder="stroke" style={{ pointerEvents: 'none' }}>
        {diodeShortLabel(d)}
      </text>
      <text x={lx} y={ly + 13} textAnchor={anchor} fontSize={10} fontWeight={800}
        fill={color} fontFamily="ui-monospace, monospace" stroke="#ffffff" strokeWidth={3} paintOrder="stroke"
        style={{ pointerEvents: 'none' }}>
        {showCurrent ? `i=${currentText}` : state === 'critical' ? '临界 i=0' : state === 'on' ? '导通' : '截止'}
      </text>
    </g>
  );
}

export interface DiodeSchematicProps {
  model: DiodeCircuit;
  solution: DiodeSolution | null;
  selectedDiodeId: string | null;
  onSelectDiode: (id: string) => void;
  /** 阶梯等大图使用固定内部分辨率 + 滚动容器。 */
  scroll?: boolean;
}

export default function DiodeSchematic({ model, solution, selectedDiodeId, onSelectDiode, scroll }: DiodeSchematicProps) {
  const posOf = (id: string) => nodePos(model, id);
  const allPts = model.nodes.map((n) => ({ x: n.x ?? 0, y: n.y ?? 0 }));
  const minX = Math.min(...allPts.map((p) => p.x)) - 70;
  const maxX = Math.max(...allPts.map((p) => p.x)) + 70;
  const minY = Math.min(...allPts.map((p) => p.y)) - 46;
  const maxY = Math.max(...allPts.map((p) => p.y)) + 52;
  const vbW = Math.max(360, maxX - minX);
  const vbH = Math.max(260, maxY - minY);
  const viewBox = `${minX} ${minY} ${vbW} ${vbH}`;

  const selectedDiode = model.diodes.find((d) => d.id === selectedDiodeId) ?? null;
  const selCond = selectedDiode ? solution?.conduction[selectedDiode.id] : undefined;

  return (
    <div className={scroll ? 'diode-svg-scroll' : 'diode-svg-wrap'}>
      <svg
        viewBox={viewBox}
        width={scroll ? vbW : '100%'}
        height={scroll ? vbH : 'auto'}
        className="diode-svg"
        role="img"
        aria-label={`${model.name} 电路示意图`}
      >
        {/* 电阻支路 */}
        {model.resistors.map((r) => {
          const a = posOf(r.p);
          const b = posOf(r.q);
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const ux = dx / len;
          const uy = dy / len;
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          const short = len < 60;
          return (
            <g key={r.id}>
              <line x1={a.x} y1={a.y} x2={mx - ux * 22} y2={my - uy * 22} stroke="#334155" strokeWidth={2.4} />
              <line x1={mx + ux * 22} y1={my + uy * 22} x2={b.x} y2={b.y} stroke="#334155" strokeWidth={2.4} />
              <g transform={`translate(${mx},${my}) rotate(${angle})`} style={{ pointerEvents: 'none' }}>
                <rect x={-22} y={-8.5} width={44} height={17} rx={3.5} fill="#ffffff" stroke="#1d4ed8" strokeWidth={2.2} />
                <text x={0} y={3.6} textAnchor="middle" fontSize={10} fontWeight={800} fill="#1d4ed8" fontFamily="ui-monospace, monospace">
                  {rdShort(r.rText)}
                </text>
                {!short && (
                  <g transform={`rotate(${-angle})`}>
                    <text x={0} y={-13} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#334155"
                      stroke="#ffffff" strokeWidth={3} paintOrder="stroke">
                      {r.name.replace(/^R[_a-zA-Z0-9]*\s*/, '').replace(/Ω$/, '')}
                    </text>
                  </g>
                )}
              </g>
            </g>
          );
        })}

        {/* 二极管支路 */}
        {model.diodes.map((d) => {
          const cond = solution?.conduction[d.id];
          const state = cond?.state ?? 'off';
          return (
            <DiodeGlyph
              key={d.id}
              d={d}
              a={posOf(d.p)}
              b={posOf(d.q)}
              state={state}
              currentText={cond ? fmtAmps(cond.currentNum) : '—'}
              selected={d.id === selectedDiodeId}
              onSelect={onSelectDiode}
              showCurrent={model.diodes.length <= 4 || d.id === selectedDiodeId}
            />
          );
        })}

        {/* 节点与参考符号 */}
        {model.nodes.map((n) => {
          const p = posOf(n.id);
          if (n.kind === 'ground') {
            return <GroundGlyph key={n.id} x={p.x} y={p.y} label={n.id.startsWith('G') && n.id.length <= 3 ? n.id : undefined} />;
          }
          if (n.kind === 'driver') {
            return <DriverGlyph key={n.id} x={p.x} y={p.y} voltageText={n.voltageText ?? '?'} id={n.id} />;
          }
          const isSelEnd = selectedDiode && (selectedDiode.p === n.id || selectedDiode.q === n.id);
          return (
            <g key={n.id} style={{ pointerEvents: 'none' }}>
              {isSelEnd && <circle cx={p.x} cy={p.y} r={11} fill="none" stroke="#0284c7" strokeWidth={2} strokeDasharray="4 3" />}
              <circle cx={p.x} cy={p.y} r={5.5} fill="#0f172a" stroke="#ffffff" strokeWidth={1.6} />
              <text x={p.x - 9} y={p.y + 4} textAnchor="end" fontSize={11} fontWeight={800} fill="#0f172a"
                stroke="#ffffff" strokeWidth={3.2} paintOrder="stroke">
                {n.id}
              </text>
              <title>{n.label}</title>
            </g>
          );
        })}

        {/* 选中管对两端 KCL 的流出贡献徽章 */}
        {selectedDiode && selCond && solution && (
          <>
            {([
              { nodeId: selectedDiode.p, out: selCond.currentNum, role: 'p（正端）' },
              { nodeId: selectedDiode.q, out: -selCond.currentNum, role: 'q（负端）' },
            ] as const).map((c) => {
              const p = posOf(c.nodeId);
              const txt = `${selectedDiode.name.split(' ')[0]} 对 ${c.nodeId} KCL 流出 ${fmtAmps(c.out)}`;
              const w = txt.length * 6.4 + 14;
              const by = c.role.startsWith('p') ? p.y - 30 : p.y + 44;
              return (
                <g key={c.nodeId} transform={`translate(${p.x},${by})`} style={{ pointerEvents: 'none' }}>
                  <rect x={-w / 2} y={-13} width={w} height={20} rx={6} fill="#0c4a6e" opacity={0.92} />
                  <text x={0} y={1.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" fontFamily="ui-monospace, monospace">
                    {txt}
                  </text>
                </g>
              );
            })}
          </>
        )}
      </svg>
    </div>
  );
}
