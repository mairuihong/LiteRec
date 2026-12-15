import {
  app, BrowserWindow, Tray, Menu, globalShortcut, desktopCapturer, session,
  ipcMain, screen, dialog, nativeImage, shell, clipboard
} from 'electron'
import { join } from 'path'
import { tmpdir } from 'os'
import { mkdirSync, rmSync, readdirSync, statSync, existsSync, writeFileSync, unlinkSync } from 'fs'
import { spawn } from 'child_process'
import type { Config, Rect } from './config'
import { loadConfig, saveConfig, resolveOutDir, configFilePath } from './config'
import type { Piece } from './config'
import { beginSink, pushChunk, endSink, abortSink } from './sink'
import { bootLog, debug, configureLog } from './log'
import { fixMp4Duration } from './mp4fix'
import { remuxToPlainMp4 } from './mp4remux'
import { TRAY_IDLE_32, TRAY_REC_32 } from './tray-icon'

let recorderWin: BrowserWindow | null = null
/** 每块屏一个框选窗口 —— 跨屏拖动时两块屏幕上的框必须同时画出来 */
let selectorWins: BrowserWindow[] = []
let settingsWin: BrowserWindow | null = null
let tray: Tray | null = null
/** 框选热键能不能注册成功；控制条和设置页靠它提示「被占用」 */
let hotkeyOk = true
/** 五个热键各自的注册结果，注册失败的那个在界面上标红 */
let hotkeyStatus: Record<string, boolean> = { full: true, pick: true, last: true, pause: true, bar: true }
let targetDisplayId = ''
/**
 * 这一次录制要依次拿哪几块屏的采集源。
 *
 * 跨屏框选一块区域会切成好几片，渲染进程就对每一片各调一次 getDisplayMedia；
 * 主进程按队列顺序把屏分配下去，顺序错了整块区域就会拼错位置。
 */
let captureQueue: string[] = []
/** 本次录制已经发出去几个采集源 —— 系统声音只挂给第一个，免得环回轨抓两遍 */
let captureServed = 0
let recording = false
/**
 * 仅调试用的倒计时覆盖（--lr-auto-test）。
 *
 * 这里以前是 saveConfig({ countdownSec: 0 })：跑一次自动化就把用户设置里的 3 秒倒计时永久改成 0，
 * 之后按热键时「3 秒后开始」闪一下就开录。现在只在内存里盖一层，进程退出即失效。
 */
let countdownOverride: number | null = null

/* ---------------- 零残留运行时 ---------------- */

const debugOn = process.argv.some((a) => a === '--lr-debug') || process.env['LR_DEBUG'] === '1'

/**
 * 所有 Electron / Chromium 运行时文件（缓存、Local Storage、Preferences、Crashpad、
 * 日志、会话数据）全部落在 %TEMP%\LiteRec-<pid>-<时间戳>，进程退出时整个目录删除。
 *
 * 结果是：程序在这台电脑上留下的文件只有你录的视频。
 * 运行期间这个目录确实存在于磁盘上——Chromium 必须往盘上写缓存，没法纯内存化，
 * 但它随进程消失，关掉程序就什么都不剩。
 */
const runtimeBase = ((): string => {
  const env = process.env['LR_RUNTIME']
  const arg = process.argv.find((a) => a.startsWith('--lr-runtime='))
  return env || (arg ? arg.slice('--lr-runtime='.length) : '') || tmpdir()
})()
const runtimeRoot = join(runtimeBase, 'LiteRec-' + process.pid + '-' + Date.now())

function pidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/**
 * 上次被强杀留下的临时目录清理。
 * 目录名里带创建者 pid 的（LiteRec-<pid>-<ts>、LiteRec-app-<pid>），pid 已经不存在就直接删；
 * 认不出 pid 的按修改时间兜底（超过 1 小时没动过）。
 */
function sweepOrphanRuntimes(): void {
  try {
    const now = Date.now()
    for (const name of readdirSync(runtimeBase)) {
      if (!name.startsWith('LiteRec-') && !name.startsWith('QR-')) continue
      const p = join(runtimeBase, name)
      if (p === runtimeRoot) continue
      try {
        const m = /^(?:LiteRec|QR)-(?:app-)?(\d+)/.exec(name)
        if (m) {
          const pid = Number(m[1])
          if (pid === process.pid) continue
          if (pidAlive(pid)) continue
        } else if (now - statSync(p).mtimeMs < 60 * 60 * 1000) {
          continue
        }
        rmSync(p, { recursive: true, force: true })
      } catch { /* 被占用就跳过 */ }
    }
  } catch { /* ignore */ }
}

let runtimeCleaned = false
// 排查问题时用 --lr-keep-runtime 保留临时目录，方便看日志
const keepRuntime = process.argv.some((a) => a === '--lr-keep-runtime')

function sleepSync(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* ignore */ }
}

/**
 * 退出前删掉整个临时运行时目录。
 * GPU / 网络 / 渲染子进程常常比主进程晚几十毫秒才释放文件句柄，所以要循环重试；
 * 装成单 exe 时外层还有 launcher 兜底（等本进程结束后删掉整个根目录）。
 */
/**
 * 主进程自己删不掉时（Chromium 的 leveldb LOCK 句柄要等子进程收尾才放开），
 * 留一个后台命令，几秒后回头把目录端掉。不带窗口、不等它。
 */
function scheduleDelayedDelete(dir: string): void {
  try {
    const q = "'" + dir.replace(/'/g, "''") + "'"
    // 等 3 秒让 Chromium 的 GPU / 网络 / Crashpad 子进程彻底散场，再反复重试到删干净。
    // 全程 -WindowStyle Hidden，你屏幕上什么都看不到。
    const script =
      'Start-Sleep -Seconds 3;' +
      ' for ($i = 0; $i -lt 60; $i++) {' +
      ' Remove-Item -LiteralPath ' + q + ' -Recurse -Force -ErrorAction SilentlyContinue;' +
      ' if (-not (Test-Path -LiteralPath ' + q + ')) { break };' +
      ' Start-Sleep -Milliseconds 500 }'
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    child.unref()
  } catch { /* ignore */ }
}

function cleanRuntime(): void {
  if (runtimeCleaned || keepRuntime) return
  for (let i = 0; i < 8; i++) {
    try {
      if (!existsSync(runtimeRoot)) { runtimeCleaned = true; return }
      rmSync(runtimeRoot, { recursive: true, force: true })
      runtimeCleaned = true
      return
    } catch { /* 还有句柄没放开，等一下再试 */ }
    sleepSync(100)
  }
  // 自己搞不定了：交给一个延迟执行的 rmdir，等 Chromium 子进程彻底退干净再删
  if (existsSync(runtimeRoot)) {
    runtimeCleaned = true
    scheduleDelayedDelete(runtimeRoot)
  }
}
app.on('quit', cleanRuntime)
process.on('exit', cleanRuntime)

sweepOrphanRuntimes()
// 五个子目录必须提前建好：Chromium 不会替你创建 app.setPath 指定的目录，
// 目录缺失时 MediaRecorder 会拿到空轨道，录出来的 mp4 只有几百字节。
for (const sub of ['logs', 'profile', 'crash', 'tmp', 'appdata']) {
  try { mkdirSync(join(runtimeRoot, sub), { recursive: true }) } catch { /* ignore */ }
}
configureLog(debugOn, join(runtimeRoot, 'logs'))
bootLog('module loaded argv=' + JSON.stringify(process.argv) + ' runtime=' + runtimeRoot)

// Windows Graphics Capture 在部分机器上初始化失败（getDisplayMedia 报
// "Could not start video source"），强制回退到 DXGI 桌面复制，兼容性更好。
// 同时关掉一堆会往磁盘写东西的组件：媒体路由、翻译、优化提示、后台抓取、证书透明度组件。
app.commandLine.appendSwitch('disable-features', [
  'AllowWgcScreenCapturer', 'AllowWgcWindowCapturer',
  'MediaRouter', 'Translate', 'OptimizationHints', 'OptimizationGuideModelDownloading',
  'BackgroundFetch', 'AutofillServerCommunication', 'CertificateTransparencyComponentUpdater'
].join(','))
// 别把 HTTP / GPU 着色器缓存写进盘
app.commandLine.appendSwitch('disable-http-cache')
app.commandLine.appendSwitch('disk-cache-size', '1')
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')

app.setName('LiteRec')

// userData 永远指向临时运行时目录：Chromium 的缓存、Local Storage、Preferences、
// cookies 全在这里，退出即删。--lr-data-dir 只决定视频往哪写，不改变这一点。
app.setPath('userData', join(runtimeRoot, 'profile'))
app.setPath('crashDumps', join(runtimeRoot, 'crash'))
try { app.setPath('sessionData', join(runtimeRoot, 'profile')) } catch { /* 老版本没有这个键 */ }
// Chromium 自己也会在 %TEMP% 下开 scoped_dir*，一并收进运行时目录
try { app.setPath('temp', join(runtimeRoot, 'tmp')) } catch { /* ignore */ }
  try { app.setPath('appData', join(runtimeRoot, 'appdata')) } catch { /* ignore */ }
  try { app.setPath('logs', join(runtimeRoot, 'logs')) } catch { /* ignore */ }

const isDev = !app.isPackaged
const rendererUrl = process.env['ELECTRON_RENDERER_URL']

function pageUrl(page: string): string {
  if (isDev && rendererUrl) return rendererUrl.replace(/\/$/, '') + '/' + page
  return join(__dirname, '../renderer/' + page)
}

function load(win: BrowserWindow, page: string): void {
  if (isDev && rendererUrl) void win.loadURL(pageUrl(page))
  else void win.loadFile(pageUrl(page))
}

/**
 * 托盘图标：scripts/make-icons.mjs 生成的 PNG，base64 内嵌在 tray-icon.ts 里。
 * 每张图注册 16(1x) 与 32(2x) 两个表示，Windows 在 150%/200% 缩放下会取 32 档，不糊。
 */
function trayImage(recording: boolean): Electron.NativeImage {
  // 32x32 声明成 2x 资源 = 逻辑 16x16，100%~200% 缩放下系统都拿得到足够像素
  return nativeImage.createFromBuffer(
    Buffer.from(recording ? TRAY_REC_32 : TRAY_IDLE_32, 'base64'),
    { scaleFactor: 2 }
  )
}

/** 录制中把托盘图标换成红色，一眼看出还在录 */
function setTrayRecording(on: boolean): void {
  try { tray?.setImage(trayImage(on)) } catch { /* 托盘没建好就跳过 */ }
}

/* ---------------- 窗口 ---------------- */

/** 控制条尺寸：压到最小可读，尽量少挡画面 */
// 0.7.5 起右侧多一个「缩小为小条」按钮（20px + 5px gap），两档宽度各加 26px
const BAR_W = 442
// 录制态要多显示一句「正在录哪儿」，窗口按状态加宽，空闲时不留空白
const BAR_W_REC = 522
const BAR_H = 40
/** 收起后只剩指示灯 + 时间 + 展开按钮 */
const MINI_W = 148
const MINI_H = 30
const BAR_MARGIN = 10

/** placeBar 自己挪窗口时抑制 moved 回调，别把预设位置误存成自定义坐标 */
let suppressMoveUntil = 0

/** 是否处于收起状态 */
let barMini = false
let barWide = false

/**
 * 窗口图标（标题栏左上角 + 任务栏按钮）。
 *
 * 交付的单文件 exe 是启动器，解压出来的 LiteRec.exe 内嵌资源仍是 Electron 默认图标
 * （打包时关掉了 signAndEditExecutable，没让 electron-builder 改 exe 资源），
 * 所以必须显式给窗口指定图标，否则设置窗和任务栏都会显示 Electron 的默认标志。
 */
function appIconPath(): string {
  const candidates = [
    join(process.resourcesPath || '', 'icon.ico'),
    join(__dirname, '../../build/icon.ico')
  ]
  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c
    } catch { /* 读不到就试下一个 */ }
  }
  return ''
}

