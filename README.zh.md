# dsh-screen-guide · 屏幕引导

> DeepSeek Harness（DSH）的**引导式教学**插件：AI 看着你的屏幕，用一枚**会变色、会呼吸的动态光标**圈出该点的位置，用**悬浮小窗**告诉你该按哪些键——只指路，不代劳，让你自己学会这个操作。

[English](README.md) | 中文

![极光光标与悬浮字幕小窗的合成预览](assets/preview-zh.png)

*合成预览——由 helper 自己的 `Canvas` 和 `CaptionWindow` 渲染器绘制，不含任何屏幕截图。*

---

## 它解决什么

你问「怎么装 Python 并加到 PATH」「这个报错怎么改设置」「这道题怎么下手」，普通 AI 会直接替你点完、写完。**屏幕引导反其道而行**：

- 它读取当前屏幕，让视觉模型每次只决定**一条下一步**。不会提前把任务拆成 3–8 步：屏幕变了、点中目标核对后、或你点「下一步」「重来」后，它会重新截图，并带着此前几条提示的简短历史再想一次；
- 每一步用**极光光标**（箭头 + 沿环身流动的彩虹渐变环与旋转高光，外加涟漪和星点，色相持续轮转）指向目标，屏幕底部弹出**迷你字幕小窗**提示该按哪些键；
- 做对了，新画面会触发下一次判断；你卡住了，提示分三级逐步变具体；你点错了，它只温和纠正，绝不接管鼠标键盘；
- 当模型从截图确认任务已经做完，会给出一张完成卡片。

## 亮点

| | |
|---|---|
| **一次只实时想一步** | 不预先规划完整流程，也不编造总步数。每个屏幕状态都把任务、最新截图和此前最多六条提示重新交给视觉模型，只拿回**一条下一步**（或 `done` / `blocked`）。字幕只显示「第 N 步」 |
| **决策后的本地定位** | 决策可指名屏幕上真实可见的文字，两段 OCR + 模糊锚点匹配在几毫秒内找到坐标；决策给出的 `bbox` 还会把候选限制在附近同名文字中。OCR 没命中时，决策自报 `confidence` ≥ 0.85 的 `bbox` 直接使用；较低置信度才做自适应放大复核；复核失败会丢弃该框，再走整屏视觉兜底 |
| **极光光标** | 箭头指针 + 沿环身流动的彩虹渐变环（conic hue + 旋转白色高光）+ 呼吸光环 + 扩散涟漪 + 四角星点；色相持续轮转，三级强调（卡住越久，动得越快、光晕越强）；光环随锚点包围盒缩放（只有坐标点的锚点用基准半径；箭头大小固定） |
| **悬浮键帽字幕窗** | 柔和阴影大圆角卡片，胶囊式「第 N 步」（不虚报总步数）、步骤提示、一句「为什么」、键帽样式按键（`Ctrl` + `Shift` + `Esc`）、带高光的「下一步 / 重来 / 停止」按钮；不抢焦点、不挡键盘；它是唯一的引导小窗 |
| **只保留一个引导小窗** | 原生 helper 悬浮字幕窗是唯一引导界面。旧版注入 DSH 页面的胶囊、脚本与注入器均已移除（`/status` 只留一个永远报 idle 的兼容桩，让旧页面自行隐藏），不会再同时出现两个「停止」按钮 |
| **分层提示（教学法）** | 第 1 级：指位置 + 一句话；6 秒没进展 → 第 2 级：告诉你完成后会看到什么；14 秒 → 第 3 级：完整步骤说明 |
| **点击验证** | 轻量轮询鼠标左键（不装钩子），仅用于「点击」类步骤：点中目标后约 0.4 秒重新截屏，再由一次实时决策判断实际发生了什么。输入类步骤点一下输入框只是聚焦，不会误判为完成 |
| **点错纠正** | 点在别处只提示「这里不是目标位置，看看圈出来的地方」，绝不代替你操作 |
| **停止需确认** | 引导进行中，点「停止」先弹出「要停止本次引导吗？」——选「确认停止」才结束，选「继续引导」回到刚才的提示与计时；程序接口 stop 仍立即结束 |
| **敏感界面自动暂停** | 窗口标题/进程命中密码、支付、银行、远程桌面等关键词时自动隐藏引导，离开后自动恢复；`Ctrl+Alt+P` 随时暂停/继续 |
| **上传透明，截图与 OCR 仍在本机** | 截屏与 OCR 不离开你的电脑。每次实时决策上传一张缩小截图（1280 宽，JPEG q72）给 DSH 配置的视觉模型；只有为低置信度 `bbox` 做放大复核时才上传局部裁剪，定位兜底也会上传截图 |
| **零密钥** | 复用 DSH 宿主的大模型路由与 `attachments` 服务，不保存、不接触任何 API Key |

