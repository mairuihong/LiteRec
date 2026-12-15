import { contextBridge, ipcRenderer } from 'electron'

const api = {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke('config:set', patch),

  // 录制入口
  openSelector: (preset?: unknown) => ipcRenderer.invoke('selector:open', preset),
  startFullscreen: () => ipcRenderer.invoke('rec:fullscreen'),
  startLast: () => ipcRenderer.invoke('rec:last'),

  // 框选层
  pickRegion: (rect: unknown) => ipcRenderer.invoke('selector:pick', rect),
  cancelSelect: () => ipcRenderer.invoke('selector:cancel'),
  // 每块屏各有一个框选窗口，主进程把「你这块屏在哪、并集多大、要不要摆预置框」推进来
  onSelInit: (cb: (init: unknown) => void) => { ipcRenderer.on('sel:init', (_e, v) => cb(v)) },
  // 拖框的那个人把结果广播给别的屏上的窗口（主进程转发），保证跨屏的框两边画得一致
  selSync: (state: unknown) => { ipcRenderer.send('sel:sync', state) },
  onSelSync: (cb: (state: unknown) => void) => { ipcRenderer.on('sel:sync', (_e, v) => cb(v)) },

  // 全屏目标选择卡片
  pickerChoose: (payload: { id: number | null; setDefault: boolean }) => ipcRenderer.invoke('picker:choose', payload),
  pickerCancel: () => ipcRenderer.invoke('picker:cancel'),

  // 流式落盘
  recBegin: (ext: string) => ipcRenderer.invoke('rec:begin', ext),
  recChunk: (buf: Uint8Array) => { ipcRenderer.send('rec:chunk', buf) },
  recEnd: () => ipcRenderer.invoke('rec:end'),
  recAbort: () => ipcRenderer.invoke('rec:abort'),

  // 退出（录制中主进程先弹确认卡片）
  requestQuit: () => ipcRenderer.invoke('app:request-quit'),
  quitDiscard: () => ipcRenderer.invoke('app:quit-discard'),
  quitCancel: () => ipcRenderer.invoke('app:quit-cancel'),

  // 事件
  onStart: (cb: (payload: unknown) => void) => { ipcRenderer.on('rec:start', (_e, p) => cb(p)) },
  onFlash: (cb: (msg: string) => void) => { ipcRenderer.on('ui:flash', (_e, m) => cb(m)) },
  // 设置保存后主进程广播，控制条据此刷新默认录制方式对应的按钮顺序 / 主色 / 热键牌
  onConfigChanged: (cb: () => void) => { ipcRenderer.on('config:changed', () => cb()) },
  // 主进程要求停止（自动测试 / 托盘菜单 / 停止按钮）
  onStop: (cb: () => void) => { ipcRenderer.on('rec:stop', () => cb()) },
  // 主进程要求暂停或继续（pause 热键 / 托盘菜单）
  onTogglePause: (cb: () => void) => { ipcRenderer.on('rec:toggle-pause', () => cb()) },
  // 用户在确认卡片里选了「丢弃并退出」：停采集但不要上报 rec:end
  onDiscard: (cb: () => void) => { ipcRenderer.on('rec:discard', () => cb()) },

  // 控制条收起 / 展开、按状态加宽
  setMini: (on: boolean) => ipcRenderer.invoke('bar:mini', on),
  setWide: (on: boolean) => ipcRenderer.invoke('bar:wide', on),
  onMini: (cb: (on: boolean) => void) => { ipcRenderer.on('bar:mini', (_e, v) => cb(!!v)) },

  // 应用
  hide: () => ipcRenderer.invoke('app:hide'),
  quit: () => ipcRenderer.invoke('app:request-quit'),
  openSettings: () => ipcRenderer.invoke('app:settings'),
  openDir: () => ipcRenderer.invoke('app:openDir'),
  pickDir: () => ipcRenderer.invoke('app:pickDir'),
  listDisplays: () => ipcRenderer.invoke('app:displays'),
  reveal: (file: string) => ipcRenderer.invoke('app:reveal', file),
  copyPath: (file: string) => ipcRenderer.invoke('app:copyPath', file)
}

contextBridge.exposeInMainWorld('api', api)