/** 取 BrowserWindow 的原生句柄（x64 下低 32 位足够表示），调试捕获排除时用 */
function hwndOf(w: BrowserWindow | null): string {
  try {
    if (!w || w.isDestroyed()) return '0'
    const buf = w.getNativeWindowHandle()
    return String(buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0)))
  } catch { return '?' }
}

function createRecorderWindow(): void {
  recorderWin = new BrowserWindow({
    width: BAR_W,
    height: BAR_H,
    icon: appIconPath() || undefined,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  load(recorderWin, 'index.html')
  recorderWin.webContents.on('did-finish-load', () => debug('recorder did-finish-load'))
  recorderWin.webContents.on('did-fail-load', (_e, code, desc, url) => debug('recorder did-fail-load ' + code + ' ' + desc + ' ' + url))
  recorderWin.webContents.on('preload-error', (_e, p, err) => debug('recorder preload-error ' + p + ' ' + err.message))
  recorderWin.webContents.on('dom-ready', () => debug('recorder dom-ready'))
  recorderWin.webContents.on('console-message', (...a: unknown[]) => {
    const d = a[1] as { message?: string } | undefined
    if (d && typeof d === 'object' && 'message' in d) debug('[rec] ' + d.message)
    else debug('[rec] ' + String(a[2]))
  })
  recorderWin.webContents.on('render-process-gone', (_e, det) => debug('RENDER GONE ' + JSON.stringify(det)))
  recorderWin.setAlwaysOnTop(true, 'screen-saver')
  // 让 Windows 捕获 API 把本窗口排除在画面之外（屏幕上仍正常可见）
  // --lr-no-protect：调试用，关掉捕获保护，好让自动化脚本能截到控制条本身。
  // 正常运行时一定开着 —— 控制条不能被录进画面。
  if (!process.argv.includes('--lr-no-protect')) recorderWin.setContentProtection(true)
  // 拖动控制条：用户自己挪到哪就记在哪，下次启动沿用
  let moveTimer: NodeJS.Timeout | undefined
  recorderWin.on('moved', () => {
    if (!recorderWin) return
    if (Date.now() < suppressMoveUntil) return
    // 收起态尺寸和展开态不一样，记下来的坐标会带偏差，直接不存
    if (barMini) return
    if (moveTimer) clearTimeout(moveTimer)
    moveTimer = setTimeout(() => {
      if (!recorderWin) return
      const b = recorderWin.getBounds()
      saveConfig({ barCustom: { x: b.x, y: b.y } })
      debug('bar moved -> ' + b.x + ',' + b.y)
    }, 350)
  })
  recorderWin.on('closed', () => { recorderWin = null })
}

/** 所有屏的并集（全局虚拟桌面 DIP 坐标，可以为负）—— 跨屏拖动时靠它收边 */
function virtualBounds(): { x: number; y: number; w: number; h: number } {
  const ds = screen.getAllDisplays()
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const d of ds) {
    x1 = Math.min(x1, d.bounds.x)
    y1 = Math.min(y1, d.bounds.y)
    x2 = Math.max(x2, d.bounds.x + d.bounds.width)
    y2 = Math.max(y2, d.bounds.y + d.bounds.height)
  }
  if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0 }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * 把一块全局矩形按屏切开，每片换算成那块屏自己的局部 DIP 坐标。
 *
 * 跨屏录制的基础：一块区域横跨两块缩放比不同的屏（200% + 150%）时，只有各片
 * 按各自的 scaleFactor 换算成物理像素，拼出来的画面才不会一边清楚一边糊。
 * 小于 2 DIP 的碎片丢掉 —— 那点宽度连两行像素都不够，录进去只是黑边。
 */
function splitRect(r: { x: number; y: number; w: number; h: number }): Piece[] {
  const out: Piece[] = []
  for (const d of screen.getAllDisplays()) {
    const l = Math.max(r.x, d.bounds.x)
    const t = Math.max(r.y, d.bounds.y)
    const rr = Math.min(r.x + r.w, d.bounds.x + d.bounds.width)
    const bb = Math.min(r.y + r.h, d.bounds.y + d.bounds.height)
    if (rr - l < 2 || bb - t < 2) continue
    out.push({
      displayId: d.id,
      x: l - d.bounds.x,
      y: t - d.bounds.y,
      gx: l,
      gy: t,
      w: rr - l,
      h: bb - t,
      scale: d.scaleFactor
    })
  }
  return out
}

/**
 * 「上次」那块的坐标统一换算成全局坐标。
 *
 * 新格式（带 pieces）本来就存全局坐标；老配置里存的是「相对那块屏」的局部坐标，
 * 按 displayId 找到屏再加上原点。屏没了返回 null —— 局部坐标搬到别的屏上没有意义。
 */
function presetGlobal(preset: Rect): { x: number; y: number; w: number; h: number } | null {
  if (preset.pieces && preset.pieces.length) return { x: preset.x, y: preset.y, w: preset.w, h: preset.h }
  const d = preset.displayId === undefined
    ? undefined
    : screen.getAllDisplays().find((x) => x.id === preset.displayId)
  if (!d) return null
  return { x: d.bounds.x + preset.x, y: d.bounds.y + preset.y, w: preset.w, h: preset.h }
}

/**
 * 透明框选层：每块屏各一个窗口。
 *
 * 为什么不是一个窗口盖住整个虚拟桌面：Windows 上跨屏窗口只认一个 DPI，两块屏
 * 缩放比不同（200% + 150%）时另一半会被拉伸，鼠标位置和画出来的框对不上。
 * 每屏一个窗口则各自按自己的缩放渲染，窗口内 CSS 像素天然等于该屏 DIP；
 * 跨屏拖动由「拖的那个窗口把矩形广播给其它窗口」来对齐。
 */
function openSelector(preset?: Rect): void {
  if (recording) {
    recorderWin?.webContents.send('ui:flash', '正在录制中，先停止再开新的')
    recorderWin?.show()
    return
  }
  debug('openSelector cursor=' + JSON.stringify(screen.getCursorScreenPoint()) + ' preset=' + JSON.stringify(preset ?? null))
  if (selectorWins.length) { selectorWins[0].focus(); return }
  const displays = screen.getAllDisplays()
  if (!displays.length) return
  const vb = virtualBounds()
  const pg = preset ? presetGlobal(preset) : null
  const wins: BrowserWindow[] = []
  for (const d of displays) {
    const win = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      enableLargerThanScreen: true,
      fullscreenable: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true)
    load(win, 'selector.html')
    // 几何信息要等渲染进程注册好监听再发：did-finish-load 早于 ready-to-show，稳一点
    win.webContents.once('did-finish-load', () => {
      win.webContents.send('sel:init', {
        bounds: { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height },
        virtual: vb,
        scale: d.scaleFactor,
        preset: pg
      })
      debug('selector init display=' + d.id + ' bounds=' + JSON.stringify(d.bounds) + ' preset=' + JSON.stringify(pg))
    })
    win.webContents.on('console-message', (...a: unknown[]) => {
      const m = a[1] as { message?: string } | undefined
      if (m && typeof m === 'object' && 'message' in m) debug('[sel] ' + m.message)
      else debug('[sel] ' + String(a[2]))
    })
    // 全部 showInactive：谁先抢到焦点谁说了算，最后统一指定一个，免得焦点乱跳
    win.once('ready-to-show', () => { win.showInactive() })
    win.on('closed', () => { selectorWins = selectorWins.filter((x) => x !== win) })
    wins.push(win)
  }
  selectorWins = wins
  const at = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const focusWin = wins[displays.indexOf(at)] ?? wins[0]
  setTimeout(() => {
    if (focusWin && !focusWin.isDestroyed()) { focusWin.show(); focusWin.focus() }
  }, 80)
}

