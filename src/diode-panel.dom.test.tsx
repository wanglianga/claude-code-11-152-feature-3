// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import 'fake-indexeddb/auto';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import DiodePanel from './panels/DiodePanel';
import App from './App';

const roots: Root[] = [];
let containers: HTMLDivElement[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) {
    try {
      act(() => r.unmount());
    } catch {
      // 卸载期间的异步更新可忽略
    }
  }
  for (const c of containers.splice(0)) c.remove();
});

async function mountPanel(): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  containers.push(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(<DiodePanel />);
  });
  return container;
}

async function waitFor(pred: () => boolean, timeout = 30000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`等待超时: ${label}`);
}

function scopedButton(container: HTMLElement, text: string): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`容器内找不到按钮: ${text}`);
  return btn;
}

describe('二极管工作点页 DOM 集成', () => {
  it('默认单管案显示 0.8V/0.2mA 精确值；快捷源切换截止与等阈值标签', async () => {
    const container = await mountPanel();

    await waitFor(() => container.textContent?.includes('1/5000') ?? false, 5000, '精确电流 1/5000');
    expect(container.textContent).toContain('4/5');
    expect(container.textContent).toContain('0.2 mA');
    expect(container.textContent).toContain('点管 KCL 追踪 · D1');
    expect(container.textContent).toContain('本管 p 端');

    await act(async () => {
      scopedButton(container, '源 0.5V').click();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() => container.textContent?.includes('1/2') ?? false, 5000, '0.5V 截止 N=1/2');
    expect(container.textContent).toContain('截止');

    await act(async () => {
      scopedButton(container, '源 0.6V').click();
      await new Promise((r) => setTimeout(r, 60));
    });
    await waitFor(() => container.textContent?.includes('临界·等阈值 i=0') ?? false, 5000, '等阈值临界徽标');
    expect(container.textContent).toContain('3/5');
    expect(container.textContent).toMatch(/2 \/ 2 \/ 2/);
  }, 30000);

  it('载入 12 管阶梯并自动扫源：记录 208896 次组合求解、转折与探针切换', async () => {
    const container = await mountPanel();
    await waitFor(() => container.textContent?.includes('1/5000') ?? false, 5000, '面板初始渲染');

    await act(async () => {
      scopedButton(container, '12 管阶梯扫源').click();
      await new Promise((r) => setTimeout(r, 100));
    });
    await waitFor(() => container.textContent?.includes('208896') ?? false, 90000, '扫源总求解数 208896（51×4096）');
    await waitFor(() => container.textContent?.includes('电流转折记录') ?? false, 5000, '转折记录区');
    const text = container.textContent ?? '';
    expect(text).toContain('D1');
    expect(text).toContain('→通');
    await waitFor(() => container.textContent?.includes('扫源探针 Vs=') ?? false, 5000, '探针徽标');
    expect(container.textContent).toContain('KCL 尺度残差');

    const chip = [...container.querySelectorAll('button.chip')].find((b) =>
      (b.textContent ?? '').includes('D1'),
    ) as HTMLButtonElement | undefined;
    expect(chip).toBeTruthy();
    const before = container.textContent?.match(/扫源探针 Vs=([0-9./]+)V/)?.[1] ?? '';
    await act(async () => {
      chip!.click();
      await new Promise((r) => setTimeout(r, 250)); // 等待防抖探针重算
    });
    const after = container.textContent?.match(/扫源探针 Vs=([0-9./]+)V/)?.[1] ?? '';
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  }, 120000);

  it('三条操作记录完整渲染，载入串联记录后显示 69/25 精确工作点', async () => {
    const container = await mountPanel();
    await waitFor(() => container.textContent?.includes('操作记录①') ?? false, 8000, '操作记录');
    expect(container.textContent).toContain('操作记录②：阈值相等');
    expect(container.textContent).toContain('操作记录③：两管串联');
    expect(container.textContent).toContain('等价开关标签');

    // 在“两管串联”记录卡片内点击“载入工作台”（限定到该 details）。
    const seriesCard = [...container.querySelectorAll('details.diode-record')].find((d) =>
      d.textContent?.includes('操作记录③'),
    ) as HTMLDetailsElement;
    const loadBtn = seriesCard.querySelector('button') as HTMLButtonElement;
    expect(loadBtn.textContent).toContain('载入工作台');
    await act(async () => {
      loadBtn.click();
      await new Promise((r) => setTimeout(r, 80));
    });
    await waitFor(() => container.textContent?.includes('69/25') ?? false, 8000, '串联 N1=69/25');
    expect(container.textContent).toContain('23/25');
    expect(container.textContent).toContain('本管 p 端');
  }, 30000);

  it('真实 App 外壳中点击「二极管工作点」标签可进入本页并看到精确结果', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(<App />);
    });
    // 默认在求解报告页；切换到二极管标签。
    await act(async () => {
      scopedButton(container, '二极管工作点').click();
      await new Promise((r) => setTimeout(r, 80));
    });
    await waitFor(() => container.textContent?.includes('1/5000') ?? false, 8000, 'App 内二极管页精确电流');
    expect(container.textContent).toContain('分段线性二极管工作点');
    expect(container.textContent).toContain('4/5');
  }, 30000);
});
