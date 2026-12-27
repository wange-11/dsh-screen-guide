# dsh-screen-guide · 屏幕引导

> DeepSeek Harness（DSH）的**引导式教学**插件：AI 看着你的屏幕，用一枚**会变色、会呼吸的动态光标**圈出该点的位置，用**悬浮小窗**告诉你该按哪些键——只指路，不代劳，让你自己学会这个操作。

[English](README.md) | 中文

![极光光标与悬浮字幕小窗的合成预览](assets/preview-zh.png)

*合成预览——由 helper 自己的 `Canvas` 和 `CaptionWindow` 渲染器绘制，不含任何屏幕截图。*

---

## 它解决什么

你问「怎么装 Python 并加到 PATH」「这个报错怎么改设置」「这道题怎么下手」，普通 AI 会直接替你点完、写完。**屏幕引导反其道而行**：

- 它读取当前屏幕，把任务拆成 3–8 个小步骤；
- 每一步用**极光光标**（箭头 + 沿环身流动的彩虹渐变环与旋转高光，外加涟漪和星点，色相持续轮转）指向目标，屏幕底部弹出**迷你字幕小窗**提示该按哪些键；
- 你做对了，它自动进入下一步；你卡住了，提示分三级逐步变具体；你点错了，它只温和纠正，绝不接管鼠标键盘；
- 结束后给你一张「回顾卡」，告诉你这次学会了哪几步。

## 亮点

| | |
|---|---|
| **1 秒内响应** | 界面切换走本地流水线（截图差分 → OCR → 锚点匹配 → 绘制），**实测 p50 222 ms / p90 252 ms**，不调用视觉模型 |
| **极光光标** | 箭头指针 + 沿环身流动的彩虹渐变环（conic hue + 旋转白色高光）+ 呼吸光环 + 扩散涟漪 + 四角星点；色相持续轮转，三级强调（卡住越久，动得越快、光晕越强）；光环随锚点包围盒缩放（只有坐标点的锚点用基准半径；箭头大小固定） |
| **悬浮键帽字幕窗** | 柔和阴影大圆角卡片，胶囊式步骤进度点、步骤提示、一句「为什么」、键帽样式按键（`Ctrl` + `Shift` + `Esc`）、带高光的「下一步 / 重来 / 停止」按钮；不抢焦点、不挡键盘 |
| **分层提示（教学法）** | 第 1 级：指位置 + 一句话；6 秒没进展 → 第 2 级：告诉你完成后会看到什么；14 秒 → 第 3 级：完整步骤说明 |
| **点击验证** | 轻量轮询鼠标左键（不装钩子），仅用于「点击」类步骤：点中目标后 0.4 秒内核对画面并推进——勾选框这类「小变化」也能自动过关；输入类步骤点一下输入框只是聚焦，不会误判为完成 |
| **点错纠正** | 点在别处只提示「这里不是目标位置，看看圈出来的地方」，绝不代替你操作 |
| **停止需确认** | 引导进行中，点「停止」先弹出「要停止本次引导吗？」——选「确认停止」才结束，选「继续引导」回到刚才的步骤与提示计时；程序接口 stop 仍立即结束 |
| **敏感界面自动暂停** | 窗口标题/进程命中密码、支付、银行、远程桌面等关键词时自动隐藏引导，离开后自动恢复；`Ctrl+Alt+P` 随时暂停/继续 |
| **纯本地优先** | 截图默认只在本机处理；只有「规划步骤」和「OCR 找不到时的视觉兜底」才上传压缩图。带 bbox 的兜底会多一次 3 倍放大复核，复核的仍是这张局部裁剪 |
| **零密钥** | 复用 DSH 宿主的大模型路由与 `attachments` 服务，不保存、不接触任何 API Key |

## 实测性能（2560×1600 @150% DPI，Windows 11，中文 OCR）

| 环节 | 实测 |
|---|---|
| 界面切换 → 光标出现（OCR 路径，`scripts/dev-demo.mjs`） | **p50 222 ms · p90 252 ms**（3 次切换，2026-12-27） |
| 前台窗口裁剪 OCR（2163×1353） | 126–131 ms |
| 全屏 OCR（2560×1600） | 326–392 ms |
| 截图（GDI BitBlt 虚拟桌面） | 24–35 ms |
| 变化指纹（40×24 亮度差分） | 27–46 ms；**用户空闲 2.5 秒后直接跳过（≈0 ms）** |
| 极光光标渲染（基准 44 时 304×304，最大 558×558；150% DPI） | 基准 44：p50 2.6 ms / 帧（均值 2.7，p90 3.2）；本地半径扫描：60 → 4.5 ms，80 → 7.0 ms，96 → 9.3 ms |
| 小窗重绘 | 冷启动 ~45 ms（含首次阴影），换一步 ~10–16 ms，缓存命中 ~0.1 ms |
| 截图压缩为 JPEG（1280 宽 q72，仅规划/兜底用） | 90–100 ms |
| 步骤规划（视觉模型一次） | 取决于所选模型与网络；**不计入**上面的界面切换指标 |

