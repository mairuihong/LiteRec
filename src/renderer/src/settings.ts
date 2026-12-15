import type { AppConfig, BarPos, Hotkeys } from './env'

const $ = (id: string) => document.getElementById(id) as HTMLInputElement
const elDir = $('dir')
const elAutoCopy = $('auto-copy')
const elAutoReveal = $('auto-reveal')
const elFps = $('fps')
const elBitrate = $('bitrate')
const elBitrateVal = $('bitrate-val')
const elCountdown = $('countdown')
const elCountdownVal = $('countdown-val')
const elSysAudio = $('sys-audio')
const elPickConfirm = $('pick-confirm')
const elBarPos = $('bar-pos') as unknown as HTMLSelectElement
const elFullDisplay = $('full-display') as unknown as HTMLSelectElement
const elDefaultMode = $('default-mode') as unknown as HTMLSelectElement
const elSaveSettings = $('save-settings')
const elCfgPath = $('cfg-path') as unknown as HTMLElement
const elStatus = $('status') as unknown as HTMLElement

const DEFAULTS = {
  outDir: '',
  fps: 30,
  bitrateMbps: 6,
  countdownSec: 3,
  autoCopy: false,
  autoReveal: true,
  hotkey: 'Ctrl+Alt+R',
  hotkeys: { full: 'Ctrl+Alt+F', pick: 'Ctrl+Alt+R', last: 'Ctrl+Alt+B', pause: 'Ctrl+Alt+M', bar: 'Ctrl+Alt+H' } as Hotkeys,
  sysAudio: true,
  barPos: 'top-center' as BarPos,
  barCustom: null,
  fullDisplayId: 'ask' as number | null | 'ask',
  saveSettings: false,
  defaultMode: 'full' as 'full' | 'pick',
  pickConfirm: true
}

/** 五个热键输入框，顺序与界面一致 */
const HK_FIELDS: Array<[keyof Hotkeys, string, string]> = [
  ['full', 'hk-full', 'st-full'],
  ['pick', 'hk-pick', 'st-pick'],
  ['last', 'hk-last', 'st-last'],
  ['pause', 'hk-pause', 'st-pause'],
  ['bar', 'hk-bar', 'st-bar']
]

function syncLabels(): void {
  elBitrateVal.textContent = elBitrate.value + ' Mbps'
  elCountdownVal.textContent = elCountdown.value + ' 秒'
}

/**
 * 填「全屏录哪块屏」的下拉。
 *
 * 选项来自主进程（screen.getAllDisplays），所以插拔显示器后重开设置页就能看到新列表。
 * 选的那块屏被拔掉了就把 select 退回「跟随鼠标」，免得存着一个不存在的 id。
 */
async function fillDisplays(c: AppConfig): Promise<void> {
  const list = await window.api.listDisplays()
  const cur = c.fullDisplayId
  elFullDisplay.innerHTML = ''
  const ask = document.createElement('option')
  ask.value = 'ask'
  ask.textContent = '每次询问'
  elFullDisplay.appendChild(ask)
  const follow = document.createElement('option')
  follow.value = ''
  follow.textContent = '跟随鼠标所在屏'
  elFullDisplay.appendChild(follow)
  for (const d of list) {
    const o = document.createElement('option')
    o.value = String(d.id)
    o.textContent = d.label
    elFullDisplay.appendChild(o)
  }
  // 存着的那块屏拔掉了就退回「每次询问」—— 比静默退回跟随鼠标更容易让用户察觉
  const alive = typeof cur === 'number' && list.some((d) => d.id === cur)
  elFullDisplay.value = typeof cur === 'number' ? (alive ? String(cur) : 'ask') : cur === null ? '' : 'ask'
}

function fill(c: AppConfig): void {
  elDir.value = c.outDir || ''
  elAutoCopy.checked = !!c.autoCopy
  elAutoReveal.checked = !!c.autoReveal
elFps.value = String(c.fps || 30)
  elBitrate.value = String(c.bitrateMbps || 6)
  elCountdown.value = String(c.countdownSec ?? 3)
  elSysAudio.checked = c.sysAudio !== false
  elPickConfirm.checked = c.pickConfirm !== false
  elBarPos.value = c.barPos || 'top-center'
  elDefaultMode.value = c.defaultMode || 'full'
  elSaveSettings.checked = c.saveSettings !== false
  elCfgPath.textContent = c.saveSettings === false
    ? '当前不写文件：设置只在本次运行有效'
    : (c.cfgPath ? '路径：' + c.cfgPath : '')
  void fillDisplays(c)
  const hk: Hotkeys = Object.assign({}, DEFAULTS.hotkeys, c.hotkeys || {})
  for (const [name, inputId, stateId] of HK_FIELDS) {
    $(inputId).value = hk[name] || ''
    const ok = c.hotkeyStatus ? c.hotkeyStatus[name] !== false : true
    $(stateId).textContent = ok ? '' : '被占用'
  }
  syncLabels()
}

