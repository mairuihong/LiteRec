import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'

/**
 * MediaRecorder 的 mp4 输出是分片 mp4（fragmented mp4）：moov 里的 mvhd.duration 被写成 0，
 * tkhd/mdhd.duration 只记录了第一个分片的长度，真实时长散落在每个 moof 里。
 * 结果是播放器、资源管理器属性、「发送到手机」等场景读到的时长是空的或者错得离谱。
 *
 * 这里在录制结束后原地把这些字段补对：不重新编码、不改文件大小，只改几个字节。
 * 某一步对不上就安静返回 null，绝不因为修时长把录好的文件搞坏。
 */

interface Box {
  type: string
  off: number
  size: number
  header: number
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'edts', 'dinf'])

function boxesIn(buf: Buffer, start: number, end: number): Box[] {
  const out: Box[] = []
  let o = start
  while (o + 8 <= end) {
    let size = buf.readUInt32BE(o)
    const type = buf.toString('latin1', o + 4, o + 8)
    let header = 8
    if (size === 1) {
      if (o + 16 > end) break
      size = Number(buf.readBigUInt64BE(o + 8))
      header = 16
    } else if (size === 0) {
      size = end - o
    }
    if (size < header || o + size > end) break
    out.push({ type, off: o, size, header })
    o += size
  }
  return out
}

function findAll(buf: Buffer, start: number, end: number, type: string, acc: Box[] = []): Box[] {
  for (const b of boxesIn(buf, start, end)) {
    if (b.type === type) acc.push(b)
    if (CONTAINERS.has(b.type)) findAll(buf, b.off + b.header, b.off + b.size, type, acc)
  }
  return acc
}

function mdhdTimescale(buf: Buffer, mdhd: Box): number {
  const v = buf[mdhd.off + 8]
  return v === 1 ? buf.readUInt32BE(mdhd.off + 28) : buf.readUInt32BE(mdhd.off + 20)
}

/** 从 moof 里累加出每一条轨道真正的结束时间（单位：该轨的 mdhd timescale 刻度） */
function trackEndTimes(buf: Buffer): Map<number, number> {
  const ends = new Map<number, number>()
  for (const moof of findAll(buf, 0, buf.length, 'moof')) {
    const kids = boxesIn(buf, moof.off + moof.header, moof.off + moof.size)
    for (const traf of kids.filter((b) => b.type === 'traf')) {
      const tk = boxesIn(buf, traf.off + traf.header, traf.off + traf.size)
      const tfhd = tk.find((b) => b.type === 'tfhd')
      if (!tfhd) continue
      const trackId = buf.readUInt32BE(tfhd.off + 12)
      let end = ends.get(trackId) ?? 0

      const tfdt = tk.find((b) => b.type === 'tfdt')
      if (tfdt) {
        end = buf[tfdt.off + 8] === 1 ? Number(buf.readBigUInt64BE(tfdt.off + 12)) : buf.readUInt32BE(tfdt.off + 12)
      }
      for (const trun of tk.filter((b) => b.type === 'trun')) {
        const flags = buf.readUInt32BE(trun.off + 8) & 0xffffff
        const count = buf.readUInt32BE(trun.off + 12)
        let p = trun.off + 16
        if (flags & 0x1) p += 4 // data-offset
        if (flags & 0x4) p += 4 // first-sample-flags
        if (flags & 0x100) {
          // 每个样本自带时长
          for (let i = 0; i < count; i++) {
            end += buf.readUInt32BE(p)
            p += 4
            if (flags & 0x200) p += 4
            if (flags & 0x400) p += 4
            if (flags & 0x800) p += 4
          }
        }
      }
      if (end > (ends.get(trackId) ?? 0)) ends.set(trackId, end)
    }
  }
  return ends
}

function writeBigOrSmall(buf: Buffer, off: number, isV1: boolean, value: number): void {
  if (isV1) buf.writeBigUInt64BE(BigInt(Math.max(0, Math.round(value))), off)
  else buf.writeUInt32BE(Math.max(0, Math.min(0xffffffff, Math.round(value))), off)
}

async function readAt(fh: FileHandle, len: number, pos: number): Promise<Buffer> {
  const b = Buffer.alloc(len)
  const r = await fh.read(b, 0, len, pos)
  return r.bytesRead === len ? b : b.subarray(0, r.bytesRead)
}

