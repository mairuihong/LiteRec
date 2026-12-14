param(
  [int]$Seconds = 90,
  [int]$ClaimMs = 400,
  [string]$Title = 'FAKE GAME',
  # 默认模拟「自己也置顶」的游戏（最恶劣情况）；加 -NotTopMost 则是普通全屏窗口
  [switch]$NotTopMost
)

# Impersonates a fullscreen game: borderless, covers the primary screen, always-on-top,
# and re-asserts its own z-order every $ClaimMs ms the way real games do when they
# switch scenes. Used to test whether the LiteRec bar can keep itself above such a window.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
'@

# 覆盖整个虚拟桌面（多屏都铺满），否则控制条落在副屏时两者永远不重叠，测不出来
$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
$f = New-Object System.Windows.Forms.Form
$f.Text = $Title
$f.FormBorderStyle = 'None'
$f.StartPosition = 'Manual'
$f.Bounds = $screen
$f.BackColor = [System.Drawing.Color]::FromArgb(28, 30, 36)
$f.TopMost = (-not $NotTopMost)
$f.ShowInTaskbar = $false

$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = "$Title  (fake fullscreen)"
$lbl.ForeColor = [System.Drawing.Color]::White
$lbl.Font = New-Object System.Drawing.Font('Segoe UI', 30, [System.Drawing.FontStyle]::Bold)
$lbl.AutoSize = $true
$lbl.Location = New-Object System.Drawing.Point(80, 220)
$f.Controls.Add($lbl)

$script:claim = $null
$script:kill = $null

$f.Add_Shown({
  if (-not $NotTopMost) {
    # HWND_TOPMOST = -1, SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE = 0x13
    $script:claim = New-Object System.Windows.Forms.Timer
    $script:claim.Interval = $ClaimMs
    $script:claim.Add_Tick({ [W32]::SetWindowPos($f.Handle, [IntPtr](-1), 0, 0, 0, 0, 0x13) | Out-Null })
    $script:claim.Start()
  }

  $script:deadline = (Get-Date).AddSeconds($Seconds)
  $script:kill = New-Object System.Windows.Forms.Timer
  $script:kill.Interval = 500
  $script:kill.Add_Tick({ if ((Get-Date) -gt $script:deadline) { $f.Close() } })
  $script:kill.Start()

  Write-Output ("fake-fullscreen ready hwnd=" + $f.Handle + " claim=" + $ClaimMs + "ms seconds=" + $Seconds)
})

[System.Windows.Forms.Application]::Run($f)
Write-Output 'fake-fullscreen exit'