function closeSelector(): void {
  const list = selectorWins
  selectorWins = []
  for (const w of list) {
    try { if (!w.isDestroyed()) w.destroy() } catch { /* 已经关掉了 */ }
  }
}

function openSettings(): void {
  if (settingsWin) { settingsWin.focus(); return }
  settingsWin = new BrowserWindow({
    width: 560,
    height: 720,
    icon: appIconPath() || undefined,
    minWidth: 520,
    minHeight: 600,
    frame: true,
    title: '轻录 LiteRec · 设置',
    backgroundColor: '#14161a',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  load(settingsWin, 'settings.html')
  settingsWin.once('ready-to-show', () => {
    settingsWin?.show()
    // 设置窗同样对屏幕捕获隐藏：录屏/截图里不会出现它。
    // 放在 show() 之后设置最稳：窗口还没映射到桌面时调用，SetWindowDisplayAffinity 会被丢弃。
    if (!process.argv.includes('--lr-no-protect')) { try { settingsWin?.setContentProtection(true) } catch { /* 老系统不支持 */ } }
    setTimeout(() => {
      debug('settings shown visible=' + settingsWin?.isVisible() + ' hwnd=' + hwndOf(settingsWin) + ' bounds=' + JSON.stringify(settingsWin?.getBounds()))
    }, 400)
    // 仅调试：--lr-shot-settings=<png> 把设置页自身渲染成图片（页面截图不受捕获隐藏影响）
    const sshot = process.argv.find((a) => a.startsWith('--lr-shot-settings='))
    if (sshot) {
      setTimeout(async () => {
        try {
          // 先滚到底，好把「操作」区的选项一起验证到
          await settingsWin!.webContents.executeJavaScript('window.scrollTo(0, document.body.scrollHeight)')
          await new Promise((r) => setTimeout(r, 350))
          const opts = await settingsWin!.webContents.executeJavaScript(
            "JSON.stringify([...document.getElementById('full-display').options].map((o) => o.text + '|' + o.value))"
          )
          debug('full-display options ' + opts)
          const img = await settingsWin!.webContents.capturePage()
          writeFileSync(sshot.slice('--lr-shot-settings='.length), img.toPNG())
          debug('settings shot written')
        } catch (e) { debug('settings shot failed ' + String(e)) }
        app.quit()
      }, 1200)
    }
  })
  settingsWin.on('closed', () => { settingsWin = null })
}

/**
 * 按「设置 → 位置」把控制条摆到屏幕上。
 *
 * 用的是 display.workArea 而不是 bounds —— workArea 已经扣掉任务栏，
 * 所以「底部居中 / 左下 / 右下」天然落在任务栏上面，不需要自己量任务栏高度。
 * barCustom 非空（用户拖过）时压过预设。
 */
function barWidth(): number {
  if (barMini) return MINI_W
  return barWide ? BAR_W_REC : BAR_W
}

function placeBar(): void {
  if (!recorderWin) return
  const cfg = loadConfig()
  const b = recorderWin.getBounds()
  const w = barWidth()
  const h = b.height || BAR_H
  suppressMoveUntil = Date.now() + 400
  if (cfg.barCustom) {
    // 拖动过的坐标要钳回可见区域，否则换显示器 / 改分辨率后条会跑到屏幕外
    const pt = { x: cfg.barCustom.x + Math.round(w / 2), y: cfg.barCustom.y + Math.round(h / 2) }
    const d2 = screen.getDisplayNearestPoint(pt)
    const a = d2.workArea
    const x = Math.min(Math.max(cfg.barCustom.x, a.x), Math.max(a.x, a.x + a.width - w))
    const y = Math.min(Math.max(cfg.barCustom.y, a.y), Math.max(a.y, a.y + a.height - h))
    recorderWin.setBounds({ x, y, width: w, height: h })
    return
  }
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = d.workArea
  const bottom = wa.y + wa.height - h - BAR_MARGIN
  let x = wa.x + Math.round((wa.width - w) / 2)
  let y = wa.y + BAR_MARGIN
  switch (cfg.barPos) {
    case 'bottom-center': y = bottom; break
    case 'top-left': x = wa.x + BAR_MARGIN; break
    case 'top-right': x = wa.x + wa.width - w - BAR_MARGIN; break
    case 'bottom-left': x = wa.x + BAR_MARGIN; y = bottom; break
    case 'bottom-right': x = wa.x + wa.width - w - BAR_MARGIN; y = bottom; break
    default: break
  }
  x = Math.round(x)
  y = Math.round(y)
  recorderWin.setBounds({ x, y, width: w, height: h })
  debug('placeBar ' + cfg.barPos + ' -> ' + x + ',' + y)
}

/**
 * 控制条收起 / 展开。
 *
 * 只改窗口尺寸，锚点取当前矩形的中心 —— 六个预设位置加自定义坐标，
 * 中心都不会因为变宽变高而乱跳，看起来像原地缩起来。
 */
function applyMini(on: boolean): void {
  if (!recorderWin) return
  barMini = on
  const b = recorderWin.getBounds()
  const nw = on ? MINI_W : (barWide ? BAR_W_REC : BAR_W)
  const nh = on ? MINI_H : BAR_H
  const cx = b.x + Math.round(b.width / 2)
  const cy = b.y + Math.round(b.height / 2)
  const a = screen.getDisplayNearestPoint({ x: cx, y: cy }).workArea
  const x = Math.min(Math.max(cx - Math.round(nw / 2), a.x), Math.max(a.x, a.x + a.width - nw))
  const y = Math.min(Math.max(cy - Math.round(nh / 2), a.y), Math.max(a.y, a.y + a.height - nh))
  suppressMoveUntil = Date.now() + 400
  recorderWin.setBounds({ x, y, width: nw, height: nh })
  recorderWin.webContents.send('bar:mini', on)
  debug('bar mini=' + on + ' ' + nw + 'x' + nh + ' -> ' + x + ',' + y)
}

/**
 * 录制态比空闲态多一句「正在录哪儿」，窗口跟着加宽一档。
 *
 * 只在录制时变宽：空闲态用窄的那档，不然右侧会留一大片空白。
 * 变宽后重新摆一次位置（居中 / 预设位置 / 用户拖过的坐标都会重新钳制）。
 */
function applyBarWidth(wide: boolean): void {
  if (barWide === wide) return
  barWide = wide
  if (!recorderWin || barMini) return
  placeBar()
  debug('bar wide=' + wide + ' w=' + barWidth())
}

/* ---------------- 置顶 ---------------- */

/**
 * 让控制条压在全屏应用（游戏、视频播放器、远程桌面）之上。
 *
 * 能压住的：无边框全屏，以及 Win10 起默认开启「全屏优化」的游戏 —— 它们仍然是 DWM
 *          合成的窗口，topmost 窗口可以叠上去。
 * 压不住的：真正的独占全屏（D3D SetFullscreenState(TRUE)）。那种模式下 DWM 整个不参与
 *          合成，除了往游戏进程里注入 DLL 去 hook Present，任何外部窗口都画不上去。
 *
 * 为什么不能只设一次 alwaysOnTop：不少游戏每次切场景都会 SetWindowPos(HWND_TOPMOST)
 * 把自己抢回 z 序最前面。所以录制期间每 300ms 重申一次 —— 这个调用带 SWP_NOACTIVATE，
 * 不会把焦点从游戏里抢走，也就不会让游戏掉出全屏。
 */
let topmostTimer: NodeJS.Timeout | undefined

function keepBarOnTop(on: boolean): void {
  if (topmostTimer) { clearInterval(topmostTimer); topmostTimer = undefined }
  if (!on) { debug('bar topmost reassert off'); return }
  const reassert = (): void => {
    if (!recorderWin || recorderWin.isDestroyed()) return
    try {
      // 关键：窗口早就是 topmost 了，重复调 setAlwaysOnTop(true) 是空操作 ——
      // Chromium 只在层级值真的变化时才动 SetWindowPos，同一个值再设一遍不会重排 z 序。
      // 所以先撤掉再设回来：只有这次「跨组」的 SetWindowPos 才能把窗口塞回 topmost 组最前面。
      // 两次调用都是同步的，中间那一瞬间窗口在普通层级，用户看不到。
      recorderWin.setAlwaysOnTop(false)
      recorderWin.setAlwaysOnTop(true, 'screen-saver')
    } catch { /* 窗口刚好被销毁，下一拍再来 */ }
  }
  reassert()
  topmostTimer = setInterval(reassert, 120)
  debug('bar topmost reassert on')
}

/**
 * 热键版显示/隐藏：全屏游戏时托盘在下面点不到，控制条一旦被游戏盖住就再也叫不出来，
 * 所以必须留一个不依赖鼠标的入口。showInactive 不抢焦点，游戏不会掉出全屏。
 */
function toggleBarVisible(): void {
  if (!recorderWin || recorderWin.isDestroyed()) { openSelector(); return }
  if (recorderWin.isVisible()) {
    recorderWin.hide()
    debug('bar hidden by hotkey')
  } else {
    recorderWin.showInactive()
    debug('bar shown by hotkey')
  }
}
/* ---------------- 采集 ---------------- */

/** 关键是 audio:'loopback'，直接把系统播放的声音抓进来 */
function wireCapture(): void {
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    try {
      // 不带 thumbnailSize 时 display_id 可能为空，会导致多显示器选错屏
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })
      // Electron 43 在 Windows 上不再返回 display_id，改按 source.id 里的屏幕序号与 getAllDisplays 对齐
      const displays = screen.getAllDisplays()
      const idxOf = (id: string): number => {
        const m = /^screen:(\d+):/.exec(id)
        return m ? Number(m[1]) : -1
      }
      debug('displayMedia handler sources=' + sources.length + ' target=' + targetDisplayId +
        ' ids=' + sources.map((s) => s.id).join(',') +
        ' displays=' + displays.map((d, i) => i + ':' + d.id).join(','))
      // 跨屏录制要按队列依次发：第 n 次 getDisplayMedia 拿到的必须是第 n 片对应的那块屏
      const want = captureQueue.length ? String(captureQueue.shift()) : (targetDisplayId || '')
      const src = sources.find((s) => {
        const i = idxOf(s.id)
        return i >= 0 && String(displays[i]?.id) === want
      }) ?? sources[0]
      // 系统声音只挂给第一个采集源：环回轨本质是整台机器的输出，多挂几条只是多几份重采样
      const first = captureServed === 0
      captureServed++
      const req: { video: unknown; audio?: 'loopback' } = { video: src }
      if (loadConfig().sysAudio && first) req.audio = 'loopback'
      callback(req as Parameters<typeof callback>[0])
    } catch (e) {
      debug('displayMedia handler ERROR ' + (e as Error).message)
      callback({}) 
    }
  }, { useSystemPicker: false })

  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    const p = permission as string
    cb(p === 'media' || p === 'display-capture' || p === 'audioCapture')
  })
}

