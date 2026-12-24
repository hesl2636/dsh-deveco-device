# Restart DeepSeek Harness Desktop so it loads the current plugin build.
# Run this from a regular PowerShell window (NOT from inside a DSH session:
# restarting ends the current agent turn/session). It only restarts DSH; it
# never touches AiBurn, serialhub, the board, WSL, or the D21x project.
param(
  [switch]$Yes,
  [int]$TimeoutSec = 90
)
$ErrorActionPreference = 'Stop'

$exe = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
if (-not (Test-Path $exe)) {
  $exe = 'C:\Users\wuheng\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
}
if (-not (Test-Path $exe)) { Write-Host "ERROR: 未找到 DeepSeek Harness.exe" -ForegroundColor Red; exit 1 }

$repo = Split-Path -Parent $PSScriptRoot
$lib = Join-Path $repo 'lib\index.js'
if (-not (Test-Path $lib)) { Write-Host "ERROR: 缺少 $lib，请先在该仓库执行 pnpm run build" -ForegroundColor Red; exit 1 }

Write-Host '即将重启 DeepSeek Harness Desktop：' -ForegroundColor Yellow
Write-Host ("  exe : {0}" -f $exe)
Write-Host ("  lib : {0} ({1:MM-dd HH:mm})" -f $lib, (Get-Item $lib).LastWriteTime)
Write-Host '  影响: 当前所有 DSH 会话/正在运行的 agent 会被中断；AiBurn、serialhub、WSL、板子与项目状态不受影响。'
if (-not $Yes) {
  $ans = Read-Host '确认重启？输入 YES 继续'
  if ($ans -ne 'YES') { Write-Host '已取消'; exit 0 }
}

$procs = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
if ($procs.Count -gt 0) {
  Write-Host ("停止 {0} 个 DeepSeek Harness 进程..." -f $procs.Count)
  $procs | Stop-Process -Force
  Start-Sleep -Seconds 3
  $left = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
  if ($left.Count -gt 0) {
    Write-Host ("仍有 {0} 个进程未退出，请手动在任务管理器结束 DeepSeek Harness" -f $left.Count) -ForegroundColor Yellow
    exit 1
  }
}

Write-Host '启动 DSH Desktop...'
Start-Process -FilePath $exe
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$found = $null
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $dsh = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
  $listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.OwningProcess -in $dsh.Id -and $_.LocalAddress -in '127.0.0.1', '0.0.0.0', '::1', '::' } |
    Sort-Object LocalPort -Unique)
  if ($listen.Count -gt 0) { $found = $listen[0]; break }
}
if ($found) {
  Write-Host ("DSH 已启动：http://127.0.0.1:{0}" -f $found.LocalPort) -ForegroundColor Green
  Write-Host ("载入的 lib/index.js 时间：{0:MM-dd HH:mm}" -f (Get-Item $lib).LastWriteTime)
  Write-Host '请打开上面的地址，新建/打开会话，然后跑 scripts\dsh-env-preflight.ps1 确认 loaded build=OK。'
  exit 0
} else {
  Write-Host ("启动后 {0}s 内未发现监听端口，请查看桌面窗口/托盘" -f $TimeoutSec) -ForegroundColor Red
  exit 1
}
