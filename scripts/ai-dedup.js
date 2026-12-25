/**
 * 卡 11 事件去重重算：不调 API，读 ai_segment 原始事件，去重后重写 ai_label / ai_score。
 * 用法：node scripts/ai-dedup.js
 */
const fs = require('fs')
const path = require('path')

const PROJECT_ROOT = path.resolve(__dirname, '..')
const AI_LABELER_SRC = path.join(PROJECT_ROOT, 'src', 'main', 'aiLabeler.ts')
const AI_LABELER_OUT = path.join(PROJECT_ROOT, 'dist-electron', 'aiLabeler.cjs')
const DB_PATH = path.join(PROJECT_ROOT, 'data', 'library.db')

async function ensureCompiled() {
  const srcMtime = fs.statSync(AI_LABELER_SRC).mtimeMs
  const outExists = fs.existsSync(AI_LABELER_OUT)
  const outMtime = outExists ? fs.statSync(AI_LABELER_OUT).mtimeMs : 0

  if (outExists && outMtime >= srcMtime) {
    console.log('[ai-dedup] aiLabeler.cjs 已存在，跳过编译')
    return
  }

  console.log('[ai-dedup] 编译 aiLabeler.ts')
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
  console.log('[ai-dedup] 编译完成')
}

async function main() {
  console.log('=== 事件去重重算（不调 API）===\n')

  await ensureCompiled()

  const { dedupEvents, eventsToSummary, computeInvalidRatio, reclassifyEvents } = require(AI_LABELER_OUT)
  const Database = require('better-sqlite3')

  const db = new Database(DB_PATH)

  // 读所有 ai_segment 非空且不是 "[]" 的片段
  const rows = db.prepare(`
    SELECT id, filename, duration_ms, ai_label, ai_score, ai_segment
    FROM clips
    WHERE ai_segment IS NOT NULL AND ai_segment != '[]'
  `).all()

  console.log(`待去重：${rows.length} 条\n`)

  let changed = 0
  const comparisons = []
  const levelCountsBefore = { 五杀: 0, 四杀: 0, 三杀: 0, 双杀: 0 }
  const levelCountsAfter = { 五杀: 0, 四杀: 0, 三杀: 0, 双杀: 0 }

  for (const row of rows) {
    let events
    try {
      events = JSON.parse(row.ai_segment)
    } catch {
      continue
    }

    if (!Array.isArray(events) || events.length === 0) continue

    // 先按新规则重新分类，再去重
    const reclassified = reclassifyEvents(events)
    const deduped = dedupEvents(reclassified, row.duration_ms)

    // 重新生成摘要和分数
    const invalidRatio = computeInvalidRatio(deduped)
    const isInvalid = invalidRatio >= 0.5
    const newSummary = isInvalid ? '无效' : eventsToSummary(deduped)
    const newScore = deduped.length

    const oldLabel = row.ai_label

    // 统计各等级连杀（用 ai_label 里的等级词）
    const levels = ['五杀', '四杀', '三杀', '双杀']
    for (const lv of levels) {
      if (oldLabel && oldLabel.includes(lv)) levelCountsBefore[lv]++
      if (newSummary && newSummary.includes(lv)) levelCountsAfter[lv]++
    }

    if (newSummary !== oldLabel) {
      changed++
      // 只重写 ai_label，ai_segment 和 ai_score 保持不变
      db.prepare('UPDATE clips SET ai_label = ? WHERE id = ?')
        .run(newSummary, row.id)

      // 记录对比（最多 10 条）
      if (comparisons.length < 10) {
        comparisons.push({
          id: row.id,
          filename: row.filename,
          oldLabel: oldLabel ?? 'NULL',
          newLabel: newSummary ?? 'NULL',
        })
      }
    }
  }

  // 全库连杀统计（用 ai_label 查，这是去重+重分类后的实际结果）
  const killAfter = db.prepare(`
    SELECT COUNT(*) c FROM clips WHERE ai_label LIKE '%连杀%'
  `).get().c

  console.log('=== 结果 ===\n')
  console.log(`修改了 ${changed} 条`)

  // 1. id=4 和 id=346
  const id4 = db.prepare('SELECT ai_label FROM clips WHERE id = 4').get()
  const id346 = db.prepare('SELECT ai_label FROM clips WHERE id = 346').get()
  console.log(`\n1. id=4 现在的 ai_label：${id4?.ai_label ?? 'NULL'}`)
  console.log(`   id=346 现在的 ai_label：${id346?.ai_label ?? 'NULL'}`)

  // 2. 全库等级分布
  console.log(`\n2. 全库等级分布：`)
  for (const lv of ['五杀', '四杀', '三杀', '双杀']) {
    console.log(`  ${lv}：重分类前 ${levelCountsBefore[lv]} 条 → 重分类后 ${levelCountsAfter[lv]} 条`)
  }

  // 3. 对比
  console.log(`\n3. 去重前后对比（前 ${Math.min(comparisons.length, 5)} 条）：`)
  for (const c of comparisons.slice(0, 5)) {
    console.log(`   id=${c.id}  ${c.filename}`)
    console.log(`     旧：${c.oldLabel}`)
    console.log(`     新：${c.newLabel}`)
  }

  // 4. 四档筛选统计
  console.log(`\n4. 四档筛选统计：`)
  const dist = {
    五杀: db.prepare("SELECT COUNT(*) c FROM clips WHERE ai_label LIKE '%五杀%'").get().c,
    三杀四杀: db.prepare("SELECT COUNT(*) c FROM clips WHERE ai_label LIKE '%三杀%' OR ai_label LIKE '%四杀%'").get().c,
    双杀: db.prepare("SELECT COUNT(*) c FROM clips WHERE ai_label LIKE '%双杀%'").get().c,
    推塔资源: db.prepare("SELECT COUNT(*) c FROM clips WHERE ai_label LIKE '%推塔%' OR ai_label LIKE '%资源%'").get().c,
  }
  console.log(`  有五杀：${dist.五杀} 条`)
  console.log(`  有三杀/四杀：${dist.三杀四杀} 条`)
  console.log(`  有双杀：${dist.双杀} 条`)
  console.log(`  有推塔/资源：${dist.推塔资源} 条`)

  db.close()
}

main().catch((err) => {
  console.error('[ai-dedup] 脚本失败：', err)
  process.exit(1)
})