/* ---------------- 录制流程 ---------------- */

/**
 * 默认入口：托盘单击 / 双击、「上次」失效时走这里。
 *
 * 按设置里的「默认录制方式」分发 —— 默认全屏，因为录屏最常见的诉求是整屏；
 * 习惯框选的人在设置里改成框选即可（只影响这个入口，热键和菜单项各管各的）。
 */
function quickStart(): void {
  if (recording) { recorderWin?.webContents.send('rec:stop'); return }
  if (loadConfig().defaultMode === 'pick') openSelector()
  else startFullscreen()
}

/**
 * 控制条上那句「正在录哪儿」。
 *
 * 两个信息：哪块屏（编号与选屏卡片、托盘一致，都从 1 起）+ 录的是整屏还是多大一块。
 * 找不到那块屏（框选层没拿到 displayId、或者屏刚被拔）就退回主屏说法，不让控制条空着。
 */
function targetOf(rect: Rect): { text: string; title: string; short: string } {
  const all = screen.getAllDisplays()
  // 跨屏：控制条上说「跨 2 屏」，标题里逐片列出各自多大、多少缩放
  const pieces = rect.pieces && rect.pieces.length ? rect.pieces : []
  if (pieces.length > 1) {
    const nums = pieces.map((p) => all.findIndex((d) => d.id === p.displayId) + 1).join('+')
    const per = pieces.map((p) => p.w + '×' + p.h + ' @' + Math.round(p.scale * 100) + '%').join(' + ')
    return {
      text: '跨 ' + pieces.length + ' 屏 · ' + rect.w + '×' + rect.h,
      title: '跨屏框选 · 显示器 ' + nums + ' · ' + per,
      short: '跨' + pieces.length + '屏'
    }
  }
  const found = rect.displayId === undefined ? undefined : all.find((d) => d.id === rect.displayId)
  const d = found ?? screen.getPrimaryDisplay()
  const n = all.indexOf(d) + 1 || 1
  const pct = Math.round(d.scaleFactor * 100)
  // 只认明确的 kind：老配置里没有 kind 的 lastRect 可能是框选来的，按尺寸显示不会错
  const full = rect.kind === 'full'
  const text = full ? '显示器 ' + n + ' · 全屏' : '显示器 ' + n + ' · ' + rect.w + '×' + rect.h
  const title = '显示器 ' + n + ' · ' + d.bounds.width + '×' + d.bounds.height + ' @' + pct + '%' +
    (full ? ' · 整屏' : ' · 区域 ' + rect.w + '×' + rect.h + ' @ (' + rect.x + ', ' + rect.y + ')')
  return { text, title, short: '屏' + n }
}

/** 读配置并叠上调试期的内存覆盖（不落盘） */
function effectiveConfig(): Config {
  const c = loadConfig()
  return countdownOverride === null ? c : Object.assign({}, c, { countdownSec: countdownOverride })
}

function beginRecording(rect: Rect): void {
  debug('beginRecording ' + JSON.stringify(rect) + ' already=' + recording)
  if (recording) return
  recording = true
  setTrayRecording(true)
  // 全屏游戏每帧重设 z 序会压掉控制条，录制期间持续重申
  keepBarOnTop(true)
  // 录制期间补上 pause 热键，停下就撤掉
  registerHotkeys()
  targetDisplayId = rect.displayId === undefined ? '' : String(rect.displayId)
  // 每次开录都重排采集队列：没有 pieces 就走老路，只取一块屏
  captureQueue = rect.pieces && rect.pieces.length
    ? rect.pieces.map((p) => String(p.displayId))
    : (rect.displayId === undefined ? [] : [String(rect.displayId)])
  captureServed = 0
  const cfg = effectiveConfig()
  saveConfig({ lastRect: rect })
  placeBar()
  recorderWin?.show()
  recorderWin?.setAlwaysOnTop(true, 'screen-saver')
  const target = targetOf(rect)
  debug('target ' + target.text)
  recorderWin?.webContents.send('rec:start', { rect, cfg, target })
  // 调试口：倒计时截图（拍下「3 秒后开始」那一刻，倒计时只有几秒，手工抓不到）
  const shotCount = process.argv.find((a) => a.startsWith('--lr-shot-countdown='))
  if (shotCount) {
    const file = shotCount.slice('--lr-shot-countdown='.length)
    setTimeout(() => { void recorderWin?.webContents.capturePage().then((img) => writeFileSync(file, img.toPNG())) }, 600)
  }
  // 调试口：录制态截图（--lr-shot=<png> 只截得到空闲态）
  const shotRec = process.argv.find((a) => a.startsWith('--lr-shot-recording='))
  if (shotRec) {
    const file = shotRec.slice('--lr-shot-recording='.length)
    setTimeout(() => { void recorderWin?.webContents.capturePage().then((img) => writeFileSync(file, img.toPNG())) }, 4600)
  }
}

/**
 * 全屏录制：录一整块屏。
 *
 * 目标屏的优先级：设置里选定的那块 → 鼠标所在那块。
 * 设置里选的那块被拔掉了就自动退回鼠标，所以拔屏不用改设置。
 * 注意 x/y 恒为 0：裁剪是在「这块屏自己的画面」上做的，坐标系是屏内局部坐标，
 * 不是跨屏的虚拟桌面坐标。副屏在主屏左边（负 x）也不影响。
 */
function startFullscreen(): void {
  if (recording) { recorderWin?.webContents.send('rec:stop'); return }
  const cfg = loadConfig()
  // 每次询问：先把选择卡片弹出来，选完再开录。
  // 只有一块屏时没什么可问的，直接录 —— 单屏用户不该被一张只有一个选项的卡片挡住。
  if (cfg.fullDisplayId === 'ask') {
    if (screen.getAllDisplays().length > 1) { openDisplayPicker(); return }
  }
  const all = screen.getAllDisplays()
  const wanted = cfg.fullDisplayId === null ? undefined : all.find((d) => d.id === cfg.fullDisplayId)
  recordFullDisplay(wanted ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()))
}

/** 录一整块屏。x/y 恒为 0：裁剪坐标是屏内局部坐标，不是跨屏的虚拟桌面坐标。 */
function recordFullDisplay(d: Electron.Display): void {
  beginRecording({
    x: 0,
    y: 0,
    w: d.bounds.width,
    h: d.bounds.height,
    scale: d.scaleFactor,
    displayId: d.id,
    kind: 'full'
  })
}

