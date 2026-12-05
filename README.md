# 直流电路工作台（DC Circuit Workbench）

React + SVG 电路画布 × TypeScript 精确有理数求解核心 × IndexedDB 实验簿。

针对“把画面上交叉的两根线误当接通”的教学场景：导线**只在端点或明确结点连接**，普通几何交叉永不接通；
所有电压/电流/功率都在 **BigInt 精确分数**上求解，结果分为**唯一解 / 相容多解（含自由参数）/ 不相容**三类，
探针显式区分确定量与含自由参数的量，绝不把自由项擅自置 0 冒充唯一。

> 纯前端应用（无后端、无登录），交付物含可一键启动的 Dockerfile / Compose。
> 本项目为“前端/全栈”类型，按任务约束不要求 Swagger/OpenAPI。

---

## 1. 功能一览

| 需求 | 实现 |
| --- | --- |
| React + SVG 电路画布 | `src/canvas/CircuitCanvas.tsx`：元件符号、折线导线、显式结点、接地符号、缩放/平移、拖动 |
| 元件范围 | 正有理电阻 `R`、独立电流源 `I`、理想电压源 `V`；至少一个明确接地节点 `GND` |
| 方向约定 | 端点 `p→q` 为元件正方向：电阻 `i=(Vp−Vq)/R`；电流源指定同向 `I`；电压源约束 `Vp−Vq=E` 并求同向未知电流 |
| KCL | 每个非地节点“出流和 = 0”，求解页逐节点展示方程、逐项电流与精确残差 |
| 接线规则 | 导线端点吸附到连接点（元件端子/显式结点/接地端口）；拐点仅为渲染；几何交叉只画橙色警告标记，**不回写连接** |
| 画布操作 | 放置元件/结点/接地、画折线导线、选择、拖动图形（坐标变化不改变连接身份）、改数值/旋转、Delete 删除、撤销/重做、滚轮缩放、适应视图、节点电位标签 |
| 测量 | 探针固定到连接身份，点端子/结点/导线测节点电位；点元件查看支路电压、同向电流、吸收功率 |
| 三类解 | 精确 RREF：唯一 / 相容多解（自由参数式）/ 不相容（0=非零行） |
| 自由参数 | 浮动连通域公共电位、并联同压源电流分配自由度都命名为 `t0…`，探针与表格显示符号式；可输入精确赋值做“标注明确的预览” |
| 冲突诊断 | 不等电动势并联源、电压源回路 KVL 矛盾、源两端被短接，均点名具体源与残差（如 12V vs 5V，Δ=7V） |
| 64 节点基准 | 一键生成 64 节点电压源树连地 + 每节点对地电阻（128 元件 / 128 结点 / 320 导线），记录未知数、分数消元工作量、64 个源电流的树回流并与 MNA 逐项对照 |
| 实验簿 | IndexedDB 保存草稿的连接身份与精确数值；内置「交叉无结点 / 交叉加结点对照 / 浮支路 / 重复同压源 / 矛盾源」案例，对照页全部**现场求解**，无预填测量值 |
| 草稿/网表分离 | `CircuitDraft`（画布编辑态，含坐标）→ `buildNetlist`（身份并查集快照）→ `solveNetlist`；删导线后下次求解立即重建连通分量 |
| 探针断连 | 探针目标（稳定 PortRef）随元件/结点删除而失效时，卡片与画布明确显示“探针断开”，不按屏幕位置改接别处 |

---

## 2. 技术栈

- React 18 + TypeScript 5（strict，`noUnusedLocals`）+ Vite 5
- 纯 SVG 手绘电路符号与交互（无第三方图形库）
- 求解核心零依赖：`BigInt` 归一化分数 + 高斯-若尔当消元（RREF）
- IndexedDB（原生封装，无额外依赖）；测试 Vitest + fake-indexeddb + jsdom + react-dom/server
- 部署：多阶段 Docker（node:22-alpine 构建 → nginx:1.27-alpine 托管）

运行时版本（任务容器已预装，直接使用）：Node 22.14.0、npm 10.9.2；Python/Java/Go/PostgreSQL/Redis 本项目不需要。

---

## 3. 目录结构

