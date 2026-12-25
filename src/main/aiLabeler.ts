import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getDatabase } from './db'
import { getFfmpegPath, WORK_DIR } from './paths'
import { formatLocalIso } from './timeFormat'
import type { AiAnalysisResult, AiAnalyzeProgress, AiAnalyzeResult, AiLabel } from '../shared/clips'

// ---- 配置 ----

const API_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
const MODEL_NAME = 'qwen-vl-ocr'
const API_RETRY = 2
const API_RETRY_DELAY_MS = 3000
const API_TIMEOUT_MS = 180_000
const FFMPEG_TIMEOUT_MS = 120_000

// 并发控制
const MAX_CONCURRENCY = 5
const RATE_LIMIT_CONCURRENCY = 2
const RATE_LIMIT_DELAY_MS = 10_000

// ---- 提示词（固定）----

const OCR_PROMPT = '把这张图里所有的中文文字读出来，逐行输出，不要总结，不要翻译。'

// ---- API key ----

let apiKeyCache: string | null = null

function loadApiKey(): string {
  if (apiKeyCache) return apiKeyCache
  const envPath = path.join(__dirname, '..', '.env')
  const envContent = fs.readFileSync(envPath, 'utf8')
  const match = envContent.match(/DASHSCOPE_API_KEY=([^\s]+)/)
  if (!match) throw new Error('DASHSCOPE_API_KEY not found in .env')
  apiKeyCache = match[1]
  return apiKeyCache
}

// ---- 类型 ----

interface ClipRow {
  id: number
  path: string
  filename: string
  duration_ms: number | null
  ai_checked_at: string | null
}

interface OcrEvent {
  frame: number
  type: string
  text: string
}

// ---- 事件关键词规则 ----

interface EventRule {
  type: string
  test: (text: string) => boolean
}

// 连杀：只认全屏大字提示（短文本），排除聊天框第三人称叙述。
function isKillStreak(text: string): boolean {
  if (text.includes('击杀了') || text.includes('完成了一次') || text.includes('(暗影岛)') || text.includes('(服务器)')) {
    return false
  }
  return /^(双杀|三杀|四杀|五杀|Triple Kill|Quadra Kill|Penta Kill)[!！]*$/i.test(text.trim())
}

// 击杀播报：所有表示用户完成击杀的提示。
const KILL_ANNOUNCE_PATTERN =
  /你已经击杀|终结|正在大杀特杀|已经接近暴走|已经主宰比赛|已经无人能挡|已经变态杀戮|已经妖怪般的杀戮|已经超神/

const EVENT_RULES: EventRule[] = [
  { type: '连杀', test: isKillStreak },
  { type: '击杀', test: (text) => KILL_ANNOUNCE_PATTERN.test(text) },
  { type: '推塔', test: (text) => /防御塔已被摧毁|水晶/.test(text) },
  { type: '资源', test: (text) => /巨龙|男爵|峡谷先锋|大龙/.test(text) },
  { type: '无效', test: (text) => /推荐.*所有物品|装备|已阵亡|你已被击杀|复活倒计时/.test(text) },
  { type: '战场', test: (text) => /敌方被杀|友方被杀/.test(text) },
]

// 连杀等级排序（用于取最高等级）
const STREAK_LEVELS = ['双杀', '三杀', '四杀', '五杀']

function streakLevel(text: string): number {
  const trimmed = text.trim().replace(/[!！]/g, '')
  const idx = STREAK_LEVELS.indexOf(trimmed)
  return idx >= 0 ? idx : -1
}

// ---- 抽帧 ----

/**
 * 用 ffmpeg 抽 15 帧单列竖排，只保留顶部条带，输出到 work/ocr/<id>.jpg。
 * ffmpeg -y -loglevel error -i <文件> -vf "fps=15/<时长>,scale=1280:-2,crop=1280:160:0:0,tile=1x15:padding=3:color=0x101010" -frames:v 1 -q:v 2 <输出>
 */
