import type { SelInit, SelRect, SelState } from './env'

/**
 * 框选层。每块屏各跑一个实例，各自只画「自己这块屏上该看见的那一片」。
 *
 * 坐标一律用全局虚拟桌面 DIP：窗口内的 clientX/Y 加上本屏原点就是全局坐标。
 * 拖动/调整只由「鼠标按下去的那个窗口」处理，它把结果广播给别的窗口同步绘制 ——
 * 这样跨屏时两块屏上的框永远是一个框，而不是各画各的。
 */

interface Box {
  x: number
  y: number
  w: number
  h: number
}

type Phase = 'idle' | 'drag' | 'adjust'
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

/** 短边下限（DIP）：再小就没有窗口能拖回来了 */
const MIN = 10
/** 双击判定：按下到松开之间位移小于这个值才算「没拖动」 */
const CLICK_SLOP = 3
/** 四角角块的边长（px，与 selector.css 的 .corner 保持一致） */
const CORNER = 24

const $ = (id: string) => document.getElementById(id) as HTMLElement
const boxEl = $('box')
const sizeEl = $('size')
const hintEl = $('hint')
const hintText = $('hint-text')
const goEl = $('go') as HTMLButtonElement
const cornerEls = Array.from(document.querySelectorAll<HTMLElement>('.corner'))
const edgeEls = Array.from(document.querySelectorAll<HTMLElement>('.edge'))

/** 本窗口盖住的那块屏（全局 DIP） */
let bounds: Box = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }
/** 所有屏的并集，拖动/调整时靠它收边 */
let virtual: Box = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }
let phase: Phase = 'idle'
let rect: Box | null = null
let handle: Handle | null = null
/** 调整开始时的那一份框，每帧都在它上面加重置后的位移，避免误差累积 */
let from: Box | null = null
/** 按下时的全局坐标 */
let anchor = { x: 0, y: 0 }
let moved = 0

/* ---------------- 几何 ---------------- */

function contains(r: Box, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h
}

/** 收进所有屏的并集里，并保证不小于 MIN */
function clamp(r: Box): Box {
  let { x, y, w, h } = r
  if (w < 0) { x += w; w = -w }
  if (h < 0) { y += h; h = -h }
  w = Math.max(MIN, Math.round(w))
  h = Math.max(MIN, Math.round(h))
  const maxX = virtual.x + virtual.w
  const maxY = virtual.y + virtual.h
  x = Math.min(Math.max(x, virtual.x), maxX - w)
  y = Math.min(Math.max(y, virtual.y), maxY - h)
  return { x: Math.round(x), y: Math.round(y), w, h }
}

/**
 * 从 from 开始按手柄方向移动 dx/dy。
 *
 * 四条边分开算：这样从左边往右拖过右边界时是「压扁」而不是镜像翻面 ——
 * 翻面会让用户以为自己拖错了方向。
 */
function resize(base: Box, hd: Handle, dx: number, dy: number): Box {
  let l = base.x
  let t = base.y
  let rr = base.x + base.w
  let bb = base.y + base.h
  if (hd === 'move') return clamp({ x: l + dx, y: t + dy, w: base.w, h: base.h })
  if (hd.includes('w')) l += dx
  if (hd.includes('e')) rr += dx
  if (hd.includes('n')) t += dy
  if (hd.includes('s')) bb += dy
  if (rr - l < MIN) {
    if (hd.includes('w')) l = rr - MIN
    else rr = l + MIN
  }
  if (bb - t < MIN) {
    if (hd.includes('n')) t = bb - MIN
    else bb = t + MIN
  }
  return clamp({ x: l, y: t, w: rr - l, h: bb - t })
}

/** 这一块矩形在本屏上露出来的那一片（窗口局部 px），完全在外就是 null */
function slice(r: Box): { l: number; t: number; w: number; h: number } | null {
  const l = Math.max(r.x, bounds.x)
  const t = Math.max(r.y, bounds.y)
  const rr = Math.min(r.x + r.w, bounds.x + bounds.w)
  const bb = Math.min(r.y + r.h, bounds.y + bounds.h)
  if (rr <= l || bb <= t) return null
  return { l: l - bounds.x, t: t - bounds.y, w: rr - l, h: bb - t }
}

/* ---------------- 画 ---------------- */

