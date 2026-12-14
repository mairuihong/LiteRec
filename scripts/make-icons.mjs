// 生成应用图标与托盘图标（纯 JS，无第三方依赖）
// 用法：node scripts/make-icons.mjs
// 产出：build/icon.ico（多尺寸，给 electron-builder）
//       src/main/tray-icon.ts（32x32 PNG base64，主进程直接用，不受 asar 路径影响）
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/* ---------------- PNG 编码 ---------------- */

const CRC = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (~c) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

function encodePng(w, h, rgba) {
  const stride = w * 4
  const raw = Buffer.alloc((stride + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/* ---------------- 形状 ---------------- */

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r
  const qy = Math.abs(py - cy) - hh + r
  const ox = Math.max(qx, 0)
  const oy = Math.max(qy, 0)
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(ox, oy) - r
}

function sdRing(px, py, cx, cy, r, halfWidth) {
  return Math.abs(Math.hypot(px - cx, py - cy) - r) - halfWidth
}

function cover(sd) {
  return Math.min(1, Math.max(0, 0.5 - sd))
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/* ---------------- 光栅化 ---------------- */

const SS = 4

/** spec(px, py, size) 返回 [r,g,b,a]，内部自行叠加为最终颜色 */
function raster(size, spec) {
  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let pr = 0, pg = 0, pb = 0, pa = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = spec(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS, size)
          const a = c[3]
          pr += c[0] * a
          pg += c[1] * a
          pb += c[2] * a
          pa += a
        }
      }
      const n = SS * SS
      const i = (y * size + x) * 4
      const a = pa / n
      out[i] = a > 0 ? Math.round(Math.min(255, (pr / n) / a)) : 0
      out[i + 1] = a > 0 ? Math.round(Math.min(255, (pg / n) / a)) : 0
      out[i + 2] = a > 0 ? Math.round(Math.min(255, (pb / n) / a)) : 0
      out[i + 3] = Math.round(Math.min(1, a) * 255)
    }
  }
  return out
}

/* ---------------- 应用图标 ---------------- */

/** 深色圆角底 + 白色快门环 + 红色录制点 */
function appSpec(px, py, size) {
  const s = size / 256
  const c = size / 2
  // 底色渐变：上浅下深
  const top = [42, 48, 62]
  const bot = [18, 20, 26]
  const base = mix(top, bot, Math.min(1, Math.max(0, py / size)))
  let r = 0, g = 0, b = 0, a = 0
  const dRect = sdRoundRect(px, py, c, c, c - 0.5, c - 0.5, 56 * s)
  const aRect = cover(dRect)
  if (aRect > 0) {
    r = base[0]; g = base[1]; b = base[2]; a = aRect
  }
  // 内侧一圈极淡的描边，让边缘在浅色背景上也有分界
  const dEdge = Math.abs(sdRoundRect(px, py, c, c, c - 0.5, c - 0.5, 56 * s)) - 1.2 * s
  const aEdge = cover(dEdge) * 0.35
  if (aEdge > 0.01) {
    r = r * (1 - aEdge) + 255 * aEdge
    g = g * (1 - aEdge) + 255 * aEdge
    b = b * (1 - aEdge) + 255 * aEdge
  }
  // 快门环
  const ringR = 86 * s
  const ringW = Math.max(1.2, 7 * s) / 2
  const aRing = cover(sdRing(px, py, c, c, ringR, ringW)) * 0.94
  if (aRing > 0.01) {
    r = r * (1 - aRing) + 92 * aRing
    g = g * (1 - aRing) + 148 * aRing
    b = b * (1 - aRing) + 246 * aRing
    a = Math.max(a, aRing)
  }
  // 红色录制点
  const dotR = 44 * s
  const dDot = Math.hypot(px - c, py - c) - dotR
  const aDot = cover(dDot)
  if (aDot > 0.01) {
    const dc = mix([255, 84, 72], [222, 38, 30], Math.min(1, Math.max(0, (py - (c - dotR)) / (dotR * 2))))
    r = r * (1 - aDot) + dc[0] * aDot
    g = g * (1 - aDot) + dc[1] * aDot
    b = b * (1 - aDot) + dc[2] * aDot
    a = Math.max(a, aDot)
  }
  return [r, g, b, a]
}

