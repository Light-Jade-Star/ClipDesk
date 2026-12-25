import path from 'node:path'

// 在 Electron 环境里取 app，纯 Node 脚本（如 scripts/ai-batch.js）降级为 null。
let electronApp: typeof import('electron').app | null = null
try {
  const electron = require('electron')
  electronApp = electron.app ?? null
} catch {
  // require('electron') 在纯 Node 下可能抛错，降级为 null。
}

const inElectron =
  electronApp !== null && typeof electronApp.getPath === 'function'

// Electron 里跑（dev 或打包版）走原逻辑，纯 Node 脚本用项目根目录。
const DATA_ROOT = inElectron && electronApp!.isPackaged
  ? electronApp!.getPath('userData')
  : path.join(__dirname, '..')

// 必须在路径计算之前设置 app 名称，仅 Electron 环境执行。
if (inElectron) {
  electronApp!.setName('ClipDesk')
}

export const DB_PATH = path.join(DATA_ROOT, 'data', 'library.db')
export const THUMBS_DIR = path.join(DATA_ROOT, 'thumbs')
export const EXPORTS_DIR = path.join(DATA_ROOT, 'exports')
export const WORK_DIR = path.join(DATA_ROOT, 'work')

// 迁移标记，只做一次。
export const MIGRATED_MARKER = path.join(DATA_ROOT, '.migrated')

// 打包后的旧开发库路径，用于首次启动迁移。
// 打包后 __dirname 在 asar 内，必须固定指向开发机上的 D:\ClipDesk。
export const DEV_DB_PATH = inElectron && electronApp!.isPackaged
  ? 'D:\\ClipDesk\\data\\library.db'
  : path.join(__dirname, '..', 'data', 'library.db')
export const DEV_THUMBS_DIR = inElectron && electronApp!.isPackaged
  ? 'D:\\ClipDesk\\thumbs'
  : path.join(__dirname, '..', 'thumbs')

export function getFfmpegPath(): string {
  if (inElectron && electronApp!.isPackaged) {
    return path.join(process.resourcesPath, 'bin', 'ffmpeg.exe')
  }
  return require('@ffmpeg-installer/ffmpeg').path
}