## 实测本机开销（2560×1600 @150% DPI，Windows 11，中文 OCR）

| 环节 | 实测 |
|---|---|
| 决策后的本机剩余时间 —— 变化 → 截图差分 → OCR → 锚点匹配 → 绘制（OCR 路径，早期 dev-demo，决策为 0 ms 桩） | **p50 222 ms · p90 252 ms**（3 次切换，0.2.0 时期；**不是**完整实时响应时间） |
| 前台窗口裁剪 OCR（2163×1353） | 126–131 ms |
| 全屏 OCR（2560×1600） | 326–392 ms |
| 截图（GDI BitBlt 虚拟桌面） | 24–35 ms |
| 变化指纹（40×24 亮度差分） | 27–46 ms；**用户空闲 2.5 秒后直接跳过（≈0 ms）** |
| 极光光标渲染（基准 44 时 304×304，最大 558×558；150% DPI） | 基准 44：p50 2.6 ms / 帧（均值 2.7，p90 3.2）；本地半径扫描：60 → 4.5 ms，80 → 7.0 ms，96 → 9.3 ms |
| 小窗重绘 | 冷启动 ~45 ms（含首次阴影），换一步 ~10–16 ms，缓存命中 ~0.1 ms |
| 截图压缩为 JPEG（1280 宽 q72，实时决策 / 兜底） | 90–100 ms |
| 一次下一步决策 | 每个屏幕状态都要用所配模型做一次视觉调用——取决于模型与网络，**不计入**上面本机数据 |

> **响应时间**：现在每一步都包含一次视觉调用。旧版规划器时代的 0.8 s / 1.5 s 目标只量了「OCR 路径且不调模型」的切换，已不再描述完整路径，因此收回。每次调用前都会立即显示思考提示（「正在看屏幕，想下一步」/「看到新界面，正在想下一步」）。想要更快，可在 `provider` / `model` / `reasoningEffort` 指定更快的支持图片的模型，并装好本地 OCR 压缩决策后的本机耗时。决策给出的提示会在定位锚点期间立刻出现。置信度 ≥ 0.85 的 bbox 直接使用；较低置信度才多一次放大复核，视觉兜底多一次定位调用及其复核。页面加载这类连续动画不会直接触发一串新决策：变化停止后，屏幕还要连续安静 `changeStableMs`（600 ms），watch 才会发起一次思考。

## 安装

**环境要求**：Windows 10/11（x64）· DSH 桌面版（Cordis 插件体系，已在 0.3.0-rc.5 上验证）· Node ≥ 20。

1. 获取代码并安装依赖：

   `git clone https://github.com/wange-11/dsh-screen-guide.git`
   `cd dsh-screen-guide`
   `npm install`

2. 安装本地 OCR 依赖（只需一次，约 1 分钟，约 30 MB）：

   `npm run setup:ocr`

   它会在 `~/.dsh-screen-guide/py` 建一个私有 venv，安装 `winrt-Windows.Media.Ocr` 等包，使用 **Windows 自带 OCR**（离线、免费，中文系统识别中文界面）。  
   不装也能用，但每个锚点都要走视觉模型的定位（`bbox` 或 `fallback`），速度更慢。也可以在 DSH 里让模型调用 `screen_guide_setup(action="install")` 安装。

3. 把插件装进 DSH（二选一）：

   - **命令行**（推荐）：
     `dsh plugin --profile desktop add link:<本目录绝对路径>`
   - **插件中心**：DSH → 插件 → 从本地目录安装 → 选择本目录。

4. 重启 DSH（或等待热重载）。设置页 / 插件列表出现「屏幕引导 · 跟着圈自己动手」即成功。

## 使用

直接对 DSH 说话即可，例如：

> 教我安装 Python，并把 Add Python to PATH 勾上  
> 帮我看看怎么把这个文件夹设成共享  
> 这道题我不会，一步一步教我

对话模型会调用 `screen_guide_start(task)`，然后：

- 屏幕上出现**动态彩色光标**指向该点的地方，底部出现**字幕小窗**；
- 照着做——屏幕变化后，它会重新看画面并决定下一条操作；
- 卡住了等几秒，提示会自己变具体；点错了只会被温和提醒；
- 小窗上的「下一步 / 重来 / 停止」随时可点，`Ctrl+Alt+P` 暂停/继续；helper 的悬浮字幕窗是唯一引导界面。

### 给对话模型的工具

| 工具 | 作用 |
|---|---|
| `screen_guide_start` | 开始引导：`{ task, app? }`。读取屏幕 → 实时思考一条下一步 → 定位并显示 |
| `screen_guide_status` | 当前状态：第几步（没有总数）、当前提示、是否暂停、思考耗时与本地切换耗时 p50/p90 |
| `screen_guide_control` | `{ action: next \| retry \| pause \| resume \| stop }`；next 按当前画面要新的一步，retry 重想并替换当前提示 |
| `screen_guide_setup` | `{ action: check \| install }` 检查/安装本地 OCR 依赖 |

