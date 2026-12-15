import type { AppConfig, Piece, Rect, StartPayload } from './env'

type State = 'idle' | 'countdown' | 'recording' | 'saving' | 'done'

const $ = (id: string) => document.getElementById(id) as HTMLElement
const elDot = $('dot')
const elHk = $('hk')
const elLastDesc = $('last-desc')
const elBtnLast = $('btn-last') as HTMLButtonElement
const elBtnPick = $('btn-pick')
const elBtnFull = $('btn-full')
const elBtnDir = $('btn-dir')
const elBtnSet = $('btn-set')
const elBtnQuit = $('btn-quit')
const elCount = $('count')
const elCountHint = $('count-hint')
const elTime = $('time')
const elMeta = $('meta')
const elTarget = $('target')
const elEst = $('est')
const elMeterFill = $('meter-fill')
const elSysIdle = $('sys-idle') as HTMLButtonElement
const elSysRec = $('sys-rec') as HTMLButtonElement
const elMiniLabel = $('mini-label')
const elBtnMin = $('btn-min')
const elBtnCollapse = $('btn-collapse')
const elBtnExpand = $('btn-expand')
const elPause = $('pause') as HTMLButtonElement
const elStop = $('stop') as HTMLButtonElement
const elDoneText = $('done-text')
const elBtnAgain = $('btn-again')
const elBtnOpen = $('btn-open')
const elToast = $('toast')

// 启动打点：首帧合成完成时刻。仅在 --lr-debug 下写进日志，正常运行时无副作用
requestAnimationFrame(() => { console.log('[boot] frame1 t=' + Math.round(performance.now())) })
requestAnimationFrame(() => requestAnimationFrame(() => { console.log('[boot] frame2 t=' + Math.round(performance.now())) }))

let state: State = 'idle'
let cfg: AppConfig | null = null
let currentRect: Rect | null = null
let lastFile = ''

let stream: MediaStream | null = null
/** 跨屏录制时除第一路以外的采集流，收尾要一并停掉，否则屏上「正在共享」的提示一直挂着 */
let extraStreams: MediaStream[] = []
let audioCtx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let video: HTMLVideoElement | null = null
let cutter: HTMLCanvasElement | null = null
let recorder: MediaRecorder | null = null
let chunkChain: Promise<void> = Promise.resolve()

let rafDraw = 0
let timerTick: number | undefined
let timerMeter: number | undefined

/** 收起态显示的屏幕号（屏2 / 跨2屏），来自主进程随 rec:start 发来的 target.short */
let miniTarget = ''

let startedAt = 0
let pausedAt = 0
let pausedTotal = 0
let sysOn = true
let bitrateBps = 6_000_000
let fpsNow = 30

/* ---------------- 通用 ---------------- */

function setState(s: State): void {
  state = s
  document.body.dataset.state = s
  updateMiniLabel()
  // 录制态多一句「正在录哪儿」，窗口跟着加宽一档；回到其它状态就收窄
  void window.api.setWide(s === 'recording' || s === 'countdown')
}

let toastTimer: number | undefined
function toast(msg: string): void {
  elToast.textContent = msg
  elToast.classList.add('show')
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => elToast.classList.remove('show'), 1700)
}

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const r = s % 60
  return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r
}

