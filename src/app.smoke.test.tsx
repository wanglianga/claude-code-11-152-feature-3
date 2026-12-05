import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import App from './App';
import { WorkbenchProvider } from './state/Workbench';
import CircuitCanvas from './canvas/CircuitCanvas';
import InspectorPanel from './panels/InspectorPanel';
import SolvePanel from './panels/SolvePanel';
import NotebookPanel from './panels/NotebookPanel';
import BenchmarkPanel from './panels/BenchmarkPanel';
import DiodePanel from './panels/DiodePanel';

/**
 * 不依赖浏览器的渲染冒烟：把整棵 React 树（含 SVG 画布与四个面板）
 * 服务端渲染一遍，任何渲染期异常都会让测试失败。
 * 交互逻辑由 core 单测与手工/构建验证覆盖。
 */
describe('React 工作台渲染冒烟', () => {
  it('App 外壳 + 默认求解页（基础分压样例）完整渲染', () => {
    const html = renderToString(<App />);
    expect(html).toContain('直流电路工作台');
    expect(html).toContain('选择/拖动');
    expect(html).toContain('实验簿');
    expect(html).toContain('64节点基准');
    // 默认草稿是基础分压样例，求解报告应出现 10V / 5V 精确结果
    expect(html).toContain('节点电位');
    expect(html).toContain('逐节点 KCL');
    expect(html).toContain('10');
    expect(html).toContain('1/200'); // 5mA = 1/200 A
  });

  it('SVG 画布渲染元件、导线与交叉/探针层', () => {
    const html = renderToString(
      <WorkbenchProvider>
        <CircuitCanvas />
      </WorkbenchProvider>,
    );
    expect(html).toContain('<svg');
    expect(html).toContain('V1');
    expect(html).toContain('R1');
    expect(html).toContain('W_V1q');
  });

  it('五个右侧面板均可渲染（含空状态；二极管页含精确验收值）', () => {
    for (const Panel of [InspectorPanel, SolvePanel, NotebookPanel, BenchmarkPanel, DiodePanel]) {
      const html = renderToString(
        <WorkbenchProvider>
          <Panel />
        </WorkbenchProvider>,
      );
      expect(html.length).toBeGreaterThan(200);
    }
    const diode = renderToString(
      <WorkbenchProvider>
        <DiodePanel />
      </WorkbenchProvider>,
    );
    expect(diode).toContain('分段线性二极管工作点');
    expect(diode).toContain('4/5'); // 单管验收例节点精确电位 0.8V
    expect(diode).toContain('1/5000'); // 管电流精确值 0.2mA
    expect(diode).toContain('12 管阶梯扫源'); // 预设按钮名（扫源区在切到该预设后渲染）
    expect(diode).toContain('操作记录①');
    const nb = renderToString(
      <WorkbenchProvider>
        <NotebookPanel />
      </WorkbenchProvider>,
    );
    expect(nb).toContain('保存当前电路到实验簿');
    const bm = renderToString(
      <WorkbenchProvider>
        <BenchmarkPanel />
      </WorkbenchProvider>,
    );
    expect(bm).toContain('64 节点电压源树');
  });
});