function extractFrames(filePath: string, durationMs: number | null, clipId: number): Promise<string> {
  const outDir = path.join(WORK_DIR, 'ocr')
  fs.mkdirSync(outDir, { recursive: true })
  const outPath = path.join(outDir, `${clipId}.jpg`)

  if (durationMs === null || durationMs <= 0) {
    return Promise.reject(new Error('无法确定视频时长，无法抽帧'))
  }

  const durationSec = durationMs / 1000
  const fps = 15 / durationSec
  const vf = `fps=${fps},scale=1280:-2,crop=1280:160:0:0,tile=1x15:padding=3:color=0x101010`

  return new Promise((resolve, reject) => {
    const proc = spawn(
      getFfmpegPath(),
      [
        '-y',
        '-loglevel', 'error',
        '-nostdin',
        '-i', filePath,
        '-vf', vf,
        '-frames:v', '1',
        '-q:v', '2',
        outPath,
      ],
      { windowsHide: true },
    )

    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        proc.kill('SIGKILL')
        reject(new Error('ffmpeg 抽帧超时'))
      }
    }, FFMPEG_TIMEOUT_MS)

    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    proc.on('error', (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })

    proc.on('close', (code) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        if (code === 0 && fs.existsSync(outPath)) {
          resolve(outPath)
        } else {
          reject(new Error(`ffmpeg 退出码 ${code}：${stderr.slice(-300)}`))
        }
      }
    })
  })
}

// ---- OCR 调用 ----

/**
 * 调 qwen-vl-ocr，返回 OCR 原始文本。
 * 429 时重试 3 次，间隔 3 秒。
 */
async function callOcrApi(imageBase64: string): Promise<string> {
  const key = loadApiKey()
  const body = JSON.stringify({
    model: MODEL_NAME,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: OCR_PROMPT },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
        ],
      },
    ],
  })

  let lastError: Error | null = null

  for (let attempt = 1; attempt <= API_RETRY; attempt++) {
    try {
      const resp = await fetch(API_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      })

      if (resp.status === 429) {
        if (attempt < API_RETRY) {
          await new Promise((r) => setTimeout(r, API_RETRY_DELAY_MS))
          continue
        }
        throw new Error('API 限流（429），重试 3 次仍失败')
      }

      if (!resp.ok) {
        const errText = await resp.text()
        throw new Error(`API ${resp.status}: ${errText.slice(0, 200)}`)
      }

      const data = await resp.json()
      const content: string = data.choices[0].message.content
      return content
    } catch (err) {
      lastError = err as Error
      if (attempt < API_RETRY && err instanceof Error && err.message.includes('429')) {
        continue
      }
      throw err
    }
  }

  throw lastError ?? new Error('API 调用失败')
}

// ---- 事件解析 ----

/**
 * 从 OCR 返回文本中解析事件。
 * 返回格式：每行 `x,y,w,h,angle,文字`，帧号 = round(y / 163)。
 */
function parseEvents(ocrText: string): OcrEvent[] {
  const events: OcrEvent[] = []

  // OCR 偶尔返回空响应或非字符串，做防御性处理。
  if (!ocrText || typeof ocrText !== 'string') {
    return events
  }

  const lines = ocrText.trim().split('\n')

  for (const line of lines) {
    // 跳过空行
    if (!line.trim()) continue

    // 解析 OCR 返回格式：x,y,w,h,angle,文字
    // 最后一段是文字，前面是 x,y,w,h,angle
    const parts = line.split(',')
    if (parts.length < 6) continue

    const yStr = parts[1]?.trim()
    const y = parseFloat(yStr)
    if (isNaN(y)) continue

    const text = parts.slice(5).join(',').trim()
    if (!text) continue

    const frame = Math.round(y / 163)
    if (frame < 1 || frame > 15) continue

    // 匹配事件类型
    for (const rule of EVENT_RULES) {
      if (rule.test(text)) {
        events.push({ frame, type: rule.type, text })
        break
      }
    }
  }

  return events
}

/**
 * 按当前 EVENT_RULES 重新分类已有事件（供重算脚本使用）。
 * 读出 ai_segment 里的旧事件，根据 text 重新匹配类型，返回新事件数组。
 * 不匹配任何规则的事件直接丢弃。
 */
