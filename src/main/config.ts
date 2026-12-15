import { app } from 'electron'
import { dirname, join } from 'path'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dataRoot } from './log'

/**
 * 一块矩形落在某一屏上的那一片。
 *
 * 跨屏框选时一整块区域会被屏幕边界切开，每一片都用「该屏自己的局部 DIP 坐标 +
 * 该屏自己的 scaleFactor」描述 —— 两块屏缩放比不同（200% + 150%）时，只有各自
 * 按自己的比例换算成物理像素才不会裁歪。
 */
export interface Piece {
  displayId: number
  /** 该屏内的局部 DIP 坐标 */
  x: number
  y: number
  /** 这一片左上角的全局虚拟桌面坐标 —— 拼接时按它算在画布上的位置 */
  gx?: number
  gy?: number
  w: number
  h: number
  scale: number
}

export interface Rect {
  /** 框选来的矩形用全局虚拟桌面 DIP 坐标（可为负）；整屏录制用屏内局部坐标 0,0 */
  x: number
  y: number
  w: number
  h: number
  scale: number
  displayId?: number
  /** 这块矩形是框选来的还是整屏来的 —— 只影响「上次」菜单的文案，不影响录制裁剪 */
  kind?: 'pick' | 'full'
  /** 按屏切开的片；跨屏框选时多于一条。缺省时按单屏 rect 的老规则处理 */
  pieces?: Piece[]
}

/** 控制条停靠位置：六个预设 + 拖动后的自由坐标 */
export type BarPos =
  | 'top-center'
  | 'bottom-center'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export const BAR_POSITIONS: BarPos[] = [
  'top-center',
  'bottom-center',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right'
]

export interface Point {
  x: number
  y: number
}

/**
 * 五个全局热键。
 *
 * 为什么不是 F 键：F8~F12 是 Win32 全局共享资源（F10 激活菜单栏、F9 Excel 重算 /
 * VS Code 断点、F11 全屏、F12 DevTools），常驻会把这些键从别的程序里抢走。
 * 为什么不是 Alt+单键：Win32 菜单助记符就是 Alt+字母，会打开「文件 / 审阅 / 视图」菜单。
 * 为什么不是 Alt+Shift：那是系统切换输入法的组合。
 *
 * 框选与全屏是 toggle：录制中再按一次就是停止，所以不需要独立的停止键。
 * pause 只在录制期间临时注册，平时不占键。
 * bar 用来在游戏里把控制条叫出来 / 收起来，录制中也可用（窗口用 showInactive 显示，不抢游戏焦点）。
 */
export interface Hotkeys {
  full: string
  pick: string
  last: string
  pause: string
  bar: string
}

export const DEFAULT_HOTKEYS: Hotkeys = {
  full: 'Ctrl+Alt+F',
  pick: 'Ctrl+Alt+R',
  last: 'Ctrl+Alt+B',
  pause: 'Ctrl+Alt+M',
  bar: 'Ctrl+Alt+H'
}

/** 旧版默认值，全部是单 F 键；读到这种配置就整组升级成新默认 */
const LEGACY_KEYS = ['F8', 'F9', 'F10', 'F11', 'F12']

export interface Config {
  /** 空字符串表示用默认 Videos\\LiteRec */
  outDir: string
  fps: number
  bitrateMbps: number
  countdownSec: number
  autoCopy: boolean
  autoReveal: boolean
  /** 旧版单热键字段，保留只为读旧配置；实际用 hotkeys.pick */
  hotkey: string
  hotkeys: Hotkeys
  /** 是否把系统播放的声音一起录进去（Windows 环回采集）。默认开。 */
  sysAudio: boolean
  lastRect: Rect | null
  /** 控制条停靠预设，默认顶部居中 */
  barPos: BarPos
  /** 用户手动拖动过的坐标；非空时压过 barPos，改预设时清空 */
  barCustom: Point | null
  /**
   * 全屏录制录哪块屏。
   *   'ask'   = 每次询问：按全屏录制的瞬间弹出选择卡片（默认）
   *   null    = 跟着鼠标走：鼠标在哪块屏就录哪块
   *   number  = 固定那块屏（Electron 的 display.id）
   * 选定的屏被拔掉时自动退回「跟随鼠标」，不会录出黑屏。
   */
  fullDisplayId: number | null | 'ask'
  /**
   * 是否把设置写进 Videos\LiteRec.json，下次启动沿用。
   * 关掉就只对本次运行有效，退出即丢（电脑上什么都不留）。默认关 —— 「零残留」优先。
   */
  saveSettings: boolean
  /**
   * 默认录制方式：单击 / 双击托盘、「上次」失效时走哪个入口。
   * 默认全屏 —— 录屏最多见的诉求就是「把整个屏幕录下来」。
   */
  defaultMode: 'full' | 'pick'
  /**
   * 框选完先摆出可调整的选框，确认一次才开录。
   * 关掉就是老行为：松开鼠标立刻开录。全屏录制不受影响。
   */
  pickConfirm: boolean
}

