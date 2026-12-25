# ============================================================================
#  aiburn-uia.ps1 (SC-06) -- AiBurn GUI automation helper (UIA + real mouse).
#
#  Purpose: drive the running AiBurn window from WSL (auto-copied to
#  C:\Users\Public by d211-flash-auto.sh SC-05):
#    reload  invoke the browse button (leftmost of the small buttons, width
#            <= 45px, right of the image-path edit) -> wait for
#            ImgHistoryDialog -> REAL double-click (mouse_event) on the
#            history item whose full Windows path matches -Name (exact, case-insensitive).
#            SelectionItem.Select and SetFocus+Enter do NOT work here;
#            do not replace the real double-click. Coordinates come from
#            BoundingRectangle at run time (window-move safe). AiBurn then
#            re-parses the image and closes the dialog; the caller must
#            verify the new Parse line in the AiBurn log.
#    start   invoke the Start button (Chinese name built from Unicode code
#            points so this file stays pure ASCII). The caller must verify
#            the burn start via the log line "Start burn online".
#
#  Usage:
#    powershell.exe -NoProfile -ExecutionPolicy Bypass `
#        -File aiburn-uia.ps1 -Action reload -Name C:\Users\Public\d211db_v3_nand.img
#    powershell.exe -NoProfile -ExecutionPolicy Bypass `
#        -File aiburn-uia.ps1 -Action start
#
#  Output markers: RELOAD OK: <item> / RELOAD FAIL: <reason> /
#                  START OK / START DISABLED / START FAIL: <reason>
#  Exit codes: 0 success / 1 target (button or history item) not found /
#              2 history dialog did not open / 3 start button disabled /
#              4 usage error / 1 AiBurn process not running (uncaught)
#  ASCII only, no BOM, LF line endings (repo rule; pure ASCII parses fine
#  in Windows PowerShell 5.1 without BOM).
# ============================================================================
param(
    [string]$Action = "",
    [string]$Name = ""
)

[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class M {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  public const uint LEFTDOWN = 2, LEFTUP = 4;
}
"@

if ($Action -ne "reload" -and $Action -ne "start") {
    Write-Output "USAGE ERROR: -Action must be reload or start"
    exit 4
}
if ($Action -eq "reload" -and $Name -eq "") {
    Write-Output "USAGE ERROR: reload requires -Name <full Windows image path>"
    exit 4
}

# Duplicate/hidden AiBurn instances (e.g. a headless WMI launch) make $p an array;
# pick the newest instance that actually owns a window.
$p = Get-Process AiBurn -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $p) { Write-Output "NO WINDOW"; exit 5 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)

if ($Action -eq "start") {
    $kids = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $startName = [string][char]0x5F00 + [char]0x59CB
    foreach ($k in $kids) {
        if ($k.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $k.Current.Name -eq $startName) {
            if (-not $k.Current.IsEnabled) { Write-Output "START DISABLED"; exit 3 }
            $k.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
            Write-Output "START OK"
            exit 0
        }
    }
    Write-Output "START FAIL: button not found"
    exit 1
}

# --- reload: 1. find the two small buttons right of the image-path Edit;
# invoke the leftmost (the Start button is much wider and excluded by <= 45px)
$kids = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$btns = @()
foreach ($k in $kids) {
    if ($k.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
        $r = $k.Current.BoundingRectangle
        if ($r.Height -gt 0 -and $r.Width -gt 0 -and $r.Width -le 45) { $btns += $k }
    }
}
$sorted = $btns | Sort-Object { $_.Current.BoundingRectangle.X }
if ($sorted.Count -lt 1) { Write-Output "RELOAD FAIL: no small button found"; exit 2 }
$browse = $sorted[0]
$browse.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

# --- reload: 2. wait for ImgHistoryDialog
$hist = $null
for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Milliseconds 300
    $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($w in $wins) { if ($w.Current.ClassName -eq 'ImgHistoryDialog') { $hist = $w; break } }
    if ($hist) { break }
}
if (-not $hist) { Write-Output "RELOAD FAIL: ImgHistoryDialog did not open"; exit 2 }

# --- reload: 3. double-click the matching history item (real mouse events)
# -Name is a full Windows image path (e.g. C:\Users\Public\<img>.img). Match history items
# case-insensitively by tail-anchored exact path; never double-click the first bare prefix hit.
$items = $hist.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$target = $null
$tail = $null
$tailPattern = [regex]::Escape($Name) + '$'
foreach ($k in $items) {
    if ($k.Current.ControlType -ne [System.Windows.Automation.ControlType]::ListItem) { continue }
    if ($k.Current.Name -eq $Name) { $target = $k; break }                          # exact full-path hit (case-insensitive)
    if ($null -eq $tail -and $k.Current.Name -match $tailPattern) { $tail = $k }    # tail-anchored fallback (case-insensitive)
}
if ($null -eq $target) { $target = $tail }
if ($null -eq $target) { Write-Output ("RELOAD FAIL: no exact-path item matches '" + $Name + "' (burn it once manually first)"); exit 1 }
$r = $target.Current.BoundingRectangle
$cx = [int]($r.X + $r.Width/2); $cy = [int]($r.Y + $r.Height/2)
[M]::SetCursorPos($cx, $cy) | Out-Null
Start-Sleep -Milliseconds 200
[M]::mouse_event([M]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
[M]::mouse_event([M]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 120
[M]::mouse_event([M]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
[M]::mouse_event([M]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
Write-Output ("RELOAD OK: " + $target.Current.Name)
exit 0