function humanSize(bytes: number): string {
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

function renderSys(): void {
  // 只留图标，把省下的宽度让给别的按钮；文字说明放 title
  elSysIdle.title = sysOn ? '系统声音：开（点击关闭）' : '系统声音：关（点击打开）'
  for (const el of [elSysIdle, elSysRec]) {
    el.classList.toggle('on', sysOn)
    el.classList.toggle('muted', !sysOn)
  }
}

/** 热键文案：读当前配置，没配就回退默认值 —— 用户改过键，界面上不能还印着旧的 */
function hkText(name: 'full' | 'pick' | 'last' | 'pause'): string {
  const v = cfg && cfg.hotkeys ? cfg.hotkeys[name] : ''
  return v || 'Ctrl+Alt+' + ({ full: 'F', pick: 'R', last: 'B', pause: 'M', bar: 'H' } as Record<string, string>)[name]
}

/** 收起态只剩一行文字，按当前状态换内容 */
function updateMiniLabel(): void {
  const where = miniTarget ? ' · ' + miniTarget : ''
  if (state === 'recording') elMiniLabel.textContent = (elTime.textContent || '00:00') + where
  else if (state === 'countdown') elMiniLabel.textContent = (elCount.textContent || '3') + ' 秒' + where
  else if (state === 'saving') elMiniLabel.textContent = '写入中'
  else if (state === 'done') elMiniLabel.textContent = '已保存'
  else {
    // 空闲：显示配置里「默认录制方式」对应的那一档与其热键，而不是固定印全屏热键
    const mode = cfg && cfg.defaultMode === 'pick' ? 'pick' : 'full'
    elMiniLabel.textContent = (mode === 'pick' ? '框选' : '全屏') + ' · ' + hkText(mode)
  }
}

/* ---------------- 配置 ---------------- */

async function refreshConfig(): Promise<void> {
  cfg = await window.api.getConfig()
  // 控制条跟着配置里的「默认录制方式」走：对应的按钮排第一并涂主色，左边热键牌印它自己的热键
  const mode: 'full' | 'pick' = cfg.defaultMode === 'pick' ? 'pick' : 'full'
  const modeKey = hkText(mode)
  const modeOk = cfg.hotkeyStatus
    ? cfg.hotkeyStatus[mode] !== false
    : (mode === 'full' ? cfg.hotkeyOk !== false : true)
  elHk.textContent = modeOk ? modeKey : modeKey + '×'
  elHk.title = (mode === 'pick' ? '框选热键 ' : '全屏热键 ') + modeKey + (modeOk ? '' : ' 被其他程序占用')
  elHk.classList.toggle('bad', !modeOk)
  elBtnFull.classList.toggle('primary', mode === 'full')
  elBtnPick.classList.toggle('primary', mode === 'pick')
  const firstBtn = mode === 'pick' ? elBtnPick : elBtnFull
  const secondBtn = mode === 'pick' ? elBtnFull : elBtnPick
  const btnBar = elBtnFull.parentElement
  if (btnBar) btnBar.insertBefore(firstBtn, secondBtn)
  elBtnPick.title = '框选区域录制（' + hkText('pick') + '），录制中再按一次即停止'
  elBtnFull.title = '全屏录制（' + hkText('full') + '），录制中再按一次即停止'
  elBtnLast.title = '上次区域（' + hkText('last') + '）'
  elPause.title = '暂停 / 继续（' + hkText('pause') + '）'
  elStop.title = '停止并保存（再按 ' + hkText('pick') + ' 或 ' + hkText('full') + '）'
  elBtnLast.disabled = !cfg.lastRect
  // 没有上次区域时按钮本身就是禁用的，不需要再挂个占位符号
  elLastDesc.textContent = cfg.lastRect
    ? Math.round(cfg.lastRect.w) + 'x' + Math.round(cfg.lastRect.h)
    : ''
  sysOn = cfg.sysAudio !== false
  renderSys()
  updateMiniLabel()
}

/* ---------------- 倒计时 ---------------- */

function runCountdown(sec: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (sec <= 0) { resolve(true); return }
    let left = sec
    elCountHint.textContent = '秒后开始 · Esc 取消'
    elCount.textContent = String(left)
    elCount.classList.add('pop')

    const done = (ok: boolean) => {
      window.clearInterval(timer)
      window.removeEventListener('keydown', onKey)
      resolve(ok)
    }
    const timer = window.setInterval(() => {
      left -= 1
      if (left <= 0) { done(true); return }
      elCount.textContent = String(left)
      elCount.classList.remove('pop')
      void elCount.offsetWidth
      elCount.classList.add('pop')
    }, 1000)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); done(false) }
    }
    window.addEventListener('keydown', onKey)
  })
}

/* ---------------- 音频 ---------------- */

/**
 * 系统声音开关。
 *
 * 环回轨是 getDisplayMedia 那一刻定下来的，录制中途换不了 ——
 * 所以这里只改配置，下次开始录制才生效；录制中点了给个提示。
 */
async function toggleSys(): Promise<void> {
  if (state === 'recording' || state === 'saving') {
    toast('系统声音要在开始录制前设置')
    return
  }
  sysOn = !sysOn
  renderSys()
  if (cfg) cfg.sysAudio = sysOn
  await window.api.setConfig({ sysAudio: sysOn })
  toast(sysOn ? '录制时带上系统声音' : '只录画面，不录音')
}

/* ---------------- 采集 ---------------- */

