param([int]$Limit = 80)
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Z2 {
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int L, T, R, B; }
}
'@
$h = [Z2]::GetTopWindow([IntPtr]::Zero)
$i = 0
while ($h -ne [IntPtr]::Zero -and $i -lt $Limit) {
  $sb = New-Object System.Text.StringBuilder 256
  [Z2]::GetWindowText($h, $sb, 256) | Out-Null
  $cls = New-Object System.Text.StringBuilder 256
  [Z2]::GetClassName($h, $cls, 256) | Out-Null
  $ex = [Z2]::GetWindowLong($h, -20)
  $procId = 0
  [Z2]::GetWindowThreadProcessId($h, [ref]$procId) | Out-Null
  $pname = '?'
  try { $pname = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
  $vis = [Z2]::IsWindowVisible($h)
  $r = New-Object Z2+RECT
  [Z2]::GetWindowRect($h, [ref]$r) | Out-Null
  if ($pname -match 'electron|powershell' -or $sb.Length -gt 0) {
    $flag = if ($ex -band 8) { 'TOPMOST' } else { '-' }
    $v = if ($vis) { 'vis' } else { 'hid' }
    Write-Output (('{0,3} {1,-8} {2,-4} {3,-11} {4,-24} {5,5}x{6,-5} at {7},{8}  {9}' -f $i, $flag, $v, $pname, $cls.ToString(), ($r.R-$r.L), ($r.B-$r.T), $r.L, $r.T, $sb.ToString()))
  }
  $h = [Z2]::GetWindow($h, 2)
  $i++
}
