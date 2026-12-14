import fs from 'node:fs'
const buf = fs.readFileSync(process.argv[2])
function boxAt(off) {
  let size = buf.readUInt32BE(off)
  const type = buf.toString('latin1', off + 4, off + 8)
  let hdr = 8
  if (size === 1) { size = Number(buf.readBigUInt64BE(off + 8)); hdr = 16 }
  else if (size === 0) size = buf.length - off
  if (size < hdr) return null
  return { type, body: off + hdr, end: off + size, size }
}
function children(off, end) {
  const out = []
  let p = off
  while (p + 8 <= end) { const b = boxAt(p); if (!b || b.end > end) break; out.push(b); p = b.end }
  return out
}
function child(list, type) { return list.find((b) => b.type === type) }
function kids(b) { return children(b.body, b.end) }

const top = children(0, buf.length)
const moov = child(top, 'moov')
for (const trak of kids(moov).filter((b) => b.type === 'trak')) {
  const mdia = child(kids(trak), 'mdia'); if (!mdia) continue
  const mk = kids(mdia)
  const hdlr = child(mk, 'hdlr')
  const kind = hdlr ? buf.toString('latin1', hdlr.body + 8, hdlr.body + 12) : '?'
  if (kind !== 'vide') continue
  const mdhd = child(mk, 'mdhd')
  const v = buf[mdhd.body]
  const ts = v === 1 ? buf.readUInt32BE(mdhd.body + 20) : buf.readUInt32BE(mdhd.body + 12)
  const dur = v === 1 ? Number(buf.readBigUInt64BE(mdhd.body + 24)) : buf.readUInt32BE(mdhd.body + 16)
  const minf = child(mk, 'minf')
  const stbl = child(kids(minf), 'stbl')
  const stts = child(kids(stbl), 'stts')
  const n = buf.readUInt32BE(stts.body + 4)
  const rows = []
  let total = 0
  for (let i = 0; i < n; i++) {
    const c = buf.readUInt32BE(stts.body + 8 + i * 8)
    const d = buf.readUInt32BE(stts.body + 12 + i * 8)
    rows.push({ count: c, deltaMs: +(d / ts * 1000).toFixed(2), fps: +(ts / d).toFixed(2) })
    total += c
  }
  console.log(JSON.stringify({
    file: process.argv[2].split(/[\\/]/).pop(),
    timescale: ts, durationSec: +(dur / ts).toFixed(3), samples: total, sttsEntries: n,
    buckets: rows.sort((a, b) => b.count - a.count).slice(0, 10)
  }))
}
