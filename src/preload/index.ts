import { contextBridge, ipcRenderer } from 'electron'
import type { ScanProgress, ScanResult } from '../shared/scan'
import type { ThumbProgress, ThumbResult } from '../shared/thumbs'
import type { Clip, ClipPage, QueryClipsParams, FilterStats, AiAnalysisResult, AiAnalyzeProgress, AiAnalyzeResult } from '../shared/clips'
import type { Tag, TagWithUsage } from '../shared/tags'

contextBridge.exposeInMainWorld('api', {
  ping: (): string => ipcRenderer.sendSync('ping') as string,
  getVersion: (): string => ipcRenderer.sendSync('app:version') as string,
  selectFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:select-directory'),
  startScan: (folder: string): Promise<ScanResult> => ipcRenderer.invoke('scan:start', folder),
  onScanProgress: (cb: (progress: ScanProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: ScanProgress): void => {
      cb(progress)
    }
    ipcRenderer.on('scan:progress', listener)
    return () => ipcRenderer.removeListener('scan:progress', listener)
  },
  startThumbs: (): Promise<ThumbResult> => ipcRenderer.invoke('thumbs:start'),
  startThumbsForClips: (clipIds: number[]): Promise<ThumbResult> =>
    ipcRenderer.invoke('thumbs:start-for-clips', clipIds),
  onThumbProgress: (cb: (progress: ThumbProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: ThumbProgress): void => {
      cb(progress)
    }
    ipcRenderer.on('thumbs:progress', listener)
    return () => ipcRenderer.removeListener('thumbs:progress', listener)
  },
  getClips: (offset: number, limit: number): Promise<ClipPage> =>
    ipcRenderer.invoke('clips:get', offset, limit),
  queryClips: (params: QueryClipsParams): Promise<Clip[]> =>
    ipcRenderer.invoke('clips:query', params),
  getFilterStats: (): Promise<FilterStats> => ipcRenderer.invoke('clips:stats'),
  revealClip: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke('clip:reveal', filePath),
  exportClip: (
    clipId: number,
    inSeconds: number,
    outSeconds: number,
  ): Promise<{ success: boolean; outputPath?: string; error?: string }> =>
    ipcRenderer.invoke('clip:export', clipId, inSeconds, outSeconds),
  getTagsForClip: (clipId: number): Promise<{ tags: Tag[]; topTags: Tag[] }> =>
    ipcRenderer.invoke('tags:for-clip', clipId),
  toggleTag: (clipId: number, tagId: number): Promise<boolean> =>
    ipcRenderer.invoke('tags:toggle', clipId, tagId),
  getNote: (clipId: number): Promise<string | null> => ipcRenderer.invoke('note:get', clipId),
  setNote: (clipId: number, note: string): Promise<boolean> =>
    ipcRenderer.invoke('note:set', clipId, note),
  listTags: (): Promise<TagWithUsage[]> => ipcRenderer.invoke('tags:list'),
  createTag: (name: string, color: string | null): Promise<Tag> =>
    ipcRenderer.invoke('tags:create', name, color),
  updateTag: (id: number, name: string, color: string | null): Promise<boolean> =>
    ipcRenderer.invoke('tags:update', id, name, color),
  deleteTag: (id: number): Promise<boolean> => ipcRenderer.invoke('tags:delete', id),
  // 卡 11：AI 精彩/普通自动判定
  analyzeAiOne: (clipId: number, threshold: number): Promise<AiAnalysisResult> =>
    ipcRenderer.invoke('ai:analyze-one', clipId, threshold),
  analyzeAiByIds: (clipIds: number[], threshold: number): Promise<AiAnalyzeResult> =>
    ipcRenderer.invoke('ai:analyze-by-ids', clipIds, threshold),
  analyzeAiAll: (threshold: number): Promise<AiAnalyzeResult> =>
    ipcRenderer.invoke('ai:analyze-all', threshold),
  onAiProgress: (cb: (progress: AiAnalyzeProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: AiAnalyzeProgress): void => {
      cb(progress)
    }
    ipcRenderer.on('ai:progress', listener)
    return () => ipcRenderer.removeListener('ai:progress', listener)
  },
})