```
/workspace/152
├── Dockerfile            # 多阶段构建（node 构建 + nginx 托管）
├── docker-compose.yml     # 一键启动，宿主 8080 → 容器 80
├── nginx.conf             # SPA 回退 + 静态缓存 + gzip
├── .dockerignore
├── package.json / tsconfig.json / vite.config.ts / index.html
├── reports/               # `npm run benchmark` 生成的基准报告（JSON + Markdown）
└── src
    ├── main.tsx / App.tsx / styles.css
    ├── core/
    │   ├── rational.ts    # 精确有理数（解析小数/分数/科学计数法，BigInt gcd 归一）
    │   ├── types.ts      # CircuitDraft / PortRef / Wire / Probe 等身份模型
    │   ├── geometry.ts    # 端口坐标、折线、线段相交、交叉检测、命中测试、取景边界
    │   ├── netlist.ts    # 草稿→网表：并查集连通、接地合并、交叉身份判定、冲突输入校验
    │   ├── linsolve.ts   # 精确 RREF 求解 + 三类判定 + 消元工作量统计
    │   ├── solver.ts     # MNA 装配、参数化结果、电流/功率多项式、KCL、电压冲突诊断、赋值评估
    │   ├── samples.ts     # 基础分压 + 5 个内置对照案例 + 64 节点树生成器
    │   ├── benchmark.ts  # 64 节点基准 + 树回流回收 + Markdown 报告
    │   └── format.ts     # 精确分数/十进制辅助展示
    ├── db/notebook.ts    # IndexedDB：实验与基准记录 CRUD、内置案例播种
    ├── state/Workbench.tsx # 全局状态、撤销重做、求解 memo、实验簿/基准动作
    ├── canvas/
    │   ├── CircuitCanvas.tsx # SVG 画布与全部指针交互/缩放平移
    │   └── Symbols.tsx       # R/I/V/接地/结点/探针图元
    ├── panels/           # InspectorPanel（检查/探针）、SolvePanel（报告）、NotebookPanel、BenchmarkPanel
    ├── components/ui.tsx # Section/Badge/表格/精确值与表达式视图
    └── *.test.ts(x)      # 40 个测试：核心求解/连通/基准 + IndexedDB + SSR/DOM 集成
```

---

## 4. 本地启动（开发）

```bash
# 1) 安装依赖（如在国内网络，使用已配置的 npmmirror 源）
npm install --registry=https://registry.npmmirror.com

# 2) 启动开发服务器（默认 http://localhost:5173，宿主 0.0.0.0）
npm run dev
```

浏览器打开 <http://localhost:5173>。首屏即载入题面基础样例：

- 地 → 电压源 `V1`（p 为正端）= **10 V**
- `R1=R2=1 kΩ` 串联分压，中点 `JMid` = **5 V**
- `R1`、`R2` 沿 p→q 电流均为 **5 mA（1/200 A）**
- 电压源 `V1` 按 p 为正端的同向电流为 **−5 mA（−1/200 A）**（实际发出功率）
- 吸收功率：R1/R2 各 25 mW，V1 为 −50 mW，**总和严格为 0**
- 右侧「求解报告」同时给出逐节点 KCL 方程与残差、元件电流/功率表

> 若 npm 缓存目录有权限问题，可指定可写缓存：
> `npm install --cache /tmp/npmcache --registry=https://registry.npmmirror.com`

### 生产构建与本地预览

```bash
npm run build     # tsc --noEmit 类型检查 + vite 构建到 dist/
npm run preview   # 预览构建产物 http://localhost:4173
```

---

## 5. Docker 一键启动

```bash
# 方式一：Compose（推荐）
docker compose up --build
# 打开 http://localhost:8080

# 方式二：直接构建运行
docker build -t dc-circuit-workbench .
docker run -d --name dc-workbench -p 8080:80 dc-circuit-workbench
# 打开 http://localhost:8080
```

镜像为多阶段构建：`node:22-alpine` 执行 `npm ci && npm run build`，
产物由 `nginx:1.27-alpine` 托管（`nginx.conf` 含 SPA 回退、gzip、带 hash 资源长缓存与健康检查）。
构建默认使用 `https://registry.npmmirror.com`，可用 `--build-arg NPM_REGISTRY=<源>` 覆盖。

> 说明：本交付所在沙箱**没有 docker CLI / 守护进程**，因此未实际执行镜像构建；
> Dockerfile 中的关键步骤已在本机用等价命令验证（`npm ci` 成功、`npm run build` 成功、
> `vite preview` 与 `vite dev` 均返回 200）。在装有 Docker 的环境中按上述命令即可一键启动。

