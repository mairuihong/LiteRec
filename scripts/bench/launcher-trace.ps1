param([string]$Exe, [int]$Runs = 4, [string]$Tag = 'x')
$ErrorActionPreference = 'Continue'
$exePath = (Resolve-Path $Exe).Path
$traceDir = Join-Path $env:TEMP 'LiteRec-launcher'
$trace = Join-Path $traceDir 'boot-trace.log'
$rows = @()
for ($i = 1; $i -le $Runs; $i++) {
  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
  if (Test-Path $trace) { Remove-Item $trace -Force -ErrorAction SilentlyContinue }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exePath
  $psi.Arguments = '--lr-boot-trace --lr-keep-runtime'
  $psi.UseShellExecute = $false
  $null = [System.Diagnostics.Process]::Start($psi)
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path $trace) {
      $c = Get-Content $trace -Raw -ErrorAction SilentlyContinue
      if ($c -match 'electron spawned') { break }
    }
    Start-Sleep -Milliseconds 40
  }
  Start-Sleep -Milliseconds 300
  $txt = ''
  if (Test-Path $trace) { $txt = Get-Content $trace -Raw -ErrorAction SilentlyContinue }
  $paint = ''
  $spawn = ''
  if ($txt -match '\+(\d+)ms splash first paint') { $paint = $Matches[1] }
  if ($txt -match '\+(\d+)ms electron spawned') { $spawn = $Matches[1] }
  $rows += [pscustomobject]@{ run=$i; firstPaintMs=$paint; spawnedMs=$spawn }
  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
}
"TAG=$Tag EXE=$(Split-Path $exePath -Leaf)"
$rows | Format-Table -AutoSize | Out-String
$v = $rows | Where-Object { $_.spawnedMs -ne '' } | ForEach-Object { [int]$_.spawnedMs }
if ($v.Count -gt 0) {
  $s = $v | Sort-Object
  "spawned median=$($s[[int]([math]::Floor($s.Count/2))])ms min=$($s[0])ms max=$($s[-1])ms"
}
Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | ForEach-Object {
  try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop } catch {}
}
