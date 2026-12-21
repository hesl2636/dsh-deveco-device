@echo off
setlocal
rem ================================================================
rem  read_com.bat  -  Serial port reader (embedded PowerShell, no external tools)
rem
rem  Usage:  read_com.bat [options]   (run "read_com.bat -h" for full help)
rem    -p COM6 -b 921600 -d 8 -s 1 -parity N -flow N  [-hex] -logdir D:\logs
rem    or simply put the port first:  read_com.bat COM6
rem  Stop :  press Ctrl+C while reading - asks Y=exit / N=continue reading
rem  Note  : data shown on screen; a log file is saved ONLY when a log
rem          directory is passed via -logdir (or CONFIG SERIAL_LOGDIR);
rem          no -logdir means no log file. Max 10MB per file, max 10 files
rem          kept (oldest removed when the limit is exceeded)
rem  Care : keep everything above the embedded PowerShell section
rem          ASCII-only! Chinese comment lines there can corrupt CMD
rem          parsing once chcp 65001 is active. Use the PowerShell part
rem          for Chinese comments; run "read_com.bat -h" for Chinese help.
rem ================================================================
for /f "tokens=2 delims=:" %%c in ('chcp') do set "OLDCP=%%c"
chcp 65001 >nul
where powershell.exe >nul 2>nul || (
  echo [ERROR] PowerShell not found.
  chcp %OLDCP% >nul
  exit /b 1
)

rem ------------- CONFIG defaults (editable; command line overrides) -------------
set "SERIAL_COM=COM3"
set "SERIAL_BAUD=921600"
set "SERIAL_DATABITS=8"
set "SERIAL_PARITY=None"
set "SERIAL_STOPBITS=One"
set "SERIAL_HANDSHAKE=None"
rem Display mode: 0=text   1=hex (or add -hex on command line)
set "SERIAL_HEX=0"
rem Log directory: pass via -logdir on the command line, or set here.
rem Empty = no log file at all (there is no log on/off switch any more)
rem Log rotation: max 10MB per file, max 10 files kept, oldest removed first
set "SERIAL_LOGDIR="
rem DTR/RTS lines: 1=assert (most devices need it)  0=off
set "SERIAL_DTR=1"
set "SERIAL_RTS=1"
rem -------------------------------------------------------------------

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=Get-Content -LiteralPath '%~f0' -Raw -Encoding UTF8; $i=$s.IndexOf('#'+'PS_START#'); & ([scriptblock]::Create($s.Substring($i+11))) %*"
set "RC=%ERRORLEVEL%"
chcp %OLDCP% >nul
endlocal & exit /b %RC%
#PS_START#
# ---- PowerShell 主体 (由上方命令截取执行; 命令行参数也在这里解析) ----
param(
  [Alias('p','port')]        [string]$Com,
  [Alias('b')]                [string]$Baud,
  [Alias('d','databits')] [string]$Bits,
  [Alias('s','stopbits')] [string]$StopIn,
  [Alias('parity','par')]    [string]$ParIn,
  [Alias('flow','f')]        [string]$FlowIn,
  [Alias('hex')]             [switch]$HexMode,
  [Alias('log','ld')]        [string]$LogDir,   # 日志目录: 传入才保存日志, 不传不写文件
  [Alias('h')]                [switch]$Help
)

if ($Help -or $Com -in '-?','/?','--help') {
  Write-Host @'

read_com.bat - 串口读取脚本 用法:

  read_com.bat                                    使用 CONFIG 默认值
  read_com.bat COM6                               直接给串口号, 等价 -p COM6
  read_com.bat -p COM6 -b 921600 -d 8 -s 1 -parity N -flow N -hex
  read_com.bat COM6 -logdir D:\logs               指定日志目录 (不传则不保存日志)

  可选参数:
    -p       串口号    例: -p COM6        别名: -port
    -b       波特率    例: -b 921600      别名: -baud
    -d       数据位    5~8                别名: -databits
    -s       停止位    1 / 1.5 / 2        别名: -stopbits
    -parity  校验      N=无 O=奇 E=偶 M=Mark S=Space      别名: -par
    -flow    流控      N=无 Xon=软件 Rts=硬件 RtsXon=两者   别名: -f
    -hex     十六进制显示 (默认文本模式)
    -logdir  日志目录  例: -logdir D:\logs   别名: -log / -ld
             传入目录才保存日志, 不传则本次不写任何日志文件。
             目录不存在会自动创建。日志文件名统一为 serial_yyyyMMdd_HHmmss.log
             (同秒冲突时追加 _001 后缀)。单文件最大 10MB, 最多保留 10 个,
             超出时自动删除 (覆盖) 最早的。
    -h       显示本帮助

  所有参数均可省略, 省略时使用文件内 CONFIG 区的默认值。
  读到的数据会实时显示; 只有传入 -logdir 日志目录 (或在 CONFIG 设
  SERIAL_LOGDIR) 时才保存日志, 不传目录则不写日志文件。
  退出时打印日志文件路径。
  停止读取: 按 Ctrl+C, 会提示 Y=退出 / N=继续读取; 不会弹"终止批处理作业"确认。
'@
  exit 0
}