function pickMime(): { mime: string; ext: string } {
  const cands: Array<[string, string]> = [
    ['video/mp4;codecs=avc1.42E01E', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9', 'webm'],
    ['video/webm;codecs=vp8', 'webm'],
    ['video/webm', 'webm']
  ]
  for (const pair of cands) {
    try {
      if (MediaRecorder.isTypeSupported(pair[0])) return { mime: pair[0], ext: pair[1] }
    } catch { /* ignore */ }
  }
  return { mime: '', ext: 'webm' }
}

function stopAllTracks(): void {
  try { stream?.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
  stream = null
  for (const s of extraStreams) {
    try { s.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ }
  }
  extraStreams = []
}

function teardownGraph(): void {
  cancelAnimationFrame(rafDraw)
  if (timerTick !== undefined) { window.clearInterval(timerTick); timerTick = undefined }
  if (timerMeter !== undefined) { window.clearInterval(timerMeter); timerMeter = undefined }
  stopAllTracks()
  const ctx = audioCtx
  audioCtx = null
  analyser = null
  if (ctx) { void ctx.close().catch(() => undefined) }
  video = null
  cutter = null
}

async function fail(msg: string): Promise<void> {
  toast(msg)
  teardownGraph()
  await window.api.recAbort()
  recorder = null
  setState('idle')
  void refreshConfig()
}

async function startFlow(rect: Rect, c: AppConfig): Promise<void> {
  console.log('startFlow rect=' + JSON.stringify(rect) + ' state=' + state + ' countdown=' + c.countdownSec)
  if (state === 'recording' || state === 'saving') return
  cfg = c
  currentRect = rect
  // 设置页可以把倒计时滑到 0；那时没有秒数可数，但控制条仍要立刻进入「准备中」，
  // 否则空闲态那几个按钮会在采集的几百毫秒里再亮一下，看着像点了没反应。
  const sec = Math.max(0, Math.min(5, Math.round(c.countdownSec || 0)))
  setState('countdown')
  if (sec > 0) {
    const ok = await runCountdown(sec)
    if (!ok) {
      await window.api.recAbort()
      setState('idle')
      return
    }
  }
  // 数完到真正开录之间还有 getDisplayMedia 与音频图构建，别把最后那个「1」留在屏幕上
  elCount.textContent = ''
  elCountHint.textContent = '正在开始…'
  await startCapture(rect, c)
}

/** 一路采集源在画布上的落位：怎么从视频里裁、裁出来画到画布哪个位置 */
interface Layer {
  vid: HTMLVideoElement
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}

/** 取一路屏采集源（第 0 路带系统声音） */
async function grabScreen(index: number): Promise<MediaStream> {
  return await Promise.race([
    navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: fpsNow, max: fpsNow },
        cursor: 'motion'
      } as unknown as MediaTrackConstraints,
      // 只有第一路要声音：环回轨是整机输出，多挂几路只是多几份重采样
      audio: index === 0
    }),
    new Promise<never>((_, rej) => { window.setTimeout(() => rej(new Error('getDisplayMedia 超时 8s')), 8000) })
  ])
}

function dropStreams(list: MediaStream[]): void {
  for (const s of list) { try { s.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ } }
}

/**
 * 开采集。
 *
 * 单屏：老路子，一个采集源、按 rect 裁一块出来 1:1 搬到画布上。
 * 跨屏：rect 是全局坐标、pieces 是它按屏切开后的各片，每片单独取一路采集源，
 * 各自按自己那块屏的 scaleFactor 裁，再按全局偏移拼回一张画布 —— 两块屏缩放比
 * 不同（200% + 150%）时只有这样才不会一边清楚一边被拉伸。
 */