const DEFAULTS: Config = {
  outDir: '',
  fps: 30,
  bitrateMbps: 6,
  countdownSec: 3,
  autoCopy: false,
  autoReveal: true,
  hotkey: 'Ctrl+Alt+R',
  hotkeys: DEFAULT_HOTKEYS,
  sysAudio: true,
  lastRect: null,
  barPos: 'top-center',
  barCustom: null,
  fullDisplayId: 'ask',
  saveSettings: false,
  defaultMode: 'full',
  pickConfirm: true
}

let cached: Config | null = null
let filePath = ''

/**
 * 配置存放位置。
 *
 * 默认写在 userData —— 而 userData 本身位于运行时临时目录，进程退出连带删除，
 * 所以默认行为是「设置只对本次运行有效」，电脑上不会留下配置文件。
 * 想跨次记住设置，用 --lr-config=D:\\某处\\lr.json（或环境变量 LR_CONFIG）指定固定文件。
 */
function cfgPath(): string {
  if (!filePath) {
    const env = process.env['LR_CONFIG']
    const arg = process.argv.find((a) => a.startsWith('--lr-config='))
    const explicit = env || (arg ? arg.slice('--lr-config='.length) : '')
    filePath = explicit || join(app.getPath('videos'), 'LiteRec.json')
  }
  return filePath
}

/** 当前配置文件路径（含 --lr-config / LR_CONFIG 覆盖），给设置页显示用 */
export function configFilePath(): string {
  return cfgPath()
}

export function loadConfig(): Config {
  if (cached) return cached
  try {
    // 用户可能用记事本改过这个文件，记事本会写 BOM —— 不剥掉 JSON.parse 就整份失败，
    // 设置会静默回到默认值（连 saveSettings 都变回 true）。
    const raw = fs.readFileSync(cfgPath(), 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw) as Partial<Config> & { hotkey?: string }
    cached = Object.assign({}, DEFAULTS, parsed)
    // 旧配置只有单个 hotkey：把它当成框选热键，其余用默认值补齐
    const merged: Hotkeys = Object.assign({}, DEFAULT_HOTKEYS)
    const saved = parsed.hotkeys as (Partial<Hotkeys> & { stop?: string }) | undefined
    if (saved) {
      // 0.3.4 及更早的默认值全是单个 F 键，整组升级成新默认（F 区会抢 IDE 和 Office）
      if (!LEGACY_KEYS.includes(saved.pick || '')) {
        const keys: Array<keyof Hotkeys> = ['full', 'pick', 'last', 'pause', 'bar']
        for (const k of keys) {
          const v = saved[k]
          if (typeof v === 'string' && v.trim()) merged[k] = v.trim()
        }
      }
    } else if (parsed.hotkey) {
      merged.pick = parsed.hotkey
    }
    delete (merged as unknown as { stop?: string }).stop
    cached.hotkeys = merged
    cached.hotkey = merged.pick
  } catch {
    cached = Object.assign({}, DEFAULTS)
  }
  return cached
}

export function saveConfig(patch: Partial<Config>): Config {
  const next = Object.assign({}, loadConfig(), patch)
  cached = next
  const p = cfgPath()
  try {
    if (next.saveSettings === false) {
      // 取消「保存设置」时把旧 json 删掉，否则下次启动又读回来，等于没关
      try { fs.unlinkSync(p) } catch { /* 本来就不存在 */ }
      return next
    }
    fs.mkdirSync(dirname(p), { recursive: true })
    fs.writeFileSync(p, JSON.stringify(next, null, 2), 'utf8')
  } catch { /* 配置写不进去不该影响录制 */ }
  return next
}

export function resolveOutDir(cfg: Config): string {
  if (cfg.outDir) {
    try {
      if (fs.statSync(cfg.outDir).isDirectory()) return cfg.outDir
    } catch { /* 目录没了就回退 */ }
  }
  // 显式指定了数据目录（便携 U 盘 / 调试），视频就放那儿
  const root = dataRoot()
  if (root) {
    const dir = join(root, 'videos')
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }
  // 默认落在系统视频文件夹，不额外建子目录——录完整个磁盘只多出这一个 mp4
  const candidates = [app.getPath('videos'), app.getPath('desktop')]
  for (const c of candidates) {
    try {
      fs.mkdirSync(c, { recursive: true })
      return c
    } catch { /* 这个位置不可用，试下一个 */ }
  }
  const last = join(tmpdir(), 'LiteRec')
  fs.mkdirSync(last, { recursive: true })
  return last
}
