import { open } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'

/**
 * 把 MediaRecorder 产出的分片 mp4（fMP4）重封装成普通 mp4。
 *
 * 分片 mp4 的 moov 里 stbl 是空的，样本全在 moof 里，Windows Media Player / 剪映
 * 这类走标准 MP4 索引的软件会读不到时长，播到结尾还会报错。Shell 的
 * System.Media.Duration 能被补长的 mvhd 骗过去，但播放器不会。
 *
 * 做法：把每个 moof 里的样本元信息抽出来，重建完整的 stbl（stts/stsc/stsz/stco），
 * 再把 mdat 的数据按原顺序搬到新的连续 mdat 里。不重新编码，画质无损，只是重写文件。
 */

interface Box { type: string; off: number; size: number; header: number }

function parse(buf: Buffer, start: number, end: number): Box[] {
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
    } else if (size === 0) size = end - o
    if (size < header || o + size > end) break
    out.push({ type, off: o, size, header })
    o += size
  }
  return out
}

async function readAt(fh: FileHandle, len: number, pos: number): Promise<Buffer> {
  const b = Buffer.alloc(len)
  const r = await fh.read(b, 0, len, pos)
  return r.bytesRead === len ? b : b.subarray(0, r.bytesRead)
}

const b32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }
const b64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.round(n))); return b }

function mkbox(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  return Buffer.concat([b32(body.length + 8), Buffer.from(type, 'latin1'), body])
}

function full(type: string, version: number, flags: number, ...parts: Buffer[]): Buffer {
  const head = Buffer.alloc(4)
  head[0] = version
  head.writeUIntBE(flags, 1, 3)
  return mkbox(type, head, ...parts)
}

interface Sample { off: number; size: number; dur: number }
interface TrackInfo {
  id: number
  samples: Sample[]
  timescale: number
  // 从原 moov 抄来的部件
  tkhd: Buffer
  mdhd: Buffer
  hdlr: Buffer
  mhd: Buffer
  dinf: Buffer
  stsd: Buffer
  edts: Buffer | null
}