## 配置

编辑 `cordis.patch.yml`（或 DSH profile 的 patch）里 `dsh-screen-guide` 的 `config:`，全部可选项与默认值：

| 键 | 默认 | 说明 |
|---|---|---|
| `provider` / `model` | `""` | 留空 = 跟随 DSH 当前默认模型；也可单独指定更快的视觉模型 |
| `reasoningEffort` | `low` | 下一步决策 / 定位兜底 / 放大复核的强度，`low` 延迟最低 |
| `thinkTimeoutMs` | `45000` | 单次下一步决策的超时（5000–180000） |
| `watchIntervalMs` | `140` | 变化检测轮询间隔 |
| `changeThreshold` | `0.006` | 触发重新看屏幕的亮度差分阈值 |
| `settleMs` / `retrySettleMs` | `120` / `220` | 变化后等待动画稳定的时间 / 首次没找到时的重试间隔 |
| `changeStableMs` | `600` | 屏幕停止变化并保持安静多久后才发起「新界面」决策（0–5000）；加载动画会不断重置等待，不会连环触发思考 |
| `suppressMs` | `320` | 自身光标/小窗更新后忽略变化检测的窗口（两层浮窗同时还启用了截屏排除） |
| `idleSkipMs` | `2500` | 用户多久没碰键鼠后跳过截屏（省 CPU） |
| `idleProbeMs` | `1500` | 空闲时也每隔这么久真正检查一次屏幕（发现无输入的变化） |
| `escalateMs` / `escalate2Ms` | `6000` / `14000` | 三级提示升级时间 |
| `pauseHotkey` | `Ctrl+Alt+P` | 全局暂停/继续热键 |
| `fallbackToVision` | `true` | 文字匹配和决策的 `bbox` 都给不出锚点时，用视觉模型定位 |
| `accent` | `#ff5a1f` | 光标与小窗的起始色相 |
| `ringRadius` | `44` | 光标光环基准半径（逻辑像素，24–96）。有包围盒的锚点按目标大小拟合，只有坐标点的锚点沿用此值 |
| `ocr.enabled` / `ocr.pythonPath` | `true` / `""` | 本地 OCR 开关 / 指定 Python |
| `sensitivePatterns` | 密码、支付、银行… | 命中即自动暂停的窗口关键词 |

旧规划器时代配置项 `planMaxSteps`、`advanceThreshold`、`autoAdvance`、`planTimeoutMs` 已移除。也支持通过本地 HTTP 接口热改一部分设置（`PUT /dsh-screen-guide/settings`，带 Origin / Content-Type 校验与白名单）。

环境变量：`SSG_DATA_DIR`（数据目录，默认 `~/.dsh-screen-guide`）、`SSG_PYTHON`（指定 Python）。

## 工作原理

```
DSH 宿主进程（Cordis 插件 lib/）
  index.js   注册工具 / 路由
  engine.js  GuideEngine 状态机
     start : 思考提示 → 截图 → 当场 THINK 一次 → 只生成这一条下一步
     watch : 每 140ms 问 helper「屏幕变了吗」
     change: 等动画稳定 → 重新截图 → 带新画面和简短历史再 THINK 一次
             → 用 OCR 匹配锚点文字（前台裁剪 → 全屏）→ 不行时置信度 ≥ .85 的 bbox 直接用
             → 低置信度 bbox 才放大复核 → 仍不行才视觉兜底 → 画光标 + 小窗
     verify: 点中「点击」类目标 → 380ms 后重新截图 → 再 THINK 一次
  text.js 锚点匹配 · prompts.js 实时决策/兜底提示词与 JSON 修复
  vision-refine.js 3× 局部裁剪 · cursor-size.js bbox → 光环半径 · llm.js 宿主席视觉访问
        │ JSON-lines（stdin/stdout）                   │ HTTP /dsh-screen-guide/*
  helper/（Node + koffi，免编译）
     capture.js  虚拟桌面 BitBlt + 40×24 指纹 + 空闲快路径
     cursor.js   GuideCursor：动态彩色光标
     caption.js  底部小窗：第 N 步胶囊 / 键帽 / 按钮
     index.js    命令分发 · 点击轮询 · 热键轮询
     ocr-client.js ─spawn─▶ ocr-worker.py（Windows OCR，winrt，venv）
```

更细的设计与协议见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，延迟预算与实测见 [`docs/LATENCY.md`](docs/LATENCY.md)。

### 时间花在哪里