export function reclassifyEvents(events: OcrEvent[]): OcrEvent[] {
  const result: OcrEvent[] = []
  for (const ev of events) {
    const text = ev.text ?? ''
    for (const rule of EVENT_RULES) {
      if (rule.test(text)) {
        result.push({ frame: ev.frame, type: rule.type, text })
        break
      }
    }
    // 不匹配任何规则 → 丢弃（聊天框第三人称播报等）
  }
  return result
}

/**
 * 去重：合并同一播报在连续帧上的重复事件。
 *
 * 一条击杀播报在屏幕上停留约 3 秒，15 帧覆盖全片，每帧间隔 = duration/15 秒。
 * 播报覆盖的帧数 = 3 / (duration/15) = 45/duration。
 * 合并窗口 = max(1, round(45 / duration_sec))，短则 1 帧不合并，长则最多合并数帧。
 *
 * 规则：
 * 1. 同一帧内 text 相同的，只保留 1 条
 * 2. text 相同、frame 相差 ≤ mergeWindow 的，合并为 1 条（保留最小 frame）
 */
export function dedupEvents(events: OcrEvent[], durationMs: number | null): OcrEvent[] {
  if (events.length === 0) return events

  const durationSec = durationMs !== null && durationMs > 0 ? durationMs / 1000 : null
  const mergeWindow = durationSec !== null
    ? Math.max(1, Math.round(45 / durationSec))
    : 1

  // 先按帧号排序，再按 (type, text) 去重合并
  const sorted = [...events].sort((a, b) => {
    if (a.frame !== b.frame) return a.frame - b.frame
    return a.text.localeCompare(b.text)
  })

  const result: OcrEvent[] = []
  let last: OcrEvent | null = null

  for (const ev of sorted) {
    if (last && last.type === ev.type && last.text === ev.text) {
      // 同一播报的连续帧：如果 frame 差在合并窗口内，合并（保留 last 的 frame）
      if (ev.frame - last.frame <= mergeWindow) {
        // 合并：不新增，保留 last
        continue
      }
    }
    result.push(ev)
    last = ev
  }

  return result
}

// ---- 聚类：把击杀播报和连杀提示合并为一次「连杀」或一次「击杀」----

interface KillCluster {
  type: '连杀' | '击杀'
  level: number // 连杀等级索引（0=双杀, 1=三杀, 2=四杀, 3=五杀），击杀为 -1
}

/**
 * 聚类击杀类事件。
 * 规则：
 * - 过滤出连杀和击杀事件，按 frame 排序
 * - 相邻事件 frame 差 ≤ 2 归为一组
 * - 组内有连杀 → 1 次连杀，等级取组内最高
 * - 组内只有击杀 → 1 次击杀
 */
export function clusterKillEvents(events: OcrEvent[]): KillCluster[] {
  const killEvents = events.filter(
    (ev) => ev.type === '连杀' || ev.type === '击杀',
  )

  if (killEvents.length === 0) return []

  // 按 frame 排序
  const sorted = [...killEvents].sort((a, b) => a.frame - b.frame)

  const clusters: KillCluster[] = []
  let current: { events: OcrEvent[] } | null = null

  for (const ev of sorted) {
    if (current === null) {
      current = { events: [ev] }
      continue
    }
    // frame 差 ≤ 2 → 归入当前组
    if (ev.frame - current.events[current.events.length - 1].frame <= 2) {
      current.events.push(ev)
    } else {
      // 结束当前组，生成 cluster
      clusters.push(buildCluster(current.events))
      current = { events: [ev] }
    }
  }
  if (current !== null) {
    clusters.push(buildCluster(current.events))
  }

  return clusters
}

function buildCluster(events: OcrEvent[]): KillCluster {
  const hasStreak = events.some((ev) => ev.type === '连杀')
  if (hasStreak) {
    // 取最高等级
    let maxLevel = -1
    for (const ev of events) {
      if (ev.type === '连杀') {
        const lvl = streakLevel(ev.text)
        if (lvl > maxLevel) maxLevel = lvl
      }
    }
    return { type: '连杀', level: maxLevel }
  }
  return { type: '击杀', level: -1 }
}

/**
 * 计算「无效」帧占比。
 * 统计 15 帧里命中无效关键词的帧数（按帧号去重），除以总帧数 15。
 * 返回 0~1 的比例。
 */