async function startCapture(rect: Rect, c: AppConfig): Promise<void> {
  fpsNow = c.fps || 30
  bitrateBps = Math.max(1, c.bitrateMbps || 6) * 1_000_000

  const pieces: Piece[] = rect.pieces && rect.pieces.length ? rect.pieces : []
  const multi = pieces.length > 1
  const count = multi ? pieces.length : 1
  console.log('gdm call, mediaDevices=' + !!navigator.mediaDevices + ' pieces=' + count + ' visibility=' + document.visibilityState)

  // 输出缩放：取各片里最小的缩放比，再按画布上限压一压。
  // 用最小而不是最大：放大插值一眼就能看出糊，缩小反而更锐；两块屏 200% + 150% 时
  // 按 150% 出图，200% 那块降采样、150% 那块原样，接缝两边清晰度一致。
  // 顺便压住画布尺寸 —— 1560 + 1707 DIP 并排按 200% 出就是 6500 px 宽，编码器吃不下。
  const outScale = multi
    ? Math.min(Math.min(...pieces.map((p) => p.scale || 1)), 4096 / Math.max(1, rect.w), 2304 / Math.max(1, rect.h))
    : (pieces.length ? pieces[0].scale : (rect.scale || window.devicePixelRatio || 1))

  const layers: Layer[] = []
  const streams: MediaStream[] = []
  for (let i = 0; i < count; i++) {
    let s: MediaStream
    try {
      s = await grabScreen(i)
    } catch (e) {
      console.log('gdm failed#' + i + ': ' + (e as Error).message)
      dropStreams(streams)
      await fail('捕获失败：' + (e as Error).message)
      return
    }
    streams.push(s)
    console.log('gdm ok#' + i + ' video=' + s.getVideoTracks().length + ' audio=' + s.getAudioTracks().length)
    const v = document.createElement('video')
    v.srcObject = s
    v.muted = true
    try { await v.play() } catch { /* ignore */ }
    await new Promise((r) => window.setTimeout(r, 160))

    const p = multi ? pieces[i] : null
    const pw = p ? p.w : rect.w
    const ph = p ? p.h : rect.h
    const scale = p ? p.scale : outScale
    const vw = v.videoWidth || Math.round(pw * scale)
    const vh = v.videoHeight || Math.round(ph * scale)
    let sx = Math.round((p ? p.x : rect.x) * scale)
    let sy = Math.round((p ? p.y : rect.y) * scale)
    let sw = Math.max(2, Math.round(pw * scale)) & ~1
    let sh = Math.max(2, Math.round(ph * scale)) & ~1
    sx = Math.max(0, Math.min(sx, vw - 2))
    sy = Math.max(0, Math.min(sy, vh - 2))
    sw = Math.min(sw, vw - sx) & ~1
    sh = Math.min(sh, vh - sy) & ~1
    if (sw < 2 || sh < 2) {
      dropStreams(streams)
      await fail('录制区域无效')
      return
    }
    console.log('video#' + i + ' ' + vw + 'x' + vh + ' crop=' + sx + ',' + sy + ',' + sw + ',' + sh + ' scale=' + scale)
    if (multi) {
      layers.push({
        vid: v,
        sx,
        sy,
        sw,
        sh,
        dx: Math.round(((p?.gx ?? 0) - rect.x) * outScale),
        dy: Math.round(((p?.gy ?? 0) - rect.y) * outScale),
        dw: Math.max(2, Math.round(pw * outScale)) & ~1,
        dh: Math.max(2, Math.round(ph * outScale)) & ~1
      })
    } else {
      layers.push({ vid: v, sx, sy, sw, sh, dx: 0, dy: 0, dw: sw, dh: sh })
    }
  }

  const cv = document.createElement('canvas')
  cv.width = multi ? (Math.max(2, Math.round(rect.w * outScale)) & ~1) : layers[0].dw
  cv.height = multi ? (Math.max(2, Math.round(rect.h * outScale)) & ~1) : layers[0].dh
  cutter = cv
  video = layers[0].vid
  stream = streams[0]
  extraStreams = streams.slice(1)
  const ctx2d = cv.getContext('2d', { alpha: false })
  if (!ctx2d) { await fail('无法创建画布'); return }
  // 1:1 搬运时不插值（单屏裁剪就是这样）；跨屏缩放时插值反而更干净
  ctx2d.imageSmoothingEnabled = multi && layers.some((l) => l.sw !== l.dw)
  ctx2d.fillStyle = '#000'
  ctx2d.fillRect(0, 0, cv.width, cv.height)
  const sw = cv.width
  const sh = cv.height

  const draw = () => {
    if (!cutter) return
    for (const l of layers) {
      // 切流/切分辨率的一瞬间 drawImage 会抛，丢掉这一帧即可
      try { ctx2d.drawImage(l.vid, l.sx, l.sy, l.sw, l.sh, l.dx, l.dy, l.dw, l.dh) } catch { /* ignore */ }
    }
    rafDraw = requestAnimationFrame(draw)
  }
  draw()

  const out = cv.captureStream(fpsNow)

  // 系统声音：环回轨直接塞进输出流，不经过二次混音，省一次重采样
  const sysTracks = c.sysAudio !== false ? streams[0].getAudioTracks() : []
  if (sysTracks.length) {
    out.addTrack(sysTracks[0])
    // 另起一个 AudioContext 只喂电平表：source -> analyser，不接 destination，所以不会啸叫
    try {
      const actx = new AudioContext()
      audioCtx = actx
      void actx.resume().catch(() => undefined)
      const ana = actx.createAnalyser()
      ana.fftSize = 512
      ana.smoothingTimeConstant = 0.55
      analyser = ana
      actx.createMediaStreamSource(new MediaStream([sysTracks[0]])).connect(ana)
    } catch { /* 分析器起不来就不显示电平，不影响录制 */ }
  }
  console.log('audio tracks out=' + out.getAudioTracks().length + ' (sysAudio=' + (c.sysAudio !== false) + ')')

  const { mime, ext } = pickMime()
  console.log('mime=' + mime + ' ext=' + ext)
  let target = ''
  try {
    target = await window.api.recBegin(ext)
  } catch (e) {
    await fail('无法创建文件：' + (e as Error).message)
    return
  }
  console.log('sink=' + target)
  if (!target) { await fail('无法创建文件'); return }

  const opts: MediaRecorderOptions = {
    videoBitsPerSecond: bitrateBps,
    audioBitsPerSecond: 128_000
  }
  if (mime) opts.mimeType = mime

  let rec: MediaRecorder
  try {
    rec = new MediaRecorder(out, opts)
  } catch (e) {
    await fail('编码器不可用：' + (e as Error).message)
    return
  }
  recorder = rec

  chunkChain = Promise.resolve()
  rec.ondataavailable = (e) => {
    const data = e.data
    if (!data || !data.size) return
    console.log('chunk ' + data.size)
    chunkChain = chunkChain.then(async () => {
      const buf = new Uint8Array(await data.arrayBuffer())
      window.api.recChunk(buf)
    }).catch(() => undefined)
  }
  rec.onstop = () => { void finalize() }
  rec.onerror = () => { void fail('录制中断') }

  try {
    rec.start(500)
  } catch (e) {
    await fail('无法启动录制：' + (e as Error).message)
    return
  }

  console.log('rec started')
  startedAt = Date.now()
  pausedTotal = 0
  pausedAt = 0
  const tag = sh >= 2000 ? '4K' : sh >= 1400 ? '1440p' : sh >= 1000 ? '1080p' : sh >= 700 ? '720p' : sh + 'p'
  elMeta.textContent = tag + ' · ' + fpsNow + 'f'
  elMeta.title = sw + 'x' + sh + ' · ' + fpsNow + 'fps'
  elTime.title = '已录制时长 · ' + sw + 'x' + sh + ' · ' + fpsNow + 'fps'
  elPause.classList.remove('playing')
  elPause.title = '暂停（' + hkText('pause') + '）'
  setState('recording')
  toast('开始录制')

  if (timerTick !== undefined) window.clearInterval(timerTick)
  timerTick = window.setInterval(() => {
    if (state !== 'recording') return
    const now = Date.now()
    const elapsed = now - startedAt - pausedTotal - (pausedAt ? now - pausedAt : 0)
    elTime.textContent = fmt(elapsed)
    const mb = ((bitrateBps + 128_000) / 8) * (elapsed / 1000) / 1024 / 1024
    elEst.textContent = mb.toFixed(1) + ' MB'
    updateMiniLabel()
  }, 200)

  const buf = new Uint8Array(analyser ? analyser.fftSize : 512)
  if (timerMeter !== undefined) window.clearInterval(timerMeter)
  timerMeter = window.setInterval(() => {
    if (!analyser) return
    analyser.getByteTimeDomainData(buf)
    let peak = 0
    for (let i = 0; i < buf.length; i++) {
      const v = Math.abs(buf[i] - 128) / 128
      if (v > peak) peak = v
    }
    const level = Math.min(1, peak * 2.2)
    elMeterFill.style.transform = 'scaleX(' + level.toFixed(3) + ')'
  }, 60)
}

