import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
  initDatabase,
  getClips,
  getClipById,
  getTagsForClip,
  getTopTags,
  toggleTagOnClip,
  setClipNote,
  getClipNote,
  listTagsWithUsage,
  createTag,
  updateTag,
  deleteTag,
  queryClips,
  getFilterStats,
} from './db'
import type { QueryClipsParams } from '../shared/clips'
import { exportClip } from './exporter'
import { scanDirectory } from './scanner'
import { generateThumbnails, generateThumbnailsForClips } from './thumbnails'
import { analyzeOneClip, analyzeClipsByIds, analyzeAllClips } from './aiLabeler'
import {
  THUMBS_DIR,
  EXPORTS_DIR,
  WORK_DIR,
  DB_PATH,
  DEV_DB_PATH,
  DEV_THUMBS_DIR,
  MIGRATED_MARKER,
} from './paths'
import type { ScanProgress } from '../shared/scan'
import type { ThumbProgress } from '../shared/thumbs'

function ensureDirs(): void {
  fs.mkdirSync(path.join(path.dirname(DB_PATH)), { recursive: true })
  fs.mkdirSync(THUMBS_DIR, { recursive: true })
  fs.mkdirSync(EXPORTS_DIR, { recursive: true })
  fs.mkdirSync(WORK_DIR, { recursive: true })
}

function migrateOnce(): boolean {
  if (fs.existsSync(MIGRATED_MARKER)) {
    return true
  }

  try {
    if (!fs.existsSync(DB_PATH) && fs.existsSync(DEV_DB_PATH)) {
      fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })
      fs.copyFileSync(DEV_DB_PATH, DB_PATH)
    }

    if (fs.existsSync(DEV_THUMBS_DIR)) {
      const thumbsFiles = fs.readdirSync(DEV_THUMBS_DIR).filter((name) =>
        name.toLowerCase().endsWith('.jpg'),
      )
      fs.mkdirSync(THUMBS_DIR, { recursive: true })
      for (const name of thumbsFiles) {
        fs.copyFileSync(path.join(DEV_THUMBS_DIR, name), path.join(THUMBS_DIR, name))
      }
    }

    fs.writeFileSync(MIGRATED_MARKER, new Date().toISOString())
    console.log('[migrate] 已完成首次数据迁移')
    return true
  } catch (err) {
    console.error('[migrate] 迁移失败，走空库流程，用户重新扫描：', err)
    return false
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'thumb',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
])

function createWindow(): void {
  const appPath = app.getAppPath()

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'ClipDesk',
    webPreferences: {
      preload: path.join(appPath, 'dist-electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(path.join(appPath, 'dist', 'index.html'))
  }
}

ipcMain.on('ping', (event) => {
  event.returnValue = 'pong'
})

ipcMain.on('app:version', (event) => {
  event.returnValue = app.getVersion()
})

ipcMain.handle('dialog:select-directory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
})

ipcMain.handle('scan:start', async (event, folder: string) => {
  const result = await scanDirectory(folder, (progress: ScanProgress) => {
    event.sender.send('scan:progress', progress)
  })
  event.sender.send('scan:done', result)
  return result
})

ipcMain.handle('thumbs:start', async (event) => {
  const result = await generateThumbnails((progress: ThumbProgress) => {
    event.sender.send('thumbs:progress', progress)
  })
  event.sender.send('thumbs:done', result)
  return result
})

ipcMain.handle('thumbs:start-for-clips', async (event, clipIds: number[]) => {
  const result = await generateThumbnailsForClips(clipIds, (progress: ThumbProgress) => {
    event.sender.send('thumbs:progress', progress)
  })
  event.sender.send('thumbs:done', result)
  return result
})

ipcMain.handle('clips:get', (_event, offset: number, limit: number) => {
  return getClips(offset, limit)
})

ipcMain.handle('clips:query', (_event, params: QueryClipsParams) => {
  return queryClips(params)
})

ipcMain.handle('clips:stats', () => {
  return getFilterStats()
})

ipcMain.handle('clip:reveal', (_event, filePath: string) => {
  shell.showItemInFolder(filePath)
  return true
})

ipcMain.handle('clip:export', async (_event, clipId: number, inSeconds: number, outSeconds: number) => {
  return exportClip(clipId, inSeconds, outSeconds)
})

ipcMain.handle('tags:for-clip', (_event, clipId: number) => {
  return { tags: getTagsForClip(clipId), topTags: getTopTags(3) }
})