1. **每个屏幕状态只问一个很小的问题**：每次决策给模型的是任务、最新截图和最多六条此前提示；只准回答一条下一步（或 `done` / `blocked`），回答最多 1,400 tokens。它不会提前规划还没发生的后续屏幕。
2. **在本地落实答案**：答案若写了屏幕上真实可见的文字，两段 OCR 用包含关系 + 双字 Dice 找位置（抗中文空格、标点、单字误读），1–3 ms 出坐标；只占长句一小部分的候选按覆盖率降权，聊天标题里的词不会被误当控件，决策的 `bbox` 还会把候选限制在附近同名文字内。OCR 没命中时，决策自报 confidence ≥ 0.85 的 bbox 直接成为锚点并跳过这次额外调用；较低置信度的 bbox 才用来做自适应局部裁剪（360–960×240–600，2–3 倍）复核；只有复核成功才成为锚点，失败就丢弃，并在启用开关时改走整屏视觉兜底。
3. **两段 OCR**：先前台窗口裁剪（约 130 ms），找不到才全屏（约 330 ms）。
4. **空闲跳过 + 心跳检查**：`GetLastInputInfo` 发现用户 2.5 秒没碰键鼠后跳过大多数截屏，但每隔 `idleProbeMs`（1.5 秒）仍做一次真正的差分，程序自己打开的窗口也能发现。
5. **自身绘制不误判**：两层浮窗都调用 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`，让自身的截屏里看不到它们；每次画光标/小窗后还会把当前画面设为差分基线，并短暂忽略变化检测。
6. **预计算**：光标逐像素距离场、环身角度表与箭头 SDF 掩码每个拟合半径只算一次，每帧只做查表 + 少量乘加（基准半径 p50 2.6 ms）；小窗按内容缓存整帧，柔和阴影按几何缓存。
7. **提前预热**：helper 启动即拉起 OCR 子进程，避免第一次 OCR 的冷启动。
8. **立刻给反馈**：每次实时决策前都会先显示思考中的小窗；决策给出后，提示也会在定位锚点期间立即出现，不让界面干等。

## 隐私与安全

- 光标窗口 `WS_EX_TRANSPARENT` 点击穿透；小窗 `WS_EX_NOACTIVATE` 不抢焦点；**插件从不模拟点击或键盘输入**。
- 截图与 OCR 都在本机完成。每次下一步决策会向 DSH 配置的视觉模型上传一张缩小截图（1280 宽 JPEG）。决策的 `bbox` 可能触发一次局部放大裁剪上传；视觉定位兜底也会上传截图。提示词还包含任务、窗口标题/进程、相关已装应用名与简短提示历史。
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
│   ├── prompts.js          实时决策/兜底提示词与 JSON 修复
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
├── scripts/                setup-ocr、smoke-*、dev-demo、check-syntax
├── test/                   77 个单元测试
└── docs/                   ARCHITECTURE.md、LATENCY.md
```

## 开发与验证

```bash
npm test                    # 77 个单元测试（node --test）
npm run check               # 语法 + 清单文件完整性
node scripts/smoke-helper.mjs   # 助手进程全链路：截图/OCR/光标/小窗
node scripts/dev-demo.mjs       # 真屏演示（实时 OCR 文本当锚点，决策用桩，不需要 API Key）
npm run overlay             # 只跑光标 + 小窗，截图到 out/
npm run setup:ocr           # 安装本地 OCR 依赖
```

`dev-demo.mjs` 用每次只给一步的假决策器（真实 OCR 取锚点）在真屏幕上跑通 `start → next → retry → pause/resume → stop`，并把画面存到 `out/demo-*.jpg`，同时输出 `latency.p50Ms / p90Ms`。它把决策设为 0 ms 桩，所以这些数字只表示本机剩余耗时。

## 已知限制与路线图

- **v0.2 仅 Windows 10/11**；macOS 需要另写原生助手（协议与宿主侧已解耦，接口留好）。
- 多显示器：截图覆盖整个虚拟桌面，光标坐标按虚拟屏；小窗固定在主显示器工作区底部。
- 每个屏幕状态多一次视觉决策；模型慢时，响应主要卡在这次调用上。思考小窗会立即出现，也可以在配置里固定更快的图片模型。
- 视觉坐标（0..1000）仍是近似值；决策 `bbox` 会筛 OCR 候选，置信度 ≥ 0.85 时直接使用而不复核；较低置信度才锚定一次放大复核，失败就丢弃该框并改走整屏兜底。置信度是模型自报的估计，不是实测准确率保证。只有决策给出可见文字或可用框时，本地定位才帮得上忙。
- 单步质量取决于所配视觉模型；建议使用支持图片输入的模型（如 `deepseek-v4.1-flash` 等）。没有总步数：当新截图支持 `done`、模型报告 `blocked`，或你主动停止时结束。
- 路线图：全局键鼠钩子可选精确判定、步骤回放/学习报告、语音播报、多屏小窗跟随、插件市场上架。

## License

[MIT](LICENSE) © 2026 wange-11