/* ---------------- 全屏目标选择卡片 ---------------- */

let pickerWin: BrowserWindow | null = null
let confirmWin: BrowserWindow | null = null
/** 用户在确认卡片里选了「丢弃并退出」：before-quit 见到它就别再走「先保存」那套 */
let discarding = false

/**
 * 多屏时的「录哪块屏」卡片。
 *
 * 只在设置里选了「每次询问」时出现：图形化列表（图标 + 显示器编号 + 主屏标记 +
 * 分辨率 + 缩放倍率），点一下就开录，勾了「设为默认」就把这次的选择写进配置。
 * 卡片不含「每次询问」本身 —— 那个选项只在设置页和托盘里，免得在弹窗里套娃。
 */
function openDisplayPicker(): void {
  if (recording) {
    recorderWin?.webContents.send('ui:flash', '正在录制中，先停止再开新的')
    recorderWin?.show()
    return
  }
  if (pickerWin) { pickerWin.focus(); return }
  const pt = screen.getCursorScreenPoint()
  const d = screen.getDisplayNearestPoint(pt)
  const W = 600
  const H = 224
  pickerWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(d.bounds.x + (d.bounds.width - W) / 2),
    y: Math.round(d.bounds.y + (d.bounds.height - H) / 2),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  pickerWin.setAlwaysOnTop(true, 'screen-saver')
  load(pickerWin, 'picker.html')
  pickerWin.webContents.on('console-message', (...a: unknown[]) => {
    const x = a[1] as { message?: string } | undefined
    if (x && typeof x === 'object' && 'message' in x) debug('[picker] ' + x.message)
    else debug('[picker] ' + String(a[2]))
  })
  pickerWin.once('ready-to-show', () => {
    pickerWin?.show()
    pickerWin?.focus()
    // 仅调试：--lr-shot-picker=<png> 把卡片拍成图片，便于检查排版而不用盯着屏幕看
    const shot = process.argv.find((a) => a.startsWith('--lr-shot-picker='))
    if (shot) {
      setTimeout(() => {
        void pickerWin?.webContents.capturePage().then((img) => {
          try {
            const file = shot.slice('--lr-shot-picker='.length)
            writeFileSync(file, img.toPNG())
            debug('picker shot -> ' + file)
          } catch (e) { debug('picker shot failed ' + (e as Error).message) }
        })
      }, 700)
    }
    // 仅调试：--lr-picker-auto=<屏序号，0=跟随鼠标>[,default] 自动点选，便于跑无人值守的冒烟测试
    const auto = process.argv.find((a) => a.startsWith('--lr-picker-auto='))
    if (auto) {
      const raw = auto.slice('--lr-picker-auto='.length).split(',')
      const idx = Number(raw[0])
      const setDefault = raw[1] === 'default'
      setTimeout(() => {
        const list = screen.getAllDisplays()
        const target = idx > 0 ? list[idx - 1] : null
        debug('picker auto choose idx=' + idx + ' setDefault=' + setDefault)
        chooseDisplay(target ? target.id : null, setDefault)
      }, 500)
    }
  })
  pickerWin.on('closed', () => { pickerWin = null })
}

function closeDisplayPicker(): void {
  if (pickerWin) { pickerWin.destroy(); pickerWin = null }
}

/* ---------------- 退出确认 ---------------- */

/**
 * 录制中点「×」时要问一句。
 *
 * 录制中关掉窗口，人很容易以为「关了就保存了」，实际是整段视频丢掉。所以这里停下来
 * 把后果说清楚：想保留就回去点停止（停止不是退出，视频照常落盘），确实不要了才丢。
 * 卡片和设置窗一样做捕获排除，不会被自己录进画面。
 */
function openQuitConfirm(): void {
  if (confirmWin) { confirmWin.show(); confirmWin.focus(); return }
  const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const W = 380
  const H = 168
  confirmWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(d.bounds.x + (d.bounds.width - W) / 2),
    y: Math.round(d.bounds.y + (d.bounds.height - H) / 2),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  confirmWin.setAlwaysOnTop(true, 'screen-saver')
  if (!process.argv.includes('--lr-no-protect')) {
    try { confirmWin.setContentProtection(true) } catch { /* 老系统不支持就算了 */ }
  }
  load(confirmWin, 'confirm.html')
  confirmWin.once('ready-to-show', () => {
    confirmWin?.show()
    confirmWin?.focus()
    // 仅调试：--lr-shot-confirm=<png> 把卡片拍成图片检查排版
    const shot = process.argv.find((a) => a.startsWith('--lr-shot-confirm='))
    if (shot) {
      setTimeout(() => {
        void confirmWin?.webContents.capturePage().then((img) => {
          try {
            const file = shot.slice('--lr-shot-confirm='.length)
            writeFileSync(file, img.toPNG())
            debug('confirm shot -> ' + file)
          } catch (e) { debug('confirm shot failed ' + (e as Error).message) }
        })
      }, 500)
    }
    // 仅调试：--lr-confirm-auto=discard|cancel 自动点按钮，跑无人值守的冒烟测试
    const auto = process.argv.find((a) => a.startsWith('--lr-confirm-auto='))
    if (auto) {
      const how = auto.slice('--lr-confirm-auto='.length)
      setTimeout(() => {
        debug('confirm auto ' + how)
        if (how === 'discard') discardAndQuit()
        else closeQuitConfirm()
      }, 400)
    }
  })
  confirmWin.on('closed', () => { confirmWin = null })
}

function closeQuitConfirm(): void {
  if (confirmWin) { confirmWin.destroy(); confirmWin = null }
}

/** 所有「看起来要退出」的入口都走这里：录制中就问，不在录制就直接退 */
function requestQuit(): void {
  if (!recording) { app.quit(); return }
  debug('quit requested while recording, ask first')
  openQuitConfirm()
}

/** 确认丢弃：关掉确认窗、删掉半截文件、通知渲染进程停采集，然后退出 */
function discardAndQuit(): void {
  debug('quit confirm: discard recording')
  discarding = true
  closeQuitConfirm()
  abortSink()
  recording = false
  keepBarOnTop(false)
  setTrayRecording(false)
  registerHotkeys()
  // 渲染进程还在跑 MediaRecorder，得让它自己停轨；否则它会继续往已关闭的 sink 推分片
  try { recorderWin?.webContents.send('rec:discard') } catch { /* 窗口已销毁 */ }
  setTimeout(() => app.quit(), 150)
}

/**
 * 卡片里点了某块屏（id === null 表示「跟随鼠标」）。
 * 只是关窗 + 开录；要不要记成默认由 setDefault 决定。
 */
function chooseDisplay(id: number | null, setDefault: boolean): void {
  const all = screen.getAllDisplays()
  const d = id === null
    ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    : all.find((x) => x.id === id)
  debug('picker choose id=' + String(id) + ' setDefault=' + setDefault + ' hit=' + (d ? d.id : 'none'))
  closeDisplayPicker()
  if (!d) { recorderWin?.webContents.send('ui:flash', '这块显示器已经断开'); return }
  if (setDefault) {
    // 「跟随鼠标」也要能记成默认：存 null，下次直接跟着鼠标录，不再问
    saveConfig({ fullDisplayId: id === null ? null : d.id })
    rebuildTray()
  }
  // 卡片刚销毁时焦点还在消失中的窗口上，等它真正关掉再开录，否则采集启动会拿到空源
  setTimeout(() => recordFullDisplay(d), 180)
}

/**
 * 上次录制的那一块。
 *
 * lastRect 是每次开录前存下来的，框选和全屏都会覆盖它，所以「上次」既可能是
 * 一个 800×600 的矩形，也可能是整块屏 —— 看最后一次录的是什么。
 * 记住的那块屏没了就放弃（返回 false，调用方转去框选），免得录出黑屏。
 */
function startLast(): boolean {
  const r = loadConfig().lastRect
  if (!r) return false
  const d = r.displayId === undefined ? undefined : screen.getAllDisplays().find((x) => x.id === r.displayId)
  // 跨屏那次记下的 rect 自带 pieces（全局坐标）：主片那块屏没了不代表区域全废，
  // 按当前屏重新切一遍还有剩下的就能录，所以这条检查只管单屏的老格式
  const cross = !!r.pieces && r.pieces.length > 1
  if (!cross && r.displayId !== undefined && !d) {
    debug('last rect display gone: ' + r.displayId)
    return false
  }
  // 全屏那次记的是「整块屏」：分辨率/缩放可能变了，按当前值重算比用旧数字稳
  if (r.kind === 'full' && d) {
    beginRecording({ x: 0, y: 0, w: d.bounds.width, h: d.bounds.height, scale: d.scaleFactor, displayId: d.id, kind: 'full' })
    return true
  }
  // 缩放比例可能被改过（100% ↔ 150%），按当前值重算才不会裁歪
  // 上次是框选：先摆进框选层让用户确认/微调（设置里可关）；全屏那条路不需要确认
  if (loadConfig().pickConfirm) {
    openSelector(cross ? r : (d ? { ...r, scale: d.scaleFactor } : r))
    return true
  }
  if (cross) {
    // 屏可能被拔掉或换了缩放：按当前屏重切一遍再开录
    const pieces = splitRect(r)
    if (!pieces.length) { debug('last cross rect no longer on any display'); return false }
    const main = pieces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a), pieces[0])
    beginRecording({ ...r, pieces, scale: main.scale, displayId: main.displayId })
    return true
  }
  beginRecording(d ? { ...r, scale: d.scaleFactor } : r)
  return true
}