/* ---------------- 收尾 ---------------- */

async function finalize(): Promise<void> {
  setState('saving')
  elDot.classList.remove('paused')
  teardownGraph()
  recorder = null

  // 等所有分片投递完（IPC 按序处理，recEnd 一定在最后一块之后）
  try { await chunkChain } catch { /* ignore */ }
  await new Promise((r) => window.setTimeout(r, 150))

  let res: { file: string; bytes: number; copied: boolean; short?: boolean } | null = null
  try {
    res = await window.api.recEnd()
  } catch { /* ignore */ }

  if (!res || !res.file) {
    toast(res?.short ? '录制时间太短，没有保存' : '保存失败')
    setState('idle')
    void refreshConfig()
    return
  }

  lastFile = res.file
  const name = res.file.split('\\').pop() || res.file
  elDoneText.textContent = name + '  ' + humanSize(res.bytes) + (res.copied ? '  (已复制)' : '')
  setState('done')
  void refreshConfig()
}

function stopRecording(): void {
  if (recorder && recorder.state !== 'inactive') {
    try { recorder.stop() } catch { void fail('停止失败') }
  } else {
    setState('idle')
  }
}

/** 暂停 / 继续：按钮和 pause 热键走同一条路径 */
function togglePause(): void {
  if (!recorder) return
  if (recorder.state === 'recording') {
    recorder.pause()
    pausedAt = Date.now()
    elDot.classList.add('paused')
    elPause.classList.add('playing')
    elPause.title = '继续（' + hkText('pause') + '）'
    toast('已暂停')
  } else if (recorder.state === 'paused') {
    recorder.resume()
    if (pausedAt) { pausedTotal += Date.now() - pausedAt; pausedAt = 0 }
    elDot.classList.remove('paused')
    elPause.classList.remove('playing')
    elPause.title = '暂停（' + hkText('pause') + '）'
    toast('继续录制')
  }
}

