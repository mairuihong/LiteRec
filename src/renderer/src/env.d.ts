export {}

export interface Piece {
  displayId: number
  x: number
  y: number
  gx?: number
  gy?: number
  w: number
  h: number
  scale: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
  scale: number
  displayId?: number
  kind?: 'pick' | 'full'
  pieces?: Piece[]
}

export type BarPos =
  | 'top-center'
  | 'bottom-center'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export interface Hotkeys {
  full: string
  pick: string
  last: string
  pause: string
  bar: string
}

export interface AppConfig {
  outDir: string
  fps: number
  bitrateMbps: number
  countdownSec: number
  autoCopy: boolean
  autoReveal: boolean
  hotkey: string
  hotkeys: Hotkeys
  hotkeyStatus?: Record<string, boolean>
  sysAudio: boolean
  lastRect: Rect | null
  barPos: BarPos
  barCustom: { x: number; y: number } | null
  fullDisplayId: number | null | 'ask'
  /** 是否把设置写进 Videos\LiteRec.json */
  saveSettings: boolean
  /** 默认录制方式：托盘点击 / 「上次」失效时走哪个入口 */
  defaultMode: 'full' | 'pick'
  /** 框选后先摆出可调整的选框、确认一次才开录（默认开） */
  pickConfirm: boolean
  hotkeyOk?: boolean
  canRepeat?: boolean
  /** 设置文件的实际路径，设置页拿来显示 */
  cfgPath?: string
}

export interface StartPayload {
  rect: Rect
  cfg: AppConfig
  /** 控制条上显示的「正在录哪儿」，由主进程按 rect 算好 */
  target?: { text: string; title: string; short?: string }
}

export interface DisplayInfo {
  id: number
  /** 「显示器 1 · 1560×1040（主屏）」，给下拉框用 */
  label: string
  /** 「显示器 1」，给卡片标题用 */
  name: string
  /** 从 1 开始的编号 */
  index: number
  width: number
  height: number
  scale: number
  primary: boolean
  rotation: number
}

/** 全局虚拟桌面上的矩形（DIP，可为负） */
export interface SelRect {
  x: number
  y: number
  w: number
  h: number
}

export type SelPhase = 'idle' | 'drag' | 'adjust'

export interface SelState {
  phase: SelPhase
  rect: SelRect | null
}

/** 每个框选窗口拿到的自己的那块屏的几何信息 */
export interface SelInit {
  /** 本窗口盖住的那块屏（全局 DIP） */
  bounds: SelRect
  /** 所有屏的并集，拖动时用来收边 */
  virtual: SelRect
  scale: number
  /** 「上次」那块的全局坐标，进来就摆成调整态 */
  preset: SelRect | null
}

interface Api {
  getConfig: () => Promise<AppConfig>
  setConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>
  /** preset 给了就摆成调整态（「上次」那块的全局 DIP 坐标） */
  openSelector: (preset?: SelRect) => Promise<boolean>
  startFullscreen: () => Promise<boolean>
  startLast: () => Promise<boolean>
  pickRegion: (rect: { x: number; y: number; w: number; h: number }) => Promise<boolean>
  cancelSelect: () => Promise<boolean>
  onSelInit: (cb: (init: SelInit) => void) => void
  selSync: (state: SelState) => void
  onSelSync: (cb: (state: SelState) => void) => void
  pickerChoose: (payload: { id: number | null; setDefault: boolean }) => Promise<boolean>
  pickerCancel: () => Promise<boolean>
  recBegin: (ext: string) => Promise<string>
  recChunk: (buf: Uint8Array) => void
  recEnd: () => Promise<{ file: string; bytes: number; copied: boolean; sec?: number | null; short?: boolean }>
  recAbort: () => Promise<boolean>
  onStart: (cb: (payload: StartPayload) => void) => void
  onFlash: (cb: (msg: string) => void) => void
  onConfigChanged: (cb: () => void) => void
  onStop: (cb: () => void) => void
  onTogglePause: (cb: () => void) => void
  onDiscard: (cb: () => void) => void
  requestQuit: () => Promise<boolean>
  quitDiscard: () => Promise<boolean>
  quitCancel: () => Promise<boolean>
  setMini: (on: boolean) => Promise<boolean>
  setWide: (on: boolean) => Promise<boolean>
  onMini: (cb: (on: boolean) => void) => void
  hide: () => Promise<boolean>
  quit: () => Promise<void>
  openSettings: () => Promise<boolean>
  openDir: () => Promise<string>
  pickDir: () => Promise<string>
  listDisplays: () => Promise<DisplayInfo[]>
  reveal: (file: string) => Promise<boolean>
  copyPath: (file: string) => Promise<boolean>
}

declare global {
  interface Window {
    api: Api
  }
}
