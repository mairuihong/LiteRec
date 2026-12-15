import fs from 'node:fs'
import { join } from 'path'

let stream: fs.WriteStream | null = null
let currentPath = ''
let total = 0

function pad(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

export function isSinkOpen(): boolean {
  return stream !== null
}

/** 开一个追加流；返回最终文件路径。边录边写，内存占用恒定。 */
export function beginSink(dir: string, ext: string): string {
  abortSink()
  const d = new Date()
  // 文件名前缀固定 LiteRec-（0.7.4 起）；更早依次用过 QR-（<0.3.3）、LiteRec-（0.3.3–0.7.1）、LR-（0.7.2–0.7.3）
  const name = 'LiteRec-' +
    d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.' + ext
  const file = join(dir, name)
  stream = fs.createWriteStream(file, { flags: 'w' })
  currentPath = file
  total = 0
  return file
}

export function pushChunk(buf: Uint8Array): void {
  if (!stream) return
  const b = Buffer.from(buf)
  total += b.length
  stream.write(b)
}

export function endSink(): Promise<{ file: string; bytes: number }> {
  const s = stream
  const file = currentPath
  const bytes = total
  stream = null
  currentPath = ''
  total = 0
  if (!s) return Promise.resolve({ file: '', bytes: 0 })
  return new Promise((resolve) => {
    s.end(() => resolve({ file, bytes }))
  })
}

/** 放弃当前文件：关流并删掉半截产物 */
export function abortSink(): void {
  const s = stream
  const file = currentPath
  stream = null
  currentPath = ''
  total = 0
  if (!s) return
  try { s.end() } catch { /* ignore */ }
  if (file) {
    setTimeout(() => { try { fs.unlinkSync(file) } catch { /* ignore */ } }, 300)
  }
}
