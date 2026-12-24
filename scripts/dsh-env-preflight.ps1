# DSH / D21x environment preflight (read-only).
# Safe to run from any PowerShell window; never kills processes, never flashes,
# never sends serial bytes. Restart DSH separately with scripts/dsh-restart.ps1.
param(
  [string]$Distro = 'Ubuntu-24.04',
  [string]$WslProject = '/root/work/d21x-clean-test',
  [string]$OldRun = 'R20261222T121645Z-4092ef',
  [int]$MaxOpenRows = 20
)

$ErrorActionPreference = 'SilentlyContinue'
$Repo = Split-Path -Parent $PSScriptRoot
$results = New-Object System.Collections.ArrayList
$hints = New-Object System.Collections.ArrayList

function Add-Result([string]$Area, [string]$Item, [string]$State, [string]$Detail) {
  [void]$results.Add([pscustomobject]@{ Area = $Area; Item = $Item; State = $State; Detail = $Detail })
  if ($State -eq 'FAIL') { [void]$hints.Add("[$Area] $Item - $Detail") }
}

# ---------------------------------------------------------------------------
# 1. Plugin build / DSH desktop runtime
# ---------------------------------------------------------------------------
$libIndex = Join-Path $Repo 'lib\index.js'
$libClient = Join-Path $Repo 'lib\client.js'
if ((Test-Path $libIndex) -and (Test-Path $libClient)) {
  $newestSrc = Get-ChildItem (Join-Path $Repo 'src'), (Join-Path $Repo 'assets\driver-batch') -Recurse -File |
    Where-Object { $_.Extension -in '.ts', '.mjs', '.h', '.json' } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $staleBuild = $newestSrc -and ($newestSrc.LastWriteTime -gt (Get-Item $libIndex).LastWriteTime.AddSeconds(2))
  if ($staleBuild) {
    Add-Result 'plugin' 'lib build' 'WARN' ("lib/index.js ({0}) 早于源码 {1} ({2}) - 需要 pnpm run build" -f (Get-Item $libIndex).LastWriteTime.ToString('MM-dd HH:mm'), $newestSrc.Name, $newestSrc.LastWriteTime.ToString('MM-dd HH:mm'))
  } else {
    Add-Result 'plugin' 'lib build' 'OK' ("lib/index.js {0:MM-dd HH:mm} · client {1:MM-dd HH:mm}" -f (Get-Item $libIndex).LastWriteTime, (Get-Item $libClient).LastWriteTime)
  }
} else {
  Add-Result 'plugin' 'lib build' 'FAIL' '缺少 lib/index.js 或 lib/client.js，先执行 pnpm run build'
}

$junction = 'C:\Users\wuheng\.dsh\profiles\desktop\node_modules\dsh-deveco-device'
$jItem = Get-Item $junction -Force
if ($jItem -and $jItem.LinkType -eq 'Junction' -and ($jItem.Target -join ';') -like "*$Repo*") {
  Add-Result 'plugin' 'profile junction' 'OK' 'desktop profile -> 本仓库'
} elseif ($jItem) {
  Add-Result 'plugin' 'profile junction' 'WARN' ("junction 指向 {0}，不是 {1}" -f ($jItem.Target -join ';'), $Repo)
} else {
  Add-Result 'plugin' 'profile junction' 'WARN' '未找到 DSH desktop profile junction'
}

$dshProcs = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)
$listen = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.OwningProcess -in $dshProcs.Id -and $_.LocalAddress -in '127.0.0.1', '0.0.0.0', '::1', '::' } |
  Sort-Object LocalPort -Unique)
if ($dshProcs.Count -gt 0 -and $listen.Count -gt 0) {
  $serverPid = $listen[0].OwningProcess
  $server = $dshProcs | Where-Object { $_.Id -eq $serverPid } | Select-Object -First 1
  $serverStart = $server.StartTime
  $urls = ($listen | ForEach-Object { "http://127.0.0.1:$($_.LocalPort)" }) -join ' '
  Add-Result 'dsh' 'running' 'OK' ("pid={0} started={1:MM-dd HH:mm} url={2}" -f $serverPid, $serverStart, $urls)
  if ((Test-Path $libIndex) -and ((Get-Item $libIndex).LastWriteTime -gt $serverStart.AddSeconds(3))) {
    Add-Result 'dsh' 'loaded build' 'WARN' ("DSH 进程启动于 {0:MM-dd HH:mm}，早于当前 lib/index.js ({1:MM-dd HH:mm}) - 必须完全退出并重启 DSH 才会加载新插件" -f $serverStart, (Get-Item $libIndex).LastWriteTime)
  } else {
    Add-Result 'dsh' 'loaded build' 'OK' 'DSH 进程晚于 lib 构建，当前加载的应为最新构建'
  }
} elseif ($dshProcs.Count -gt 0) {
  Add-Result 'dsh' 'running' 'WARN' ("发现 {0} 个 DeepSeek Harness 进程但没有监听端口（可能刚启动/正在退出）" -f $dshProcs.Count)
} else {
  Add-Result 'dsh' 'running' 'FAIL' '未发现 DeepSeek Harness 进程'
}

