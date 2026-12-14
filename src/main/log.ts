/**
 * 调试日志。
 *
 * 桌面软件不该在用户机器上留日志文件：默认全关，只有显式加 --lr-debug 或
 * LR_DEBUG=1 才写。位置是运行时临时目录（进程退出即删），所以即使开了调试，
 * 用完电脑上也不会留下痕迹。
 */
import { mkdirSync, appendFileSync, writeFileSync } from 'fs'
import { join } from 'path'

let enabled = false
let rootDir = ''
let bootInited = false
let debugInited = false

/** 必须在任何日志调用之前、由主进程完成初始化 */
export function configureLog(on: boolean, dir: string): void {
  enabled = on
  rootDir = dir
  if (on) { try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ } }
}

export function logEnabled(): boolean { return enabled }

/** 数据根目录：受限环境（用户目录不可写）下用 --lr-data-dir= 或 LR_DATA_DIR 指到别处 */
export function dataRoot(): string {
  const env = process.env['LR_DATA_DIR']
  if (env) return env
  const arg = process.argv.find((a) => a.startsWith('--lr-data-dir='))
  return arg ? arg.slice('--lr-data-dir='.length) : ''
}

function stamp(): string { return new Date().toISOString().slice(11, 23) }

export function bootLog(msg: string): void {
  if (!enabled || !rootDir) return
  try {
    const p = join(rootDir, 'literec-boot.log')
    if (!bootInited) { writeFileSync(p, ''); bootInited = true }
    appendFileSync(p, stamp() + ' ' + msg + '\n')
  } catch { /* ignore */ }
}

export function debug(msg: string): void {
  if (!enabled || !rootDir) return
  try {
    const p = join(rootDir, 'literec-debug.log')
    if (!debugInited) { writeFileSync(p, '=== ' + new Date().toISOString() + ' ===\n'); debugInited = true }
    appendFileSync(p, stamp() + ' ' + msg + '\n')
  } catch { /* 日志失败不影响主流程 */ }
}

export function debugFile(): string { return join(rootDir, 'literec-debug.log') }