> 延迟目标（用户拍板）：首次规划 1–2 秒（期间小窗立刻显示「正在思考步骤…」）；之后每次界面切换 p50 ≤ 0.8 s、p90 ≤ 1.5 s；只有锚点未命中才回退视觉模型（1.5–2.5 s，先亮「看到新界面，正在识别…」）。

## 安装

**环境要求**：Windows 10/11（x64）· DSH 桌面版（Cordis 插件体系，已在 0.3.0-rc.5 上验证）· Node ≥ 20。

1. 获取代码并安装依赖：

   ```bash
   git clone https://github.com/wange-11/dsh-screen-guide.git
   cd dsh-screen-guide
   npm install
   ```

2. 安装本地 OCR 依赖（只需一次，约 1 分钟，约 30 MB）：

   ```bash
   npm run setup:ocr
   ```

   它会在 `~/.dsh-screen-guide/py` 建一个私有 venv，安装 `winrt-Windows.Media.Ocr` 等包，使用 **Windows 自带 OCR**（离线、免费，中文系统识别中文界面）。  
   不装也能用：插件会自动退化为「视觉模型定位」，只是每次界面切换要 1.5–2.5 秒。也可以在 DSH 里让模型调用 `screen_guide_setup(action="install")` 安装。

3. 把插件装进 DSH（二选一）：

   - **命令行**（推荐）：

     ```bash
     dsh plugin --profile desktop add link:<本目录绝对路径>
     ```

   - **插件中心**：DSH → 插件 → 从本地目录安装 → 选择本目录。

4. 重启 DSH（或等待热重载）。设置页 / 插件列表出现「屏幕引导 · 跟着圈自己动手」即成功。

## 使用

直接对 DSH 说话即可，例如：

> 教我安装 Python，并把 Add Python to PATH 勾上  
> 帮我看看怎么把这个文件夹设成共享  
> 这道题我不会，一步一步教我

对话模型会调用 `screen_guide_start(task)`，然后：

- 屏幕上出现**动态彩色光标**指向该点的地方，底部出现**字幕小窗**；
- 照着做就行——做完自动进入下一步；
- 卡住了等几秒，提示会自己变具体；点错了只会被温和提醒；
- 小窗上的「下一步 / 重来 / 停止」随时可点，`Ctrl+Alt+P` 暂停/继续；
- DSH 窗口右下角还会出现一个状态胶囊，可暂停 / 停止。

### 给对话模型的工具

| 工具 | 作用 |
|---|---|
| `screen_guide_start` | 开始引导：`{ task, app? }`。读取屏幕 → 规划步骤 → 定位第一步并显示 |
| `screen_guide_status` | 当前状态：第几步、当前提示、是否暂停、最近切换耗时 p50/p90 |
| `screen_guide_control` | `{ action: next \| retry \| pause \| resume \| stop }` |
| `screen_guide_setup` | `{ action: check \| install }` 检查/安装本地 OCR 依赖 |

## 配置

编辑 `cordis.patch.yml`（或 DSH profile 的 patch）里 `dsh-screen-guide` 的 `config:`，全部可选项与默认值：

