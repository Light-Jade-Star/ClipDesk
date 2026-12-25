# ClipDesk

Windows 本地游戏录像素材管理库 —— 扫描入库、自动缩略图、OCR 事件提取、中文检索、组合筛选、区间裁剪并一键写入剪贴板。

纯本地运行，无需联网、无需账号，数据全部保存在本机 SQLite 数据库中。

![ClipDesk 主界面网格总览](docs/images/home-grid.png)

## 演示视频

仓库内置功能演示视频：[docs/demo.mp4](docs/demo.mp4)（涵盖 616 段录像网格总览、AI 事件筛选、Range 播放拖动、入出点裁剪、中文检索与标签管理）。

## 核心功能

- **一键扫描入库**：递归扫描 `mp4 / mkv / flv / mov / ts`，按路径增量跳过已入库文件；无需 `ffprobe`，通过 `ffmpeg -i` 的 stderr 并发解析时长与分辨率，入库即写入本地时区录制时间。
- **自动缩略图**：为新增片段并发抽取 320px 缩略图（支持中断续跑与错误日志），616 张缩略图总体积约 8.4 MB。
- **OCR 客观事件提取与分级筛选**：不让 AI「猜精彩」，而是提取画面顶部的客观播报文字（`五杀 / 四杀 / 三杀 / 双杀 / 推塔 / 资源`），通过基于时长的动态公式聚类去重并保留原始事件 JSON，卡片自动显示分级徽标。
- **原生播放器 & 自定义协议**：通过 `thumb://` 自定义协议提供缩略图与视频流，主进程手动实现 HTTP `206 Partial Content` Range 请求，支持大文件任意拖动、空格播放/暂停、方向键 ±5s 快进快退、双击放大全屏预览。
- **可视化区间裁剪导出**：在进度条上拖动橙色入点 / 绿色出点标记（或按 `I / O` 快捷键），调用 `ffmpeg -c copy` 无损秒切并自动写入 Windows 剪贴板。
- **中文检索 & 多维组合筛选**：搜索框融合 `FTS5 (trigram)` 与 `LIKE` 短词兜底，解决两字中文词（如「五杀」）在 trigram 分词下失效的问题；支持 AI 事件、标签（AND）、月份（OR）、时长三档（`<30s / 30–60s / >60s`）组合过滤。
- **标签与备注管理**：支持高频 Top 3 标签数字键 `1 / 2 / 3` 快速切换、自定义颜色、增删改与使用计数、单行备注持久化。

| 五杀 / 三杀 / 四杀 分级筛选 | 详情播放器 & 入出点裁剪 |
| :---: | :---: |
| ![AI 分级筛选](docs/images/ai-filter.png) | ![详情播放器与裁剪](docs/images/detail-player.png) |

## 技术栈

- **桌面框架**：Electron 45
- **前端界面**：React 19 + TypeScript + Vite 8
- **本地数据库**：`better-sqlite3` v13（N-API 预编译二进制，免 `electron-rebuild` / 免 MSVC 工具链）+ FTS5
- **音视频处理**：`@ffmpeg-installer/ffmpeg`（内嵌 `ffmpeg.exe`，无 `ffprobe`）
- **打包分发**：`electron-builder`（Windows portable + NSIS 安装包）
- **可选离线 OCR**：阿里云百炼 DashScope `qwen-vl-ocr`（通过 `scripts/ai-batch.js` 离线批处理）

## 工程亮点与踩坑记录

1. **免编译 SQLite**：`better-sqlite3` v13 自带 N-API 预编译 `prebuilds/win32-x64.node`，可直接被 Electron 加载，无需安装数 GB 的 Visual Studio C++ 构建工具。
2. **自定义协议 + Range 流**：`thumb://video/<id>` 在 WHATWG URL 中会把 `video` 解析为 `hostname`，需拼接 `hostname + pathname`；手动处理 `Range` 返回 `206` + `Content-Range` + `Accept-Ranges: bytes` 才可拖动进度条。
3. **FTS5 短词失效**：`tokenize='trigram'` 要求查询词 ≥ 3 字符，2 字中文词会静默返回空集；短词自动结合 `LIKE` + `ESCAPE '\'` 兜底，并同时关联标签表查询。
4. **AI 方法论转向**：经过 6 轮对照实验（120 条人工标注评估集），确认仅靠画面帧无法可靠判断「多杀归属」，因此从「主观判断」改为「提取客观播报文字」，详见 [AI识别实验报告.md](AI识别实验报告.md)。
5. **动态窗口去重与离线重算**：保存 OCR 原始事件 JSON 到 `ai_segment`，按 `window = max(1, round(45 / duration))` 合并同一播报的跨帧重复，后续规则迭代仅需运行 `scripts/ai-dedup.js` 离线重算，无需重复调用 API。

## 项目结构

```text
ClipDesk/
├── src/
│   ├── main/                 # Electron 主进程（SQLite、扫描、缩略图、导出、AI OCR、自定义协议）
│   ├── preload/              # contextBridge IPC 暴露层
│   ├── renderer/             # React 渲染层（网格、筛选栏、播放器、裁剪、标签管理）
│   └── shared/               # 主进程与渲染层共享 TypeScript 类型
├── scripts/
│   ├── dev.mjs               # 开发启动（Vite + rolldown + Electron 热重启）
│   ├── build.mjs             # 构建渲染层与主进程/preload
│   ├── ai-batch.js           # 可选：离线 OCR 事件提取批处理脚本（断点续跑 + 429 降并发）
│   └── ai-dedup.js           # 离线事件重分类与去重重算脚本（不调 API）
├── docs/
│   ├── demo.mp4              # 功能演示视频
│   └── images/               # README 实机截图
├── AI识别实验报告.md           # 6 轮 AI 识别对照实验报告
├── STATUS.md                 # 分阶段开发与验收记录
├── electron-builder.yml      # Windows 打包配置
└── .env.example              # 环境变量模板
```

## 快速开始

### 环境要求

- Windows 10 / 11（x64）
- Node.js 20+（推荐 Node 22/24）

### 安装与运行

```bash
git clone https://github.com/Light-Jade-Star/ClipDesk.git
cd ClipDesk
npm install

# 启动开发环境
npm run dev

# 类型检查
npm run typecheck

# 构建并打包 Windows 安装包与便携版 exe
npm run build
```

> 打包后的数据库、缩略图与导出目录位于 `%APPDATA%\ClipDesk\`；开发环境位于项目根目录的 `data/`、`thumbs/`、`exports/`。

### 可选：离线 OCR 事件提取

如果需要使用 `scripts/ai-batch.js` 为本地录像提取屏幕事件文字：

1. 复制 `.env.example` 为 `.env`，填入 `DASHSCOPE_API_KEY`（`.env` 已在 `.gitignore` 中忽略，请勿提交）。
2. 运行批处理脚本（支持断点续跑与 `--limit N` 试跑）：

```bash
node scripts/ai-batch.js --limit 10
node scripts/ai-batch.js

# 修改规则后离线重算（不调用 API）
node scripts/ai-dedup.js
```

## 文档

- [AI识别实验报告.md](AI识别实验报告.md) — 6 轮对照实验数据、失败原因分析与方案调整
- [STATUS.md](STATUS.md) — 各功能卡片实现与验收记录

## License

[ISC](LICENSE)