ipcMain.handle('tags:toggle', (_event, clipId: number, tagId: number) => {
  toggleTagOnClip(clipId, tagId)
  return true
})

ipcMain.handle('note:get', (_event, clipId: number) => {
  return getClipNote(clipId)
})

ipcMain.handle('note:set', (_event, clipId: number, note: string) => {
  setClipNote(clipId, note)
  return true
})

ipcMain.handle('tags:list', () => {
  return listTagsWithUsage()
})

ipcMain.handle('tags:create', (_event, name: string, color: string | null) => {
  return createTag(name, color)
})

ipcMain.handle('tags:update', (_event, id: number, name: string, color: string | null) => {
  updateTag(id, name, color)
  return true
})

ipcMain.handle('tags:delete', (_event, id: number) => {
  deleteTag(id)
  return true
})

// ---- 卡 11：AI 精彩/普通自动判定 ----

ipcMain.handle('ai:analyze-one', async (_event, clipId: number, threshold: number) => {
  return analyzeOneClip(clipId, threshold)
})

ipcMain.handle(
  'ai:analyze-by-ids',
  async (event, clipIds: number[], threshold: number) => {
    const result = await analyzeClipsByIds(clipIds, threshold, (progress) => {
      event.sender.send('ai:progress', progress)
    })
    event.sender.send('ai:done', result)
    return result
  },
)

ipcMain.handle('ai:analyze-all', async (event, threshold: number) => {
  const result = await analyzeAllClips(threshold, (progress) => {
    event.sender.send('ai:progress', progress)
  })
  event.sender.send('ai:done', result)
  return result
})

function serveVideo(request: Request, pathname: string): Response {
  const idMatch = /\/video\/(\d+)/.exec(pathname)
  if (!idMatch) {
    return new Response('Not found', { status: 404 })
  }

  const id = Number(idMatch[1])
  const clip = getClipById(id)
  if (!clip || !fs.existsSync(clip.path)) {
    return new Response('Not found', { status: 404 })
  }

  const stats = fs.statSync(clip.path)
  const fileSize = stats.size
  const rangeHeader = request.headers.get('range')

  if (!rangeHeader) {
    const stream = fs.createReadStream(clip.path)
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(fileSize),
      },
    })
  }

  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader)
  if (!match) {
    return new Response('Invalid range', {
      status: 416,
      headers: { 'Content-Range': `bytes */${fileSize}` },
    })
  }

  let start: number
  let end: number
  if (match[1] === '') {
    start = Math.max(0, fileSize - Number(match[2]))
    end = fileSize - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? fileSize - 1 : Number(match[2])
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start >= fileSize || start > end) {
    return new Response('Invalid range', {
      status: 416,
      headers: { 'Content-Range': `bytes */${fileSize}` },
    })
  }

  end = Math.min(end, fileSize - 1)
  const length = end - start + 1
  const stream = fs.createReadStream(clip.path, { start, end })
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: 206,
    headers: {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': String(length),
    },
  })
}

app.whenReady().then(() => {
  ensureDirs()
  migrateOnce()

  try {
    initDatabase()
    console.log('[db] 已初始化:', DB_PATH)
  } catch (err) {
    console.error('[db] 初始化失败:', err)
    app.quit()
    return
  }

  Menu.setApplicationMenu(null)

  protocol.handle('thumb', (request) => {
    const url = new URL(request.url)
    const full = decodeURIComponent(`${url.hostname}${url.pathname}`)

    if (full.startsWith('video/')) {
      return serveVideo(request, '/' + full)
    }

    const safeName = path.basename(full)
    if (!safeName || safeName === '.' || safeName === '..') {
      return new Response('Not found', { status: 404 })
    }

    const filePath = path.resolve(THUMBS_DIR, safeName)
    const thumbsRoot = path.resolve(THUMBS_DIR)
    if (filePath !== thumbsRoot && !filePath.startsWith(thumbsRoot + path.sep)) {
      return new Response('Forbidden', { status: 403 })
    }

    if (!fs.existsSync(filePath)) {
      return new Response('Not found', { status: 404 })
    }

    const ext = path.extname(safeName).toLowerCase()
    const mime =
      ext === '.jpg' || ext === '.jpeg'
        ? 'image/jpeg'
        : ext === '.png'
          ? 'image/png'
          : ext === '.mp4'
            ? 'video/mp4'
            : 'application/octet-stream'

    const data = fs.readFileSync(filePath)
    return new Response(data, {
      status: 200,
      headers: { 'Content-Type': mime },
    })
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
