# serialhub.ps1 - single owner of one COM port.
# Holds the port open, appends every received byte to <Dir>\live.log,
# and executes command files dropped into <Dir>\queue\*.cmd.
# Usage: powershell -NoProfile -WindowStyle Hidden -File C:\Users\Public\serialhub.ps1 -Com COM5 （COM 号为示例，本机实测值，调用时以实际枚举为准）
param(
  [string]$Com = 'COM5',   # 示例端口（本机实测），运行时按实际枚举传入
  [int]$Baud = 115200,
  [string]$Dir = (Join-Path $env:PUBLIC 'uartlog'),
  [int]$RotateMB = 16,
  [switch]$NoMarker
)

$ErrorActionPreference = 'Continue'
$enc = [Text.Encoding]::GetEncoding('iso-8859-1')
$null = New-Item -ItemType Directory -Force -Path $Dir
$q = Join-Path $Dir 'queue'
$null = New-Item -ItemType Directory -Force -Path $q
$log = Join-Path $Dir 'live.log'
$statusFile = Join-Path $Dir 'status.txt'
$pidFile = Join-Path $Dir 'hub.pid'
Set-Content -Path $pidFile -Value $PID -Encoding ascii

$script:fs = [IO.FileStream]::new($log, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
$script:total = 0
$script:lastRx = Get-Date
$script:marker = -not $NoMarker
$script:last = "`n"


function Write-Raw([string]$s) {
  if ($null -eq $script:fs) { return }
  $b = $script:enc.GetBytes($s)
  if ($b.Length -gt 0) { $script:fs.Write($b, 0, $b.Length); $script:fs.Flush() }
  $script:last = $s.Substring($s.Length - 1)
}

function Write-Status([bool]$isOpen) {
  try {
    $o = if ($isOpen) { '1' } else { '0' }
    $body = "pid=$PID`ncom=$Com`nbaud=$Baud`nopen=$o`nbytes=$($script:total)`nlastrx=$($script:lastRx.ToString('HH:mm:ss'))`nnow=$((Get-Date).ToString('HH:mm:ss'))`nlog=$log"
    [IO.File]::WriteAllText($statusFile, $body, [Text.Encoding]::ASCII)
  } catch {}
}

function Write-Marker([string]$msg) {
  if ($script:marker) {
    $prefix = if ($script:last -eq "`n" -or $script:last -eq '') { '' } else { "`r`n" }
    Write-Raw ($prefix + ("[hub {0}] {1}`r`n" -f (Get-Date -Format 'HH:mm:ss'), $msg))
  }
}

Write-Marker "serialhub start pid=$PID port=$Com baud=$Baud"

$port = $null
$lastStatus = [DateTime]::MinValue
$rotateBytes = [int64]$RotateMB * 1MB

while ($true) {
  # --- (re)open port ---
  if ($null -eq $port -or -not $port.IsOpen) {
    try {
      $port = New-Object System.IO.Ports.SerialPort $Com, $Baud, 'None', 8, 'One'
      $port.Encoding = $enc
      $port.ReadTimeout = 200
      $port.DtrEnable = $false
      $port.RtsEnable = $false
      $port.Open()
      Write-Marker "opened $Com $Baud 8N1"
    } catch {
      if ($null -ne $port) { try { $port.Dispose() } catch {} }
      $port = $null
      Write-Marker ("open failed: " + $_.Exception.Message + " (retry 3s)")
      $script:total = 0
      Write-Status $false
      Start-Sleep -Seconds 3
      continue
    }
  }

  # --- read ---
  try {
    $s = $port.ReadExisting()
    if ($s) {
      Write-Raw $s
      $script:total += $s.Length
      $script:lastRx = Get-Date
    }
  } catch {
    Write-Marker ("read error: " + $_.Exception.Message)
    try { $port.Close() } catch {}
    $port = $null
  }

  # --- queued commands ---
  try {
    foreach ($f in [IO.Directory]::GetFiles($q, '*.cmd')) {
      $txt = ''
      try { $txt = [IO.File]::ReadAllText($f, $enc) } catch { Start-Sleep -Milliseconds 30; continue }
      try { Remove-Item -LiteralPath $f -Force } catch {}
      foreach ($line in ($txt -split "`r?`n")) {
        if ($line -eq '') { continue }
        if ($null -eq $port -or -not $port.IsOpen) { Write-Marker "drop (port closed): $line"; continue }
        try {
          Write-Marker ">>> $line"
          $port.Write("$line`r`n")
        } catch {
          Write-Marker ("write error: " + $_.Exception.Message)
        }
      }
    }
  } catch {}

  # --- rotate ---
  try {
    if ($script:fs.Length -gt $rotateBytes) {
      $script:fs.Flush(); $script:fs.Dispose()
      $old = Join-Path $Dir 'live.1.log'
      if (Test-Path $old) { Remove-Item $old -Force }
      Move-Item -LiteralPath $log -Destination $old -Force
      $script:fs = [IO.FileStream]::new($log, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
    }
  } catch {}

  # --- status heartbeat ---
  if (((Get-Date) - $lastStatus).TotalSeconds -ge 2) {
    $lastStatus = Get-Date
    Write-Status ($null -ne $port -and $port.IsOpen)
  }

  Start-Sleep -Milliseconds 40
}