# ---------------------------------------------------------------------------
# 2. WSL / project state (single read-only probe)
# ---------------------------------------------------------------------------
$bindingFile = 'C:\Users\wuheng\.dsh\deveco-device\wsl-bindings.json'
if (Test-Path $bindingFile) {
  $bindings = Get-Content $bindingFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $repoKey = $Repo.ToLower()
  $hit = $bindings.PSObject.Properties[$repoKey]
  $wild = $bindings.PSObject.Properties['*']
  if (($hit -and $hit.Value.linuxWorkdir -eq $WslProject) -and ($wild -and $wild.Value.linuxWorkdir -eq $WslProject)) {
    Add-Result 'binding' 'wsl-bindings' 'OK' ("仓库与 * 均绑定 {0} / {1}" -f $Distro, $WslProject)
  } else {
    Add-Result 'binding' 'wsl-bindings' 'WARN' '仓库路径或 * 尚未绑定到目标 WSL 项目；/hm2b-run 可能落到 ~/dsh-drvport/<slug>'
    [void]$hints.Add('[binding] 用 /hm2b-wsl set 或编辑 wsl-bindings.json，把仓库路径与 * 指向 ' + $WslProject)
  }
} else {
  Add-Result 'binding' 'wsl-bindings' 'WARN' '未找到 wsl-bindings.json'
}