export function computeInvalidRatio(events: OcrEvent[]): number {
  const invalidFrames = new Set<number>()
  for (const ev of events) {
    if (ev.type === '无效') {
      invalidFrames.add(ev.frame)
    }
  }
  return invalidFrames.size / 15
}

/**
 * 把事件列表转成人类可读的摘要。
 *
 * 击杀类事件先聚类（连杀播报 + 紧随其后的连杀提示合并为一次连杀），
 * 再按等级统计。格式示例：
 *   "击杀×3、五杀"
 *   "击杀×1、双杀"
 *   "双杀×2、推塔×1"
 *
 * 无效和战场事件不计入摘要。
 */
export function eventsToSummary(events: OcrEvent[]): string | null {
  const parts: string[] = []

  // 聚类击杀类事件
  const clusters = clusterKillEvents(events)

  // 统计击杀次数
  let killCount = 0
  const streakCounts: number[] = [0, 0, 0, 0] // 双杀、三杀、四杀、五杀

  for (const cluster of clusters) {
    if (cluster.type === '击杀') {
      killCount++
    } else if (cluster.level >= 0) {
      streakCounts[cluster.level]++
    }
  }

  // 击杀
  if (killCount > 0) {
    parts.push(`击杀×${killCount}`)
  }

  // 连杀（从高到低排列）
  for (let i = streakCounts.length - 1; i >= 0; i--) {
    if (streakCounts[i] > 0) {
      const name = STREAK_LEVELS[i]
      parts.push(streakCounts[i] > 1 ? `${name}×${streakCounts[i]}` : name)
    }
  }

  // 推塔 / 资源
  const towerCount = events.filter((ev) => ev.type === '推塔').length
  if (towerCount > 0) parts.push(`推塔×${towerCount}`)

  const resourceCount = events.filter((ev) => ev.type === '资源').length
  if (resourceCount > 0) parts.push(`资源×${resourceCount}`)

  if (parts.length === 0) return null
  return parts.join('、')
}

// ---- 清理旧数据 ----

/**
 * 跑之前先清空旧的 AI 数据，避免新旧数据混在一起。
 */
export function clearOldAiData(): void {
  const db = getDatabase()
  db.prepare(
    'UPDATE clips SET ai_label = NULL, ai_score = NULL, ai_segment = NULL, ai_checked_at = NULL',
  ).run()
}

// ---- 单条分析 ----

/**
 * 分析单个片段：抽帧 → OCR → 解析事件 → 写库。
 * threshold 参数保留以兼容 IPC 签名，新方案不再使用。
 */
export async function analyzeOneClip(clipId: number, _threshold?: number): Promise<AiAnalysisResult> {
  const db = getDatabase()
  const clip = db
    .prepare('SELECT id, path, filename, duration_ms FROM clips WHERE id = ?')
    .get(clipId) as ClipRow | undefined

  if (!clip) {
    throw new Error(`片段不存在：id=${clipId}`)
  }

  // 1. 抽帧
  const imagePath = await extractFrames(clip.path, clip.duration_ms, clipId)

  // 2. 转 base64
  const imageBuffer = fs.readFileSync(imagePath)
  const imageBase64 = imageBuffer.toString('base64')

  // 3. 调 OCR
  const ocrText = await callOcrApi(imageBase64)

  // 4. 解析事件 + 去重
  const rawEvents = parseEvents(ocrText)
  const events = dedupEvents(rawEvents, clip.duration_ms)
  const invalidRatio = computeInvalidRatio(events)
  const normalSummary = eventsToSummary(events)

  // 5. 按比例判定是否标记「无效」
  //    无效帧占比 >= 50% → ai_label 写「无效」
  //    否则 → ai_label 写正常摘要（无效帧仍记入 ai_segment，不影响筛选）
  const isInvalid = invalidRatio >= 0.5
  const summary: string | null = isInvalid ? '无效' : normalSummary
  const segmentJson = JSON.stringify(events)
  const eventCount = events.length
  const checkedAt = formatLocalIso(new Date())

  // 6. 写库
  db.prepare(
    'UPDATE clips SET ai_score = ?, ai_label = ?, ai_segment = ?, ai_checked_at = ? WHERE id = ?',
  ).run(eventCount, summary, segmentJson, checkedAt, clipId)

  return {
    clipId,
    ai_score: eventCount,
    ai_label: summary as AiLabel,
    ai_segment: segmentJson,
    ai_checked_at: checkedAt,
    ai_reason: null,
  }
}