$ErrorActionPreference = 'Stop'

# ---- 合并配置: 命令行参数优先, 否则用 CONFIG 默认值 ----
$com     = if ($Com)    { $Com.Trim() }    else { $env:SERIAL_COM }
$baud    = if ($Baud)   { [int]$Baud }     else { [int]$env:SERIAL_BAUD }
$bits    = if ($Bits)   { [int]$Bits }     else { [int]$env:SERIAL_DATABITS }
$parRaw  = if ($ParIn)  { $ParIn.Trim() }  else { "$env:SERIAL_PARITY".Trim() }
$stopRaw = if ($StopIn) { $StopIn.Trim() } else { "$env:SERIAL_STOPBITS".Trim() }
$flowRaw = if ($FlowIn) { $FlowIn.Trim() } else { "$env:SERIAL_HANDSHAKE".Trim() }
$hex     = if ($HexMode) { $true }         else { $env:SERIAL_HEX -eq '1' }
$logDir  = if ($LogDir) { $LogDir.Trim() } else { "$env:SERIAL_LOGDIR".Trim() }   # 日志目录: 不传 (-logdir / CONFIG 均为空) 则不保存日志
if ($com -match '^[0-9]+$') { $com = 'COM' + $com }   # 纯数字自动补 COM 前缀

# ---- Ctrl+C 处理: 把 Ctrl+C 当作按键输入, 不触发控制台中断信号 ----
# 效果: 不弹"终止批处理作业吗(Y/N)?", 收到 Ctrl+C 后提示: Y=退出, N=继续读取
$useKeyStop = -not [Console]::IsInputRedirected
if ($useKeyStop) { [Console]::TreatControlCAsInput = $true }

# ---- 日志文件名统一定义: 所有日志文件均按此规则生成/识别/清理, 只需改这里 ----
$logNamePrefix = 'serial_'           # 文件名前缀; 轮转清理只匹配此前缀的日志
$logNameStamp  = 'yyyyMMdd_HHmmss'   # 时间戳部分; 同秒冲突时追加 _001.. 后缀
$logNameExt    = '.log'              # 扩展名

# ---- 日志轮转: 单文件最大 10MB, 目录内最多保留 10 个, 超出删除 (覆盖) 最早的 ----
$maxLogSize  = 10MB
$maxLogFiles = 10

# 生成新日志文件路径; 同一秒内已有日志时取递增后缀 _001.. 且不复用已删除编号,
# 保证 "按文件名排序" 恒等于 "按创建时间排序", 轮转清理不会误删正在写入的文件
function New-LogPath([string]$dir) {
  $t = Get-Date
  $stamp = '{0}{1}' -f $logNamePrefix, $t.ToString($logNameStamp)
  $hasBase = [System.IO.File]::Exists((Join-Path $dir ($stamp + $logNameExt)))
  $n = 0
  Get-ChildItem -LiteralPath $dir -Filter ($stamp + '_*' + $logNameExt) -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match ('^' + [regex]::Escape($stamp) + '_\d{3}' + [regex]::Escape($logNameExt) + '$') } |
    ForEach-Object { $v = [int]$_.Name.Substring($stamp.Length + 1, 3); if ($v -gt $n) { $n = $v } }
  if (-not $hasBase -and $n -eq 0) { return (Join-Path $dir ($stamp + $logNameExt)) }
  if ($n -ge 999) { $n = 998 }
  Join-Path $dir ('{0}_{1:d3}{2}' -f $stamp, ($n + 1), $logNameExt)
}

# 只保留最新的 $maxLogFiles 个日志, 更早的删除 (按统一文件名前缀匹配)
function Trim-Logs([string]$dir) {
  $pat = $logNamePrefix + '*' + $logNameExt
  Get-ChildItem -LiteralPath $dir -Filter $pat -ErrorAction SilentlyContinue |
    Where-Object { (-not $_.PSIsContainer) -and ($_.Name -like $pat) } |
    Sort-Object Name -Descending |
    Select-Object -Skip $maxLogFiles |
    Remove-Item -Force -ErrorAction SilentlyContinue
}

