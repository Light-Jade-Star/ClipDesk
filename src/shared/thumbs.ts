export interface ThumbProgress {
  done: number
  total: number
}

export interface ThumbResult {
  total: number
  done: number
  generated: number
  skipped: number
  failed: number
}
