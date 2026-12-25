# ClipDesk 项目状态

> 每次任务完成后由 AI 更新这四个小节。新会话开篇把本文件全文贴给 AI。

更新日期：2026-11-19

## 1. 已完成

- **卡 01 骨架**：Electron + Vite + React + TypeScript 跑通。
  `npm run dev` 能启动，窗口标题 ClipDesk，点「调用 ping」显示 pong，关窗后进程全部退出。
  目录结构已按规格落地（`src/main`、`src/preload`、`src/renderer`）。
  `npm run typecheck` 零错误。

- **卡 02 建库**：`better-sqlite3@^13.2.0` 已安装，`D:\ClipDesk\data\library.db` 幂等建库。
  含 `clips`、`tags`、`clip_tags`、FTS5 虚拟表 `clips_fts` 及 `clips_ai/ad/au` 三条触发器，
  重复启动不重建、不报错。

- **卡 02 扫描器**：界面新增「选择文件夹并扫描」，弹目录选择框并实时显示进度。
  支持 mp4 / mkv / flv / mov / ts，递归扫描；仅用 `ffmpeg -i` 解析 stderr 的 Duration 与视频宽高，
  不使用 ffprobe；ffmpeg 子进程并发上限 4；按 `path` 增量跳过已存在记录；
  进度经 IPC 推送 `{scanned, total}`；单文件失败写 `work\scan_errors.log`，不中断扫描。
  验收：`D:\GameVideos\lolhighlight` 首次扫描 615 条全部新增（耗时 22.8s），二次扫描新增 0（跳过 615）；
  抽查 3 条 `duration_ms` 与 ffmpeg 原始时长差均为 0.0s；扫描期间主进程事件循环无秒级阻塞。

- **卡 02 回填 recorded_at**：对 `clips` 全部 615 条用 `fs.statSync` 的 mtime 回填
  `recorded_at`，格式为本地时区 ISO8601 `YYYY-MM-DDTHH:mm:ss`（不走 UTC），幂等且覆盖已有值。
  未重扫、未调用 ffmpeg。结果：`recorded_at IS NULL` 为 0，min=`2025-09-04T14:21:58`，
  max=`2026-11-14T20:36:45`。

- **卡 03 缩略图**：为每条记录在 1.5s 处抽一帧，宽 320px（短于 2s 的视频取 `min(1.5, 时长×0.6)`），
  存入 `thumbs\<id>.jpg` 并回写 `clips.thumb_path`。ffmpeg 并发上限 4，幂等（`thumb_path` 非空且文件存在即跳过），
  支持中断续跑；单条失败写 `work\thumb_errors.log`，不中断；进度经 IPC 推送 `{done, total}`。
  实现上消费 ffmpeg stderr、加 `-nostdin`、`-y` 覆盖与单文件 60s 超时，避免管道写满卡死和输出已存在报错。
  验收：`thumbs` 下 615 个 `.jpg`，`thumb_path IS NULL` 为 0，全部宽度 320，总大小约 8.43 MB；
  中途终止再续跑时，已提交的 250 条被跳过，未完成项才重做。

- **卡 04 网格界面**：主界面改为 CSS Grid 网格（窗口 1000 宽约 4 列），每格显示缩略图（16:9 填满）、
  右下角时长 `mm:ss`、底部录制日期 `YYYY-MM-DD`；顶部左侧「全部 615 段」、右侧预留搜索框位置。
  主进程新增 `getClips(offset, limit)`（默认每页 200），渲染层滚动到底部自动加载下一页，
  加载中显示提示、加载完显示「已全部加载」；单击格子加 2px 高亮且互斥。
  注册自定义协议 `thumb://`（`standard/secure/supportFetchAPI/stream`），`protocol.handle` 映射到 `thumbs` 目录，
  渲染层用 `thumb://img/<id>.jpg`；文件名经 `path.basename` + 根目录校验防目录穿越，结构预留卡 05 的 video 扩展。
  未使用 `webSecurity:false` 或 base64。