/** 复制文件到剪贴板（CF_HDROP），录完可以 Ctrl+V 直接发给别人 */
function copyFileToClipboard(file: string): void {
  try {
    clipboard.writeBuffer('FileNameW', Buffer.from(file + '\0', 'ucs2'))
  } catch { /* 个别环境不支持，忽略 */ }
}

/* ---------------- IPC ---------------- */

function registerIpc(): void {
  ipcMain.handle('config:get', () => Object.assign({}, effectiveConfig(), {
    hotkeyOk,
    hotkeyStatus,
    canRepeat: !!loadConfig().lastRect,
    cfgPath: configFilePath()
  }))

  ipcMain.handle('config:set', (_e, patch: Partial<Config>) => {
    // 选了新预设就丢掉手动拖动的坐标，否则预设永远不生效
    const p2: Partial<Config> = Object.assign({}, patch)
    if (Object.prototype.hasOwnProperty.call(patch, 'barPos')) p2.barCustom = null
    const next = saveConfig(p2)
    // 控制条空闲态的热键牌 / 主按钮 / 收起态文案都要跟着默认录制方式走，存完立刻通知它刷新
    if (recorderWin && !recorderWin.isDestroyed()) recorderWin.webContents.send('config:changed')
    // 热键改了要整体重注册：pause/stop 只在录制中挂，重注册时按当前 recording 决定
    if (patch.hotkey || patch.hotkeys) registerHotkeys()
    if (Object.prototype.hasOwnProperty.call(p2, 'barPos') || patch.barCustom) placeBar()
    return Object.assign({}, next, { hotkeyOk })
  })

  ipcMain.handle('selector:open', (_e, preset?: Rect) => { openSelector(preset); return true })
  ipcMain.handle('rec:fullscreen', () => { startFullscreen(); return true })
  ipcMain.handle('rec:last', () => startLast())

  ipcMain.handle('selector:pick', async (_e, rect: { x: number; y: number; w: number; h: number }) => {
    // 选框坐标是全局虚拟桌面 DIP：跨屏时它会同时压在好几块屏上，
    // 这里按屏切开，每片带上那块屏自己的 scaleFactor，采集时一片一路。
    const pieces = splitRect(rect)
    closeSelector()
    // 等框选层真正消失，否则第一帧会录进蓝色选框
    await new Promise((r) => setTimeout(r, 200))
    if (!pieces.length) { debug('selector pick empty rect ' + JSON.stringify(rect)); return false }
    // 主片 = 面积最大的那片，控制条上的缩放比、displayId 都以它为准
    const main = pieces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a), pieces[0])
    beginRecording({
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      scale: main.scale,
      displayId: main.displayId,
      kind: 'pick',
      pieces
    })
    return true
  })

  ipcMain.handle('selector:cancel', () => { closeSelector(); return true })

  // 拖框的那个窗口把当前选框广播出去，别的屏上的窗口照着画自己那一片
  ipcMain.on('sel:sync', (e, state: unknown) => {
    for (const w of selectorWins) {
      try {
        if (w.isDestroyed() || w.webContents.id === e.sender.id) continue
        w.webContents.send('sel:sync', state)
      } catch { /* 窗口正在销毁 */ }
    }
  })

  ipcMain.handle('rec:begin', (_e, ext: string) => {
    const cfg = loadConfig()
    const dir = resolveOutDir(cfg)
    const file = beginSink(dir, ext)
    debug('rec:begin ext=' + ext + ' file=' + file)
    return file
  })

  let chunkCount = 0
  ipcMain.on('rec:chunk', (_e, buf: Uint8Array) => {
    chunkCount++
    if (chunkCount <= 3 || chunkCount % 10 === 0) debug('rec:chunk #' + chunkCount + ' size=' + buf.byteLength)
    pushChunk(buf)
  })

  ipcMain.handle('rec:end', async () => {
    const cfg = loadConfig()
    const r = await endSink()
    debug('rec:end file=' + r.file + ' bytes=' + r.bytes)

    // 编码器在开录后 2–3 秒才吐出第一块数据，这之前点停止只会得到几十字节的空壳文件。
    // 这种文件播放器打不开，与其留给用户不如直接扔掉并提示太短。
    if (r.file && r.bytes < 32768) {
      try { unlinkSync(r.file) } catch { /* 删不掉就留着，不影响退出 */ }
      debug('rec:end too short, discarded')
      recording = false
      keepBarOnTop(false)
      setTrayRecording(false)
      registerHotkeys()
      return { file: '', bytes: 0, copied: false, sec: null, short: true }
    }

    // MediaRecorder 出的是分片 mp4（moov 里的 stbl 是空的，样本全在 moof）。
    // 这种文件时长字段只等于第一个分片，Win11 媒体播放器播到结尾会报错，剪映也认不准。
    // 先做一次无损重封装（去掉 moof、重建完整 stbl），失败再退回只补 mvhd 字段。
    let sec: number | null = null
    if (r.file) {
      try {
        const remuxed = await remuxToPlainMp4(r.file)
        if (remuxed) {
          sec = remuxed.sec
          debug('rec:end remuxed -> ' + remuxed.sec.toFixed(3) + 's')
        } else {
          debug('rec:end remux skipped, falling back to duration fix')
          const fixed = await fixMp4Duration(r.file)
          if (fixed) {
            sec = fixed.sec
            debug('rec:end duration fixed -> ' + fixed.sec.toFixed(3) + 's')
          } else {
            debug('rec:end duration fix skipped')
          }
        }
      } catch (e) {
        debug('rec:end remux error ' + String(e))
      }
    }

    recording = false
    keepBarOnTop(false)
    setTrayRecording(false)
    registerHotkeys()
    if (r.file && cfg.autoCopy) copyFileToClipboard(r.file)
    if (r.file && cfg.autoReveal) shell.showItemInFolder(r.file)
    return { file: r.file, bytes: r.bytes, copied: cfg.autoCopy, sec }
  })

  ipcMain.handle('rec:abort', () => {
    abortSink()
    recording = false
    keepBarOnTop(false)
    setTrayRecording(false)
    registerHotkeys()
    return true
  })

  ipcMain.handle('bar:mini', (_e, on: boolean) => { applyMini(!!on); return true })
  ipcMain.handle('bar:wide', (_e, on: boolean) => { applyBarWidth(!!on); return true })
  /**
   * 最小化到托盘：窗口整个隐藏，托盘常驻。
   * 录制中也能隐藏 —— 录制继续跑，托盘图标是红的，单击托盘或按停止键都能回来。
   */
  ipcMain.handle('app:hide', () => {
    recorderWin?.hide()
    try {
      tray?.displayBalloon({
        title: recording ? '轻录 LiteRec · 仍在录制' : '轻录 LiteRec',
        content: recording ? '已最小化到托盘，录制没有中断' : '已最小化到托盘，单击托盘图标可恢复',
        iconType: 'info'
      })
    } catch { /* 系统通知不可用时静默 */ }
    return true
  })
  // 「×」和托盘「退出」都走这里：录制中先弹确认，不在录制直接退
  ipcMain.handle('app:request-quit', () => { requestQuit(); return true })
  ipcMain.handle('app:quit-discard', () => { discardAndQuit(); return true })
  ipcMain.handle('app:quit-cancel', () => { closeQuitConfirm(); return true })
  ipcMain.handle('app:quit', () => { requestQuit(); return true })
  ipcMain.handle('app:settings', () => { openSettings(); return true })

  ipcMain.handle('app:openDir', () => {
    const dir = resolveOutDir(loadConfig())
    void shell.openPath(dir)
    return dir
  })

  ipcMain.handle('app:pickDir', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return loadConfig().outDir
    const next = saveConfig({ outDir: r.filePaths[0] })
    return next.outDir
  })

  ipcMain.handle('app:displays', () => {
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      label: '显示器 ' + (i + 1) + ' · ' + d.bounds.width + '×' + d.bounds.height + (d.id === primaryId ? '（主屏）' : ''),
      name: '显示器 ' + (i + 1),
      index: i + 1,
      width: d.bounds.width,
      height: d.bounds.height,
      scale: d.scaleFactor,
      primary: d.id === primaryId,
      rotation: d.rotation
    }))
  })

  // 全屏目标选择卡片
  ipcMain.handle('picker:choose', (_e, payload: { id: number | null; setDefault: boolean }) => {
    chooseDisplay(payload?.id ?? null, !!payload?.setDefault)
    return true
  })
  ipcMain.handle('picker:cancel', () => { closeDisplayPicker(); return true })

  ipcMain.handle('app:reveal', (_e, file: string) => { shell.showItemInFolder(file); return true })
  ipcMain.handle('app:copyPath', (_e, file: string) => {
    clipboard.writeText(file)
    return true
  })
}

/* ---------------- 托盘与热键 ---------------- */

/** 菜单里的热键标注：注册失败就补一句「被占用」，省得用户以为程序没反应 */
function hkLabel(name: string, key: string): string {
  return key + (hotkeyStatus[name] ? '' : '（被占用）')
}

