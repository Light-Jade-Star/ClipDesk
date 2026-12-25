/**
 * 卡 11 OCR 全量批处理脚本。
 * 并发 5，跑 qwen-vl-ocr，解析事件，写库。
 * 断点续跑：自动跳过 ai_checked_at 非空的片段。
 *
 * 用法：node scripts/ai-batch.js
 */
const fs = require('fs')
const path = require('path')

const PROJECT_ROOT = path.resolve(__dirname, '..')

// ---- 1. 编译 aiLabeler.ts → dist-electron/aiLabeler.cjs ----

const AI_LABELER_SRC = path.join(PROJECT_ROOT, 'src', 'main', 'aiLabeler.ts')
const AI_LABELER_OUT = path.join(PROJECT_ROOT, 'dist-electron', 'aiLabeler.cjs')

async function ensureCompiled() {
  const srcMtime = fs.statSync(AI_LABELER_SRC).mtimeMs
  const outExists = fs.existsSync(AI_LABELER_OUT)
  const outMtime = outExists ? fs.statSync(AI_LABELER_OUT).mtimeMs : 0

  if (outExists && outMtime >= srcMtime) {
    console.log('[ai-batch] aiLabeler.cjs 已存在，跳过编译')
    return
  }

  console.log('[ai-batch] 编译 aiLabeler.ts → dist-electron/aiLabeler.cjs')
  const { rolldown } = require('rolldown')
  const bundle = await rolldown({
    input: { aiLabeler: AI_LABELER_SRC },
    external: ['electron', 'better-sqlite3', '@ffmpeg-installer/ffmpeg', /^node:/],
  })
  await bundle.write({
    format: 'cjs',
    dir: path.dirname(AI_LABELER_OUT),
    entryFileNames: 'aiLabeler.cjs',
  })
  await bundle.close()
  console.log('[ai-batch] 编译完成')
}

// ---- 2. 并发池 ----

const MAX_CONCURRENCY = 5
const RATE_LIMIT_CONCURRENCY = 2
const RATE_LIMIT_DELAY_MS = 10000
const PROGRESS_INTERVAL = 50
const FAILED_LOG = path.join(PROJECT_ROOT, 'work', 'ai-failed.txt')

async function main() {
  console.log('=== ClipDesk OCR 全量批处理 ===\n')

  // 解析 --limit 参数
  const limitArg = process.argv.indexOf('--limit')
  const limit = limitArg >= 0 ? parseInt(process.argv[limitArg + 1], 10) : null

  await ensureCompiled()

  // 导入编译好的 aiLabeler（paths.ts 已自动降级，纯 Node 不需要 mock）
  const { analyzeOneClip } = require(AI_LABELER_OUT)
  const Database = require('better-sqlite3')

  const DB_PATH = path.join(PROJECT_ROOT, 'data', 'library.db')
  const db = new Database(DB_PATH)

  // 断点续跑：只取未分析的
  let clips = db
    .prepare('SELECT id, path, filename, duration_ms FROM clips WHERE ai_checked_at IS NULL')
    .all()

  if (limit !== null && limit > 0 && clips.length > limit) {
    clips = clips.slice(0, limit)
    console.log(`已通过 --limit ${limit} 截断，实际取前 ${clips.length} 条`)
  }

  const total = clips.length
  if (total === 0) {
    console.log('没有待分析的片段，全部已完成。')
    db.close()
    return
  }

  console.log(`待分析：${total} 条，并发 ${MAX_CONCURRENCY}\n`)

  // 清空失败日志（每次运行重新开始记录）
  fs.writeFileSync(FAILED_LOG, '')

  let cursor = 0
  let activeWorkers = 0
  let targetConcurrency = MAX_CONCURRENCY
  let rateLimitCount = 0
  let restoring = false
  let done = 0
  let success = 0
  let failed = 0
  const failedIds = []
  const startTime = Date.now()

  const processOne = async (clip) => {
    try {
      await analyzeOneClip(clip.id)
      success++
    } catch (err) {
      failed++
      failedIds.push(clip.id)
      const message = err instanceof Error ? err.message : String(err)
      // 追加写失败日志
      const line = `${clip.id}\t${clip.filename}\t${message}\n`
      fs.appendFileSync(FAILED_LOG, line)

      if (message.includes('429')) {
        rateLimitCount++
        targetConcurrency = RATE_LIMIT_CONCURRENCY
        if (!restoring) {
          restoring = true
          console.warn(`\n  [429] 并发降到 ${RATE_LIMIT_CONCURRENCY}，${RATE_LIMIT_DELAY_MS / 1000}s 后恢复`)
          setTimeout(() => {
            targetConcurrency = MAX_CONCURRENCY
            restoring = false
            console.log(`  [恢复] 并发回到 ${MAX_CONCURRENCY}`)
            spawnIfNeeded()
          }, RATE_LIMIT_DELAY_MS)
        }
      }
      console.error(`  ✗ id=${clip.id}  ${message}`)
    } finally {
      done++
      activeWorkers--
      spawnIfNeeded()
    }
  }

  const spawnIfNeeded = () => {
    while (activeWorkers < targetConcurrency && cursor < clips.length) {
      const clip = clips[cursor++]
      activeWorkers++
      processOne(clip)
    }
  }

  spawnIfNeeded()

  // 等待全部完成
  await new Promise((resolve) => {
    const check = () => {
      if (activeWorkers === 0 && cursor >= clips.length) resolve()
      else setTimeout(check, 100)
    }
    check()
  })

  const totalElapsed = Date.now() - startTime

  // ---- 打印汇总 ----
  console.log('\n\n=== 结果汇总 ===')
  console.log(`成功 ${success} 条，失败 ${failed} 条`)
  console.log(`总耗时：${(totalElapsed / 1000).toFixed(1)}s（${(totalElapsed / 1000 / 60).toFixed(1)} 分钟）`)

  if (rateLimitCount > 0) {
    console.log(`429 限流次数：${rateLimitCount} 次`)
  }

  if (failed > 0) {
    console.log(`失败片段已写入：${path.relative(PROJECT_ROOT, FAILED_LOG)}`)
    console.log(`失败 ID：${failedIds.join(', ')}`)
  }

  // 统计筛选
  const killCount = db
    .prepare(
      `SELECT COUNT(*) c FROM clips WHERE ai_segment LIKE '%双杀%' OR ai_segment LIKE '%三杀%'
        OR ai_segment LIKE '%四杀%' OR ai_segment LIKE '%五杀%'
        OR ai_segment LIKE '%Triple Kill%' OR ai_segment LIKE '%Quadra Kill%'
        OR ai_segment LIKE '%Penta Kill%'`,
    )
    .get().c
  const towerRiftCount = db
    .prepare(
      `SELECT COUNT(*) c FROM clips WHERE ai_segment LIKE '%防御塔%' OR ai_segment LIKE '%水晶%'
        OR ai_segment LIKE '%巨龙%' OR ai_segment LIKE '%男爵%'
        OR ai_segment LIKE '%峡谷先锋%' OR ai_segment LIKE '%大龙%'`,
    )
    .get().c

  console.log(`\n「有连杀提示」：${killCount} 条`)
  console.log(`「有推塔/资源」：${towerRiftCount} 条`)

  db.close()
}

main().catch((err) => {
  console.error('[ai-batch] 脚本失败：', err)
  process.exit(1)
})
