param([string]$Exe, [int]$Runs = 3, [string]$Tag = 'x')
# Measures end-to-end cold start: Process.Start -> renderer first frame (debug log timestamp).
$ErrorActionPreference = 'Continue'
$exePath = (Resolve-Path $Exe).Path
$rows = @()
for ($i = 1; $i -le $Runs; $i++) {
  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 400
  $before = @{}
  Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | ForEach-Object { $before[$_.FullName] = 1 }

  $t0 = [DateTime]::UtcNow
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exePath
  $psi.Arguments = '--lr-debug --lr-keep-runtime'
  $psi.UseShellExecute = $false
  $p = [System.Diagnostics.Process]::Start($psi)

  $log = $null
  $frameLine = $null
  $deadline = (Get-Date).AddSeconds(45)
  while ((Get-Date) -lt $deadline) {
    $dirs = Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | Where-Object { -not $before.ContainsKey($_.FullName) }
    foreach ($d in $dirs) {
      $f = Get-ChildItem $d.FullName -Recurse -Filter 'literec-debug.log' -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($f) {
        $hits = Select-String -Path $f.FullName -Pattern '(\[boot\] frame1|recorder ready-to-show)' -ErrorAction SilentlyContinue
        if ($hits) { $log = $f.FullName; $frameLine = $hits[0].Line; break }
      }
    }
    if ($frameLine) { break }
    Start-Sleep -Milliseconds 40
  }

  if ($frameLine) {
    $stamp = $frameLine.Substring(0,12)
    $lt = [DateTime]::ParseExact($stamp, 'HH:mm:ss.fff', $null)
    $elapsed = ($lt - $t0).TotalMilliseconds
    $perf = ''
    if ($frameLine -match 't=(\d+)') { $perf = $Matches[1] }
    $kind = 'frame1'
    if ($frameLine -match 'ready-to-show') { $kind = 'readyToShow' }
    $rows += [pscustomobject]@{ run=$i; endToEndMs=[math]::Round($elapsed); inPagePerfMs=$perf; marker=$kind; ok=$true }
  } else {
    $rows += [pscustomobject]@{ run=$i; endToEndMs=-1; inPagePerfMs=''; ok=$false }
  }

  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 700
}
$ok = $rows | Where-Object { $_.ok }
"TAG=$Tag EXE=$(Split-Path $exePath -Leaf) runs=$Runs"
$rows | Format-Table -AutoSize | Out-String
if ($ok.Count -gt 0) {
  $sorted = $ok.endToEndMs | Sort-Object
  "median=$($sorted[[int]([math]::Floor($sorted.Count/2))])ms min=$($sorted[0])ms max=$($sorted[-1])ms"
}
# cleanup temp dirs created by this run
Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | ForEach-Object {
  try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop } catch {}
}