# ---- 日志: 仅当传入日志目录时保存; 目录不存在则自动创建, 创建失败直接报错退出 ----
$log = $null
if ($logDir) {
  try {
    $null = [System.IO.Directory]::CreateDirectory($logDir)   # 不存在则创建 (含多级); 已存在不报错; 字面路径不吃通配符
    $logDir = (Resolve-Path -LiteralPath $logDir).ProviderPath
  } catch {
    if ($useKeyStop) { [Console]::TreatControlCAsInput = $false }
    Write-Host ('[错误] 无法使用日志目录 "' + $logDir + '": ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
  }
  $log = New-LogPath $logDir
}
$p       = $null
$sw      = $null
$rotated = 0
try {
  Write-Host ('[INFO] 打开 {0} : {1} bps, 数据位 {2}, 校验 {3}, 停止位 {4}, 流控 {5} ...' -f $com,$baud,$bits,$parRaw,$stopRaw,$flowRaw)

  # ---- 停止位: 接受 1 / 1.5 / 2 / One / Two ----
  switch -Regex ($stopRaw.ToLower()) {
    '^(1|1\.0|one)$'        { $stop = [System.IO.Ports.StopBits]::One; break }
    '^(1\.5|onepointfive)$' { $stop = [System.IO.Ports.StopBits]::OnePointFive; break }
    '^(2|two)$'             { $stop = [System.IO.Ports.StopBits]::Two; break }
    default { throw ('无法识别的停止位 "' + $stopRaw + '" (可用: 1 / 1.5 / 2 / One / Two)') }
  }

  # ---- 校验: 接受 N / O / E / M / S 及全称 ----
  switch ($parRaw.ToLower()) {
    'n'     { $parity = [System.IO.Ports.Parity]::None }
    'none'  { $parity = [System.IO.Ports.Parity]::None }
    'o'     { $parity = [System.IO.Ports.Parity]::Odd }
    'odd'   { $parity = [System.IO.Ports.Parity]::Odd }
    'e'     { $parity = [System.IO.Ports.Parity]::Even }
    'even'  { $parity = [System.IO.Ports.Parity]::Even }
    'm'     { $parity = [System.IO.Ports.Parity]::Mark }
    'mark'  { $parity = [System.IO.Ports.Parity]::Mark }
    's'     { $parity = [System.IO.Ports.Parity]::Space }
    'space' { $parity = [System.IO.Ports.Parity]::Space }
    default { throw ('无法识别的校验 "' + $parRaw + '" (可用: N / Odd / Even / Mark / Space)') }
  }

  # ---- 流控: N=无  Xon/Xoff=软件  Rts/Cts/硬件=硬件  RtsXon/Both=两者 ----
  switch ($flowRaw.ToLower()) {
    'n'         { $flow = [System.IO.Ports.Handshake]::None }
    'none'      { $flow = [System.IO.Ports.Handshake]::None }
    'xon'       { $flow = [System.IO.Ports.Handshake]::XOnXOff }
    'xoff'      { $flow = [System.IO.Ports.Handshake]::XOnXOff }
    'xonxoff'   { $flow = [System.IO.Ports.Handshake]::XOnXOff }
    'software'  { $flow = [System.IO.Ports.Handshake]::XOnXOff }
    'rts'       { $flow = [System.IO.Ports.Handshake]::RequestToSend }
    'cts'       { $flow = [System.IO.Ports.Handshake]::RequestToSend }
    'rtscts'    { $flow = [System.IO.Ports.Handshake]::RequestToSend }
    'hardware'  { $flow = [System.IO.Ports.Handshake]::RequestToSend }
    'rtsxon'    { $flow = [System.IO.Ports.Handshake]::RequestToSendXOnXOff }
    'both'      { $flow = [System.IO.Ports.Handshake]::RequestToSendXOnXOff }
    default { throw ('无法识别的流控 "' + $flowRaw + '" (可用: N / Xon / Rts / RtsXon)') }
  }

  $p = New-Object -TypeName System.IO.Ports.SerialPort -ArgumentList $com,$baud,$parity,$bits,$stop
  $p.Handshake      = $flow
  $p.ReadTimeout    = 300
  $p.ReadBufferSize = 1048576
  $p.Encoding       = [System.Text.Encoding]::GetEncoding(936)  # 文本模式按 GBK 解码, 纯 ASCII 不受影响
  $p.DtrEnable      = ($env:SERIAL_DTR -eq '1')
  $p.RtsEnable      = ($env:SERIAL_RTS -eq '1')
  $p.Open()
  Write-Host ('[OK] {0} 已打开, 开始读取...' -f $com) -ForegroundColor Green
  if ($log) {
    $sw = New-Object System.IO.StreamWriter($log, $true)
    $sw.AutoFlush = $true
    Trim-Logs $logDir   # 打开即清理: 目录内日志文件最多保留 10 个
    Write-Host ('[日志] 保存到目录: ' + $logDir) -ForegroundColor Cyan
  } else {
    Write-Host '[日志] 未传入日志目录 (-logdir), 本次不写日志文件' -ForegroundColor DarkGray
  }
  $buf = New-Object byte[] 8192
  while ($true) {
    if ($useKeyStop -and [Console]::KeyAvailable) {
      $k = [Console]::ReadKey($true)
      if ($k.KeyChar -eq [char]3 -or (($k.Key -eq 'C') -and ($k.Modifiers -band [ConsoleModifiers]::Control))) {
        # ---- Ctrl+C: 提示 Y=退出, N=继续读取 ----
        Write-Host ''
        Write-Host '[提示] 检测到 Ctrl+C: (Y/N) ' -ForegroundColor Yellow -NoNewline
        $answer = ''
        while ($answer -eq '') {
          if ([Console]::KeyAvailable) {
            $ak = [Console]::ReadKey($true)
            $ch = [char]::ToUpper($ak.KeyChar)
            if ($ch -eq 'Y' -or $ch -eq 'N') { $answer = "$ch" }
          } else {
            Start-Sleep -Milliseconds 20
          }
        }
        Write-Host $answer
        if ($answer -eq 'Y') { break }
        continue
      }
    }
    try {
      $n = $p.Read($buf, 0, $buf.Length)
      if ($n -gt 0) {
        if ($hex) { $out = ($buf[0..($n-1)] | ForEach-Object { $_.ToString('X2') }) -join ' ' }
        else      { $out = $p.Encoding.GetString($buf, 0, $n) }
        [Console]::Write($out)
        if ($sw) {
          $sw.Write($out)
          if ($sw.BaseStream.Position -ge $maxLogSize) {
            # ---- 当前日志写满 10MB: 轮转到新文件, 目录内只保留最新 10 个 ----
            $sw.Close()
            $log = New-LogPath $logDir
            $sw = New-Object System.IO.StreamWriter($log, $true)
            $sw.AutoFlush = $true
            $rotated++
            Trim-Logs $logDir
            Write-Host ''
            Write-Host ('[日志] 单文件已满 10MB, 轮转到新文件: ' + (Split-Path $log -Leaf)) -ForegroundColor DarkYellow
          }
        }
      }
    } catch [System.TimeoutException] {
      Start-Sleep -Milliseconds 20
    }
  }
  Write-Host ''
  Write-Host '[OK] 已停止读取。' -ForegroundColor Yellow
} catch {
  Write-Host ('[错误] 打开/读取' + $com + '串口失败: ' + $_.Exception.Message) -ForegroundColor Red
  $ports = [System.IO.Ports.SerialPort]::GetPortNames()
  if ($ports) { Write-Host ('可用串口: ' + ($ports -join ', ')) }
  else        { Write-Host '未检测到任何可用串口。' }
  exit 1
} finally {
  if ($useKeyStop) { while ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true) } }
  if ($p -and $p.IsOpen) { $p.Close() }
  if ($sw) { $sw.Close() }
  Write-Host ''
  if ($log -and $sw) {
    Write-Host ('[日志] ' + $log) -ForegroundColor Cyan
    if ($rotated -gt 0) {
      Write-Host ('[日志] 本次共轮转产生 {0} 个日志文件 (单文件最大 10MB, 目录内最多保留 10 个, 超出覆盖最早的)' -f ($rotated + 1)) -ForegroundColor Cyan
    }
  } elseif (-not $log) {
    Write-Host '[日志] 未传入日志目录, 未写任何日志文件' -ForegroundColor DarkGray
  } else {
    Write-Host '[日志] 本次未产生日志文件 (串口未成功打开)' -ForegroundColor DarkGray
  }
  if ($useKeyStop) { [Console]::TreatControlCAsInput = $false }
}