/** 「显示器 1」这种不带分辨率的短名字，菜单里放得下 */
function displayShort(id?: number): string {
  if (id === undefined) return ''
  const i = screen.getAllDisplays().findIndex((d) => d.id === id)
  return i >= 0 ? '显示器 ' + (i + 1) : ''
}

/**
 * 托盘里的「上次」。
 *
 * 文案要说清上次到底录了什么 —— 框选存的是矩形的宽高，全屏存的是整块屏。
 * 两个都在 lastRect 里，只是 kind 不同，所以用户不用猜。
 */
function lastItemLabel(cfg: Config): string {
  const r = cfg.lastRect
  if (!r) return '上次区域'
  const where = displayShort(r.displayId)
  if (r.kind === 'full') return '上次区域（全屏' + (where ? ' · ' + where : '') + '）'
  return '上次区域（框选 ' + r.w + '×' + r.h + (where ? ' · ' + where : '') + '）'
}

/**
 * 「全屏录制显示器」子菜单。
 *
 * 默认「跟随鼠标所在屏」—— 多屏用户把鼠标甩到哪块屏就录哪块，多数时候不用管这个菜单。
 * 想钉死某一块屏就选它，记在配置里；被选中的屏拔掉后 startFullscreen 会自动退回鼠标。
 */
function fullDisplaySubmenu(cfg: Config): Electron.MenuItemConstructorOptions[] {
  const all = screen.getAllDisplays()
  const primaryId = screen.getPrimaryDisplay().id
  const items: Electron.MenuItemConstructorOptions[] = [
    {
      label: '每次询问',
      type: 'radio',
      checked: cfg.fullDisplayId === 'ask',
      click: () => { saveConfig({ fullDisplayId: 'ask' }); rebuildTray() }
    },
    {
      label: '跟随鼠标所在屏',
      type: 'radio',
      checked: cfg.fullDisplayId === null,
      click: () => { saveConfig({ fullDisplayId: null }); rebuildTray() }
    },
    { type: 'separator' }
  ]
  all.forEach((d, i) => {
    items.push({
      label: '显示器 ' + (i + 1) + ' · ' + d.bounds.width + '×' + d.bounds.height + (d.id === primaryId ? '（主屏）' : ''),
      type: 'radio',
      checked: cfg.fullDisplayId === d.id,
      click: () => { saveConfig({ fullDisplayId: d.id }); rebuildTray() }
    })
  })
  return items
}

function rebuildTray(): void {
  if (!tray) return
  const cfg = loadConfig()
  const hk = cfg.hotkeys
  tray.setToolTip('轻录 LiteRec — ' + hk.full + ' 全屏 / ' + hk.pick + ' 框选 / ' + hk.last + ' 上次 / ' + hk.bar + ' 控制条')
  const items: Electron.MenuItemConstructorOptions[] = [
    // 与控制条同序：全屏在前（默认方式），框选在后
    { label: '全屏录制  ' + hkLabel('full', hk.full), enabled: hotkeyStatus.full, click: () => startFullscreen() },
    { label: '框选录制  ' + hkLabel('pick', hk.pick), enabled: hotkeyStatus.pick, click: () => openSelector() },
    { label: lastItemLabel(cfg) + '  ' + hkLabel('last', hk.last), enabled: hotkeyStatus.last && !!cfg.lastRect, click: () => { if (!startLast()) quickStart() } }
  ]
  if (screen.getAllDisplays().length > 1) {
    items.push({ label: '全屏录制显示器', submenu: fullDisplaySubmenu(cfg) })
  }
  if (recording) {
    items.push(
      { type: 'separator' },
      { label: '暂停 / 继续  ' + hkLabel('pause', hk.pause), click: () => { recorderWin?.webContents.send('rec:toggle-pause') } },
      { label: '停止并保存  ' + hk.pick + ' / ' + hk.full, click: () => { recorderWin?.webContents.send('rec:stop') } }
    )
  }
  items.push(
    { type: 'separator' },
    { label: barMini ? '展开控制条' : '收起控制条', click: () => applyMini(!barMini) },
    { label: (recorderWin?.isVisible() ? '隐藏控制条  ' : '显示控制条  ') + hkLabel('bar', hk.bar), click: () => toggleBarVisible() },
    { type: 'separator' },
    { label: '打开保存目录', click: () => { void shell.openPath(resolveOutDir(cfg)) } },
    { label: '设置…', click: () => openSettings() },
    { type: 'separator' },
    { label: '退出', click: () => requestQuit() }
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function createTray(): void {
  tray = new Tray(trayImage(false))
  rebuildTray()
  // 单击托盘 = 把控制条叫回来，这就是「最小化到托盘」的还原路径
  tray.on('click', () => {
    if (!recorderWin) { quickStart(); return }
    recorderWin.show()
    recorderWin.focus()
  })
  tray.on('double-click', () => quickStart())
}

/**
 * 注册全部热键。
 *
 * full / pick 是 toggle：空闲时开录，录制中再按一次就是停止并保存，
 * 所以不存在独立的停止键 —— 省一个常驻槽位，也躲开 F12 被浏览器/IDE 占的问题。
 * last / bar 常驻；pause 只在录制期间挂上，平时不占键。
 * 录制开始 / 结束时各调一次，跟着 recording 走。
 */
function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  const hk = loadConfig().hotkeys
  const bind = (name: string, accel: string, fn: () => void): void => {
    if (!accel) { hotkeyStatus[name] = false; return }
    try { hotkeyStatus[name] = globalShortcut.register(accel, fn) } catch { hotkeyStatus[name] = false }
  }
  /** 一个键两种语义：没在录就开录，正在录就收尾 */
  const toggle = (start: () => void): void => {
    if (recording) { recorderWin?.webContents.send('rec:stop'); return }
    start()
  }
  bind('full', hk.full, () => toggle(() => startFullscreen()))
  bind('pick', hk.pick, () => toggle(() => openSelector()))
  bind('last', hk.last, () => {
    if (recording) { recorderWin?.webContents.send('rec:stop'); return }
    if (!startLast()) {
      recorderWin?.webContents.send('ui:flash', '还没有「上次区域」，按默认方式开录')
      quickStart()
    }
  })
  bind('bar', hk.bar, () => toggleBarVisible())
  if (recording) {
    bind('pause', hk.pause, () => { recorderWin?.webContents.send('rec:toggle-pause') })
  } else {
    hotkeyStatus.pause = true
  }
  // 控制条上的热键牌展示的是第一枚（全屏），本字段同理
  hotkeyOk = hotkeyStatus.full
  debug('hotkeys ' + JSON.stringify(hotkeyStatus))
  rebuildTray()
}

/** 仅调试用：--lr-auto-test[=秒数] 启动后自动录一次全屏，验证整条链路 */
function setupAutoTest(): void {
  const arg = process.argv.find((a) => a.startsWith('--lr-auto-test'))
  if (!arg) return
  const secs = Number(arg.split('=')[1] || '6') || 6
  app.whenReady().then(() => {
    // 冒烟测试不要倒计时：默认 3 秒倒计时会让 stop 定时器正好撞在采集刚开始、编码器还没吐数据的瞬间，
    // 结果只落盘一个 36 字节的 ftyp 头。这里只在内存里清零（不再写进用户配置），
    // 并额外留出 gdm + 编码器预热时间。
    // --lr-shot-countdown 要拍倒计时本身，那种场合保留一个短倒计时
    countdownOverride = process.argv.some((a) => a.startsWith('--lr-shot-countdown=')) ? 3 : 0
    // 仅调试：--lr-auto-quit=<秒> 在录制中途调用 app.quit()，验证退出前的落盘保护
    const quitArg = process.argv.find((a) => a.startsWith('--lr-auto-quit='))
    if (quitArg) {
      const qs = Number(quitArg.slice('--lr-auto-quit='.length)) || 6
      setTimeout(() => { debug('auto quit after ' + qs + 's'); requestQuit() }, qs * 1000)
    }
    const prep = 3000
    const warm = 2500
    const stopAt = prep + warm + secs * 1000
    setTimeout(() => {
      debug('autotest start, record ' + secs + 's')
      // 仅调试：--lr-auto-cross=x,y,w,h 用全局 DIP 坐标拍一块跨屏区域，验证多路采集拼接
      const crossArg = process.argv.find((a) => a.startsWith('--lr-auto-cross='))
      if (crossArg) {
        const nums = crossArg.slice('--lr-auto-cross='.length).split(',').map((n) => Number(n))
        if (nums.length >= 4 && nums.slice(0, 4).every((n) => Number.isFinite(n))) {
          const r = { x: nums[0], y: nums[1], w: nums[2], h: nums[3] }
          const pieces = splitRect(r)
          debug('autotest cross pieces=' + JSON.stringify(pieces))
          if (pieces.length) {
            const main = pieces.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b))
            beginRecording({ ...r, scale: main.scale, displayId: main.displayId, kind: 'pick', pieces })
            return
          }
          debug('autotest cross empty, fallback')
        }
      }
      // 仅调试/基准用：--lr-auto-rect=x,y,w,h（DIP 单位）指定录制区域，默认全屏
      const rectArg = process.argv.find((a) => a.startsWith('--lr-auto-rect='))
      if (rectArg) {
        const nums = rectArg.slice('--lr-auto-rect='.length).split(',').map((n) => Number(n))
        // 第五个数可选：显示器序号（1 起），不给就主屏
        const d = nums.length >= 5 && Number.isFinite(nums[4])
          ? (screen.getAllDisplays()[nums[4] - 1] ?? screen.getPrimaryDisplay())
          : screen.getPrimaryDisplay()
        if (nums.length >= 4 && nums.slice(0, 4).every((n) => Number.isFinite(n))) {
          beginRecording({ x: nums[0], y: nums[1], w: nums[2], h: nums[3], scale: d.scaleFactor, displayId: d.id, kind: 'pick' })
          return
        }
        debug('bad --lr-auto-rect, fallback fullscreen')
      }
      startFullscreen()
    }, prep)
    setTimeout(() => {
      debug('autotest stop')
      recorderWin?.webContents.send('rec:stop')
    }, stopAt)
    setTimeout(() => {
      debug('autotest done, quitting')
      app.quit()
    }, stopAt + 4000)
  })
}

