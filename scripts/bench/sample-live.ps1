param([int]$N = 6, [int]$X = 2280, [int]$Y = 12, [int]$W = 414, [int]$H = 38, [int]$SleepMs = 430)
# Sample the bar's on-screen box repeatedly over the virtual desktop.
# Bar physical rect is 572..988 x 10..50 on the primary monitor; the virtual desktop
# starts at -1707, so those become 2279..2695 here.
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
for ($i = 1; $i -le $N; $i++) {
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $hits = 0; $tot = 0
  for ($yy = $Y; $yy -lt ($Y + $H); $yy += 2) {
    for ($xx = $X; $xx -lt ($X + $W); $xx += 2) {
      $c = $bmp.GetPixel($xx, $yy); $tot++
      if ([Math]::Abs($c.R - 28) -gt 16 -or [Math]::Abs($c.G - 30) -gt 16 -or [Math]::Abs($c.B - 36) -gt 16) { $hits++ }
    }
  }
  $g.Dispose(); $bmp.Dispose()
  Write-Output ('sample ' + $i + ' barVisible=' + [Math]::Round(100.0 * $hits / $tot, 1) + '%')
  Start-Sleep -Milliseconds $SleepMs
}
