# Measure PrintAssist startup time and idle memory.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\bench\measure-startup.ps1 [-Exe <path>] [-Runs 10]
param(
  [string]$Exe = "src-tauri\target\release\print-assist.exe",
  [int]$Runs = 10,
  [int]$SettleSeconds = 2
)

$ErrorActionPreference = "Stop"
$exePath = (Resolve-Path $Exe).Path

function Measure-OneRun {
  param([string]$Path, [int]$Settle)
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $Path -PassThru
  $readyMs = $null
  for ($i = 0; $i -lt 600; $i++) {
    Start-Sleep -Milliseconds 50
    $p.Refresh()
    if ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle) {
      $readyMs = [int]$sw.ElapsedMilliseconds
      break
    }
  }
  Start-Sleep -Seconds $Settle
  $p.Refresh()
  $result = [pscustomobject]@{
    ReadyMs   = $readyMs
    WorkingMB = [math]::Round($p.WorkingSet64 / 1MB, 1)
    PrivateMB = [math]::Round($p.PrivateMemorySize64 / 1MB, 1)
  }
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
  return $result
}

$rows = @()
for ($r = 1; $r -le $Runs; $r++) {
  $row = Measure-OneRun -Path $exePath -Settle $SettleSeconds
  $row | Add-Member -NotePropertyName Run -NotePropertyValue $r
  $rows += $row
}

function Get-Median {
  param([double[]]$Values)
  $sorted = $Values | Sort-Object
  $mid = [int][math]::Floor($sorted.Count / 2)
  if ($sorted.Count % 2 -eq 1) { return $sorted[$mid] }
  return [math]::Round(($sorted[$mid - 1] + $sorted[$mid]) / 2, 1)
}

$ready = @($rows | ForEach-Object { $_.ReadyMs } | Where-Object { $_ -ne $null })
$ws = @($rows | ForEach-Object { $_.WorkingMB })
$priv = @($rows | ForEach-Object { $_.PrivateMB })

Write-Output "=== PrintAssist startup benchmark ==="
Write-Output ("exe: " + $exePath)
$rows | Format-Table Run, ReadyMs, WorkingMB, PrivateMB -AutoSize | Out-String | Write-Output
Write-Output ("ready first run (cold) ms: " + $ready[0])
Write-Output ("ready median all runs ms : " + (Get-Median -Values $ready))
Write-Output ("ready median warm runs ms: " + (Get-Median -Values ($ready | Select-Object -Skip 1)))
Write-Output ("working set median MB    : " + (Get-Median -Values $ws))
Write-Output ("private bytes median MB  : " + (Get-Median -Values $priv))