$sh = @'
#!/usr/bin/env bash
set -u
cd /root/work/d21x-clean-test 2>/dev/null || { echo "PROJECT=missing"; exit 0; }
echo "PROJECT=present"
echo "NODE=$(node -v 2>/dev/null || echo missing)"
echo "GIT=$(git --version 2>/dev/null | awk '{print $3}' || echo missing)"
echo "PYTHON=$(python3 --version 2>/dev/null | awk '{print $2}' || echo missing)"
SDK=code/luban-lite-d21x/luban/luban-lite
echo "SDK=$([ -d "$SDK/bsp/artinchip/drv" ] && echo present || echo missing)"
echo "SCONS_WRAPPER=$([ -x tmp/bin/scons ] && echo present || echo missing)"
echo "SCONS_ROOT=$(sed -n 's/^ROOT=//p' tmp/bin/scons 2>/dev/null | head -1)"
echo "CONFIG_NATIVE=$(grep -c 'CONFIG_PRJ_DEFCONFIG_FILENAME=.*native' "$SDK/.config" 2>/dev/null || echo 0)"
echo "DRV_DIR=$(python3 -c "import json;print(json.load(open('.drvport/native-inventory.json')).get('drv_dir',''))" 2>/dev/null)"
echo "REGISTRATIONS=$([ -s .drvport/native-ab-registrations.json ] && echo present || echo missing)"
echo "OLD_HEADER=$([ -f "$SDK/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h" ] && wc -c < "$SDK/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h" || echo missing)"
echo "OLD_HEADER_SHA=$([ -f "$SDK/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h" ] && sha256sum "$SDK/bsp/artinchip/include/drv/aic_drv_dsh_ab_native.h" | awk '{print $1}' || echo missing)"
echo "AB_PLAN=$(ls logs/ab-plan/*.md 2>/dev/null | wc -l | tr -d ' ')"
echo "SDK_DIRTY=$(git -C "$SDK" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"
echo "SDK_HEAD=$(git -C "$SDK" rev-parse --short HEAD 2>/dev/null || echo unknown)"
LATEST=$(cat .hm2b/latest.json 2>/dev/null)
echo "ACTIVE_RUN=$(python3 -c "import json;d=json.load(open('.hm2b/latest.json'));print(d.get('active_run_id') or '')" 2>/dev/null)"
echo "ACTIVE_STATUS=$(python3 -c "import json;d=json.load(open('.hm2b/latest.json'));a=d.get('active_run_id');print(json.load(open('.hm2b/runs/%s/state.json'%a)).get('status') if a else '')" 2>/dev/null)"
echo "ACTIVE_STEP=$(python3 -c "import json;d=json.load(open('.hm2b/latest.json'));a=d.get('active_run_id');print(json.load(open('.hm2b/runs/%s/state.json'%a)).get('current_step_id') if a else '')" 2>/dev/null)"
echo "LATEST_RUN=$(python3 -c "import json;d=json.load(open('.hm2b/latest.json'));print(d.get('latest_run_id') or '')" 2>/dev/null)"
echo "OLD_RUN_STATUS=$(python3 -c "import json;d=json.load(open('.hm2b/runs/R20261222T121645Z-4092ef/state.json'));print(d.get('status'))" 2>/dev/null)"
echo "OLD_RUN_STEPS_DONE=$(python3 -c "import json;d=json.load(open('.hm2b/runs/R20261222T121645Z-4092ef/state.json'));print(sum(1 for s in d['steps'] if s['status']=='completed'), '/', len(d['steps']))" 2>/dev/null)"
echo "OLD_ARCHIVE=$([ -d .drvport/evidence/archive/R20261222T121645Z-4092ef ] && echo present || echo missing)"
echo "PLATFORM_MATCH=$(node --input-type=module -e "import fs from 'node:fs';import {loadPlatform} from './.hm2b/engine/0.3.0/runtime/runner/engine/src/platforms.js';const st=JSON.parse(fs.readFileSync('.hm2b/runs/R20261222T121645Z-4092ef/state.json','utf8'));console.log(loadPlatform(process.cwd(),'d21x')?.sha256===st.platform_sha256)" 2>/dev/null)"
echo "HM2B_BIN=$([ -f .hm2b/bin/hm2b.js ] && echo present || echo missing)"
echo "BLOCKED_DRAFT=$([ -s logs/real-migration/blocked-drivers.json ] && echo present || echo missing)"
echo "PILOT_DOC=$([ -s logs/real-migration/validate-legacy.mjs ] && echo present || echo missing)"
'@
$tmpSh = Join-Path $env:TEMP 'dsh-env-probe.sh'
[IO.File]::WriteAllText($tmpSh, ($sh -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
$wslTmp = '/mnt/' + $tmpSh.Substring(0, 1).ToLower() + ($tmpSh.Substring(2) -replace '\\', '/')
$wslLines = @(& wsl.exe -d $Distro -u root -- bash $wslTmp 2>$null)
$wsl = @{}
foreach ($line in $wslLines) {
  $idx = $line.IndexOf('=')
  if ($idx -gt 0) { $wsl[$line.Substring(0, $idx)] = $line.Substring($idx + 1) }
}
function W([string]$key) { if ($wsl.ContainsKey($key)) { return [string]$wsl[$key] } else { return '' } }

if ((W 'PROJECT') -ne 'present') {
  Add-Result 'wsl' 'project' 'FAIL' ("WSL {0} 中不存在 {1}" -f $Distro, $WslProject)
} else {
  Add-Result 'wsl' 'project' 'OK' ("{0} ({1})" -f $Distro, $WslProject)
  $node = W 'NODE'; $git = W 'GIT'; $py = W 'PYTHON'
  $toolOk = ($node -notin '', 'missing') -and ($git -notin '', 'missing') -and ($py -notin '', 'missing')
  Add-Result 'wsl' 'toolchain' ($(if ($toolOk) { 'OK' } else { 'FAIL' })) ("node {0} · git {1} · python {2}" -f $node, $git, $py)
  if ((W 'SDK') -eq 'present') { Add-Result 'wsl' 'SDK' 'OK' ("{0} (git {1}, 既有改动 {2} 个)" -f $WslProject, (W 'SDK_HEAD'), (W 'SDK_DIRTY')) }
  else { Add-Result 'wsl' 'SDK' 'FAIL' 'SDK 目录不存在' }

  $scRoot = W 'SCONS_ROOT'
  if ($scRoot -eq $WslProject) { Add-Result 'wsl' 'tmp/bin/scons' 'OK' ("ROOT={0} 与项目一致" -f $scRoot) }
  elseif ($scRoot) { Add-Result 'wsl' 'tmp/bin/scons' 'WARN' ("ROOT={0} 不是当前项目 {1}（新版执行器会自动改用当前 SDK 的 SCons，但仍建议修正 wrapper）" -f $scRoot, $WslProject) }
  else { Add-Result 'wsl' 'tmp/bin/scons' 'OK' '未使用 tmp wrapper（执行器将使用 SDK 内 SCons）' }

  $drv = W 'DRV_DIR'
  if ($drv -eq ($WslProject + '/code/luban-lite-d21x/luban/luban-lite/bsp/artinchip/drv')) { Add-Result 'wsl' 'inventory drv_dir' 'OK' '指向当前项目 SDK' }
  elseif ($drv) { Add-Result 'wsl' 'inventory drv_dir' 'WARN' ("drv_dir={0}（新版执行器 resolveSdk 会重定位）" -f $drv) }
  else { Add-Result 'wsl' 'inventory drv_dir' 'WARN' 'native-inventory.json 缺 drv_dir' }

  if ((W 'REGISTRATIONS') -eq 'present') { Add-Result 'project' 'legacy registrations' 'OK' '.drvport/native-ab-registrations.json 已就绪（5 款 T1 legacy）' }
  else { Add-Result 'project' 'legacy registrations' 'WARN' '缺少 .drvport/native-ab-registrations.json；可由 docs/real-migration 复制' }
  if ((W 'BLOCKED_DRAFT') -eq 'present') { Add-Result 'project' 'blocker draft' 'OK' 'logs/real-migration/blocked-drivers.json 可写入 driver-port 草稿' }
  else { Add-Result 'project' 'blocker draft' 'WARN' '缺少 blocked-drivers.json（docs/real-migration 中可复制）' }

  $oldHdr = W 'OLD_HEADER'
  $assetHdr = Join-Path $Repo 'assets\driver-batch\aic_drv_dsh_ab_native.h'
  $assetHdrSha = ''
  if (Test-Path $assetHdr) { $assetHdrSha = (Get-FileHash $assetHdr -Algorithm SHA256).Hash.ToLower() }
  if ($oldHdr -eq 'missing') { Add-Result 'project' 'v2 AB header' 'OK' '尚未生成（新 run driver-port 时安装）' }
  elseif ($assetHdrSha -and (W 'OLD_HEADER_SHA') -eq $assetHdrSha) { Add-Result 'project' 'v2 AB header' 'OK' ("{0} 字节，与本插件资产 sha256 一致（v2）" -f $oldHdr) }
  elseif ($oldHdr -eq '1400') { Add-Result 'project' 'v2 AB header' 'WARN' '1400 字节旧版 v1 头；新执行器会备份并升级' }
  else { Add-Result 'project' 'v2 AB header' 'WARN' ("{0} 字节，与本插件头不同；执行器会保留并提示" -f $oldHdr) }

  $active = W 'ACTIVE_RUN'
  if ($active) { Add-Result 'run' 'active run' 'OK' ("活动 run={0} status={1} step={2}（若为新 run 正在跑属正常；结束前勿再新建）" -f $active, (W 'ACTIVE_STATUS'), (W 'ACTIVE_STEP')) }
  else { Add-Result 'run' 'active run' 'OK' '无活动 run（可新建）' }
  $latest = W 'LATEST_RUN'
  $oldStatus = W 'OLD_RUN_STATUS'
  if ($oldStatus -eq 'completed') {
    $pm = W 'PLATFORM_MATCH'
    $arch = W 'OLD_ARCHIVE'
    if ($pm -eq 'true' -and $arch -eq 'present') {
      Add-Result 'run' 'reuse baseline' 'OK' ("旧基线 run={0} completed；platform 哈希一致；archive 存在（可 --reuse-baseline；新 run 已启动则无需再建）" -f $OldRun)
    } else {
      Add-Result 'run' 'reuse baseline' 'WARN' ("旧基线 run={0} completed 但 platformMatch={1} archive={2}；请检查后再复用" -f $OldRun, $pm, $arch)
    }
  } elseif ($oldStatus) {
    Add-Result 'run' 'reuse baseline' 'WARN' ("旧 run {0} 状态={1}；--reuse-baseline 需 completed 前 12 步" -f $OldRun, $oldStatus)
  }
  Add-Result 'project' 'AB plan files' 'OK' ("logs/ab-plan 现有 {0} 个（新 run 会按 38 款生成）" -f (W 'AB_PLAN'))
}

# ---------------------------------------------------------------------------
# 3. Windows board channel + AiBurn state (read-only)
# ---------------------------------------------------------------------------
$ports = @(Get-PnpDevice -PresentOnly -Class Ports -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName)
$com7 = @($ports | Where-Object { $_ -match 'COM7' })
$com5 = @($ports | Where-Object { $_ -match 'COM5' })
if ($com7.Count -gt 0) { Add-Result 'board' 'COM7 UART' 'OK' $com7[0] } else { Add-Result 'board' 'COM7 UART' 'FAIL' '未发现 COM7（Prolific USB-to-Serial）' }
if ($com5.Count -gt 0) { Add-Result 'board' 'COM5 relay' 'OK' $com5[0] } else { Add-Result 'board' 'COM5 relay' 'WARN' '未发现 COM5（CH340 供电开关模块）；断电恢复不可用' }

$uartDir = 'C:\Users\Public\uartlog'
$statusFile = Join-Path $uartDir 'status.txt'
if (Test-Path $statusFile) {
  $st = @{}
  Get-Content $statusFile -Encoding ASCII | ForEach-Object { if ($_ -match '^([^=]+)=(.*)$') { $st[$matches[1]] = $matches[2] } }
  $age = [int]((Get-Date) - (Get-Item $statusFile).LastWriteTime).TotalSeconds
  $pidAlive = $false
  if ($st['pid']) { $pidAlive = $null -ne (Get-Process -Id ([int]$st['pid']) -ErrorAction SilentlyContinue) }
  $queueCmd = @(Get-ChildItem (Join-Path $uartDir 'queue') -Filter '*.cmd' -ErrorAction SilentlyContinue)
  $hubOk = ($age -le 15) -and ($st['open'] -eq '1') -and ($st['com'] -eq 'COM7') -and $pidAlive
  $hubDetail = "pid=$($st['pid']) com=$($st['com']) baud=$($st['baud']) open=$($st['open']) bytes=$($st['bytes']) lastrx=$($st['lastrx']) statusAge=${age}s queue=$($queueCmd.Count)"
  if ($hubOk) { Add-Result 'board' 'serialhub' 'OK' $hubDetail }
  else { Add-Result 'board' 'serialhub' 'WARN' ($hubDetail + '（未运行/未开 COM7/心跳过期；烧录后需重拉：BOARD_PORT=COM7 serial start）') }
} else {
  Add-Result 'board' 'serialhub' 'WARN' '未找到 C:\Users\Public\uartlog\status.txt（serialhub 未启动）'
}

$aiburn = Get-Process -Name 'AiBurn' -ErrorAction SilentlyContinue
if ($aiburn) {
  Add-Result 'aiburn' 'process' 'OK' ("pid={0} started={1:MM-dd HH:mm}" -f $aiburn.Id, $aiburn.StartTime)
} else {
  Add-Result 'aiburn' 'process' 'FAIL' 'AiBurn 未运行（本流程不允许自动重启 AiBurn；请手动打开 AiBurn）'
}

$benchFile = 'C:\Users\wuheng\.config\d21x-flash\bench.env'
# WSL HOME is /root, not Windows; read via WSL path is handled below only if needed.
$aiDir = 'C:\Users\wuheng\Desktop\Daily\tools\aiburn'
if (Test-Path $benchFile) {
  $bench = Get-Content $benchFile -Raw
} else {
  $bench = ''
}
# bench.env lives in WSL /root/.config; ask WSL for AIBURN_DIR when available.
$benchCmd = @'
sed -n 's/^AIBURN_DIR=//p' /root/.config/d21x-flash/bench.env 2>/dev/null | tr -d '"'
'@
$aiDirWsl = @(& wsl.exe -d $Distro -u root -- bash -lc $benchCmd 2>$null | Select-Object -First 1)
if ($aiDirWsl -and $aiDirWsl[0] -like '/mnt/c/*') {
  $aiDir = 'C:\' + ($aiDirWsl[0].Substring(7) -replace '/', '\')
}
$iniFile = Join-Path $aiDir 'AiBurn.ini'
if (Test-Path $iniFile) {
  $ini = Get-Content $iniFile -Encoding UTF8
  $iniImg = ($ini | Where-Object { $_ -match '^image_path=' } | Select-Object -First 1) -replace '^image_path=', ''
  Add-Result 'aiburn' 'AiBurn.ini' 'OK' ("image_path={0} (dir={1})" -f $iniImg, $aiDir)
} else {
  Add-Result 'aiburn' 'AiBurn.ini' 'WARN' ("未找到 {0}" -f $iniFile)
}
$logDir = Join-Path $aiDir 'log'
$latestLog = @(Get-ChildItem $logDir -Filter 'AiBurn_log_*.log' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
if ($latestLog.Count -gt 0) {
  $logText = Get-Content $latestLog[0].FullName -Raw -Encoding UTF8
  $lastTrue = $logText.LastIndexOf('The status of device:  true')
  $lastConnect = $logText.LastIndexOf('Try to connect the ArtInChip device')
  $lastGone = $logText.LastIndexOf('No device available')
  $connected = ($lastTrue -ge 0 -and $lastTrue -gt $lastGone) -or ($lastConnect -ge 0 -and $lastConnect -gt $lastGone)
  $lastSuccess = $logText.LastIndexOf('Burn online successfully')
  $stateText = if ($connected) { '设备已连接' } else { '未发现设备 / 未连接' }
  $state = if ($connected) { 'OK' } else { 'WARN' }
  $recentRestarts = @(Get-ChildItem $logDir -Filter 'AiBurn_log_*.log' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt (Get-Date).AddHours(-24) }).Count
  Add-Result 'aiburn' 'device state' $state ("{0} · latest={1} ({2:MM-dd HH:mm}) · 最近24h日志文件={3} 个（每个=一次 AiBurn 进程）" -f $stateText, $latestLog[0].Name, $latestLog[0].LastWriteTime, $recentRestarts)
  if ($lastSuccess -ge 0) {
    $after = $logText.Substring([Math]::Max(0, $lastSuccess))
    if ($after -match 'Reboot the device') { Add-Result 'aiburn' 'last burn' 'OK' '最近一条日志包含 Burn online successfully + Reboot the device' }
  }
} else {
  Add-Result 'aiburn' 'device state' 'WARN' ('未找到 AiBurn 日志: ' + $logDir)
}

# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '=== DSH / D21x environment preflight (read-only) ===' -ForegroundColor Cyan
Write-Host ("repo: {0}" -f $Repo)
Write-Host ("wsl : {0} · {1}" -f $Distro, $WslProject)
Write-Host ''
$areas = $results | Group-Object Area
foreach ($g in $areas) {
  Write-Host ("[{0}]" -f $g.Name) -ForegroundColor DarkCyan
  foreach ($r in $g.Group) {
    $color = 'Gray'
    if ($r.State -eq 'OK') { $color = 'Green' }
    elseif ($r.State -eq 'WARN') { $color = 'Yellow' }
    elseif ($r.State -eq 'FAIL') { $color = 'Red' }
    Write-Host ("  {0,-4} {1,-22} {2}" -f $r.State, $r.Item, $r.Detail) -ForegroundColor $color
  }
}
$fails = @($results | Where-Object { $_.State -eq 'FAIL' })
$warns = @($results | Where-Object { $_.State -eq 'WARN' })
Write-Host ''
Write-Host ("Summary: {0} OK, {1} WARN, {2} FAIL" -f @($results | Where-Object { $_.State -eq 'OK' }).Count, $warns.Count, $fails.Count) -ForegroundColor ($(if ($fails.Count) { 'Red' } elseif ($warns.Count) { 'Yellow' } else { 'Green' }))
if ($warns.Count -gt 0) {
  Write-Host ''
  Write-Host 'Next actions / warnings:' -ForegroundColor Yellow
  foreach ($w in $warns) { Write-Host ("  - [{0}] {1}: {2}" -f $w.Area, $w.Item, $w.Detail) }
  if ($warns | Where-Object { $_.Item -eq 'loaded build' }) {
    Write-Host '  - 重启 DSH Desktop（外部 PowerShell 运行 scripts/dsh-restart.ps1，或完全退出后重新打开）；重启后再跑本脚本确认 loaded build=OK。'
  }
}
Write-Host ''
Write-Host 'Runbook: docs/DSH-FULL-TEST-RUNBOOK.md' -ForegroundColor Cyan
if ($fails.Count -gt 0) { exit 1 } else { exit 0 }
