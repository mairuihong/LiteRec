param([string]$Exe, [int]$Runs = 3, [string]$Tag = 'x')
$ErrorActionPreference = 'Continue'
$exePath = (Resolve-Path $Exe).Path
$traceDir = Join-Path $env:TEMP 'LiteRec-launcher'
$trace = Join-Path $traceDir 'boot-trace.log'
function ParseHms([string]$s) { return [TimeSpan]::Parse($s) }

for ($i = 1; $i -le $Runs; $i++) {
  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
  if (Test-Path $trace) { Remove-Item $trace -Force -ErrorAction SilentlyContinue }
  $before = @{}
  Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | ForEach-Object { $before[$_.FullName] = 1 }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exePath
  $psi.Arguments = '--lr-boot-trace --lr-debug --lr-keep-runtime'
  $psi.UseShellExecute = $false
  $null = [System.Diagnostics.Process]::Start($psi)

  $dbg = $null
  $deadline = (Get-Date).AddSeconds(35)
  while ((Get-Date) -lt $deadline) {
    $dirs = Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | Where-Object { -not $before.ContainsKey($_.FullName) }
    foreach ($d in $dirs) {
      $f = Get-ChildItem $d.FullName -Recurse -Filter 'literec-debug.log' -File -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($f) {
        $hits = Select-String -Path $f.FullName -Pattern 'recorder ready-to-show' -ErrorAction SilentlyContinue
        if ($hits) { $dbg = $f.FullName; break }
      }
    }
    if ($dbg) { break }
    Start-Sleep -Milliseconds 40
  }
  Start-Sleep -Milliseconds 200

  $tSpawnLocal = $null
  if (Test-Path $trace) {
    $line = Select-String -Path $trace -Pattern 'electron spawned' | Select-Object -First 1
    if ($line -and $line.Line -match '^(\d\d:\d\d:\d\d\.\d\d\d)') { $tSpawnLocal = ParseHms $Matches[1] }
  }
  $tReady = $null; $tShown = $null
  if ($dbg) {
    $l1 = Select-String -Path $dbg -Pattern 'app ready' | Select-Object -First 1
    if ($l1 -and $l1.Line -match '^(\d\d:\d\d:\d\d\.\d\d\d)') { $tReady = ParseHms $Matches[1] }
    $l2 = Select-String -Path $dbg -Pattern 'recorder ready-to-show' | Select-Object -First 1
    if ($l2 -and $l2.Line -match '^(\d\d:\d\d:\d\d\.\d\d\d)') { $tShown = ParseHms $Matches[1] }
  }
  $spawnToReady = ''
  $readyToShown = ''
  $spawnToShown = ''
  if ($tSpawnLocal -and $tReady) { $spawnToReady = [math]::Round((($tReady + [TimeSpan]::FromHours(8)) - $tSpawnLocal).TotalMilliseconds) }
  if ($tReady -and $tShown) { $readyToShown = [math]::Round(($tShown - $tReady).TotalMilliseconds) }
  if ($tSpawnLocal -and $tShown) { $spawnToShown = [math]::Round((($tShown + [TimeSpan]::FromHours(8)) - $tSpawnLocal).TotalMilliseconds) }
  [pscustomobject]@{ run=$i; spawnToReady=$spawnToReady; readyToShown=$readyToShown; spawnToShown=$spawnToShown } | Format-Table -AutoSize | Out-String

  Get-Process LiteRec -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
}
"TAG=$Tag done"
Get-ChildItem $env:TEMP -Directory -Filter 'LiteRec-app-*' -ErrorAction SilentlyContinue | ForEach-Object {
  try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop } catch {}
}