export async function fixMp4Duration(file: string): Promise<{ sec: number } | null> {
  let fh: FileHandle | null = null
  try {
    fh = await open(file, 'r+')
    const total = (await fh.stat()).size
    if (total < 1024) return null

    // 1) 走一遍顶层 box，拿到 moov 与所有 moof 的位置（mdat 直接跳过，不读数据）
    let pos = 0
    let moov: Box | null = null
    const moofs: Box[] = []
    while (pos + 8 <= total) {
      const h = await readAt(fh, 16, pos)
      if (h.length < 8) break
      let size = h.readUInt32BE(0)
      const type = h.toString('latin1', 4, 8)
      let header = 8
      if (size === 1) {
        if (h.length < 16) break
        size = Number(h.readBigUInt64BE(8))
        header = 16
      } else if (size === 0) {
        size = total - pos
      }
      if (size < header) break
      if (type === 'moov') moov = { type, off: pos, size, header }
      else if (type === 'moof') moofs.push({ type, off: pos, size, header })
      pos += size
    }
    if (!moov || moofs.length === 0) return null

    // 2) moov 一般在文件开头，几十 KB 以内，整块读进来改
    const mo = await readAt(fh, moov.size, moov.off)
    if (mo.length < moov.size) return null

    const mdhdArr = findAll(mo, moov.header, moov.size, 'mdhd')
    const tkhdArr = findAll(mo, moov.header, moov.size, 'tkhd')
    const mvhdArr = findAll(mo, moov.header, moov.size, 'mvhd')
    if (!mvhdArr.length || !mdhdArr.length) return null

    // 3) 逐片读 moof 算真实时长
    const ends = new Map<number, number>()
    for (const m of moofs) {
      const mb = await readAt(fh, m.size, m.off)
      if (mb.length < m.size) continue
      for (const [id, e] of trackEndTimes(mb)) {
        if (e > (ends.get(id) ?? 0)) ends.set(id, e)
      }
    }
    if (ends.size === 0) return null

    let maxSec = 0
    const trackSec = new Map<number, number>()
    for (const [id, ticks] of ends) {
      const ts = mdhdArr[id - 1] ? mdhdTimescale(mo, mdhdArr[id - 1]) : 0
      if (!ts) continue
      const sec = ticks / ts
      trackSec.set(id, sec)
      if (sec > maxSec) maxSec = sec
    }
    if (!(maxSec > 0)) return null

    // 4) 回填：mvhd 总时长 + 每条轨的 tkhd/mdhd
    for (const mv of mvhdArr) {
      const v1 = mo[mv.off + 8] === 1
      const ts = v1 ? mo.readUInt32BE(mv.off + 20) : mo.readUInt32BE(mv.off + 12)
      // v1: creation(8)+modification(8)+timescale(4) 在 12/20/28；duration 在 32
      // v0: creation(4)+modification(4)+timescale(4) 在 12/16/20；duration 在 24
      const mvTs = v1 ? mo.readUInt32BE(mv.off + 28) : mo.readUInt32BE(mv.off + 20)
      const durOff = v1 ? mv.off + 32 : mv.off + 24
      writeBigOrSmall(mo, durOff, v1, maxSec * (mvTs || ts || 1000))
    }

    tkhdArr.forEach((tk, i) => {
      const v1 = mo[tk.off + 8] === 1
      const md = mdhdArr[i]
      if (!md) return
      const ts = mdhdTimescale(mo, md)
      const durOff = v1 ? tk.off + 36 : tk.off + 28
      writeBigOrSmall(mo, durOff, v1, maxSec * ts)
    })

    mdhdArr.forEach((md) => {
      const v1 = mo[md.off + 8] === 1
      const ts = mdhdTimescale(mo, md)
      const durOff = v1 ? md.off + 32 : md.off + 24
      writeBigOrSmall(mo, durOff, v1, maxSec * ts)
    })

    await fh.write(mo, 0, mo.length, moov.off)
    return { sec: maxSec }
  } catch {
    return null
  } finally {
    if (fh) { try { await fh.close() } catch { /* ignore */ } }
  }
}
