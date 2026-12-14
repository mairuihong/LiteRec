const fs = require('fs')
const path = require('path')

/** 精简体积：
 *  - locales 只留中文和英文，其它 53 个 .pak 删掉（约省 39MB）
 *  - LICENSES.chromium.html 是 Chromium 的许可证全文，19.4MB 纯文本，不参与运行。
 *    删掉它能让单文件包少解压 19MB，许可证文本在 README 里给一个链接即可。
 */
exports.default = async function afterPack(context) {
  const dir = path.join(context.appOutDir, 'locales')
  let saved = 0
  if (fs.existsSync(dir)) {
    const keep = new Set(['zh-CN.pak', 'en-US.pak'])
    for (const f of fs.readdirSync(dir)) {
      if (keep.has(f)) continue
      const p = path.join(dir, f)
      try {
        saved += fs.statSync(p).size
        fs.rmSync(p, { force: true })
      } catch (e) {
        /* ignore */
      }
    }
    console.log('  - trimmed locales: ' + Math.round(saved / 1048576) + 'MB')
  }

  const lic = path.join(context.appOutDir, 'LICENSES.chromium.html')
  try {
    if (fs.existsSync(lic)) {
      const size = fs.statSync(lic).size
      fs.rmSync(lic, { force: true })
      console.log('  - dropped LICENSES.chromium.html: ' + Math.round(size / 1048576) + 'MB')
    }
  } catch (e) {
    /* ignore */
  }
}
