const { app, BrowserWindow, ipcMain, screen } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

function arg(k, d) {
  const a = process.argv.find((x) => x.startsWith('--' + k + '='))
  return a ? a.slice(k.length + 3) : d
}
const seconds = Number(arg('seconds', '12')) || 12
const outFile = arg('out', '')
const mode = arg('mode', 'medium')
const winW = Number(arg('w', '0')) || 0
const winH = Number(arg('h', '0')) || 0
const winX = Number(arg('x', '0')) || 0
const winY = Number(arg('y', '0')) || 0

app.setPath('userData', path.join(os.tmpdir(), 'lr-bench-' + process.pid))
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

let win = null
let stats = { frames: 0, fps: 0, elapsed: 0, mode, size: '', samples: [] }

ipcMain.on('bench-stats', (_e, s) => { stats = Object.assign(stats, s) })

app.whenReady().then(() => {
  const d = screen.getPrimaryDisplay()
  const b = d.bounds
  if (winW && winH) { b.x = winX; b.y = winY; b.width = winW; b.height = winH }
  stats.size = b.width + 'x' + b.height + '@' + d.scaleFactor
  win = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    show: false,
    skipTaskbar: true,
    backgroundColor: '#10141c',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false
    }
  })
  win.setBounds(b)
  win.loadFile(path.join(__dirname, 'index.html'), { query: { mode, seconds: String(seconds) } })
  win.once('ready-to-show', () => {
    win.show()
    win.setBounds(b)
    win.focus()
  })
  setTimeout(() => {
    try { if (outFile) fs.writeFileSync(outFile, JSON.stringify(stats, null, 2)) } catch {}
    app.exit(0)
  }, seconds * 1000)
})

app.on('window-all-closed', () => app.exit(0))