/* ---------------- 托盘图标 ---------------- */

/** 无底色，只画环与点：idle 灰环空心，录制中红环红心 */
function traySpec(recording) {
  return (px, py, size) => {
    const c = size / 2
    const ringR = size * 0.36
    const ringW = Math.max(1.3, size * 0.072) / 2
    let r = 0, g = 0, b = 0, a = 0
    const aRing = cover(sdRing(px, py, c, c, ringR, ringW))
    if (aRing > 0) {
      const col = recording ? [255, 68, 56] : [152, 162, 176]
      r = col[0]; g = col[1]; b = col[2]; a = aRing
    }
    const dotR = size * 0.155
    const aDot = recording ? cover(Math.hypot(px - c, py - c) - dotR) : 0
    if (aDot > 0) {
      r = 255; g = 68; b = 56; a = Math.max(a, aDot)
    }
    return [r, g, b, a]
  }
}

/* ---------------- ICO 容器 ---------------- */

function buildIco(entries) {
  const dir = Buffer.alloc(6 + entries.length * 16)
  dir.writeUInt16LE(0, 0)
  dir.writeUInt16LE(1, 2)
  dir.writeUInt16LE(entries.length, 4)
  let offset = dir.length
  const blobs = []
  entries.forEach((e, i) => {
    const o = 6 + i * 16
    dir[o] = e.size >= 256 ? 0 : e.size
    dir[o + 1] = e.size >= 256 ? 0 : e.size
    dir[o + 2] = 0
    dir[o + 3] = 0
    dir.writeUInt16LE(1, o + 4)
    dir.writeUInt16LE(32, o + 6)
    dir.writeUInt32LE(e.png.length, o + 8)
    dir.writeUInt32LE(offset, o + 12)
    offset += e.png.length
    blobs.push(e.png)
  })
  return Buffer.concat([dir, ...blobs])
}

/* ---------------- 输出 ---------------- */

const icoSizes = [16, 24, 32, 48, 64, 128, 256]
const icoEntries = icoSizes.map((size) => ({ size, png: encodePng(size, size, raster(size, appSpec)) }))
writeFileSync(join(ROOT, 'build', 'icon.ico'), buildIco(icoEntries))
console.log('build/icon.ico ' + icoEntries.reduce((n, e) => n + e.png.length, 0) + ' bytes, ' + icoSizes.join('/'))

// 预览用：把 256 尺寸单独存一份 PNG，方便肉眼确认效果
writeFileSync(join(ROOT, 'build', 'icon-preview.png'), icoEntries[icoEntries.length - 1].png)

const traySizes = [16, 32]
const tray = {}
for (const size of traySizes) {
  tray[size] = {
    idle: encodePng(size, size, raster(size, traySpec(false))),
    rec: encodePng(size, size, raster(size, traySpec(true)))
  }
}
writeFileSync(join(ROOT, 'build', 'tray-idle.png'), tray[32].idle)
writeFileSync(join(ROOT, 'build', 'tray-rec.png'), tray[32].rec)
// 预览用：托盘图标放大到 128
writeFileSync(join(ROOT, 'build', 'tray-preview.png'), encodePng(128, 128, raster(128, traySpec(false))))
writeFileSync(join(ROOT, 'build', 'tray-rec-preview.png'), encodePng(128, 128, raster(128, traySpec(true))))

const ts = [
  '// 由 scripts/make-icons.mjs 生成，勿手改',
  '// 16/32 两个尺寸的 PNG，内嵌 base64：打包进 asar 后照常可用，不依赖外部文件路径',
  '',
  "export const TRAY_IDLE_16 = '" + tray[16].idle.toString('base64') + "'",
  "export const TRAY_IDLE_32 = '" + tray[32].idle.toString('base64') + "'",
  "export const TRAY_REC_16 = '" + tray[16].rec.toString('base64') + "'",
  "export const TRAY_REC_32 = '" + tray[32].rec.toString('base64') + "'",
  ''].join('\n')
writeFileSync(join(ROOT, 'src', 'main', 'tray-icon.ts'), ts)
console.log('src/main/tray-icon.ts ' + ts.length + ' chars')
console.log('app icon preview: build/icon.ico')