- **卡 05 详情面板 + 播放器**：去掉 Electron 默认菜单栏（`Menu.setApplicationMenu(null)`）。
  左右分栏：左侧网格占 2/3，右侧详情栏固定 380px；选中片段后右侧显示原生 `<video>` 播放器（16:9）、
  文件名/时长/分辨率/大小/录制时间/完整路径，以及播放暂停按钮、进度条、当前/总时长。
  播放 src 走自定义协议 `thumb://video/<id>`，协议按 `fs.createReadStream` 手动处理 Range，
  返回 206 + `Content-Range` + `Accept-Ranges: bytes`，支持进度条拖动与 seek。
  键盘：空格播放/暂停，←/→ 前进后退 5 秒；双击格子调用 `shell.showItemInFolder` 定位文件。
  切换选中时停掉上一个视频并清空进度，避免双声音。未做倍速/画中画/全屏/字幕/自定义皮肤。
  Range 逻辑已用纯 Node 校验：完整请求 200、`bytes=0-1023` 返回 206 且字节数正确、非法范围 416。

- **卡 06 标签和备注**：右侧详情栏新增标签区与备注区。标签渲染为 chips（背景用 `tags.color`，
  无色用默认灰），末尾「＋」按钮弹输入框，可选已有标签或输入新名回车创建；chip 支持小 × 或右键移除。
  备注为单行输入框，写入 `clips.note`。数字键 1/2/3 对应使用频率前三个标签（详情栏显示 1/2/3 徽标），
  按一下切换加/移除。详情栏底部「管理标签」可新建（名字+颜色）、改名、删除（外键 CASCADE 连带移除）、
  显示每个标签使用次数。验收：新建「五杀」按 1 打上、重启仍在，管理标签计数 1，写备注重启仍在，
  再按 1 移除后计数 0。

- **卡 07 搜索**：顶部搜索框启用，300ms 防抖查询。主进程三路合并：
  FTS5（仅 3 字及以上，`MATCH "词"`）+ `filename/note` 的 LIKE 兜底（转义 `%_`）+ 标签 JOIN
  `clip_tags×tags` 的 LIKE，三路并集去重后按 `recorded_at DESC` 一次性返回全部匹配（上限 615，不分页）。
  标题在「全部 615 段」与「N 条结果」间切换，无结果显示「没有匹配的片段」，搜索时网格回到顶部，
  搜出的片段仍可点选、播放。验收：5 个「五杀」标签 + 1 条备注，搜「五杀」得 6 条；单字「杀」走
  LIKE 兜底有结果；清空搜索框回到「全部 615 段」。

- **卡 08 组合过滤**：`searchClips` 重构为 `queryClips`，一次接受 `search / tagIds / months /
  durationRange / offset / limit`，所有条件之间 AND。标签多选为 AND（必须同时拥有），月份为 OR
  （按 `recorded_at` 前 7 位），时长三档 `<30s / 30–60s / >60s`；条件为空不参与过滤。
  左侧新增可折叠筛选栏（默认展开，宽 220px），含标签复选（带计数）、月份复选（带计数）、时长单选；
  顶部显示「全部 615 段 / N 条结果」+ 活跃条件 chips（× 单独取消）+「清空筛选」；300ms 防抖，
  筛选与搜索交集，网格回顶。新增 `getFilterStats()` 返回总数、时长三档、月份聚合。