| 键 | 默认 | 说明 |
|---|---|---|
| `provider` / `model` | `""` | 留空 = 跟随 DSH 当前默认模型；也可单独指定更快的视觉模型 |
| `reasoningEffort` | `low` | 规划/兜底调用强度，`low` 延迟最低 |
| `planMaxSteps` | `8` | 步骤上限 |
| `watchIntervalMs` | `140` | 变化检测轮询间隔 |
| `changeThreshold` | `0.006` | 判定「界面变了」的亮度差分阈值 |
| `advanceThreshold` | `0.035` | 足以单独判定「这一步做完了」的较大变化阈值 |
| `settleMs` / `retrySettleMs` | `120` / `220` | 变化后等待动画稳定的时间 / 首次没找到时的重试间隔 |
| `suppressMs` | `320` | 自身光标/小窗更新后忽略变化检测的窗口 |
| `idleSkipMs` | `2500` | 用户多久没碰键鼠后跳过截屏（省 CPU） |
| `idleProbeMs` | `1500` | 空闲时也每隔这么久真正检查一次屏幕（发现无输入的变化） |
| `escalateMs` / `escalate2Ms` | `6000` / `14000` | 三级提示升级时间 |
| `pauseHotkey` | `Ctrl+Alt+P` | 全局暂停/继续热键 |
| `autoAdvance` | `true` | 画面变化自动推进 |
| `fallbackToVision` | `true` | 锚点未命中时用视觉模型兜底定位 |
| `accent` | `#ff5a1f` | 光标与小窗的起始色相 |
| `ringRadius` | `44` | 光标光环基准半径（逻辑像素，24–96）。有包围盒的锚点按目标大小拟合，只有坐标点的锚点沿用此值 |
| `ocr.enabled` / `ocr.pythonPath` | `true` / `""` | 本地 OCR 开关 / 指定 Python |
| `sensitivePatterns` | 密码、支付、银行… | 命中即自动暂停的窗口关键词 |

也支持通过本地 HTTP 接口热改一部分设置（`PUT /dsh-screen-guide/settings`，带 Origin / Content-Type 校验与白名单）。

环境变量：`SSG_DATA_DIR`（数据目录，默认 `~/.dsh-screen-guide`）、`SSG_PYTHON`（指定 Python）。

## 工作原理

```
┌──────────────────────────── DSH 宿主进程（Cordis 插件 lib/）────────────────────────────┐
│  index.js  ── 注册工具 / 路由 / 注入状态胶囊                                              │
│  engine.js ── GuideEngine 状态机                                                         │
│     │  start: 截图 → 视觉模型「规划」一次 → 步骤计划（每步带文字锚点 anchor）                │
│     │  watch: 每 140ms 问 helper 一次「屏幕变了吗」                                        │
│     │  change: 等动画稳定 → 截图 → OCR（先前台窗口裁剪，再全屏）→ findAnchor 匹配           │
│     │          → 命中：移动光标 + 更新小窗（全程不调模型，~0.3s）                           │
│     │          → 未命中：视觉模型兜底（0–1000 坐标；有 bbox 时 3 倍放大复核）→ 仍不行就提示「重来」                     │
│     └─ 点击/按钮/热键事件 ← helper                                                        │
│  llm.js（宿主 llm + attachments）· text.js（锚点匹配）· prompts.js（提示词 + JSON 修复）    │
└───────────────┬───────────────────────────────────────────────────────┬──────────────────┘
                │ JSON-lines（stdin/stdout）                             │ HTTP /dsh-screen-guide/*
┌───────────────▼──────────────────────────────┐              ┌──────────▼─────────────┐
│ 原生助手 helper/（Node + koffi，免编译）        │              │ client/pill.js 状态胶囊 │
│  capture.js  虚拟桌面 BitBlt + 40×24 指纹      │              └────────────────────────┘
│  cursor.js   GuideCursor：动态彩色光标          │
│  caption.js  底部小窗：进度点/键帽/按钮/动效      │
│  index.js    命令分发 · 点击轮询 · 热键轮询       │
│  ocr-client.js ─spawn─▶ ocr-worker.py（Windows OCR，winrt，venv）│
└───────────────────────────────────────────────┘
```

更细的设计与协议见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，延迟预算与实测见 [`docs/LATENCY.md`](docs/LATENCY.md)。

### 为什么能进 1 秒

1. **视觉模型不参与正常的界面切换**：开始时规划一次，切换时只有 OCR 找不到锚点才兜底。兜底返回 bbox 时会多一次 3 倍放大复核，把光标和点击范围校到真正的控件上；OCR 命中的切换不调用模型。
2. **本地锚点匹配**：规划时让模型把每步目标写成「屏幕上真实可见的文字锚点」；变化后用 OCR 文本做归一化 + 包含关系 + 双字 Dice 模糊匹配（抗中文空格、标点、单字误读），1–3 ms 出坐标。只占 OCR 长句一小部分的候选会按覆盖率降权，聊天标题里的词不会误当可点击控件。
3. **两段 OCR**：先前台窗口裁剪（约 130 ms），找不到才全屏（约 330 ms）。
4. **空闲跳过 + 心跳检查**：`GetLastInputInfo` 发现用户 2.5 秒没碰键鼠后跳过大多数截屏，但每隔 `idleProbeMs`（1.5 秒）仍做一次真正的差分，程序自己打开的窗口也能发现。
5. **自身绘制不误判**：每次画光标/小窗后把当前画面设为差分基线，并短暂忽略变化检测。
 6. **预计算**：光标逐像素距离场、环身角度表与箭头 SDF 掩码每个拟合半径只算一次，每帧只做查表 + 少量乘加（基准半径 p50 2.6 ms）；小窗按内容缓存整帧，柔和阴影按几何缓存。