function paint(): void {
  document.body.dataset.phase = phase
  const r = rect
  const s = r && phase !== 'idle' ? slice(r) : null
  if (!r || !s) {
    boxEl.style.display = 'none'
  } else {
    boxEl.style.display = 'block'
    boxEl.style.left = s.l + 'px'
    boxEl.style.top = s.t + 'px'
    boxEl.style.width = s.w + 'px'
    boxEl.style.height = s.h + 'px'
    // 尺寸牌只在「框的左上角在这块屏上」时显示，否则两块屏各挂一个
    const showSize = r.x >= bounds.x && r.x <= bounds.x + bounds.w && r.y >= bounds.y
    sizeEl.style.display = showSize ? 'block' : 'none'
    sizeEl.textContent = Math.round(r.w) + ' × ' + Math.round(r.h)
    boxEl.classList.toggle('below', r.y - bounds.y < 32)
  }

  // 四角：属于整块矩形，只有落在这块屏里的才画
  const pts: Record<string, { x: number; y: number }> = r
    ? {
        nw: { x: r.x, y: r.y },
        ne: { x: r.x + r.w, y: r.y },
        sw: { x: r.x, y: r.y + r.h },
        se: { x: r.x + r.w, y: r.y + r.h }
      }
    : {}
  for (const el of cornerEls) {
    const key = el.dataset.h || ''
    const p = pts[key]
    const visible = !!(p && s && phase === 'adjust' &&
      p.x >= bounds.x - 1 && p.x <= bounds.x + bounds.w + 1 &&
      p.y >= bounds.y - 1 && p.y <= bounds.y + bounds.h + 1)
    if (!visible) { el.style.display = 'none'; continue }
    el.style.display = 'block'
    // 角块是 .box 的子元素，left/top 相对框；东/南两侧要让角块的「外角」贴住框角，
    // 所以不是统一 -1，而是左边留 -1、右边退一整个角块宽度。CSS 里 .ne/.se 还有
    // right/bottom，和 inline 的 left/top 一起会打架，这里显式置 auto。
    const west = key.includes('w')
    const north = key.includes('n')
    el.style.right = 'auto'
    el.style.bottom = 'auto'
    el.style.left = (p.x - bounds.x - s.l + (west ? -1 : 1 - CORNER)) + 'px'
    el.style.top = (p.y - bounds.y - s.t + (north ? -1 : 1 - CORNER)) + 'px'
  }

  // 四条边：只画露在本屏上的那一段，被屏幕边界切掉的部分不画，避免拖到屏外还在半空悬着
  for (const el of edgeEls) {
    const key = el.dataset.h || ''
    let visible = false
    if (s && phase === 'adjust') {
      if (key === 'n') visible = r!.y >= bounds.y
      else if (key === 's') visible = r!.y + r!.h <= bounds.y + bounds.h
      else if (key === 'w') visible = r!.x >= bounds.x
      else if (key === 'e') visible = r!.x + r!.w <= bounds.x + bounds.w
    }
    if (!visible || !s) { el.style.display = 'none'; continue }
    el.style.display = 'block'
    // .edge 是 .box 的子元素：坐标得相对框算，写成窗口坐标会整条平移到框里，
    // 结果贴着框边按下去命中到的是框内部（变成 move 而不是改尺寸）。
    if (key === 'n' || key === 's') {
      el.style.left = '0px'
      el.style.width = s.w + 'px'
      el.style.height = '8px'
      el.style.top = (key === 'n' ? -4 : s.h - 4) + 'px'
    } else {
      el.style.top = '0px'
      el.style.height = s.h + 'px'
      el.style.width = '8px'
      el.style.left = (key === 'w' ? -4 : s.w - 4) + 'px'
    }
  }

  // 提示条：只在「框顶边中点落在本屏」的那一块显示，跨屏时不会两块屏各喊一遍
  let onThis = true
  if (r && phase !== 'idle') {
    const cx = r.x + r.w / 2
    onThis = cx >= bounds.x && cx < bounds.x + bounds.w
  }
  hintEl.style.display = onThis ? 'flex' : 'none'
  goEl.style.display = phase === 'adjust' ? 'block' : 'none'
  if (phase === 'idle') hintText.textContent = '拖动鼠标框出要录的区域 · Esc 或右键取消'
  else if (phase === 'drag') hintText.textContent = '松开鼠标后还能调框'
  else hintText.textContent = '拖四角或四边调整 · Enter 或双击开始 · Esc 取消'
}