// ---- 并发处理引擎 ----

/**
 * 并发分析一批片段。
 * - 并发 5，429 时降到 2，等 10 秒恢复
 * - 单条超时 180s，失败重试 2 次
 */
async function runConcurrent(
  clips: ClipRow[],
  onProgress: (progress: AiAnalyzeProgress) => void,
  clearFirst: boolean,
): Promise<AiAnalyzeResult> {
  const db = getDatabase()
  const total = clips.length
  const result: AiAnalyzeResult = { total, done: 0, scored: 0, failed: 0, skipped: 0 }

  if (clearFirst) {
    clearOldAiData()
  }

  const pending = clips.filter((c) => c.ai_checked_at === null)
  result.skipped = total - pending.length

  let cursor = 0
  let activeWorkers = 0
  let targetConcurrency = MAX_CONCURRENCY
  let rateLimitCount = 0
  let restoring = false

  const processOne = async (clip: ClipRow): Promise<void> => {
    try {
      await analyzeOneClip(clip.id)
      result.scored++
    } catch (error) {
      result.failed++
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('429')) {
        rateLimitCount++
        targetConcurrency = RATE_LIMIT_CONCURRENCY
        if (!restoring) {
          restoring = true
          console.warn(`[aiLabeler] 429 限流，并发降到 ${RATE_LIMIT_CONCURRENCY}，${RATE_LIMIT_DELAY_MS / 1000}s 后恢复`)
          setTimeout(() => {
            targetConcurrency = MAX_CONCURRENCY
            restoring = false
            console.log(`[aiLabeler] 并发恢复为 ${MAX_CONCURRENCY}`)
            spawnIfNeeded()
          }, RATE_LIMIT_DELAY_MS)
        }
      }
      console.error(`[aiLabeler] 分析失败 id=${clip.id}：${message}`)
    }
  }

  const spawnIfNeeded = (): void => {
    // 持续补充 worker，直到活跃数达到目标并发或没有剩余片段
    while (activeWorkers < targetConcurrency && cursor < pending.length) {
      const clip = pending[cursor++]
      activeWorkers++
      processOne(clip).finally(() => {
        activeWorkers--
        result.done++
        onProgress({ done: result.done, total: pending.length })
        // 完成后继续补充
        spawnIfNeeded()
      })
    }
  }

  // 启动并发
  spawnIfNeeded()

  // 等待所有 worker 完成
  await new Promise<void>((resolve) => {
    const check = (): void => {
      if (activeWorkers === 0 && cursor >= pending.length) {
        resolve()
      } else {
        setTimeout(check, 100)
      }
    }
    check()
  })

  if (rateLimitCount > 0) {
    console.log(`[aiLabeler] 429 限流共出现 ${rateLimitCount} 次`)
  }

  return result
}

// ---- 批量分析 ----

/**
 * 批量分析指定片段 ID。并发 5，429 降级。
 */
export async function analyzeClipsByIds(
  clipIds: number[],
  _threshold: number,
  onProgress: (progress: AiAnalyzeProgress) => void,
): Promise<AiAnalyzeResult> {
  const db = getDatabase()
  const placeholders = clipIds.map(() => '?').join(',')
  const clips = db
    .prepare(
      `SELECT id, path, filename, duration_ms, ai_checked_at FROM clips WHERE id IN (${placeholders})`,
    )
    .all(...clipIds) as ClipRow[]

  return runConcurrent(clips, onProgress, true)
}

/**
 * 分析全库中尚未打 AI 标签的片段。并发 5，429 降级。
 */
export async function analyzeAllClips(
  _threshold: number,
  onProgress: (progress: AiAnalyzeProgress) => void,
): Promise<AiAnalyzeResult> {
  const db = getDatabase()
  const clips = db
    .prepare('SELECT id, path, filename, duration_ms, ai_checked_at FROM clips')
    .all() as ClipRow[]

  return runConcurrent(clips, onProgress, true)
}
