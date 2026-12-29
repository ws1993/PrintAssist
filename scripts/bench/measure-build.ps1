# Measure frontend build duration and output size, and the release exe size.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\measure-build.ps1
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression

$sw = [System.Diagnostics.Stopwatch]::StartNew()
npm run build | Out-Host
$sw.Stop()

$dist = Get-ChildItem -Recurse -File dist -ErrorAction SilentlyContinue
$totalBytes = ($dist | Measure-Object Length -Sum).Sum
$gzipBytes = 0
foreach ($file in $dist) {
  if ($file.Extension -in '.js', '.css', '.html') {
    $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
    $out = New-Object System.IO.MemoryStream
    $gzip = New-Object System.IO.Compression.GZipStream($out, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    try {
      $gzip.Write($bytes, 0, $bytes.Length)
    } finally {
      $gzip.Dispose()
    }
    $gzipBytes += $out.Length
    $out.Dispose()
  }
}

Write-Output "=== PrintAssist build benchmark ==="
Write-Output ("frontend build seconds : " + [math]::Round($sw.Elapsed.TotalSeconds, 1))
Write-Output ("dist total KB           : " + [math]::Round($totalBytes / 1KB, 1))
Write-Output ("dist gzip approx KB     : " + [math]::Round($gzipBytes / 1KB, 1))
$exe = "src-tauri\target\release\print-assist.exe"
if (Test-Path $exe) {
  Write-Output ("release exe MB          : " + [math]::Round((Get-Item $exe).Length / 1MB, 2))
}
