import { createServer } from 'vite'
import { rolldown } from 'rolldown'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const electronBin = require('electron')
const OUT_DIR = path.join(root, 'dist-electron')

let viteServer = null
let electronProc = null
let restartQueued = false
let shuttingDown = false
let devUrl = ''

async function buildMainPreload() {
  const bundle = await rolldown({
    input: {
      main: path.join(root, 'src', 'main', 'index.ts'),
      preload: path.join(root, 'src', 'preload', 'index.ts'),
    },
    external: ['electron', 'better-sqlite3', '@ffmpeg-installer/ffmpeg', /^node:/],
  })
  await bundle.write({
    format: 'cjs',
    dir: OUT_DIR,
    entryFileNames: '[name].cjs',
    sourcemap: true,
  })
  await bundle.close()
  console.log('[dev] 主进程 / preload 已编译到 dist-electron')
}

function launchElectron() {
  electronProc = spawn(electronBin, ['.'], {
    cwd: root,
    env: { ...process.env, VITE_DEV_SERVER_URL: devUrl },
    stdio: 'inherit',
  })

  electronProc.on('exit', (code) => {
    electronProc = null
    if (restartQueued) {
      restartQueued = false
      launchElectron()
    } else if (!shuttingDown) {
      shutdown(code ?? 0)
    }
  })
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  const close = viteServer ? viteServer.close() : Promise.resolve()
  close.finally(() => process.exit(code))
}

function watchElectronSources() {
  const dirs = [path.join(root, 'src', 'main'), path.join(root, 'src', 'preload')]
  let timer = null
  for (const dir of dirs) {
    fs.watch(dir, { recursive: false }, () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        try {
          await buildMainPreload()
          if (electronProc) {
            restartQueued = true
            electronProc.kill()
          }
        } catch (err) {
          console.error('[dev] 主进程编译失败：', err)
        }
      }, 150)
    })
  }
}

process.on('SIGINT', () => {
  restartQueued = false
  if (electronProc) electronProc.kill()
  shutdown(0)
})

process.on('SIGTERM', () => {
  restartQueued = false
  if (electronProc) electronProc.kill()
  shutdown(0)
})

async function main() {
  await buildMainPreload()

  // package.json 固定为 commonjs，vite.config.ts 使用 ESM 语法；Vite 8 会用 bundle loader 正常加载。
  // 这里屏蔽其「未来 native loader 可能不支持」的提前告警。
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true'

  viteServer = await createServer({
    configFile: path.join(root, 'vite.config.ts'),
    root,
  })
  await viteServer.listen()

  const address = viteServer.httpServer?.address()
  const port = typeof address === 'object' && address ? address.port : 5173
  devUrl = `http://localhost:${port}/`
  console.log(`[dev] Vite 就绪: ${devUrl}`)

  watchElectronSources()
  launchElectron()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