---

## 6. 测试账号 / 数据说明

本工作台是**纯本地应用，没有注册/登录/后端，因此不存在测试账号或密码**，也不需要任何外部服务。

- 画布草稿自动暂存于浏览器 `localStorage`（键 `dcwb-draft-v1`），刷新不丢。
- 实验簿与基准历史保存在浏览器 **IndexedDB**（库名 `dc-circuit-workbench`），
  首次打开「实验簿」页自动播种 5 个内置对照案例（仅草稿与说明，不含任何预填测量值）。
- 清除浏览器站点数据即可完全重置；也可在界面上「清空画布」「删除实验」。

---

## 7. 验证方式与实际执行结果

### 7.1 自动化测试（已实际执行，全部通过）

```bash
npm test                 # = vitest run，7 个测试文件 / 40 个用例
npm run benchmark        # 只跑 64 节点基准测试，并写出 reports/benchmark-64.json / .md
```

本次交付前在容器内（Node 22.14.0）实际执行结果：

```
Test Files  7 passed (7)
Tests       40 passed (40)
```

覆盖：

- `rational.test.ts`（4）：BigInt 分数归一化、小数/分数/科学计数法精确解析、`0.1+0.2=3/10`
- `linsolve`/`solver.test.ts`（23）：RREF 三类结果；基础分压全部题面数值与功率和为 0；
  交叉无结点两中点 5V/10V 且身份不合并；加显式结点合并为 15/2 V；
  浮环 `f1=6+t0, f2=t0`、RF 3mA、VF −3mA，并在 `t=0/7/-13/2` 三种赋值下 KCL 与功率守恒；
  并联同压源 `V2=t0, V1=-3/250-t0`，`t0=-3/500` 时两源各 −6mA；
  矛盾源判不相容且点名 V1(12V)/V2(5V)、Δ=7；5 个内置案例分类符合预期
- `netlist.test.ts`（4）：3 电气节点、双接地并入 GND；删 `W_R1q` 后 JMid 与 R1.q 立即分离；
  删除 JMid 后探针身份解析为 undefined（不按屏幕位置改接）；拖动元件坐标变而 portNode 映射不变
- `notebook.test.ts`（3，fake-indexeddb）：播种 5 案例、用户实验往返、基准记录存取
- `benchmark.test.ts`（2）：64 节点基准全部校验通过并落盘报告；4 节点小规模同样守恒
- `app.smoke.test.tsx`（3，react-dom/server）：整棵 App 与四个面板 SSR 渲染无异常，
  默认页含 `1/200` 等精确结果
- `app.dom.test.tsx`（1，jsdom + fake-indexeddb）：挂载真实 App → 切到实验簿等待 IndexedDB
  播种 → 对照页现场算出 `15/2`、`多解·1参数`、矛盾诊断 → 点击「运行 64 节点基准」按钮 →
  UI 出现 `回流源电流与 MNA 一致 64/64`

### 7.2 构建与服务（已实际执行）

- `npm run build`：`tsc --noEmit` 零错误；Vite 构建成功
  （`dist/assets/index-*.js` ≈ 231 KB / gzip 78.6 KB，CSS ≈ 15.4 KB）
- `npm ci`（按 Dockerfile 同款步骤）：成功安装 160 个包
- `vite dev`（5173）与 `vite preview`（4173）：`/` 与 `/src/main.tsx` 转换均 HTTP 200，静态资源 200

### 7.3 64 节点基准实测记录（`reports/benchmark-64.md` 摘要）

网络：64 树节点 + GND；128 元件（64 电压源 + 64 对地电阻，电动势交替 `1`/`1/2`，电阻交替 1k/2k）、
128 显式结点（NJ/BG）、2 接地符号、320 导线；求解后 65 个电气节点。

联合 MNA（产品主求解组织）：

- 未知量 **128** = 64 节点电位 + **64 个电压源同向电流（全部保留，未省略）**
- 方程 **128** = 64 KCL + 64 电压约束；RREF 秩 **128**，自由列 0 → **唯一解**
- 消元工作量：主元归一化单元格 8384，行消元 2270 次，内层单元格更新 62393，
  高层分数运算 **133170** 次，分数最大位长 **13 bit**，消元耗时约 13–15 ms

超节点化简 + 树回流（对照组织）：

