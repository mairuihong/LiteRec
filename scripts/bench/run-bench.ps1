# 帧率/体积基准复现脚本
# 用法（在项目根）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\run-bench.ps1 -Mode medium -Fps 15,24,30
#   1080p：加 -Width 960 -Height 540（DIP，@scale2 = 1920x1080 物理）
param(
  [string]$Mode = 'medium',
  [int[]]$Fps = @(15, 24, 30),
  [int]$Seconds = 8,
  [int]$BitrateMbps = 8,
  [int]$Width = 0,
  [int]$Height = 0
)
$ErrorActionPreference = 'Stop'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$base = Join-Path $root '.cache-bench'
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
$outdir = Join-Path $base 'out'
New-Item -ItemType Directory -Force -Path $outdir | Out-Null

foreach ($fps in $Fps) {
  $cfg = Join-Path $base ("cfg-" + $Mode + $fps + ".json")
  $obj = [ordered]@{
    outDir = $outdir; fps = $fps; bitrateMbps = $BitrateMbps; countdownSec = 0
    autoCopy = $false; autoReveal = $false; hotkey = 'Ctrl+Alt+R'
    hotkeys = [ordered]@{ full = 'Ctrl+Alt+F'; pick = 'Ctrl+Alt+R'; last = 'Ctrl+Alt+B'; pause = 'Ctrl+Alt+M' }
    sysAudio = $false; lastRect = $null; barPos = 'top-center'; barCustom = $null
  }
  [System.IO.File]::WriteAllText($cfg, ($obj | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding($false)))

  $srcArgs = @(
    (Join-Path $PSScriptRoot 'content\main.js'), '--seconds=32', ("--mode=" + $Mode),
    ("--out=" + (Join-Path $base ("stats-" + $Mode + $fps + ".json")))
  )
  if ($Width -gt 0 -and $Height -gt 0) { $srcArgs += @("--w=$Width", "--h=$Height", "--x=0", "--y=0") }
  $src = Start-Process -FilePath $exe -ArgumentList $srcArgs -PassThru
  Start-Sleep -Milliseconds 2600
  $lrArgs = @(
    '.', '--lr-ignore-lock', ("--lr-config=" + $cfg), ("--lr-data-dir=" + (Join-Path $base ("data-" + $Mode + $fps))),
    ("--lr-auto-test=" + $Seconds), '--lr-debug'
  )
  if ($Width -gt 0 -and $Height -gt 0) { $lrArgs += "--lr-auto-rect=0,0,$Width,$Height" }
  $lr = Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList $lrArgs -PassThru
  $lr.WaitForExit(90000) | Out-Null
  Start-Sleep -Milliseconds 900
  if (-not $src.HasExited) { Stop-Process -Id $src.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
  $mp4 = Get-ChildItem $outdir -Filter *.mp4 | Sort-Object LastWriteTime | Select-Object -Last 1
  if ($mp4) {
    $dest = Join-Path $base ($Mode + '-' + $fps + '.mp4')
    Move-Item $mp4.FullName $dest -Force
    $info = node (Join-Path $PSScriptRoot 'mp4info.mjs') $dest
    Write-Output ("[" + $Mode + " " + $fps + "fps] " + $info)
  } else {
    Write-Output ("[" + $Mode + " " + $fps + "fps] NO FILE")
  }
  Start-Sleep -Milliseconds 900
}
