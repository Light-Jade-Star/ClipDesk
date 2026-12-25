import { build } from 'vite'
import { rolldown } from 'rolldown'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(root, 'dist-electron')

async function buildRenderer() {
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true'
  await build({
    configFile: path.join(root, 'vite.config.ts'),
    root,
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  })
  console.log('[build] 渲染层已构建到 dist')
}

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
    sourcemap: false,
  })
  await bundle.close()
  console.log('[build] 主进程 / preload 已编译到 dist-electron')
}

async function main() {
  await buildRenderer()
  await buildMainPreload()
  console.log('[build] 准备调用 electron-builder...')
}

main().catch((err) => {
  console.error('[build] 失败:', err)
  process.exit(1)
})