- 电压约束沿树直接确定 64 个电位（超节点后电位未知量 0）
- 叶子→根递推回收 **64 个源电流**，回流分数运算 **385** 次，最大位长 13 bit，约 0.3 ms
- 校验：逐节点 KCL 符号残差全 0；全元件吸收功率和 = **0**；
  地 KCL 残差 = 0；回流 64 个源电流与 MNA 结果**逐项精确相等（64/64）**

样例电位（前若干，精确分数 V）：NJ0=1、NJ1=3/2、NJ2=5/2、NJ3=3 …；
源电流样例：V0=−293/250 A、V1=−1171/1000 A、V63=−3/125 A（完整 64 项见报告/JSON 与 UI 基准页）。

---

## 8. 界面操作与本题验收路径

1. 首屏即基础分压样例：右侧「求解报告」核对 10 V / 5 V / 5 mA / 源 −5 mA / 功率和 0 与逐节点 KCL。
2. 顶部工具切到「探针」，点 `JMid`（或 R1/R2 端子）→ 检查页显示 5 V 确定量；点 `JTop` 显示 10 V。
3. 切到「实验簿」：
   - 打开「交叉无结点」→ 对照卡片显示交叉警告、A 中点 **5 V**、B 中点 **10 V**；
     载入画布可看到橙色交叉标记（标注“几何交叉但无结点”）且两线不连通。
   - 打开「交叉加显式结点（对照）」→ JX 合并点 **15/2 V**，直观对比误接后果。
   - 打开「浮支路」→ 探针/表格显示 `6+t0`、`t0`，在求解页给 `t0` 填 `0` 或其他分数看赋值预览，
     电流功率始终确定且守恒。
   - 打开「重复电压源」→ 状态「相容多解·1 参数」，V1/V2 电流为参数式；填 `t0=-3/500` 看等分 6 mA。
   - 打开「相互矛盾的电压源」→ 红色冲突卡点名 V1 12V 与 V2 5V、残差 7 V。
4. 「64节点基准」页点「运行 64 节点基准」查看消元/回流记录与校验；点「载入网络到画布」可缩放浏览大树。
5. 搭自己的电路：选工具放置 → 「导线」模式点两个连接点（可点空白加拐点）→ 「选择」改数值/旋转/拖动 →
   「探针」测量 → 在实验簿命名保存；刷新页面草稿仍在，实验簿记录在 IndexedDB。

快捷键：`Delete/Backspace` 删除选中；`Ctrl+Z` 撤销、`Ctrl+Shift+Z`/`Ctrl+Y` 重做；`Esc` 取消接线/退出工具。

---

## 9. 求解原理简述

**网表与身份**：画布中每个连接点有稳定 `PortRef`（`t:<comp>:p|q`、`j:<junction>`、`g:<ground>`）。
导线只对其两个端点引用做并查集合并；所有接地符号并入 `GND`。几何相交检测仅用于提示，
且会用并查集结果剔除“本来就在同一结点”的交点。元件是电气节点之间的支路，坐标不参与任何连通判定。

**联合 MNA（产品采用的求解组织）**：未知量为非参考节点电位 `V` 与每个理想电压源的同向电流 `J`；
方程为每个非地节点的 KCL（电阻电导项、电流源常数项、电压源电流关联项）加每条电压源约束 `Vp−Vq=E`。
矩阵在归一化 BigInt 分数上做 Gauss-Jordan RREF：

- 无自由列 → 唯一有理解；
- 有自由列且无矛盾行 → 相容多解，主元变量写成自由参数仿射式（功率为二次多项式）；
- 出现 `0=非零` → 不相容；电压源环/并联矛盾另由电压源图 BFS 赋值与树路径环检测给出**具名冲突**。

自由参数语义自动标注：电压列自由 = 浮动连通域公共电位（或欠约束导体段）；
电压源电流列自由 = 源电流分配自由度（并联同压源/源环）。赋值评估同样走精确分数，KCL/功率残差可逐项验证为 0。

**备选组织（基准中对照实现）**：先用电压约束把电压源树化简为超节点（64 个电位沿树累加确定，电位未知量归零），
再按 KCL 从叶子向根递推回收 64 个源电流 `J_i = ΣJ_子 − V_i/R_i`；其结果与联合 MNA 完全一致，
工作量记录在 `reports/benchmark-64.md` 与基准面板/IndexedDB 历史中。
