export interface ScanProgress {
  scanned: number
  total: number
}

export interface ScanResult {
  total: number
  scanned: number
  inserted: number
  skipped: number
  failed: number
  insertedIds: number[]
}
