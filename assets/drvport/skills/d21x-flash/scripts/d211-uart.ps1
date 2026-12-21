# ============================================================================
#  d211-uart.ps1 (SC-07) -- D211 board UART helper (Windows side, 115200 8N1).
#
#  Purpose: send a command to the board and capture the response, probe the
#  shell prompt with a bare CR, or passively capture the UART log. Run from
#  WSL via powershell.exe -File (auto-copied to C:\Users\Public by
#  d211-flash-auto.sh SC-05).
#
#  Usage (from WSL; <COMn> is the serial port, e.g. provided by the
#  SC-05 config/detection, not a fixed bench fact):
#    powershell.exe -NoProfile -ExecutionPolicy Bypass `
#        -File d211-uart.ps1 -Action send -Com <COMn> -Cmd aicupg `
#        -WaitSec 8 -Out C:\Users\Public\uart_tx.log
#    powershell.exe -NoProfile -ExecutionPolicy Bypass `
#        -File d211-uart.ps1 -Action probe -Com <COMn> -WaitSec 3 `
#        -Out C:\Users\Public\uart_boot.log
#    powershell.exe -NoProfile -ExecutionPolicy Bypass `
#        -File d211-uart.ps1 -Action capture -Com <COMn> -Sec 90 `
#        -Out C:\Users\Public\uart_capture.log
#
#  Actions:
#    send     send -Cmd + CR (the literal Cmd "ENTER" sends just a CR),
#             then poll ReadExisting for -WaitSec seconds; data goes to the
#             -Out file AND stdout.
#    probe    send a single CR and capture for -WaitSec seconds (shell
#             prompt probing; the caller greps the output for the prompt).
#    capture  passive capture for -Sec seconds (no bytes sent).
#
#  Output markers: TX SENT: <cmd> / OPEN FAIL: ... / IO ERROR: ... /
#                  RX OK: <n> bytes / RX EMPTY / DONE -> <file>
#  Exit codes: 0 ran (see markers for TX/RX status) / 2 port open failed /
#              4 usage error
#  ASCII only, no BOM, LF line endings (repo rule; pure ASCII parses fine
#  in Windows PowerShell 5.1 without BOM).
# ============================================================================
param(
    [string]$Action = "",
    [string]$Com = "",
    [string]$Cmd = "ENTER",
    [int]$WaitSec = 8,
    [int]$Sec = 90,
    [string]$Out = "C:\Users\Public\uart.log"
)

$ErrorActionPreference = "Stop"

if ($Action -ne "send" -and $Action -ne "probe" -and $Action -ne "capture") {
    Write-Output "USAGE ERROR: -Action must be send, probe or capture"
    exit 4
}
if ($Com -eq "") {
    Write-Output "USAGE ERROR: -Com is required (COMn form, from SC-05 config/detection)"
    exit 4
}

$port = $null
try   { $port = New-Object System.IO.Ports.SerialPort $Com,115200,None,8,One }
catch { Write-Output "OPEN FAIL: $Com : $($_.Exception.Message)"; exit 2 }
try   { $port.Open() }
catch { Write-Output "OPEN FAIL: $Com : $($_.Exception.Message)"; exit 2 }
$port.ReadTimeout = 200

$rxBytes = 0
try {
    switch ($Action) {
        "send" {
            if ($Cmd -ne "ENTER") {
                $port.Write($Cmd + "`r")
                Write-Output "TX SENT: $Cmd"
            } else {
                $port.Write("`r")
                Write-Output "TX SENT: <CR>"
            }
        }
        "probe" {
            $port.Write("`r")
            Write-Output "TX SENT: <CR>"
        }
        "capture" {
            Write-Output "CAPTURE $Com 115200 8N1 -> $Out ($Sec s)"
        }
    }

    $writer = New-Object System.IO.StreamWriter($Out, $false)
    $secs = $WaitSec
    if ($Action -eq "capture") { $secs = $Sec }
    $deadline = (Get-Date).AddSeconds($secs)
    while ((Get-Date) -lt $deadline) {
        try {
            $data = $port.ReadExisting()
        } catch [TimeoutException] { $data = "" }
        if ($data.Length -gt 0) {
            $rxBytes += $data.Length
            $writer.Write($data)
            $writer.Flush()
            Write-Host -NoNewline $data
        }
        Start-Sleep -Milliseconds 100
    }
    $writer.Close()
} catch {
    Write-Output "IO ERROR: $($_.Exception.Message)"
} finally {
    if ($port) { $port.Close() }
}

Write-Output ""
if ($Action -eq "capture") {
    Write-Output "DONE -> $Out"
} elseif ($rxBytes -gt 0) {
    Write-Output "RX OK: $rxBytes bytes"
} else {
    Write-Output "RX EMPTY"
}
