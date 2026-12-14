import type { DisplayInfo } from './env'

const grid = document.getElementById('grid') as HTMLElement
const setDefaultEl = document.getElementById('set-default') as HTMLInputElement
const cancelBtn = document.getElementById('cancel') as HTMLButtonElement
const closeBtn = document.getElementById('close') as HTMLButtonElement

/** 点过一次就锁住，防止手抖双击让第二次点击落到已经被销毁的窗口上 */
let busy = false

const ICON_DISPLAY =
  '<svg viewBox="0 0 64 44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<rect x="6" y="5" width="52" height="28" rx="3"/><path d="M32 33v6M23 39h18"/></svg>'

// 标准光标箭头：左边缘竖直、尖点朝左上，尾巴朝右下。
// 用「淡填充 + 描边」跟旁边的显示器图标保持同一套线条语言，纯描边的细箭头在小尺寸下会糊成一团。
const ICON_MOUSE =
  '<svg viewBox="0 0 40 44" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M8 4 L8 35 L15.5 27 L20.5 39.5 L28 36.5 L23 24.5 L33 24.5 Z" fill="currentColor" fill-opacity=".9" stroke-width="1.4"/></svg>'

function scaleText(s: number): string {
  return Math.round(s * 100) + '%'
}

/**
 * 物理像素分辨率：DIP 尺寸 × 缩放倍率。
 * 非整数倍率乘出来会差 1 像素（1707 × 1.5 = 2560.5），而面板分辨率都是偶数，
 * 所以四舍五入到偶数，显示 2560 而不是 2561。
 */
function pixels(d: DisplayInfo): string {
  const even = (v: number): number => Math.round((v * d.scale) / 2) * 2
  return even(d.width) + '×' + even(d.height)
}

function tile(id: number | null, title: string, sub: string, icon: string, isPrimary: boolean): void {
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'tile' + (isPrimary ? ' primary' : '')
  el.innerHTML =
    '<div class="ico">' + icon + '</div>' +
    '<div class="name">' + title + '</div>' +
    '<div class="sub">' + sub + '</div>' +
    (isPrimary ? '<span class="badge">主屏</span>' : '')
  el.addEventListener('click', () => choose(id))
  grid.appendChild(el)
}

function choose(id: number | null): void {
  if (busy) return
  busy = true
  void window.api.pickerChoose({ id, setDefault: setDefaultEl.checked })
}

function cancel(): void {
  if (busy) return
  busy = true
  void window.api.pickerCancel()
}

cancelBtn.addEventListener('click', cancel)
closeBtn.addEventListener('click', cancel)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); cancel() }
})

void (async () => {
  const list = (await window.api.listDisplays()) as DisplayInfo[]
  // 「跟随鼠标」永远在第一个：多数人插着第二块屏也只是临时外接，不想每次选
  tile(null, '跟随鼠标', '鼠标在哪块屏就录哪块', ICON_MOUSE, false)
  for (const d of list) {
    // 主屏直接叫「主显示器」，非主屏带编号，一眼能对上 Win 设置里的排列
    const title = d.primary ? '主显示器' : d.name
    const sub = (d.primary ? d.name + ' · ' : '') + pixels(d) + ' · ' + scaleText(d.scale)
    tile(d.id, title, sub, ICON_DISPLAY, d.primary)
  }
  const first = grid.querySelector<HTMLButtonElement>('.tile')
  first?.focus()
})()