/* ---------------- 启动 ---------------- */

// DSH 沙箱里命名互斥体拿不到，单实例锁会误报占用；调试时可用 LR_SKIP_LOCK=1 跳过
const skipLock = process.env['LR_SKIP_LOCK'] === '1' || process.argv.some((a) => a.includes('lr-ignore-lock'))
bootLog('skipLock=' + skipLock)
if (!skipLock && !app.requestSingleInstanceLock()) {
  debug('single-instance lock busy, quit')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (recorderWin) { recorderWin.show(); recorderWin.focus() }
    else quickStart()
  })

  bootLog('registering whenReady')
  app.whenReady().then(() => {
    bootLog('ready fired userData=' + app.getPath('userData'))
    debug('app ready')
    app.setAppUserModelId('com.yg.literec')
    wireCapture()
    registerIpc()
    createRecorderWindow()
    createTray()
    loadConfig()
    registerHotkeys()
    // 仅调试：--lr-display=<序号>（1 起）把全屏录制定到某块屏，测多屏用
    const dispArg = process.argv.find((a) => a.startsWith('--lr-display='))
    if (dispArg) {
      const n = Number(dispArg.slice('--lr-display='.length))
      const d = screen.getAllDisplays()[n - 1]
      if (d) { saveConfig({ fullDisplayId: d.id }); debug('fullDisplayId pinned to ' + d.id + ' (' + d.bounds.width + 'x' + d.bounds.height + ')') }
      else debug('--lr-display=' + n + ' out of range, displays=' + screen.getAllDisplays().length)
    }
    // 仅调试：--lr-keep-top 常开 z 序重申，用来验证控制条能不能从全屏游戏手里抢回置顶
    if (process.argv.includes('--lr-keep-top')) keepBarOnTop(true)
    setupAutoTest()
    recorderWin?.once('ready-to-show', () => {
      debug('recorder ready-to-show')
      placeBar()
      recorderWin?.show()
      debug('recorder shown visible=' + recorderWin?.isVisible() + ' hwnd=' + hwndOf(recorderWin) + ' bounds=' + JSON.stringify(recorderWin?.getBounds()))
      // 仅调试：--lr-open-settings 启动后自动打开设置窗（验证捕获排除）
      if (process.argv.some((a) => a === '--lr-open-settings')) setTimeout(() => openSettings(), 800)
      // 仅调试：--lr-open-picker 直接弹选屏卡片（不用按热键），--lr-shot-picker 也靠它把卡片弄出来
      if (process.argv.some((a) => a === '--lr-open-picker') || process.argv.some((a) => a.startsWith('--lr-shot-picker='))) {
        setTimeout(() => openDisplayPicker(), 600)
      }
      // 仅调试：--lr-shot-adjust=<png> 把框选层直接摆到调整态并截图（[--lr-shot-rect=x,y,w,h]）
      // 用 desktopCapturer 而不是 capturePage：框选层是透明的，只截自己的 WebContents 拿不到桌面
      const shotAdj = process.argv.find((a) => a.startsWith('--lr-shot-adjust='))
      if (shotAdj) {
        const out = shotAdj.slice('--lr-shot-adjust='.length)
        const rcArg = process.argv.find((a) => a.startsWith('--lr-shot-rect='))
        const nums = (rcArg ? rcArg.slice('--lr-shot-rect='.length) : '220,180,720,420')
          .split(',').map((n) => Math.round(Number(n)) || 0)
        const dp = screen.getPrimaryDisplay()
        setTimeout(() => {
          openSelector({ x: nums[0], y: nums[1], w: nums[2], h: nums[3], scale: dp.scaleFactor, displayId: dp.id })
        }, 400)
        setTimeout(async () => {
          try {
            const sources = await desktopCapturer.getSources({
              types: ['screen'],
              thumbnailSize: {
                width: Math.round(dp.bounds.width * dp.scaleFactor),
                height: Math.round(dp.bounds.height * dp.scaleFactor)
              }
            })
            const src = sources.find((s) => String(s.display_id) === String(dp.id)) ?? sources[0]
            writeFileSync(out, src.thumbnail.toPNG())
            // 再逐块屏各截一份框选窗自身的画面（带透明通道）：桌面截图里背景太花，
            // 量不出角块大小，跨屏时也只有分屏画面才能确认两边接得上
            for (let i = 0; i < selectorWins.length; i++) {
              const w = selectorWins[i]
              if (w.isDestroyed()) continue
              const im = await w.webContents.capturePage()
              writeFileSync(out.replace(/\.png$/i, '') + '.win' + i + '.png', im.toPNG())
            }
            // DOM 侧实测一份几何：截图里角块到底画没画、画在哪，靠这个说话
            for (let i = 0; i < selectorWins.length; i++) {
              const w = selectorWins[i]
              if (w.isDestroyed()) continue
              const dump = await w.webContents.executeJavaScript(`JSON.stringify({
                phase: document.body.dataset.phase,
                win: { w: innerWidth, h: innerHeight },
                box: (() => { const b = document.getElementById('box'); const r = b.getBoundingClientRect(); const s = getComputedStyle(b); return { x: r.x, y: r.y, w: r.width, h: r.height, display: s.display, shadow: s.boxShadow } })(),
                corners: [...document.querySelectorAll('.corner')].map((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return { h: e.dataset.h, x: r.x, y: r.y, w: r.width, hh: r.height, display: s.display } }),
                edges: [...document.querySelectorAll('.edge')].map((e) => { const r = e.getBoundingClientRect(); return { h: e.dataset.h, x: r.x, y: r.y, w: r.width, hh: r.height } })
              })`)
              writeFileSync(out.replace(/\.png$/i, '') + '.dom' + i + '.json', dump)
            }
            debug('selector window shots written n=' + selectorWins.length)
            debug('adjust shot written ' + out)
          } catch (e) { debug('adjust shot failed ' + String(e)) }
          app.quit()
        }, 2600)
      }
      // 仅调试：--lr-mini 启动即进收起态，配合 --lr-shot 出对比图
      if (process.argv.some((a) => a === '--lr-mini')) applyMini(true)
      // 仅调试：--lr-shot=<png> 把控制条自身截图落盘后退出
      const shot = process.argv.find((a) => a.startsWith('--lr-shot='))
      const delayArg = process.argv.find((a) => a.startsWith('--lr-shot-delay='))
      const shotDelay = delayArg ? Number(delayArg.split('=')[1]) || 900 : 900
      if (shot && recorderWin) {
        const out = shot.slice('--lr-shot='.length)
        setTimeout(async () => {
          try {
            const img = await recorderWin!.webContents.capturePage()
            writeFileSync(out, img.toPNG())
            debug('shot written ' + out)
          } catch (e) { debug('shot failed ' + String(e)) }
          app.quit()
        }, shotDelay)
      }
    })
  })

  // 兜底：真正退出时若还在录制（注销、关机、外部 app.quit()），先让渲染进程走完
  // stop → rec:end → remux 再退。控制条「×」和托盘「退出」不走这里 —— 它们先弹确认卡片
  // （requestQuit），确认丢弃时 discarding 为真，直接放行。
  let quitPhase: 'idle' | 'saving' | 'done' = 'idle'
  app.on('before-quit', (e) => {
    // 确认卡片里选了「丢弃并退出」：文件已经删了，别再走一遍保存
    if (discarding) { quitPhase = 'done'; return }
    if (quitPhase === 'done') return
    if (quitPhase === 'saving') { e.preventDefault(); return }
    if (!recording) { quitPhase = 'done'; return }
    quitPhase = 'saving'
    e.preventDefault()
    void (async () => {
      debug('quit while recording, stop first')
      try { recorderWin?.webContents.send('ui:flash', '正在保存，完成后自动退出') } catch { /* 窗口已销毁 */ }
      try { recorderWin?.webContents.send('rec:stop') } catch { /* 窗口已销毁 */ }
      const deadline = Date.now() + 20000
      while (recording && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
      }
      debug('quit after recording, recording=' + recording)
      quitPhase = 'done'
      app.quit()
    })()
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    abortSink()
  })

  // 必须注册空监听器，Electron 才不会在窗口全关时退出；preventDefault 对此事件无效
  app.on('window-all-closed', () => { /* 托盘常驻 */ })
}
