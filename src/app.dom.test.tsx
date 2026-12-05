// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import 'fake-indexeddb/auto';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import App from './App';

async function waitFor(pred: () => boolean, timeout = 15000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`等待超时: ${label}`);
}

function clickButtonByText(text: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮: ${text}`);
  return btn;
}

describe('App 浏览器 DOM 集成（jsdom + IndexedDB）', () => {
  it('启动应用 → 实验簿播种并现场对照四案 → 运行 64 节点基准', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      createRoot(container).render(<App />);
    });

    // 默认在“求解报告”页，基础样例已求解：1/200 A（5mA）出现在表格。
    await waitFor(() => container.textContent?.includes('逐节点 KCL') ?? false, 5000, '求解页渲染');
    expect(container.textContent).toContain('1/200');

    // 切换到实验簿：Provider 挂载后自动 seedBuiltinCases 写入 IndexedDB。
    await act(async () => {
      clickButtonByText('实验簿').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    await waitFor(() => container.textContent?.includes('交叉无结点') ?? false, 10000, '内置案例播种');
    // 对照卡片现场求解（非预填）：交叉案 5V/10V，加结点案 15/2 V。
    await waitFor(() => container.textContent?.includes('15/2') ?? false, 10000, '交叉加结点对照求解');
    expect(container.textContent).toContain('期望 5');
    expect(container.textContent).toContain('期望 10');
    expect(container.textContent).toContain('多解·1参数');
    expect(container.textContent).toContain('不相容');
    // 矛盾案点名冲突源（标题/诊断中的源名）
    expect(container.textContent).toContain('电动势不一致');
    expect(container.textContent).toContain('V2 5V');

    // 切到基准页并通过 UI 运行 64 节点基准。
    await act(async () => {
      clickButtonByText('64节点基准').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    await act(async () => {
      clickButtonByText('运行 64 节点基准').click();
    });
    await waitFor(
      () => container.textContent?.includes('回流源电流与 MNA 一致 64/64') ?? false,
      20000,
      '64 节点基准完成',
    );
    expect(container.textContent).toContain('128');
    expect(container.textContent).toContain('KCL 64 + 约束 64');

    // 切回检查页，探针空状态可见。
    await act(async () => {
      clickButtonByText('检查/探针').click();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(container.textContent).toContain('尚无探针');
  }, 60000);
});