function sync(): void {
  window.api.selSync({ phase, rect } as SelState)
}

/* ---------------- 交互 ---------------- */

function startNewDrag(gx: number, gy: number): void {
  phase = 'drag'
  rect = { x: gx, y: gy, w: 0, h: 0 }
  anchor = { x: gx, y: gy }
  handle = null
  from = null
  moved = 0
  paint()
  sync()
}

function startAdjust(hd: Handle, gx: number, gy: number): void {
  if (!rect) return
  phase = 'adjust'
  handle = hd
  from = { ...rect }
  anchor = { x: gx, y: gy }
  moved = 0
}

function confirm(): void {
  if (!rect) return
  const r = clamp(rect)
  console.log('[sel] confirm ' + JSON.stringify(r))
  void window.api.pickRegion(r)
}

function cancel(): void {
  void window.api.cancelSelect()
}

window.addEventListener('mousedown', (e: MouseEvent) => {
  if (e.button === 2) { cancel(); return }
  if (e.button !== 0) return
  const el = e.target as HTMLElement
  // 提示条上的按钮自己处理点击
  if (el.closest('#hint')) return
  const gx = bounds.x + e.clientX
  const gy = bounds.y + e.clientY
  const hEl = el.closest('[data-h]') as HTMLElement | null
  if (hEl && hEl.dataset.h && rect) { startAdjust(hEl.dataset.h as Handle, gx, gy); return }
  if (rect && phase === 'adjust' && contains(rect, gx, gy)) { startAdjust('move', gx, gy); return }
  startNewDrag(gx, gy)
})

window.addEventListener('mousemove', (e: MouseEvent) => {
  if (phase === 'idle') return
  const gx = bounds.x + e.clientX
  const gy = bounds.y + e.clientY
  if (phase === 'drag') {
    moved += Math.abs(gx - anchor.x) + Math.abs(gy - anchor.y)
    const x = Math.min(anchor.x, gx)
    const y = Math.min(anchor.y, gy)
    rect = { x, y, w: Math.abs(gx - anchor.x), h: Math.abs(gy - anchor.y) }
    paint()
    sync()
    return
  }
  if (phase === 'adjust' && handle && from) {
    moved += Math.abs(gx - anchor.x) + Math.abs(gy - anchor.y)
    rect = resize(from, handle, gx - anchor.x, gy - anchor.y)
    paint()
    sync()
  }
})

window.addEventListener('mouseup', () => {
  if (phase === 'drag') {
    if (!rect || rect.w < MIN || rect.h < MIN) {
      rect = null
      phase = 'idle'
    } else {
      rect = clamp(rect)
      phase = 'adjust'
    }
    handle = null
    from = null
    paint()
    sync()
    return
  }
  if (phase === 'adjust') { handle = null; from = null }
})

boxEl.addEventListener('dblclick', () => {
  // 拖过就不算双击：用户是在拖框而不是想开录
  if (phase === 'adjust' && moved <= CLICK_SLOP) confirm()
})

goEl.addEventListener('click', () => { confirm() })

window.addEventListener('contextmenu', (e: Event) => { e.preventDefault() })

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape') { e.preventDefault(); cancel(); return }
  if (e.key === 'Enter') { e.preventDefault(); confirm(); return }
  if (phase !== 'adjust' || !rect) return
  const step = e.shiftKey ? 10 : 1
  let dx = 0
  let dy = 0
  if (e.key === 'ArrowLeft') dx = -step
  else if (e.key === 'ArrowRight') dx = step
  else if (e.key === 'ArrowUp') dy = -step
  else if (e.key === 'ArrowDown') dy = step
  else return
  e.preventDefault()
  rect = clamp({ x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h })
  paint()
  sync()
})

window.api.onSelInit((init: SelInit) => {
  bounds = init.bounds
  virtual = init.virtual
  if (init.preset) {
    const p = init.preset as SelRect
    rect = clamp({ x: p.x, y: p.y, w: p.w, h: p.h })
    phase = 'adjust'
  }
  paint()
})

window.api.onSelSync((state: SelState) => {
  phase = state.phase
  rect = state.rect ? { ...(state.rect as SelRect) } : null
  handle = null
  from = null
  paint()
})

paint()
