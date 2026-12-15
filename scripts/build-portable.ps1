# 一键打包：构建前端 → electron-builder 出 win-unpacked → 造 payload → csc 编出单文件 exe
# 用法: powershell -ExecutionPolicy Bypass -File scripts\build-portable.ps1 [-Version x.y.z]
#       不给 -Version 就用 package.json 里的 version（版本号只在这一处定义）
#       -Lean:$false 出小体积版（124MB，解压慢 1.4 秒）
param(
  [string]$Version = '',
  # $true: LiteRec.exe 不压缩存进 zip，解压 0.4s，单文件约 261MB
  # $false: 全量 deflate，单文件约 124MB，解压约 1.9s
  [bool]$Lean = $true
)

# 版本号单一来源：没显式传 -Version 就取 package.json，避免两处手工对齐
if ([string]::IsNullOrWhiteSpace($Version)) {
  $pkg = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $Version = $pkg.version
  if ([string]::IsNullOrWhiteSpace($Version)) { throw 'package.json 里没有 version，请显式传 -Version' }
}
Write-Host ('版本: ' + $Version)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  Write-Host '[1/5] electron-vite build'
  cmd /c "npx electron-vite build" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'electron-vite build 失败' }

  Write-Host '[2/5] electron-builder --dir'
  $env:ELECTRON_BUILDER_CACHE = Join-Path $root '.cache\builder'
  cmd /c "npx electron-builder --win --dir --config electron-builder.yml" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'electron-builder 失败' }

  # release\win-unpacked\resources\app.asar 会被上一轮残留进程锁住（EPERM），
  # 所以 electron-builder.yml 的 output 指向 release2，这里保持一致。
  $appDir = Join-Path $root 'release2\win-unpacked'
  if (-not (Test-Path (Join-Path $appDir 'LiteRec.exe'))) { throw 'win-unpacked 缺少 LiteRec.exe' }

  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem

  Write-Host '[3/5] 造 payload'
  $cacheDir = Join-Path $root '.cache'
  if (-not (Test-Path $cacheDir)) { New-Item -ItemType Directory -Path $cacheDir | Out-Null }
  $zip = Join-Path $cacheDir 'payload.zip'
  if (Test-Path $zip) { Remove-Item $zip -Force }
  if ($Lean) {
    # 手工逐文件 CreateEntry：LiteRec.exe 用 NoCompression（Deflate 压 215MB 要 1.9s，
    # 不压只需 0.4s 顺序写盘），其余小文件仍压缩。
    $zfs = [System.IO.File]::Open($zip, [System.IO.FileMode]::Create)
    $za = New-Object System.IO.Compression.ZipArchive($zfs, [System.IO.Compression.ZipArchiveMode]::Create)
    $base = (Resolve-Path $appDir).Path
    foreach ($f in (Get-ChildItem $appDir -Recurse -File)) {
      $rel = $f.FullName.Substring($base.Length + 1).Replace('\', '/')
      $lvl = [System.IO.Compression.CompressionLevel]::Optimal
      if ($f.Name -eq 'LiteRec.exe') { $lvl = [System.IO.Compression.CompressionLevel]::NoCompression }
      $entry = $za.CreateEntry($rel, $lvl)
      $es = $entry.Open()
      $srcFs = [System.IO.File]::OpenRead($f.FullName)
      try { $srcFs.CopyTo($es) } finally { $srcFs.Close(); $es.Close() }
    }
    $za.Dispose()
    $zfs.Close()
  } else {
    [System.IO.Compression.ZipFile]::CreateFromDirectory($appDir, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  }
  Write-Host ('      payload = ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB')

  Write-Host '[4/5] 准备源码（写入版本号）'
  $launcherSrc = Join-Path $root 'build\launcher\Launcher.cs'
  $gen = Join-Path $root '.cache\Launcher.gen.cs'
  $code = Get-Content $launcherSrc -Raw -Encoding UTF8
  $code = $code -replace 'private const string Version = "[^"]*";', ('private const string Version = "' + $Version + '";')
  [System.IO.File]::WriteAllText($gen, $code, (New-Object System.Text.UTF8Encoding($false)))

  Write-Host '[5/5] 编译单文件 exe'
  $fw = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
  $csc = Join-Path $fw 'csc.exe'
  $gz = 'C:\Windows\Microsoft.NET\assembly\GAC_MSIL'
  $ic = Join-Path $gz 'System.IO.Compression\v4.0_4.0.0.0__b77a5c561934e089\System.IO.Compression.dll'
  $icf = Join-Path $gz 'System.IO.Compression.FileSystem\v4.0_4.0.0.0__b77a5c561934e089\System.IO.Compression.FileSystem.dll'
  $ico = Join-Path $root 'build\icon.ico'
  if (-not (Test-Path $ico)) { cmd /c "node scripts\make-icons.mjs" | Out-Null }
  $out = Join-Path $root ('release\LiteRec-' + $Version + '.exe')
  if (Test-Path $out) { Remove-Item $out -Force }
  & $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 ('/out:' + $out) ('/resource:' + $zip + ',payload') ('/resource:' + $ico + ',appicon') ('/win32icon:' + $ico) ('/r:' + (Join-Path $fw 'System.dll')) ('/r:' + (Join-Path $fw 'System.Windows.Forms.dll')) ('/r:' + (Join-Path $fw 'System.Drawing.dll')) ('/r:' + $ic) ('/r:' + $icf) ('/win32manifest:' + (Join-Path $root 'build\launcher\app.manifest')) $gen
  if ($LASTEXITCODE -ne 0) { throw 'csc 编译失败' }

  Write-Host ''
  Write-Host ('完成: ' + $out)
  Write-Host ('体积: ' + [math]::Round((Get-Item $out).Length / 1MB, 1) + ' MB  (Lean=' + $Lean + ')')
} finally {
  Pop-Location
}
