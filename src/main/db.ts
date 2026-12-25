import Database from 'better-sqlite3'
import type { Clip, ClipPage, QueryClipsParams, FilterStats, AiFilters } from '../shared/clips'
import type { Tag, TagWithUsage } from '../shared/tags'
import { DB_PATH } from './paths'

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS clips (
  id            INTEGER PRIMARY KEY,
  path          TEXT UNIQUE NOT NULL,
  filename      TEXT NOT NULL,
  size_bytes    INTEGER,
  duration_ms   INTEGER,
  width         INTEGER,
  height        INTEGER,
  recorded_at   TEXT,
  created_at    TEXT,
  thumb_path    TEXT,
  note          TEXT,
  ai_label      TEXT,
  ai_score      REAL,
  ai_segment    TEXT,
  ai_checked_at TEXT
);

CREATE TABLE IF NOT EXISTS tags (
  id    INTEGER PRIMARY KEY,
  name  TEXT UNIQUE NOT NULL,
  color TEXT
);

CREATE TABLE IF NOT EXISTS clip_tags (
  clip_id INTEGER REFERENCES clips(id) ON DELETE CASCADE,
  tag_id  INTEGER REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (clip_id, tag_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS clips_fts USING fts5(
  filename, note, content='clips', content_rowid='id', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS clips_ai AFTER INSERT ON clips BEGIN
  INSERT INTO clips_fts(rowid, filename, note) VALUES (new.id, new.filename, new.note);
END;

CREATE TRIGGER IF NOT EXISTS clips_ad AFTER DELETE ON clips BEGIN
  INSERT INTO clips_fts(clips_fts, rowid, filename, note)
  VALUES('delete', old.id, old.filename, old.note);
END;

CREATE TRIGGER IF NOT EXISTS clips_au AFTER UPDATE ON clips BEGIN
  INSERT INTO clips_fts(clips_fts, rowid, filename, note)
  VALUES('delete', old.id, old.filename, old.note);
  INSERT INTO clips_fts(rowid, filename, note) VALUES (new.id, new.filename, new.note);
END;
`

let instance: Database | null = null

export function initDatabase(): Database {
  if (instance) {
    return instance
  }

  const db = new Database(DB_PATH)
  db.exec(SCHEMA_SQL)
  instance = db
  return db
}

export function getDatabase(): Database {
  if (!instance) {
    return initDatabase()
  }
  return instance
}

export function getClips(offset: number, limit: number): ClipPage {
  const db = getDatabase()
  const total = (db.prepare('SELECT count(*) AS c FROM clips').get() as { c: number }).c
  const items = db
    .prepare(
      'SELECT id, path, filename, size_bytes, duration_ms, width, height, recorded_at, thumb_path, ai_label, ai_score, ai_segment FROM clips ORDER BY id LIMIT ? OFFSET ?',
    )
    .all(limit, offset) as Clip[]
  return { items, total }
}

export function getClipById(id: number): Clip | null {
  const db = getDatabase()
  const row = db
    .prepare(
      'SELECT id, path, filename, size_bytes, duration_ms, width, height, recorded_at, thumb_path, ai_label, ai_score, ai_segment FROM clips WHERE id = ?',
    )
    .get(id) as Clip | undefined
  return row ?? null
}

export function getTagsForClip(clipId: number): Tag[] {
  const db = getDatabase()
  return db
    .prepare(
      'SELECT t.id, t.name, t.color FROM tags t JOIN clip_tags ct ON ct.tag_id = t.id WHERE ct.clip_id = ? ORDER BY t.id',
    )
    .all(clipId) as Tag[]
}

export function getTopTags(limit: number): Tag[] {
  const db = getDatabase()
  return db
    .prepare(
      `SELECT t.id, t.name, t.color
       FROM tags t
       LEFT JOIN clip_tags ct ON ct.tag_id = t.id
       GROUP BY t.id, t.name, t.color
       ORDER BY COUNT(ct.clip_id) DESC, t.id
       LIMIT ?`,
    )
    .all(limit) as Tag[]
}

export function toggleTagOnClip(clipId: number, tagId: number): void {
  const db = getDatabase()
  const exists = db
    .prepare('SELECT 1 FROM clip_tags WHERE clip_id = ? AND tag_id = ?')
    .get(clipId, tagId)

  if (exists) {
    db.prepare('DELETE FROM clip_tags WHERE clip_id = ? AND tag_id = ?').run(clipId, tagId)
  } else {
    db.prepare('INSERT INTO clip_tags (clip_id, tag_id) VALUES (?, ?)').run(clipId, tagId)
  }
}

export function setClipNote(clipId: number, note: string): void {
  const db = getDatabase()
  db.prepare('UPDATE clips SET note = ? WHERE id = ?').run(note, clipId)
}

export function getClipNote(clipId: number): string | null {
  const db = getDatabase()
  const row = db.prepare('SELECT note FROM clips WHERE id = ?').get(clipId) as
    | { note: string | null }
    | undefined
  return row?.note ?? null
}

export function listTagsWithUsage(): TagWithUsage[] {
  const db = getDatabase()
  return db
    .prepare(
      `SELECT t.id, t.name, t.color, COUNT(ct.clip_id) AS usage
       FROM tags t
       LEFT JOIN clip_tags ct ON ct.tag_id = t.id
       GROUP BY t.id, t.name, t.color
       ORDER BY usage DESC, t.id`,
    )
    .all() as TagWithUsage[]
}

export function createTag(name: string, color: string | null): Tag {
  const db = getDatabase()
  const info = db
    .prepare('INSERT INTO tags (name, color) VALUES (?, ?)')
    .run(name, color) as { lastInsertRowid: number | bigint }
  return { id: Number(info.lastInsertRowid), name, color }
}

export function updateTag(id: number, name: string, color: string | null): void {
  const db = getDatabase()
  db.prepare('UPDATE tags SET name = ?, color = ? WHERE id = ?').run(name, color, id)
}

export function deleteTag(id: number): void {
  const db = getDatabase()
  db.prepare('DELETE FROM tags WHERE id = ?').run(id)
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

export function queryClips(params: QueryClipsParams): Clip[] {
  const db = getDatabase()
  const search = (params.search ?? '').trim()
  const tagIds = params.tagIds ?? []
  const months = params.months ?? []
  const durationRange = params.durationRange ?? null
  const aiFilters: AiFilters = params.aiFilters ?? {}
  const offset = params.offset ?? 0
  const limit = params.limit

  let ids: Set<number> | null = null

  const union = (next: number[]): Set<number> => {
    if (ids === null) {
      return new Set(next)
    }
    for (const id of next) {
      ids.add(id)
    }
    return ids
  }

  const intersect = (next: number[]): Set<number> => {
    if (ids === null) {
      return new Set(next)
    }
    const result = new Set<number>()
    for (const id of next) {
      if (ids.has(id)) {
        result.add(id)
      }
    }
    return result
  }

  // 搜索：FTS5 + LIKE + 标签，三路并集。
  if (search) {
    const searchIds = new Set<number>()

    if (search.length >= 3) {
      const ftsRows = db
        .prepare('SELECT rowid AS id FROM clips_fts WHERE clips_fts MATCH ?')
        .all(`"${search}"`) as { id: number }[]
      for (const row of ftsRows) {
        searchIds.add(row.id)
      }
    }

    const likePattern = `%${escapeLike(search)}%`
    const likeRows = db
      .prepare('SELECT id FROM clips WHERE filename LIKE ? OR note LIKE ?')
      .all(likePattern, likePattern) as { id: number }[]
    for (const row of likeRows) {
      searchIds.add(row.id)
    }

    const tagRows = db
      .prepare(
        'SELECT ct.clip_id AS id FROM clip_tags ct JOIN tags t ON t.id = ct.tag_id WHERE t.name LIKE ?',
      )
      .all(likePattern) as { id: number }[]
    for (const row of tagRows) {
      searchIds.add(row.id)
    }

    ids = union(Array.from(searchIds))

  }

  // 标签：AND（必须同时拥有所有选中标签）。
  if (tagIds.length > 0) {
    const placeholders = tagIds.map(() => '?').join(',')
    const tagClipRows = db
      .prepare(`SELECT clip_id FROM clip_tags WHERE tag_id IN (${placeholders})`)
      .all(...tagIds) as { clip_id: number }[]

    const counts = new Map<number, number>()
    for (const row of tagClipRows) {
      counts.set(row.clip_id, (counts.get(row.clip_id) ?? 0) + 1)
    }
    const andIds = Array.from(counts.entries())
      .filter((entry) => entry[1] === tagIds.length)
      .map((entry) => entry[0])
    ids = intersect(andIds)
  }

  // 月份：OR（一个片段只属于一个月份，按 recorded_at 前 7 位）。
  if (months.length > 0) {
    const placeholders = months.map(() => '?').join(',')
    const monthRows = db
      .prepare(`SELECT id FROM clips WHERE substr(recorded_at, 1, 7) IN (${placeholders})`)
      .all(...months) as { id: number }[]
    ids = intersect(monthRows.map((row) => row.id))
  }

  // 时长三档。
  if (durationRange === 'short') {
    const rows = db
      .prepare('SELECT id FROM clips WHERE duration_ms < 30000')
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  } else if (durationRange === 'mid') {
    const rows = db
      .prepare('SELECT id FROM clips WHERE duration_ms >= 30000 AND duration_ms <= 60000')
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  } else if (durationRange === 'long') {
    const rows = db
      .prepare('SELECT id FROM clips WHERE duration_ms > 60000')
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  }

  // AI 过滤：基于 ai_label 的等级匹配。
  if (aiFilters.hasPentakill) {
    const rows = db
      .prepare(`SELECT id FROM clips WHERE ai_label LIKE '%五杀%'`)
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  }

  if (aiFilters.hasQuadraTriple) {
    const rows = db
      .prepare(
        `SELECT id FROM clips WHERE ai_label LIKE '%三杀%' OR ai_label LIKE '%四杀%'`,
      )
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  }

  if (aiFilters.hasDoubleKill) {
    const rows = db
      .prepare(`SELECT id FROM clips WHERE ai_label LIKE '%双杀%'`)
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  }

  if (aiFilters.hasTowerRift) {
    const rows = db
      .prepare(
        `SELECT id FROM clips WHERE ai_segment LIKE '%防御塔%' OR ai_segment LIKE '%水晶%'
          OR ai_segment LIKE '%巨龙%' OR ai_segment LIKE '%男爵%'
          OR ai_segment LIKE '%峡谷先锋%' OR ai_segment LIKE '%大龙%'`,
      )
      .all() as { id: number }[]
    ids = intersect(rows.map((row) => row.id))
  }

  let sql =
    'SELECT id, path, filename, size_bytes, duration_ms, width, height, recorded_at, thumb_path, ai_label, ai_score, ai_segment FROM clips'
  const queryParams: unknown[] = []

  if (ids !== null) {
    if (ids.size === 0) {
      return []
    }
    const idList = Array.from(ids)
    sql += ` WHERE id IN (${idList.map(() => '?').join(',')})`
    queryParams.push(...idList)
  }

  sql += ' ORDER BY recorded_at DESC'

  if (limit !== undefined) {
    sql += ' LIMIT ?'
    queryParams.push(limit)
    if (offset > 0) {
      sql += ' OFFSET ?'
      queryParams.push(offset)
    }
  } else if (offset > 0) {
    sql += ' LIMIT -1 OFFSET ?'
    queryParams.push(offset)
  }

  return db.prepare(sql).all(...queryParams) as Clip[]
}

export function getFilterStats(): FilterStats {
  const db = getDatabase()

  const total = (db.prepare('SELECT count(*) AS c FROM clips').get() as { c: number }).c

  const duration = db
    .prepare(
      `SELECT
         SUM(CASE WHEN duration_ms < 30000 THEN 1 ELSE 0 END) AS short,
         SUM(CASE WHEN duration_ms >= 30000 AND duration_ms <= 60000 THEN 1 ELSE 0 END) AS mid,
         SUM(CASE WHEN duration_ms > 60000 THEN 1 ELSE 0 END) AS long
       FROM clips`,
    )
    .get() as { short: number; mid: number; long: number }

  const months = db
    .prepare(
      `SELECT substr(recorded_at, 1, 7) AS month, COUNT(*) AS count
       FROM clips
       WHERE recorded_at IS NOT NULL AND substr(recorded_at, 1, 7) != ''
       GROUP BY month
       ORDER BY month DESC`,
    )
    .all() as { month: string; count: number }[]

  return { total, duration, months }
}
