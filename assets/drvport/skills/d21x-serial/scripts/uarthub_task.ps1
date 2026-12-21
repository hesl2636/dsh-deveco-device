# uarthub_task.ps1 - run serialhub.ps1 as a Windows Scheduled Task.
# Why: a hub started from a WSL shell lives inside that shell's systemd unit and
# dies when the shell is killed. A scheduled task belongs to Windows and survives.
# usage: powershell -File uarthub_task.ps1 -Action run|end [-Com COM5] [-Baud 115200] （COM 号为示例，本机实测，以实际枚举为准）
param(
  [string]$Action = 'run',
  [string]$Com = 'COM5',   # 示例端口（本机实测），运行时按实际枚举传入
  [int]$Baud = 115200
)
$tn = 'ArtInChipUartHub'
$tr = '"' + $env:SystemRoot + '\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $env:PUBLIC + '\serialhub.ps1" -Com ' + $Com + ' -Baud ' + $Baud

switch ($Action) {
  'run' {
    & schtasks.exe /Create /F /TN $tn /SC ONCE /ST 23:59 /TR $tr /RL LIMITED | Out-Null
    & schtasks.exe /Run /TN $tn | Out-Null
    'task-run'
  }
  'end' {
    & schtasks.exe /End /TN $tn | Out-Null
    'task-end'
  }
  'query' {
    & schtasks.exe /Query /TN $tn /FO LIST 2>&1 | Out-String
  }
  default { "unknown action: $Action" }
}