- **卡 09 截取导出**：右侧播放器进度条加可拖动的入点/出点标记（显示 mm:ss，默认入 0/出 总时长，
  拖动 seek 对位），显示「已选 X.X 秒」；「设入点/设出点」按钮（快捷键 I/O）与「截取并复制」按钮。
  导出用 `ffmpeg -y -ss <入> -i <源> -t <时长> -c copy <输出>`，输出到 `exports\`，文件名
  `原名_入点秒_出点秒.mp4`，同名自动加 `_2/_3` 不覆盖；成功后经 `Set-Clipboard` 写入剪贴板。
  导出中显示「导出中…」并禁用按钮，成功「已复制到剪贴板」，失败显示 ffmpeg stderr 最后两行。
  实测 `-c copy` 偏差：3 个标记 10 秒样本实际 11.01s / 10.99s / 10.03s，偏差 +1.01s / +0.99s / +0.03s。

- **卡 10 打包**：统一路径模块 `src/main/paths.ts`，`DATA_ROOT` 在打包后为 `app.getPath('userData')`（`%APPDATA%\ClipDesk`），开发时为项目根目录；`DB_PATH / THUMBS_DIR / EXPORTS_DIR / WORK_DIR` 全部从该根目录派生，启动时 `mkdirSync` 创建。首次启动数据迁移：userData 无库且 `D:\ClipDesk\data\library.db` 存在时复制库和缩略图，完成后写 `.migrated` 标记，只做一次，失败走空库流程。ffmpeg 打包后用 `process.resourcesPath/bin/ffmpeg.exe`（`extraResources` 配置），better-sqlite3 用 `asarUnpack` 解压。`electron-builder.yml` 配置 portable + nsis 双目标，`npmRebuild: false`（N-API 不需要重建）。`vite.config.ts` 加 `base: './'`，打包后 `index.html` 用相对路径 `./assets/xxx.js`，避免 `file://` 加载时绝对路径解析到磁盘根目录导致白屏。验收：`npm run build` 成功，portable exe 247.9MB，双击启动窗口显示 615 段网格、缩略图、筛选栏、详情栏，preload 正常，桌面复制后仍能启动。

- **卡 10 补：扫描入口恢复**：顶部左侧「全部 615 段」右边加「＋ 添加文件夹」按钮（有边框、醒目）和「生成缩略图」按钮。点击弹目录选择框 → 扫描 → 顶部显示「正在扫描 12/34」进度。扫描完成后自动对**本次新增**的片段生成缩略图（`generateThumbnailsForClips` 只处理指定 ID，不全库重跑），扫完即可看到画面。`ScanResult` 新增 `insertedIds`，扫描时收集新增片段 ID。验收：打包版顶部可见「＋ 添加文件夹」，userData 库 615 条、缩略图 615 张，扫描逻辑与自动缩略图已实现。

- **卡 10 补：扫描 recorded_at 修复**：`src/main/timeFormat.ts` 新增公共函数 `formatLocalIso(date)`，从 backfill.ts 抽出「mtime → 本地时区 ISO8601」逻辑，两边共用。`scanner.ts` 的 INSERT 语句加 `recorded_at` 列，值取 `fs.statSync(file).mtime` 格式化结果，新扫描片段入库即有日期，不再依赖后续回填。扫描完成后对全库 `recorded_at IS NULL` 的记录跑一次回填（`backfillRecordedAt` 已改为只处理 NULL 行）。验收：开发库 615 条 recorded_at NULL 为 0，副本库模拟扫描 INSERT 验证 recorded_at 正确写入，格式为本地时区 YYYY-MM-DDTHH:mm:ss 无 UTC 后缀。

## 2. 下一步

- **卡 11**：已完成。见下方「卡 11」小节。

## 卡 11：AI 精彩/普通自动判定