7. **提前预热**：helper 启动即拉起 OCR 子进程，避免第一次 OCR 的冷启动。

## 隐私与安全

- 光标窗口 `WS_EX_TRANSPARENT` 点击穿透；小窗 `WS_EX_NOACTIVATE` 不抢焦点；**插件从不模拟点击或键盘输入**。
- 截图与 OCR 全部在本机完成；上传给视觉模型的只有「规划」与「OCR 找不到时的兜底」用的压缩图（1280 宽全屏图，以及带 bbox 的兜底所触发的一次 3 倍放大裁剪）。OCR 命中的界面切换不上传。
- 日志（`~/.dsh-screen-guide/guide.log`）只记事件、耗时与错误码，不记屏幕内容，环形 400 行。
- 敏感窗口自动暂停；`Ctrl+Alt+P` 全局暂停；引导进行中的小窗「停止」需「确认停止」二次确认；`screen_guide_control(stop)` 立即结束。

## 目录结构

```
dsh-screen-guide/
├── package.json            DSH 插件清单（dsh.bundle.patch、dshhub 元数据）
├── cordis.patch.yml        挂载声明 + 默认配置
├── lib/                    宿主插件（ESM）
│   ├── index.js            apply(ctx, config)
│   ├── engine.js           GuideEngine 状态机
│   ├── text.js             锚点匹配（纯函数）
│   ├── prompts.js          规划/兜底提示词与 JSON 修复
│   ├── vision-refine.js    3 倍局部裁剪（纯函数）
│   ├── cursor-size.js      按目标包围盒算光标半径（纯函数）
│   ├── llm.js              宿主视觉模型访问
│   ├── helper-client.js    助手进程 RPC 客户端
│   ├── tools.js            4 个对话工具
│   ├── routes.js           HTTP 路由
│   ├── config.js / log.js / paths.js
├── helper/                 原生助手（Windows）
│   ├── index.js            JSON-lines 命令服务
│   ├── win32.js            koffi Win32 绑定
│   ├── capture.js          截图 / 指纹 / JPEG
│   ├── cursor.js           GuideCursor 动态彩色光标
│   ├── caption.js          悬浮键帽小窗
│   ├── render.js           画布 + GDI 文字栅格化
│   ├── windows.js          分层窗口与消息泵
│   ├── ocr-client.js / ocr-worker.py
├── client/pill.js          DSH 界面右下角状态胶囊
├── scripts/                setup-ocr、smoke-*、dev-demo、check-syntax
├── test/                   67 个单元测试
└── docs/                   ARCHITECTURE.md、LATENCY.md
```

## 开发与验证

```bash
npm test                    # 67 个单元测试（node --test）
npm run check               # 语法 + 清单文件完整性
node scripts/smoke-helper.mjs   # 助手进程全链路：截图/OCR/光标/小窗
node scripts/dev-demo.mjs       # 真屏演示（用实时 OCR 文本构造步骤，不需要 API Key）
npm run overlay             # 只跑光标 + 小窗，截图到 out/
npm run setup:ocr           # 安装本地 OCR 依赖
```

`dev-demo.mjs` 用假规划器（真实 OCR 取锚点）在真屏幕上跑通 `start → next → retry → pause/resume → stop`，并把每一步的画面存到 `out/demo-*.jpg`，同时输出 `latency.p50Ms / p90Ms`。

## 已知限制与路线图

- **v0.2 仅 Windows 10/11**；macOS 需要另写原生助手（协议与宿主侧已解耦，接口留好）。
- 多显示器：截图覆盖整个虚拟桌面，光标坐标按虚拟屏；小窗固定在主显示器工作区底部。
- 视觉兜底的 0..1000 坐标是近似值；带 bbox 会再放大复核，但仍只作 OCR 失败时的保底。
- 步骤规划质量取决于所配视觉模型；建议使用支持图片输入的模型（如 `deepseek-v4.1-flash` 等）。
- 路线图：全局键鼠钩子可选精确判定、步骤回放/学习报告、语音播报、多屏小窗跟随、插件市场上架。

## License

[MIT](LICENSE) © 2026 wange-11
