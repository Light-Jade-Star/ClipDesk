import { useCallback, useEffect, useRef, useState, type CSSProperties, type ChangeEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Clip, ClipPage, QueryClipsParams, FilterStats } from '../shared/clips'
import type { Tag, TagWithUsage } from '../shared/tags'
import type { ScanProgress, ScanResult } from '../shared/scan'
import type { ThumbProgress, ThumbResult } from '../shared/thumbs'

declare global {
  interface Window {
    api: {
      getClips: (offset: number, limit: number) => Promise<ClipPage>
      queryClips: (params: QueryClipsParams) => Promise<Clip[]>
      getFilterStats: () => Promise<FilterStats>
      revealClip: (filePath: string) => Promise<boolean>
      exportClip: (
        clipId: number,
        inSeconds: number,
        outSeconds: number,
      ) => Promise<{ success: boolean; outputPath?: string; error?: string }>
      getTagsForClip: (clipId: number) => Promise<{ tags: Tag[]; topTags: Tag[] }>
      toggleTag: (clipId: number, tagId: number) => Promise<boolean>
      getNote: (clipId: number) => Promise<string | null>
      setNote: (clipId: number, note: string) => Promise<boolean>
      listTags: () => Promise<TagWithUsage[]>
      createTag: (name: string, color: string | null) => Promise<Tag>
      updateTag: (id: number, name: string, color: string | null) => Promise<boolean>
      deleteTag: (id: number) => Promise<boolean>
      selectFolder: () => Promise<string | null>
      startScan: (folder: string) => Promise<ScanResult>
      onScanProgress: (cb: (progress: ScanProgress) => void) => () => void
      startThumbs: () => Promise<ThumbResult>
      startThumbsForClips: (clipIds: number[]) => Promise<ThumbResult>
      onThumbProgress: (cb: (progress: ThumbProgress) => void) => () => void
    }
  }
}

const PAGE_SIZE = 200
const DEFAULT_TAG_COLOR = '#6b7280'