export async function remuxToPlainMp4(src: string): Promise<{ sec: number } | null> {
  let fh: FileHandle | null = null
  try {
    fh = await open(src, 'r+')
    const total = (await fh.stat()).size
    if (total < 2048) return null

    // ---- 1) 扫顶层，拿 ftyp / moov / moof ----
    let pos = 0
    let ftypBytes: Buffer | null = null
    let moov: Box | null = null
    const moofs: Box[] = []
    while (pos + 8 <= total) {
      const h = await readAt(fh, 16, pos)
      if (h.length < 8) break
      let size = h.readUInt32BE(0)
      const type = h.toString('latin1', 4, 8)
      let header = 8
      if (size === 1) { if (h.length < 16) break; size = Number(h.readBigUInt64BE(8)); header = 16 }
      else if (size === 0) size = total - pos
      if (size < header) break
      if (type === 'ftyp') ftypBytes = await readAt(fh, size, pos)
      else if (type === 'moov') moov = { type, off: pos, size, header }
      else if (type === 'moof') moofs.push({ type, off: pos, size, header })
      pos += size
    }
    if (!ftypBytes || !moov || moofs.length === 0) return null

    // ---- 2) 收集样本 ----
    const tracks = new Map<number, Sample[]>()
    for (const m of moofs) {
      const mb = await readAt(fh, m.size, m.off)
      if (mb.length < m.size) continue
      for (const traf of parse(mb, m.header, m.size).filter((b) => b.type === 'traf')) {
        const kids = parse(mb, traf.off + traf.header, traf.off + traf.size)
        const tfhd = kids.find((b) => b.type === 'tfhd')
        if (!tfhd) continue
        const trackId = mb.readUInt32BE(tfhd.off + 12)
        const arr = tracks.get(trackId) ?? []
        tracks.set(trackId, arr)
        for (const trun of kids.filter((b) => b.type === 'trun')) {
          const flags = mb.readUInt32BE(trun.off + 8) & 0xffffff
          const count = mb.readUInt32BE(trun.off + 12)
          let p = trun.off + 16
          let dataOff = m.off
          if (flags & 0x1) { dataOff = m.off + mb.readInt32BE(p); p += 4 }
          if (flags & 0x4) p += 4
          for (let i = 0; i < count; i++) {
            let dur = 0, size = 0
            if (flags & 0x100) { dur = mb.readUInt32BE(p); p += 4 }
            if (flags & 0x200) { size = mb.readUInt32BE(p); p += 4 }
            if (flags & 0x400) p += 4
            if (flags & 0x800) p += 4
            if (size > 0) arr.push({ off: dataOff, size, dur })
            dataOff += size
          }
        }
      }
    }
    if (tracks.size === 0) return null

    // ---- 3) 把每轨的样本按原文件顺序合并成尽可能少的 chunk（连续区间直接整块搬） ----
    interface Chunk { trackId: number; off: number; size: number; count: number }
    const chunks: Chunk[] = []
    const chunkedByTrack = new Map<number, number[]>()  // trackId -> chunk 索引
    for (const [id, samples] of tracks) {
      samples.sort((a, b) => a.off - b.off)
      let i = 0
      while (i < samples.length) {
        const start = samples[i].off
        const size = samples[i].size
        let end = start + size
        let count = 1
        let j = i + 1
        while (j < samples.length && samples[j].off === end) {
          end += samples[j].size
          count++
          j++
        }
        const idx = chunks.length
        chunks.push({ trackId: id, off: start, size: end - start, count })
        const list = chunkedByTrack.get(id) ?? []
        list.push(idx)
        chunkedByTrack.set(id, list)
        i = j
      }
    }

    // ---- 4) 读 moov 各部件 ----
    const mo = await readAt(fh, moov.size, moov.off)
    if (mo.length < moov.size) return null
    const moovKids = parse(mo, moov.header, moov.size)
    const mvhdBox = moovKids.find((b) => b.type === 'mvhd')
    if (!mvhdBox) return null
    const mvhd = Buffer.from(mo.subarray(mvhdBox.off, mvhdBox.off + mvhdBox.size))

    const trakBoxes = moovKids.filter((b) => b.type === 'trak')
    const infos: TrackInfo[] = []
    for (const trak of trakBoxes) {
      const kids = parse(mo, trak.off + trak.header, trak.off + trak.size)
      const tkhd = kids.find((b) => b.type === 'tkhd')
      const mdia = kids.find((b) => b.type === 'mdia')
      const edts = kids.find((b) => b.type === 'edts')
      if (!tkhd || !mdia) continue
      const mk = parse(mo, mdia.off + mdia.header, mdia.off + mdia.size)
      const mdhd = mk.find((b) => b.type === 'mdhd')
      const hdlr = mk.find((b) => b.type === 'hdlr')
      const minf = mk.find((b) => b.type === 'minf')
      if (!mdhd || !hdlr || !minf) continue
      const nk = parse(mo, minf.off + minf.header, minf.off + minf.size)
      const mhd = nk.find((b) => b.type === 'vmhd' || b.type === 'smhd')
      const dinf = nk.find((b) => b.type === 'dinf')
      const stbl = nk.find((b) => b.type === 'stbl')
      if (!mhd || !dinf || !stbl) continue
      const stsd = parse(mo, stbl.off + stbl.header, stbl.off + stbl.size).find((b) => b.type === 'stsd')
      if (!stsd) continue
      const tkhdB = Buffer.from(mo.subarray(tkhd.off, tkhd.off + tkhd.size))
      // tkhd: size(4)+type(4)+ver/flags(4) 之后是 creation/modification；v0 的 track_ID 在 20，v1 在 28
      const trackId = tkhdB.readUInt32BE(tkhdB[8] === 1 ? 28 : 20)
      const mdhdB = Buffer.from(mo.subarray(mdhd.off, mdhd.off + mdhd.size))
      const ts = mdhdB[8] === 1 ? mdhdB.readUInt32BE(8 + 12 + 4 + 4) : mdhdB.readUInt32BE(8 + 8 + 4)
      infos.push({
        id: trackId,
        samples: tracks.get(trackId) ?? [],
        timescale: ts,
        tkhd: tkhdB,
        mdhd: mdhdB,
        hdlr: Buffer.from(mo.subarray(hdlr.off, hdlr.off + hdlr.size)),
        mhd: Buffer.from(mo.subarray(mhd.off, mhd.off + mhd.size)),
        dinf: Buffer.from(mo.subarray(dinf.off, dinf.off + dinf.size)),
        stsd: Buffer.from(mo.subarray(stsd.off, stsd.off + stsd.size)),
        edts: edts ? Buffer.from(mo.subarray(edts.off, edts.off + edts.size)) : null
      })
    }
    if (infos.length === 0) return null

    // ---- 5) 预算每轨时长 ----
    let maxSec = 0
    for (const t of infos) {
      const ticks = t.samples.reduce((a, s) => a + s.dur, 0)
      const sec = t.timescale ? ticks / t.timescale : 0
      if (sec > maxSec) maxSec = sec
    }
    if (!(maxSec > 0)) return null

    // ---- 6) 组装 moov（stco 依赖 mdat 起始位置，先估一次再定） ----
    const buildMoov = (): Buffer => {
      const mv = Buffer.from(mvhd)
      const mvV1 = mv[8] === 1
      const mvTs = mvV1 ? mv.readUInt32BE(28) : mv.readUInt32BE(20)
      if (mvV1) mv.writeBigUInt64BE(BigInt(Math.round(maxSec * mvTs)), 32)
      else mv.writeUInt32BE(Math.round(maxSec * mvTs), 24)
      // next_track_ID 指向下一个可用轨道号，MediaRecorder 把它写成了 0
      mv.writeUInt32BE(infos.length + 1, mvV1 ? 116 : 108)

      const trakBufs: Buffer[] = []
      for (const t of infos) {
        const tk = Buffer.from(t.tkhd)
        const ticks = t.samples.reduce((a, s) => a + s.dur, 0)
        // tkhd.duration 的单位是 movie timescale（mvhd 的），不是本轨的 timescale。
        // 之前直接把轨道 ticks 写进去，播放器算出来是 264 秒，进度条直接摆烂成 00:00。
        const tkDur = mvTs && t.timescale ? Math.round((ticks / t.timescale) * mvTs) : Math.round(maxSec * mvTs)
        if (tk[8] === 1) tk.writeBigUInt64BE(BigInt(tkDur), 36)
        else tk.writeUInt32BE(tkDur, 28)

        const md = Buffer.from(t.mdhd)
        if (md[8] === 1) md.writeBigUInt64BE(BigInt(ticks), 32)
        else md.writeUInt32BE(ticks, 24)

        // stts：相同 duration 连续合并
        const runs: { count: number; dur: number }[] = []
        for (const s of t.samples) {
          const last = runs[runs.length - 1]
          if (last && last.dur === s.dur) last.count++
          else runs.push({ count: 1, dur: s.dur })
        }
        const stts = full('stts', 0, 0, b32(runs.length), ...runs.map((r) => Buffer.concat([b32(r.count), b32(r.dur)])))
        const stsz = full('stsz', 0, 0, b32(0), b32(t.samples.length), ...t.samples.map((s) => b32(s.size)))

        // stsc：每个 chunk 记一条（chunk 数很少，因为连续样本已经合并）
        const myChunks = (chunkedByTrack.get(t.id) ?? []).map((i) => chunks[i])
        const stscEntries = myChunks.map((c, i) => Buffer.concat([b32(i + 1), b32(c.count), b32(1)]))
        const stsc = full('stsc', 0, 0, b32(myChunks.length), ...stscEntries)

        // stco / co64
        // 样本原地不动，所以 stco 直接用原文件里的绝对偏移
        const offsets: number[] = []
        for (const c of chunks) if (c.trackId === t.id) offsets.push(c.off)
        const need64 = offsets.some((v) => v > 0xffffffff)
        const stco = need64
          ? full('co64', 0, 0, b32(offsets.length), ...offsets.map((v) => b64(v)))
          : full('stco', 0, 0, b32(offsets.length), ...offsets.map((v) => b32(v)))

        const stbl = mkbox('stbl', t.stsd, stts, stsc, stsz, stco)
        const minf = mkbox('minf', t.mhd, t.dinf, stbl)
        const mdia = mkbox('mdia', md, t.hdlr, minf)
        trakBufs.push(t.edts ? mkbox('trak', tk, t.edts, mdia) : mkbox('trak', tk, mdia))
      }
      return mkbox('moov', mv, ...trakBufs)
    }

    const newMoov = buildMoov()

    // ---- 7) 原地改造，不搬数据 ----
    // 旧 moov 和每个 moof 只用改 4 字节 type 变成 free box，样本数据原地不动，
    // 所以 stco 里记的绝对偏移依然有效；新 moov 直接追加到文件尾部。
    // mp4 允许 moov 排在 mdat 之后，播放器扫完 free/mdat 就能读到它。
    // 这样几 GB 的录像也只是改几十个字节 + 追加十几 KB，不用复制整份文件。
    const freeTag = Buffer.from('free', 'latin1')
    await fh.write(freeTag, 0, 4, moov.off + 4)
    for (const m of moofs) await fh.write(freeTag, 0, 4, m.off + 4)
    await fh.write(newMoov, 0, newMoov.length, total)
    await fh.close()
    fh = null
    return { sec: maxSec }
  } catch {
    if (fh) { try { await fh.close() } catch { /* ignore */ } }
    return null
  }
}