- **方案调整**：原计划用 ffmpeg `select=gt(scene,0.25)` 场景切换检测。实测发现 scene 分数与「精彩」标签完全不相关（F1=0%），原因是游戏录像的「精彩」时刻是同一场内的激烈动作，不伴随场景切换。改用 `signalstats` 滤镜的 **YDIF（帧间亮度差分）** 作为运动强度信号，直接衡量画面变化。
- **音频能量信号**：评估了 `astats` 的 RMS_level，与「精彩」标签也无相关性（F1=0%），未采用。
- **最佳配置**：YDIF 阈值=15，AI 分数阈值=0.35。
- **评估结果**（labels.csv 120 条）：召回率 96.4%，精确率 48.6%，总体准确率 51.7%，F1 64.6%。混淆矩阵 TP=53 FP=56 FN=2 TN=9。
- **实现文件**：`src/main/aiLabeler.ts`（YDIF 分析 + 并发 4 + 写库），`src/main/index.ts`（IPC：`ai:analyze-one` / `ai:analyze-by-ids` / `ai:analyze-all`），`src/preload/index.ts`（bridge 函数），`src/shared/clips.ts`（AI 类型）。
- **性能**：单条平均 2.55s，615 条并发 4 预计约 6.5 分钟，远低于 15 分钟目标。
- **验证**：`npm run typecheck` 零错误；副本库 5 条片段测试全部通过，ai_score / ai_label / ai_segment / ai_checked_at 正确写入，测完删除 test.db。
- **未做**：UI 未动（右侧详情栏 AI 标记、左侧筛选栏 AI 判定维度），按用户要求先跑通主进程。

## 3. 已知约束（不要违反）

- **没有 ffprobe**。读视频元数据只能用 `ffmpeg -i` 解析 stderr 的 Duration 和 Stream 行。
  不要装 ffprobe-static，不要装 ffmpeg-static。
- ffmpeg 路径：`node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe`，已装好，不要重装。
- `data\labels.csv` 是人工标注的评估集（120 条），**只读**，任何情况下不得修改。
- `D:\GameVideos\` 下一切只读：不移动、不改名、不删除、不复制。
- 主进程与 preload 用 CJS，渲染层用 ESM；`package.json` 保持 `"type": "commonjs"`。
- 数据库路径由 `src/main/paths.ts` 统一管理：开发时 `D:\ClipDesk\data\library.db`，打包后为 `%APPDATA%\ClipDesk\data\library.db`（userData）。
- **搜索的短词要兜底**：FTS5 的 `trigram` 分词要求查询词至少 3 个字符。
  实测「五杀」这种 2 字词命中 0 条，而「aaa_五杀」能命中。
  卡 07 必须加 `LIKE '%词%'` 兜底，否则用户搜「五杀」永远是空。
- **better-sqlite3 13.x 用 N-API，不需要 `electron-rebuild`**。
  自带的 `prebuilds/win32-x64.node` 在 Electron 里可以直接加载，也不需要 Visual Studio。
  试过 `npx @electron/rebuild` 会失败（找不到 MSVC），那是**错的路线**，别重试。
- **测试/验收/临时脚本一律用副本库**。先 `copy data\library.db work\test.db`，
  所有增删改只在 `work\test.db` 上做，测完删掉这个文件。
  `data\library.db` 只允许 SELECT，绝对不许 DELETE / UPDATE / DROP。

## 4. 当前能跑的命令

| 命令 | 作用 | 当前状态 |
|---|---|---|
| `npm run dev` | 启动开发环境（Vite + Electron） | 正常 |
| `npm run typecheck` | TypeScript 类型检查 | 零错误 |
| `npm run build` | 打包 portable exe + nsis 安装包 | 成功，输出 `dist/` |
| 界面「选择文件夹并扫描」 | 扫描指定目录并入库 | 已验证 `D:\GameVideos\lolhighlight` 615 条 |
| IPC `ai:analyze-one` | 分析单条片段的 AI 标签 | 已实现，YDIF 运动密度打分 |
| IPC `ai:analyze-by-ids` | 批量分析指定片段 | 已实现，并发 4 |
| IPC `ai:analyze-all` | 全库分析未打标签的片段 | 已实现，并发 4 |
| `node work/eval-ai-labels.js` | 评估脚本：120 条标注跑 YDIF 扫描阈值 | 已运行，最佳 F1=64.6% |
| `node work/test-ai-module.js` | 模块验证：副本库 5 条片段测试 | 已通过 |