function collect(): Partial<AppConfig> {
  const hotkeys: Hotkeys = { full: '', pick: '', last: '', pause: '', bar: '' }
  for (const [name, inputId] of HK_FIELDS) hotkeys[name] = $(inputId).value.trim()
  return {
    outDir: elDir.value.trim(),
  fps: Number(elFps.value) || 30,
    bitrateMbps: Number(elBitrate.value) || 6,
    countdownSec: Number(elCountdown.value) || 0,
    autoCopy: elAutoCopy.checked,
    autoReveal: elAutoReveal.checked,
    hotkey: hotkeys.pick || 'Ctrl+Alt+R',
    hotkeys,
    sysAudio: elSysAudio.checked,
    pickConfirm: elPickConfirm.checked,
    barPos: (elBarPos.value || 'top-center') as BarPos,
    defaultMode: (elDefaultMode.value === 'pick' ? 'pick' : 'full'),
    saveSettings: elSaveSettings.checked,
    fullDisplayId: elFullDisplay.value === 'ask'
      ? 'ask'
      : elFullDisplay.value ? Number(elFullDisplay.value) : null
  }
}

function status(msg: string, isErr?: boolean): void {
  elStatus.textContent = msg
  elStatus.classList.toggle('err', !!isErr)
  window.setTimeout(() => { elStatus.textContent = '' }, 2600)
}

elBitrate.addEventListener('input', syncLabels)
elCountdown.addEventListener('input', syncLabels)

// 「保存设置」改了就立刻生效：取消勾选要马上把 json 删掉，等点保存就晚了
elSaveSettings.addEventListener('change', async () => {
  const next = await window.api.setConfig({ saveSettings: elSaveSettings.checked })
  fill(next)
  status(elSaveSettings.checked ? '设置会保存到 ' + (next.cfgPath || 'json') : '设置只在本次运行有效')
})

// 位置改了就立刻生效，不用再点保存
elBarPos.addEventListener('change', async () => {
  const next = await window.api.setConfig({ barPos: elBarPos.value as BarPos })
  fill(next)
  status('位置已更新')
})

// 五个热键框共用一套录制逻辑：按什么就是什么，Esc 清空
for (const [, inputId] of HK_FIELDS) {
  const el = $(inputId)
  el.addEventListener('focus', () => { el.placeholder = '按下组合键…' })
  el.addEventListener('keydown', (e) => {
    e.preventDefault()
    const k = e.key
    if (k === 'Escape') { el.value = ''; el.blur(); return }
    if (k === 'Control' || k === 'Alt' || k === 'Shift' || k === 'Meta') return
    const parts: string[] = []
    if (e.ctrlKey) parts.push('Ctrl')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')
    const main = k.length === 1 ? k.toUpperCase() : k
    parts.push(main)
    el.value = parts.join('+')
  })
}

$('pick-dir').addEventListener('click', async () => {
  const dir = await window.api.pickDir()
  if (dir) { elDir.value = dir; status('目录已更新') }
})

$('open-dir').addEventListener('click', async () => {
  const dir = await window.api.openDir()
  if (dir) status('已打开 ' + dir)
})

$('reset').addEventListener('click', () => {
  fill(Object.assign({ lastRect: null, hotkeyOk: true }, DEFAULTS) as unknown as AppConfig)
  status('已恢复默认，记得保存')
})

$('save').addEventListener('click', async () => {
  const next = await window.api.setConfig(collect())
  fill(next)
  const bad = HK_FIELDS.filter(([name]) => next.hotkeyStatus && next.hotkeyStatus[name] === false)
  if (bad.length) status('有热键被别的程序占用，换个组合', true)
  else status('设置已保存')
})

window.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) ($('save') as HTMLElement).click()
})

void (async () => {
  const c = await window.api.getConfig()
  fill(c)
})()
