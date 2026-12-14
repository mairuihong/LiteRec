import fs from 'node:fs'

const buf = fs.readFileSync(process.argv[2])
const fileSize = buf.length

function boxAt(off) {
  if (off + 8 > buf.length) return null
  let size = buf.readUInt32BE(off)
  const type = buf.toString('latin1', off + 4, off + 8)
  let hdr = 8
  if (size === 1) { size = Number(buf.readBigUInt64BE(off + 8)); hdr = 16 }
  else if (size === 0) size = buf.length - off
  if (size < hdr) return null
  return { type, start: off, body: off + hdr, end: off + size, size }
}

function children(off, end) {
  const out = []
  let p = off
  while (p + 8 <= end) {
    const b = boxAt(p)
    if (!b || b.end > end) break
    out.push(b)
    p = b.end
  }
  return out
}

const top = children(0, buf.length)
const moov = top.find((b) => b.type === 'moov')
const mdat = top.filter((b) => b.type === 'mdat').reduce((a, b) => a + b.size, 0)
if (!moov) { console.log(JSON.stringify({ error: 'no moov', fileSize, top: top.map((b) => b.type) })); process.exit(0) }

const mvhd = children(moov.body, moov.end).find((b) => b.type === 'mvhd')
let mvTimescale = 0, mvDuration = 0
if (mvhd) {
  const v = buf[mvhd.body]
  if (v === 1) {
    mvTimescale = buf.readUInt32BE(mvhd.body + 20)
    mvDuration = Number(buf.readBigUInt64BE(mvhd.body + 24))
  } else {
    mvTimescale = buf.readUInt32BE(mvhd.body + 12)
    mvDuration = buf.readUInt32BE(mvhd.body + 16)
  }
}

const traks = []
for (const trak of children(moov.body, moov.end).filter((b) => b.type === 'trak')) {
  const kids = children(trak.body, trak.end)
  const mdia = kids.find((b) => b.type === 'mdia')
  if (!mdia) continue
  const mkids = children(mdia.body, mdia.end)
  const hdlr = mkids.find((b) => b.type === 'hdlr')
  const kind = hdlr ? buf.toString('latin1', hdlr.body + 8, hdlr.body + 12) : '?'
  const mdhd = mkids.find((b) => b.type === 'mdhd')
  let ts = 0, dur = 0
  if (mdhd) {
    const v = buf[mdhd.body]
    if (v === 1) { ts = buf.readUInt32BE(mdhd.body + 20); dur = Number(buf.readBigUInt64BE(mdhd.body + 24)) }
    else { ts = buf.readUInt32BE(mdhd.body + 12); dur = buf.readUInt32BE(mdhd.body + 16) }
  }
  let frames = 0, sttsEntries = 0, uniformDelta = null
  const minf = mkids.find((b) => b.type === 'minf')
  if (minf) {
    const xkid = children(minf.body, minf.end).find((b) => b.type === 'stbl')
    if (xkid) {
      for (const b of children(xkid.body, xkid.end)) {
        if (b.type === 'stts') {
          const n = buf.readUInt32BE(b.body + 4)
          sttsEntries = n
          let delta = null, same = true
          for (let i = 0; i < n; i++) {
            const cnt = buf.readUInt32BE(b.body + 8 + i * 8)
            const d = buf.readUInt32BE(b.body + 12 + i * 8)
            frames += cnt
            if (delta === null) delta = d
            else if (d !== delta) same = false
          }
          if (same) uniformDelta = delta
        }
      }
    }
  }
  const durSec = ts ? dur / ts : 0
  traks.push({ kind, timescale: ts, durationTicks: dur, durationSec: +durSec.toFixed(3), samples: frames, uniformDelta, sttsEntries })
}

const v = traks.find((t) => t.kind === 'vide')
const a = traks.find((t) => t.kind === 'soun')
const durSec = v ? v.durationSec : (mvTimescale ? mvDuration / mvTimescale : 0)
console.log(JSON.stringify({
  file: process.argv[2].split(/[\\/]/).pop(),
  bytes: fileSize,
  mb: +(fileSize / 1048576).toFixed(3),
  durSec,
  avgMbps: durSec ? +(fileSize * 8 / durSec / 1e6).toFixed(3) : 0,
  videoSamples: v ? v.samples : 0,
  measuredFps: v && v.durationSec ? +(v.samples / v.durationSec).toFixed(2) : 0,
  videoDelta: v ? v.uniformDelta : null,
  videoTimescale: v ? v.timescale : null,
  audioSamples: a ? a.samples : 0,
  audioSec: a ? a.durationSec : 0,
  mdatBytes: mdat,
  boxes: top.map((b) => b.type)
}, null, 2))
