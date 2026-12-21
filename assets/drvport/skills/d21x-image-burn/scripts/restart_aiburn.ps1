# restart_aiburn.ps1 -- kill and relaunch AiBurn from its Desktop shortcut.
# ASCII only: PowerShell 5.1 parses a BOM-less .ps1 as ANSI.
#
# Why the shortcut and not the exe path: launching AiBurn.exe directly can leave
# it with unloaded UI resources (raw labels like USB_DEVICE / ART_BT), and the
# image parsed from AiBurn.ini never shows up. The Desktop shortcut always works.
#
# Usage from WSL:
#   wps -File 'C:\Users\Public\restart_aiburn.ps1'
param([int]$WaitSeconds = 12)

[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Continue'

Get-Process AiBurn -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3

$lnk = Join-Path $env:USERPROFILE 'Desktop\AiBurn.lnk'
if (-not (Test-Path $lnk)) {
    Write-Error "shortcut not found: $lnk"
    exit 2
}
Start-Process -FilePath $lnk
Start-Sleep -Seconds $WaitSeconds

Get-Process AiBurn -ErrorAction SilentlyContinue |
    Select-Object Id, StartTime, MainWindowTitle |
    Format-Table -Auto | Out-String