const styles: Record<string, CSSProperties> = {
  app: {
    display: 'flex',
    flexDirection: 'column',
    width: '100vw',
    height: '100vh',
    overflow: 'hidden',
    background: '#0f1115',
    color: '#e6e8eb',
  },
  main: {
    display: 'flex',
    flex: '1 1 0',
    minHeight: 0,
    overflow: 'hidden',
  },
  left: {
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 0',
    minWidth: 0,
    overflow: 'hidden',
  },
  right: {
    flex: '0 0 380px',
    padding: 16,
    borderLeft: '1px solid #3b3f46',
    background: '#14171c',
    overflowY: 'auto',
  },
  content: {
    display: 'flex',
    flex: '1 1 0',
    minHeight: 0,
    overflow: 'hidden',
  },
  filterBar: {
    flex: '0 0 220px',
    borderRight: '1px solid #3b3f46',
    background: '#14171c',
    overflowY: 'auto',
    padding: 12,
  },
  filterBarCollapsed: {
    flex: '0 0 auto',
    padding: 8,
  },
  filterSectionTitle: {
    margin: '12px 0 6px',
    fontSize: 12,
    color: '#9aa0a6',
  },
  filterLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 0',
    fontSize: 13,
    cursor: 'pointer',
  },
  filterCount: {
    color: '#6b7280',
    fontSize: 11,
    marginLeft: 'auto',
  },
  filterRadio: {
    margin: '4px 0',
    fontSize: 13,
    cursor: 'pointer',
  },
  headerLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flexWrap: 'wrap',
  },
  headerActions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  clearButton: {
    padding: '4px 10px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 12,
  },
  addFolderButton: {
    padding: '6px 14px',
    borderRadius: 6,
    border: '1px solid #4c9aff',
    background: '#1a3a5c',
    color: '#79c0ff',
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 500,
    whiteSpace: 'nowrap',
  },
  thumbButton: {
    padding: '6px 14px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 13,
    whiteSpace: 'nowrap',
  },
  scanProgress: {
    color: '#79c0ff',
    fontSize: 12,
    fontFamily: 'monospace',
    whiteSpace: 'nowrap',
  },
  filterToggle: {
    padding: '6px 12px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 13,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '12px 16px',
    flexShrink: 0,
  },
  title: { fontSize: 18, margin: 0 },
  search: {
    width: 220,
    padding: '8px 12px',
    borderRadius: 8,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    fontSize: 14,
  },
  gridScroll: { flex: '1 1 0', minHeight: 0, overflowY: 'auto', padding: 16 },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
    gap: 14,
  },
  cell: {
    border: '2px solid transparent',
    borderRadius: 6,
    overflow: 'hidden',
    background: '#1f242c',
    cursor: 'pointer',
  },
  cellSelected: {
    borderColor: '#4c9aff',
  },
  thumbWrap: {
    position: 'relative',
    aspectRatio: '16 / 9',
    background: '#000',
  },
  thumb: {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    display: 'block',
  },
  duration: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    padding: '2px 6px',
    borderRadius: 4,
    background: 'rgba(0, 0, 0, 0.75)',
    color: '#fff',
    fontFamily: 'monospace',
    fontSize: 12,
  },
  date: {
    padding: '6px 8px',
    fontSize: 12,
    color: '#9aa0a6',
    textAlign: 'center',
  },
  pentakillBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    padding: '2px 6px',
    borderRadius: 4,
    background: '#e8b339',
    color: '#1a1205',
    fontSize: 12,
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  streakBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    padding: '2px 6px',
    borderRadius: 4,
    background: '#e8590c',
    color: '#fff',
    fontSize: 12,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  },
  doubleKillBadge: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    padding: '2px 4px',
    borderRadius: 4,
    background: 'rgba(154,160,166,0.85)',
    color: '#fff',
    fontSize: 11,
    whiteSpace: 'nowrap',
  },
  aiDot: {
    position: 'absolute',
    left: 6,
    bottom: 6,
    width: 8,
    height: 8,
    borderRadius: '50%',
    background: '#9aa0a6',
  },
  zoomOverlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 9999,
    background: 'transparent',
    pointerEvents: 'none',
    display: 'flex',
    flexDirection: 'column',
  },
  zoomVideoWrap: {
    position: 'fixed',
    inset: 0,
    zIndex: 9998,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: '#000',
    cursor: 'pointer',
  },
  zoomClose: {
    position: 'absolute',
    top: 16,
    right: 20,
    zIndex: 9999,
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #3b3f46',
    background: 'rgba(31, 36, 44, 0.9)',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 14,
    pointerEvents: 'auto',
  },
  zoomControls: {
    position: 'absolute',
    bottom: 20,
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 9999,
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '10px 20px',
    borderRadius: 10,
    background: 'rgba(20, 23, 28, 0.95)',
    border: '1px solid #3b3f46',
    minWidth: 500,
    pointerEvents: 'auto',
  },
  footer: {
    marginTop: 16,
    textAlign: 'center',
    color: '#9aa0a6',
    fontSize: 13,
    minHeight: 20,
  },
  searchEmpty: {
    gridColumn: '1 / -1',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 240,
    color: '#6b7280',
    fontSize: 16,
  },
  placeholder: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 240,
    color: '#6b7280',
    fontSize: 16,
  },
  playerWrap: {
    position: 'relative',
    aspectRatio: '16 / 9',
    background: '#000',
    borderRadius: 6,
    overflow: 'hidden',
  },
  playerVideo: {
    width: '100%',
    height: '100%',
    objectFit: 'contain',
    display: 'block',
    background: '#000',
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  controlButton: {
    padding: '6px 12px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 13,
  },
  progress: { flex: '1 1 0', minWidth: 0, accentColor: '#4c9aff' },
  progressTrack: {
    position: 'relative',
    height: 28,
    flex: '1 1 0',
    minWidth: 0,
    cursor: 'pointer',
    background: '#1f242c',
    borderRadius: 6,
    touchAction: 'none',
  },
  exportRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    flexWrap: 'wrap',
  },
  selectedDuration: {
    color: '#9aa0a6',
    fontSize: 12,
    fontFamily: 'monospace',
  },
  exportMessage: {
    marginTop: 8,
    fontSize: 12,
    fontFamily: 'monospace',
    wordBreak: 'break-all',
  },
  timeText: {
    fontFamily: 'monospace',
    fontSize: 12,
    color: '#9aa0a6',
    whiteSpace: 'nowrap',
  },
  infoRow: {
    display: 'flex',
    gap: 8,
    padding: '6px 0',
    fontSize: 13,
    borderBottom: '1px solid #262b33',
  },
  infoLabel: { color: '#9aa0a6', flexShrink: 0, width: 72 },
  infoValue: { color: '#e6e8eb', minWidth: 0 },
  infoValueNowrap: {
    color: '#e6e8eb',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  infoValuePath: {
    color: '#e6e8eb',
    minWidth: 0,
    wordBreak: 'break-all',
  },
  sectionTitle: {
    margin: '16px 0 8px',
    fontSize: 13,
    color: '#9aa0a6',
  },
  chips: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    alignItems: 'center',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '3px 8px',
    borderRadius: 12,
    fontSize: 12,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    maxWidth: '100%',
  },
  chipText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  chipRemove: {
    cursor: 'pointer',
    color: '#9aa0a6',
    fontWeight: 700,
    padding: '0 2px',
  },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    background: '#4c9aff',
    color: '#fff',
    fontSize: 11,
    fontWeight: 600,
  },
  addButton: {
    padding: '3px 8px',
    borderRadius: 12,
    border: '1px dashed #3b3f46',
    background: 'transparent',
    color: '#9aa0a6',
    cursor: 'pointer',
    fontSize: 12,
  },
  tagInputRow: {
    display: 'flex',
    gap: 6,
    marginTop: 8,
  },
  tagInput: {
    flex: '1 1 0',
    minWidth: 0,
    padding: '6px 10px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    fontSize: 13,
  },
  noteInput: {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    fontSize: 13,
  },
  manageButton: {
    marginTop: 16,
    padding: '6px 12px',
    borderRadius: 6,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 13,
  },
  managePanel: {
    marginTop: 12,
    padding: 12,
    border: '1px solid #3b3f46',
    borderRadius: 6,
    background: '#1a1f26',
  },
  manageRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
  },
  manageInput: {
    flex: '1 1 0',
    minWidth: 0,
    padding: '5px 8px',
    borderRadius: 5,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    fontSize: 12,
  },
  colorInput: { width: 36, height: 26, padding: 0, border: 'none', background: 'transparent' },
  usageText: {
    color: '#9aa0a6',
    fontSize: 12,
    minWidth: 48,
    textAlign: 'right',
  },
  smallButton: {
    padding: '4px 8px',
    borderRadius: 5,
    border: '1px solid #3b3f46',
    background: '#1f242c',
    color: '#e6e8eb',
    cursor: 'pointer',
    fontSize: 12,
  },
  smallButtonDanger: {
    padding: '4px 8px',
    borderRadius: 5,
    border: '1px solid #7f3a3a',
    background: '#3a1f1f',
    color: '#f4a7a7',
    cursor: 'pointer',
    fontSize: 12,
  },
}