/** 回到待录状态：清掉上一轮的计时、电平、残留轨道 */
function toIdle(): void {
  teardownGraph()
  recorder = null
  elDot.classList.remove('paused')
  elTime.textContent = '00:00'
  elEst.textContent = '0 MB'
  elMeterFill.style.transform = 'scaleX(0)'
  setState('idle')
  void refreshConfig()
}

/* ---------------- 事件 ---------------- */

elBtnPick.addEventListener('click', () => { void window.api.openSelector() })
elBtnFull.addEventListener('click', () => { void window.api.startFullscreen() })
elBtnLast.addEventListener('click', async () => {
  const ok = await window.api.startLast()
  if (!ok) toast('上次区域所在的显示器已断开')
})
elBtnDir.addEventListener('click', () => { void window.api.openDir() })
elBtnSet.addEventListener('click', () => { void window.api.openSettings() })
// 录制中点「×」不直接退，主进程会先弹确认卡片；没在录就直接退
elBtnQuit.addEventListener('click', () => { void window.api.quit() })
elSysIdle.addEventListener('click', () => { void toggleSys() })
elSysRec.addEventListener('click', () => { toast('系统声音要在开始录制前设置') })
// 「–」= 最小化到托盘（窗口整个收起，托盘单击可恢复）
elBtnMin.addEventListener('click', () => { void window.api.hide() })
// 缩成 148×30 的小条：窗口仍在屏上、录制不中断，只留指示灯 + 状态文字 + 展开按钮
elBtnCollapse.addEventListener('click', () => { void window.api.setMini(true) })
elBtnExpand.addEventListener('click', () => { void window.api.setMini(false) })
window.api.onMini((on) => {
  document.body.dataset.mini = on ? '1' : '0'
  updateMiniLabel()
})
elStop.addEventListener('click', stopRecording)
// 再录：先回到初始控制条，由用户自己选框选 / 全屏 / 上次
elBtnAgain.addEventListener('click', () => { toIdle() })
elBtnOpen.addEventListener('click', () => {
  if (lastFile) void window.api.reveal(lastFile)
  else void window.api.openDir()
})

elPause.addEventListener('click', () => { togglePause() })

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (state === 'recording') { e.preventDefault(); stopRecording() }
  else if (state === 'done') { e.preventDefault(); void window.api.hide() }
})

window.api.onStart((payload: StartPayload) => {
  // 「正在录哪儿」：哪块屏 + 整屏还是多大一块，主进程随 rec:start 一起算好
  if (payload.target) {
    elTarget.textContent = payload.target.text
    elTarget.title = payload.target.title
    miniTarget = payload.target.short || ''
  }
  void startFlow(payload.rect, payload.cfg)
})
window.api.onFlash((msg: string) => { toast(msg) })
window.api.onConfigChanged(() => { void refreshConfig() })
window.api.onStop(() => { stopRecording() })
// 确认卡片里选了「丢弃并退出」：主进程已删掉半截文件，这里只停采集，绝不能再发 rec:end
window.api.onDiscard(() => {
  if (recorder) {
    try { recorder.onstop = null; recorder.stop() } catch { /* 已经停了 */ }
  }
  stopAllTracks()
  recorder = null
  teardownGraph()
})
window.api.onTogglePause(() => {
  if (state === 'recording') togglePause()
})

void refreshConfig()
