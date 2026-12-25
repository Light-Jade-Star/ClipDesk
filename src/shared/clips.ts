export interface Clip {
  id: number
  path: string
  filename: string
  size_bytes: number | null
  duration_ms: number | null
  width: number | null
  height: number | null
  recorded_at: string | null
  thumb_path: string | null
  ai_label: string | null
  ai_score: number | null
  ai_segment: string | null
}

export interface ClipPage {
  items: Clip[]
  total: number
}

export interface QueryClipsParams {
  search?: string
  tagIds?: number[]
  months?: string[]
  durationRange?: 'short' | 'mid' | 'long' | null
  aiFilters?: AiFilters
  offset?: number
  limit?: number
}

export interface FilterStats {
  total: number
  duration: { short: number; mid: number; long: number }
  months: { month: string; count: number }[]
}

export type AiLabel = string | null

export interface AiAnalysisResult {
  clipId: number
  ai_score: number | null
  ai_label: AiLabel
  ai_segment: string | null
  ai_checked_at: string | null
  ai_reason: string | null
}

export interface AiAnalyzeProgress {
  done: number
  total: number
}

export interface AiAnalyzeResult {
  total: number
  done: number
  scored: number
  failed: number
  skipped: number
}

export interface AiFilters {
  hasPentakill?: boolean
  hasQuadraTriple?: boolean
  hasDoubleKill?: boolean
  hasTowerRift?: boolean
}