function formatDuration(ms: number | null): string {
  if (ms === null || Number.isNaN(ms)) {
    return '00:00'
  }

  const totalSeconds = Math.floor(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '00:00'
  }

  const minutes = Math.floor(seconds / 60)
  const secondsPart = Math.floor(seconds % 60)
  return `${String(minutes).padStart(2, '0')}:${String(secondsPart).padStart(2, '0')}`
}

function formatSize(bytes: number | null): string {
  if (bytes === null || Number.isNaN(bytes)) {
    return '—'
  }

  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 从 ai_segment 提取最高连杀等级。
 * 返回 '五杀' / '四杀' / '三杀' / '双杀' / null。
 */
function getStreakLevel(aiSegment: string | null): string | null {
  if (!aiSegment) return null
  try {
    const events: { type: string; text?: string }[] = JSON.parse(aiSegment)
    const levels = ['五杀', '四杀', '三杀', '双杀']
    for (const lv of levels) {
      if (events.some((e) => e.type === '连杀' && e.text?.includes(lv))) {
        return lv
      }
    }
    return null
  } catch {
    return null
  }
}

function hasAnyEvent(aiLabel: string | null): boolean {
  return !!aiLabel && aiLabel.trim() !== ''
}

function DetailPanel({ clip }: { clip: Clip | null }) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [inSeconds, setInSeconds] = useState(0)
  const [outSeconds, setOutSeconds] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportState, setExportState] = useState<{ message: string; ok: boolean } | null>(null)
  const [isZoomed, setIsZoomed] = useState(false)
  const trackRef = useRef<HTMLDivElement | null>(null)

  const [tags, setTags] = useState<Tag[]>([])
  const [topTags, setTopTags] = useState<Tag[]>([])
  const [note, setNote] = useState('')

  const [showTagInput, setShowTagInput] = useState(false)
  const [tagInputValue, setTagInputValue] = useState('')
  const [allTags, setAllTags] = useState<TagWithUsage[]>([])

  const [showManage, setShowManage] = useState(false)
  const [manageTags, setManageTags] = useState<TagWithUsage[]>([])
  const [manageEditId, setManageEditId] = useState<number | null>(null)
  const [manageEditName, setManageEditName] = useState('')
  const [manageEditColor, setManageEditColor] = useState(DEFAULT_TAG_COLOR)
  const [manageNewName, setManageNewName] = useState('')
  const [manageNewColor, setManageNewColor] = useState(DEFAULT_TAG_COLOR)

  const loadForClip = useCallback(async (clipId: number) => {
    const [data, noteValue] = await Promise.all([
      window.api.getTagsForClip(clipId),
      window.api.getNote(clipId),
    ])
    setTags(data.tags)
    setTopTags(data.topTags)
    setNote(noteValue ?? '')
  }, [])

  const refreshManage = useCallback(async () => {
    const list = await window.api.listTags()
    setManageTags(list)
    setAllTags(list)
  }, [])

  useEffect(() => {
    if (!clip) {
      setTags([])
      setTopTags([])
      setNote('')
      return
    }
    void loadForClip(clip.id)
  }, [clip?.id, loadForClip])

  const toggleTag = useCallback(
    async (tagId: number) => {
      if (!clip) return
      await window.api.toggleTag(clip.id, tagId)
      await loadForClip(clip.id)
      await refreshManage()
    },
    [clip?.id, loadForClip, refreshManage],
  )

  const openTagInput = useCallback(async () => {
    const list = await window.api.listTags()
    setAllTags(list)
    setTagInputValue('')
    setShowTagInput(true)
  }, [])

  const submitTagInput = useCallback(async () => {
    const name = tagInputValue.trim()
    if (!name || !clip) return

    const existing = allTags.find((tag) => tag.name === name)
    const tagId = existing
      ? existing.id
      : (await window.api.createTag(name, null)).id

    await window.api.toggleTag(clip.id, tagId)
    await loadForClip(clip.id)
    await refreshManage()
    setShowTagInput(false)
    setTagInputValue('')
  }, [tagInputValue, allTags, clip?.id, loadForClip, refreshManage])

  const openManage = useCallback(async () => {
    const list = await window.api.listTags()
    setManageTags(list)
    setManageEditId(null)
    setShowManage(true)
  }, [])

  const createManageTag = useCallback(async () => {
    const name = manageNewName.trim()
    if (!name) return
    await window.api.createTag(name, manageNewColor)
    await refreshManage()
    setManageNewName('')
    setManageNewColor(DEFAULT_TAG_COLOR)
  }, [manageNewName, manageNewColor, refreshManage])

  const startEditTag = (tag: TagWithUsage) => {
    setManageEditId(tag.id)
    setManageEditName(tag.name)
    setManageEditColor(tag.color || DEFAULT_TAG_COLOR)
  }

  const saveManageTag = useCallback(
    async (tag: TagWithUsage) => {
      if (manageEditId !== tag.id) return
      await window.api.updateTag(tag.id, manageEditName.trim(), manageEditColor)
      await refreshManage()
      setManageEditId(null)
    },
    [manageEditId, manageEditName, manageEditColor, refreshManage],
  )

  const deleteManageTag = useCallback(
    async (tag: TagWithUsage) => {
      await window.api.deleteTag(tag.id)
      await refreshManage()
    },
    [refreshManage],
  )

  useEffect(() => {
    const video = videoRef.current
    setPlaying(false)
    setCurrentTime(0)
    setDuration(0)
    setInSeconds(0)
    setOutSeconds(0)
    setExportState(null)
    return () => {
      video?.pause()
    }
  }, [clip?.id])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const video = videoRef.current

      if (event.code === 'Space') {
        if (!video) return
        event.preventDefault()
        if (video.paused) {
          void video.play().catch(() => {})
        } else {
          video.pause()
        }
        return
      }

      if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
        if (!video) return
        event.preventDefault()
        if (event.code === 'ArrowLeft') {
          video.currentTime = Math.max(0, video.currentTime - 5)
        } else {
          video.currentTime = Math.min(video.duration || 0, video.currentTime + 5)
        }
        return
      }

      if (event.key === 'i' || event.key === 'I') {
        if (video) {
          setInSeconds(video.currentTime)
          setCurrentTime(video.currentTime)
        }
        return
      }

      if (event.key === 'o' || event.key === 'O') {
        if (video) {
          setOutSeconds(video.currentTime)
        }
        return
      }

      if (event.key === '1' && topTags[0]) {
        void toggleTag(topTags[0].id)
      } else if (event.key === '2' && topTags[1]) {
        void toggleTag(topTags[1].id)
      } else if (event.key === '3' && topTags[2]) {
        void toggleTag(topTags[2].id)
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [topTags, toggleTag])

  const togglePlay = () => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      void video.play().catch(() => {})
    } else {
      video.pause()
    }
  }

  const toggleZoom = () => {
    setIsZoomed((prev) => !prev)
  }

  // 全屏时 ESC 退出
  useEffect(() => {
    if (!isZoomed) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsZoomed(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isZoomed])

  const setInPoint = () => {
    const video = videoRef.current
    if (!video) return
    setInSeconds(video.currentTime)
    setCurrentTime(video.currentTime)
  }

  const setOutPoint = () => {
    const video = videoRef.current
    if (!video) return
    setOutSeconds(video.currentTime)
  }

  const handleExport = async () => {
    if (!clip || exporting) return
    setExporting(true)
    setExportState({ message: '导出中…', ok: false })
    try {
      const result = await window.api.exportClip(clip.id, inSeconds, outSeconds)
      if (result.success) {
        setExportState({ message: `已复制到剪贴板：${result.outputPath}`, ok: true })
      } else {
        setExportState({ message: `导出失败：${result.error ?? '未知错误'}`, ok: false })
      }
    } catch (err) {
      setExportState({
        message: `导出失败：${err instanceof Error ? err.message : String(err)}`,
        ok: false,
      })
    } finally {
      setExporting(false)
    }
  }

  const timeFromClientX = (clientX: number): number => {
    const track = trackRef.current
    if (!track || !duration) return 0
    const rect = track.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    return ratio * duration
  }

  const handleTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const time = timeFromClientX(event.clientX)
    const video = videoRef.current
    if (video) {
      video.currentTime = time
      setCurrentTime(time)
    }
  }

  const handleMarkerPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    which: 'in' | 'out',
  ) => {
    event.stopPropagation()
    const opposite = which === 'in' ? outSeconds : inSeconds
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)

    const onMove = (moveEvent: PointerEvent) => {
      const time = timeFromClientX(moveEvent.clientX)
      if (which === 'in') {
        setInSeconds(Math.min(time, opposite))
      } else {
        setOutSeconds(Math.max(time, opposite))
      }
      const video = videoRef.current
      if (video) {
        video.currentTime = time
        setCurrentTime(time)
      }
    }

    const onUp = () => {
      target.releasePointerCapture(event.pointerId)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  if (!clip) {
    return <div style={styles.placeholder}>选一个片段</div>
  }

  const topTagIds = new Set(topTags.map((tag) => tag.id))

  return (
    <div style={{ position: 'relative' }}>
      <div style={{ display: 'contents' }}>
      <div
        style={
          isZoomed
            ? { ...styles.playerWrap, ...styles.zoomVideoWrap }
            : styles.playerWrap
        }
      >
        <video
          key={clip.id}
          ref={videoRef}
          src={`thumb://video/${clip.id}`}
          onLoadedMetadata={(event) => {
            const durationValue = event.currentTarget.duration || 0
            setDuration(durationValue)
            setCurrentTime(0)
            setInSeconds(0)
            setOutSeconds(durationValue)
          }}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onDoubleClick={toggleZoom}
          style={
            isZoomed
              ? { ...styles.playerVideo, width: '100%', height: '100%' }
              : styles.playerVideo
          }
          playsInline
        />
        {!isZoomed ? (
          <button
            style={{
              position: 'absolute',
              top: 6,
              right: 6,
              padding: '4px 10px',
              borderRadius: 4,
              border: '1px solid #3b3f46',
              background: 'rgba(0, 0, 0, 0.75)',
              color: '#fff',
              cursor: 'pointer',
              fontSize: 12,
              zIndex: 2,
            }}
            onClick={toggleZoom}
          >
            ⛶ 放大
          </button>
        ) : null}
      </div>

      <div style={styles.controls}>
        <button style={styles.controlButton} onClick={togglePlay}>
          {playing ? '暂停' : '播放'}
        </button>
        <div
          style={styles.progressTrack}
          ref={trackRef}
          onPointerDown={handleTrackPointerDown}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: `${duration ? (currentTime / duration) * 100 : 0}%`,
              background: '#4c9aff',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (inSeconds / duration) * 100 : 0}%`,
              top: 0,
              bottom: 0,
              width: 2,
              background: '#f0883e',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (outSeconds / duration) * 100 : 0}%`,
              top: 0,
              bottom: 0,
              width: 2,
              background: '#7ee787',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (inSeconds / duration) * 100 : 0}%`,
              top: -24,
              transform: 'translateX(-50%)',
              fontSize: 10,
              color: '#f0883e',
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {formatTime(inSeconds)}
          </div>
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (outSeconds / duration) * 100 : 0}%`,
              top: -24,
              transform: 'translateX(-50%)',
              fontSize: 10,
              color: '#7ee787',
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {formatTime(outSeconds)}
          </div>
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (inSeconds / duration) * 100 : 0}%`,
              top: -6,
              width: 14,
              height: 40,
              transform: 'translateX(-50%)',
              background: '#f0883e',
              borderRadius: 4,
              cursor: 'ew-resize',
            }}
            onPointerDown={(event) => handleMarkerPointerDown(event, 'in')}
          />
          <div
            style={{
              position: 'absolute',
              left: `${duration ? (outSeconds / duration) * 100 : 0}%`,
              top: -6,
              width: 14,
              height: 40,
              transform: 'translateX(-50%)',
              background: '#7ee787',
              borderRadius: 4,
              cursor: 'ew-resize',
            }}
            onPointerDown={(event) => handleMarkerPointerDown(event, 'out')}
          />
        </div>
        <span style={styles.timeText}>
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>
      </div>

      <div style={styles.exportRow}>
        <button style={styles.controlButton} onClick={setInPoint}>
          设入点
        </button>
        <button style={styles.controlButton} onClick={setOutPoint}>
          设出点
        </button>
        <button style={styles.controlButton} onClick={handleExport} disabled={exporting}>
          截取并复制
        </button>
        <span style={styles.selectedDuration}>
          已选 {Math.max(0, outSeconds - inSeconds).toFixed(1)} 秒
        </span>
      </div>

      {exportState ? (
        <div
          style={{
            ...styles.exportMessage,
            color: exportState.ok ? '#7ee787' : '#f4a7a7',
          }}
        >
          {exportState.message}
        </div>
      ) : null}

      <div style={{ marginTop: 16 }}>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>文件名</span>
          <span style={styles.infoValueNowrap}>{clip.filename}</span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>时长</span>
          <span style={styles.infoValueNowrap}>{formatDuration(clip.duration_ms)}</span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>分辨率</span>
          <span style={styles.infoValueNowrap}>
            {clip.width}×{clip.height}
          </span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>大小</span>
          <span style={styles.infoValueNowrap}>{formatSize(clip.size_bytes)}</span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>录制</span>
          <span style={styles.infoValueNowrap}>
            {clip.recorded_at ? clip.recorded_at.slice(0, 10) : '—'}
          </span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>路径</span>
          <span style={styles.infoValuePath}>{clip.path}</span>
        </div>
        <div style={styles.infoRow}>
          <span style={styles.infoLabel}>检测到</span>
          <span style={styles.infoValueNowrap}>
            {clip.ai_label && clip.ai_label.trim() !== '' ? `检测到：${clip.ai_label}` : '未检测到事件'}
          </span>
        </div>
      </div>

      <div style={styles.sectionTitle}>快捷键 1 / 2 / 3</div>
      <div style={styles.chips}>
        {topTags.map((tag, index) => {
          const applied = tags.some((item) => item.id === tag.id)
          return (
            <span
              key={tag.id}
              style={{
                ...styles.chip,
                background: applied ? tag.color || DEFAULT_TAG_COLOR : '#1f242c',
                cursor: 'pointer',
              }}
              onClick={() => void toggleTag(tag.id)}
            >
              <span style={styles.badge}>{index + 1}</span>
              <span style={styles.chipText}>{tag.name}</span>
            </span>
          )
        })}
      </div>

      <div style={styles.sectionTitle}>标签</div>
      <div style={styles.chips}>
        {tags
          .filter((tag) => !topTagIds.has(tag.id))
          .map((tag) => (
            <span
              key={tag.id}
              style={{ ...styles.chip, background: tag.color || DEFAULT_TAG_COLOR }}
              onContextMenu={(event) => {
                event.preventDefault()
                void toggleTag(tag.id)
              }}
            >
              <span
                style={styles.chipRemove}
                onClick={(event) => {
                  event.stopPropagation()
                  void toggleTag(tag.id)
                }}
              >
                ×
              </span>
              <span style={styles.chipText}>{tag.name}</span>
            </span>
          ))}
        <button style={styles.addButton} onClick={() => void openTagInput()}>
          ＋
        </button>
      </div>

      {showTagInput ? (
        <div style={styles.tagInputRow}>
          <input
            list="tag-options"
            value={tagInputValue}
            onChange={(event) => setTagInputValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                void submitTagInput()
              }
            }}
            placeholder="输入标签名，回车选择或创建"
            style={styles.tagInput}
          />
          <datalist id="tag-options">
            {allTags.map((tag) => (
              <option key={tag.id} value={tag.name} />
            ))}
          </datalist>
        </div>
      ) : null}

      <div style={styles.sectionTitle}>备注</div>
      <input
        value={note}
        onChange={(event) => {
          const value = event.target.value
          setNote(value)
          void window.api.setNote(clip.id, value)
        }}
        placeholder="写一句备注"
        style={styles.noteInput}
      />

      <button style={styles.manageButton} onClick={() => void openManage()}>
        管理标签
      </button>

      {showManage ? (
        <div style={styles.managePanel}>
          <div style={styles.sectionTitle}>新建标签</div>
          <div style={styles.manageRow}>
            <input
              value={manageNewName}
              onChange={(event) => setManageNewName(event.target.value)}
              placeholder="名称"
              style={styles.manageInput}
            />
            <input
              type="color"
              value={manageNewColor}
              onChange={(event) => setManageNewColor(event.target.value)}
              style={styles.colorInput}
            />
            <button style={styles.smallButton} onClick={() => void createManageTag()}>
              创建
            </button>
          </div>

          <div style={styles.sectionTitle}>标签列表</div>
          {manageTags.map((tag) => (
            <div key={tag.id} style={styles.manageRow}>
              <input
                value={manageEditId === tag.id ? manageEditName : tag.name}
                onChange={(event) => setManageEditName(event.target.value)}
                onFocus={() => startEditTag(tag)}
                style={styles.manageInput}
              />
              <input
                type="color"
                value={manageEditId === tag.id ? manageEditColor : tag.color || DEFAULT_TAG_COLOR}
                onChange={(event) => setManageEditColor(event.target.value)}
                onFocus={() => startEditTag(tag)}
                style={styles.colorInput}
              />
              <span style={styles.usageText}>{tag.usage}</span>
              <button
                style={styles.smallButton}
                disabled={manageEditId !== tag.id}
                onClick={() => void saveManageTag(tag)}
              >
                保存
              </button>
              <button style={styles.smallButtonDanger} onClick={() => void deleteManageTag(tag)}>
                删除
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>

      {isZoomed ? (
        <div style={styles.zoomOverlay}>
          <button style={styles.zoomClose} onClick={toggleZoom}>✕ 退出</button>

          <div style={styles.zoomControls}>
            <button style={styles.controlButton} onClick={togglePlay}>
              {playing ? '暂停' : '播放'}
            </button>
            <div
              style={{ ...styles.progressTrack, flex: '1 1 0', minWidth: 200 }}
              ref={trackRef}
              onPointerDown={handleTrackPointerDown}
            >
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${duration ? (currentTime / duration) * 100 : 0}%`,
                  background: '#4c9aff',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: `${duration ? (inSeconds / duration) * 100 : 0}%`,
                  top: 0,
                  bottom: 0,
                  width: 2,
                  background: '#f0883e',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: `${duration ? (outSeconds / duration) * 100 : 0}%`,
                  top: 0,
                  bottom: 0,
                  width: 2,
                  background: '#7ee787',
                }}
              />
            </div>
            <span style={styles.timeText}>
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
            <button style={styles.controlButton} onClick={setInPoint}>设入点</button>
            <button style={styles.controlButton} onClick={setOutPoint}>设出点</button>
            <button style={styles.controlButton} onClick={handleExport} disabled={exporting}>
              截取并复制
            </button>
            <span style={styles.selectedDuration}>
              已选 {Math.max(0, outSeconds - inSeconds).toFixed(1)} 秒
            </span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export default function App() {
  const [search, setSearch] = useState('')
  const [tagIds, setTagIds] = useState<number[]>([])
  const [months, setMonths] = useState<string[]>([])
  const [durationRange, setDurationRange] = useState<'short' | 'mid' | 'long' | null>(null)
  const [hasPentakill, setHasPentakill] = useState(false)
  const [hasQuadraTriple, setHasQuadraTriple] = useState(false)
  const [hasDoubleKill, setHasDoubleKill] = useState(false)
  const [hasTowerRift, setHasTowerRift] = useState(false)
  const [results, setResults] = useState<Clip[]>([])
  const [stats, setStats] = useState<FilterStats | null>(null)
  const [tags, setTags] = useState<TagWithUsage[]>([])
  const [showFilter, setShowFilter] = useState(true)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const gridScrollRef = useRef<HTMLDivElement | null>(null)

  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null)
  const [scanMessage, setScanMessage] = useState('')
  const [generatingThumbs, setGeneratingThumbs] = useState(false)
  const [thumbProgress, setThumbProgress] = useState<ThumbProgress | null>(null)
  const [thumbMessage, setThumbMessage] = useState('')
  const unsubscribeScanRef = useRef<(() => void) | null>(null)
  const unsubscribeThumbRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      unsubscribeScanRef.current?.()
      unsubscribeThumbRef.current?.()
    }
  }, [])

  useEffect(() => {
    void Promise.all([window.api.listTags(), window.api.getFilterStats()])
      .then(([tagList, statsList]) => {
        setTags(tagList)
        setStats(statsList)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const timer = setTimeout(async () => {
      const list = await window.api.queryClips({
        search,
        tagIds,
        months,
        durationRange,
        aiFilters: { hasPentakill, hasQuadraTriple, hasDoubleKill, hasTowerRift },
      })
      setResults(list)
      gridScrollRef.current?.scrollTo({ top: 0 })
    }, 300)

    return () => clearTimeout(timer)
  }, [search, tagIds, months, durationRange, hasPentakill, hasQuadraTriple, hasDoubleKill, hasTowerRift])

  const trimmedSearch = search.trim()
  const hasConditions =
    trimmedSearch !== '' || tagIds.length > 0 || months.length > 0 || durationRange !== null ||
    hasPentakill || hasQuadraTriple || hasDoubleKill || hasTowerRift
  const total = stats?.total ?? 0
  const titleText = hasConditions ? `${results.length} 条结果` : `全部 ${total} 段`

  const chips: { label: string; onClear: () => void }[] = []
  if (trimmedSearch) {
    chips.push({ label: trimmedSearch, onClear: () => setSearch('') })
  }
  for (const tagId of tagIds) {
    const tag = tags.find((item) => item.id === tagId)
    chips.push({
      label: tag ? tag.name : `标签 ${tagId}`,
      onClear: () => setTagIds((prev) => prev.filter((id) => id !== tagId)),
    })
  }
  for (const month of months) {
    chips.push({
      label: month,
      onClear: () => setMonths((prev) => prev.filter((m) => m !== month)),
    })
  }
  if (durationRange) {
    const labels: Record<string, string> = { short: '<30 秒', mid: '30–60 秒', long: '>60 秒' }
    chips.push({ label: labels[durationRange], onClear: () => setDurationRange(null) })
  }
  if (hasPentakill) {
    chips.push({ label: '有五杀', onClear: () => setHasPentakill(false) })
  }
  if (hasQuadraTriple) {
    chips.push({ label: '有三杀/四杀', onClear: () => setHasQuadraTriple(false) })
  }
  if (hasDoubleKill) {
    chips.push({ label: '有双杀', onClear: () => setHasDoubleKill(false) })
  }
  if (hasTowerRift) {
    chips.push({ label: '有推塔/资源', onClear: () => setHasTowerRift(false) })
  }

  const clearAll = () => {
    setSearch('')
    setTagIds([])
    setMonths([])
    setDurationRange(null)
    setHasPentakill(false)
    setHasQuadraTriple(false)
    setHasDoubleKill(false)
    setHasTowerRift(false)
  }

  const toggleTag = (id: number) => {
    setTagIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const toggleMonth = (month: string) => {
    setMonths((prev) => (prev.includes(month) ? prev.filter((m) => m !== month) : [...prev, month]))
  }

  const handleAddFolder = useCallback(async () => {
    if (scanning || generatingThumbs) return
    const folder = await window.api.selectFolder()
    if (!folder) return

    setScanning(true)
    setScanProgress({ scanned: 0, total: 0 })
    setScanMessage('正在扫描…')
    setThumbMessage('')

    unsubscribeScanRef.current?.()
    unsubscribeScanRef.current = window.api.onScanProgress((p) => setScanProgress(p))

    try {
      const result = await window.api.startScan(folder)
      setScanMessage(
        `扫描完成：新增 ${result.inserted}，跳过 ${result.skipped}，失败 ${result.failed}`,
      )

      if (result.insertedIds.length > 0) {
        setGeneratingThumbs(true)
        setThumbProgress({ done: 0, total: result.insertedIds.length })
        setThumbMessage('正在生成新增片段的缩略图…')

        unsubscribeThumbRef.current?.()
        unsubscribeThumbRef.current = window.api.onThumbProgress((p) => setThumbProgress(p))

        try {
          const thumbResult = await window.api.startThumbsForClips(result.insertedIds)
          setThumbMessage(`缩略图完成：生成 ${thumbResult.generated}，跳过 ${thumbResult.skipped}`)
        } catch (err) {
          setThumbMessage(
            `缩略图失败：${err instanceof Error ? err.message : String(err)}`,
          )
        } finally {
          unsubscribeThumbRef.current?.()
          unsubscribeThumbRef.current = null
          setGeneratingThumbs(false)
          setThumbProgress(null)
        }
      }
    } catch (err) {
      setScanMessage(`扫描失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      unsubscribeScanRef.current?.()
      unsubscribeScanRef.current = null
      setScanning(false)
      setScanProgress(null)
    }

    // 刷新统计和结果
    const [statsList, resultsList] = await Promise.all([
      window.api.getFilterStats(),
      window.api.queryClips({ search, tagIds, months, durationRange, aiFilters: { hasPentakill, hasQuadraTriple, hasDoubleKill, hasTowerRift } }),
    ])
    setStats(statsList)
    setResults(resultsList)
  }, [scanning, generatingThumbs, search, tagIds, months, durationRange, hasPentakill, hasQuadraTriple, hasDoubleKill, hasTowerRift])

  const handleGenerateThumbs = useCallback(async () => {
    if (generatingThumbs || scanning) return

    setGeneratingThumbs(true)
    setThumbProgress({ done: 0, total: 0 })
    setThumbMessage('正在生成缩略图…')

    unsubscribeThumbRef.current?.()
    unsubscribeThumbRef.current = window.api.onThumbProgress((p) => setThumbProgress(p))

    try {
      const result = await window.api.startThumbs()
      setThumbMessage(`缩略图完成：生成 ${result.generated}，跳过 ${result.skipped}，失败 ${result.failed}`)
    } catch (err) {
      setThumbMessage(`缩略图失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      unsubscribeThumbRef.current?.()
      unsubscribeThumbRef.current = null
      setGeneratingThumbs(false)
      setThumbProgress(null)
    }
  }, [generatingThumbs, scanning])

  const selectedClip = results.find((clip) => clip.id === selectedId) ?? null

  return (
    <>
      <style>{'* { box-sizing: border-box } html, body { margin: 0; padding: 0; overflow: hidden; }'}</style>
      <div style={styles.app}>
        <div style={styles.main}>
          <div style={styles.left}>
            <div style={styles.header}>
              <div style={styles.headerLeft}>
                <h1 style={styles.title}>{titleText}</h1>
                <button
                  style={styles.addFolderButton}
                  onClick={() => void handleAddFolder()}
                  disabled={scanning || generatingThumbs}
                >
                  ＋ 添加文件夹
                </button>
                <button
                  style={styles.thumbButton}
                  onClick={() => void handleGenerateThumbs()}
                  disabled={scanning || generatingThumbs}
                >
                  生成缩略图
                </button>
                {scanProgress ? (
                  <span style={styles.scanProgress}>
                    正在扫描 {scanProgress.scanned}/{scanProgress.total}
                  </span>
                ) : null}
                {scanMessage ? <span style={styles.scanProgress}>{scanMessage}</span> : null}
                {thumbMessage ? <span style={styles.scanProgress}>{thumbMessage}</span> : null}
                {hasConditions ? (
                  <div style={styles.headerActions}>
                    <div style={styles.chips}>
                      {chips.map((chip, index) => (
                        <span key={index} style={styles.chip} onClick={chip.onClear}>
                          {chip.label} ×
                        </span>
                      ))}
                    </div>
                    <button style={styles.clearButton} onClick={clearAll}>
                      清空筛选
                    </button>
                  </div>
                ) : null}
              </div>
              <input
                style={styles.search}
                placeholder="搜索片段、标签、备注"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>

            <div style={styles.content}>
              <div style={showFilter ? styles.filterBar : styles.filterBarCollapsed}>
                {showFilter ? (
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 8,
                      }}
                    >
                      <span style={{ fontSize: 13, color: '#9aa0a6' }}>筛选</span>
                      <button style={styles.filterToggle} onClick={() => setShowFilter(false)}>
                        收起
                      </button>
                    </div>

                    <div style={styles.filterSectionTitle}>AI 标记</div>
                    <label style={styles.filterLabel}>
                      <input type="checkbox" checked={hasPentakill} onChange={() => setHasPentakill(!hasPentakill)} />
                      <span>有五杀</span>
                    </label>
                    <label style={styles.filterLabel}>
                      <input type="checkbox" checked={hasQuadraTriple} onChange={() => setHasQuadraTriple(!hasQuadraTriple)} />
                      <span>有三杀/四杀</span>
                    </label>
                    <label style={styles.filterLabel}>
                      <input type="checkbox" checked={hasDoubleKill} onChange={() => setHasDoubleKill(!hasDoubleKill)} />
                      <span>有双杀</span>
                    </label>
                    <label style={styles.filterLabel}>
                      <input type="checkbox" checked={hasTowerRift} onChange={() => setHasTowerRift(!hasTowerRift)} />
                      <span>有推塔/资源</span>
                    </label>

                    <div style={styles.filterSectionTitle}>标签</div>
                    {tags.map((tag) => (
                      <label key={tag.id} style={styles.filterLabel}>
                        <input
                          type="checkbox"
                          checked={tagIds.includes(tag.id)}
                          onChange={() => toggleTag(tag.id)}
                        />
                        <span>{tag.name}</span>
                        <span style={styles.filterCount}>{tag.usage}</span>
                      </label>
                    ))}
                    {tags.length === 0 ? <div style={styles.filterCount}>暂无标签</div> : null}

                    <div style={styles.filterSectionTitle}>月份</div>
                    {(stats?.months ?? []).map((month) => (
                      <label key={month.month} style={styles.filterLabel}>
                        <input
                          type="checkbox"
                          checked={months.includes(month.month)}
                          onChange={() => toggleMonth(month.month)}
                        />
                        <span>{month.month}</span>
                        <span style={styles.filterCount}>{month.count}</span>
                      </label>
                    ))}

                    <div style={styles.filterSectionTitle}>时长</div>
                    {[
                      { value: 'short', label: '<30 秒' },
                      { value: 'mid', label: '30–60 秒' },
                      { value: 'long', label: '>60 秒' },
                    ].map((option) => (
                      <label key={option.value} style={styles.filterRadio}>
                        <input
                          type="radio"
                          name="duration-range"
                          checked={durationRange === option.value}
                          onChange={() =>
                            setDurationRange(option.value as 'short' | 'mid' | 'long')
                          }
                        />
                        <span>{option.label}</span>
                        <span style={styles.filterCount}>
                          {stats?.duration[option.value as 'short' | 'mid' | 'long'] ?? 0}
                        </span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <button style={styles.filterToggle} onClick={() => setShowFilter(true)}>
                    筛选
                  </button>
                )}
              </div>

              <div style={styles.gridScroll} ref={gridScrollRef}>
                <div style={styles.grid}>
                  {results.length === 0 ? (
                    <div style={styles.searchEmpty}>没有匹配的片段</div>
                  ) : (
                    results.map((clip) => {
                      const isSelected = clip.id === selectedId
                      return (
                        <div
                          key={clip.id}
                          data-testid="clip-cell"
                          onClick={() => setSelectedId(clip.id)}
                          onDoubleClick={() => window.api.revealClip(clip.path)}
                          style={{ ...styles.cell, ...(isSelected ? styles.cellSelected : null) }}
                        >
                          <div style={styles.thumbWrap}>
                            <img
                              src={`thumb://img/${clip.id}.jpg`}
                              alt={clip.filename}
                              style={styles.thumb}
                              loading="lazy"
                            />
                            {(() => {
                              const level = getStreakLevel(clip.ai_segment)
                              if (level === '五杀') {
                                return <span style={styles.pentakillBadge}>五杀</span>
                              }
                              if (level === '四杀' || level === '三杀') {
                                return <span style={styles.streakBadge}>{level}</span>
                              }
                              if (level === '双杀') {
                                return <span style={styles.doubleKillBadge}>双杀</span>
                              }
                              if (hasAnyEvent(clip.ai_label)) {
                                return <span style={styles.aiDot} />
                              }
                              return null
                            })()}
                            <span style={styles.duration}>{formatDuration(clip.duration_ms)}</span>
                          </div>
                          <div style={styles.date}>
                            {clip.recorded_at ? clip.recorded_at.slice(0, 10) : '—'}
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          <aside style={styles.right}>
            <DetailPanel clip={selectedClip} />
          </aside>
        </div>
      </div>
    </>
  )
}
