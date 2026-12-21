# cua-driver 在 Windows 上怎么装（WSL 侧操作）

> 本文是本机实测流程（2026-10-28，Windows 11 专业版 + WSL2 mirrored 网络）。
> 结论先行：**官方一行命令在国内网络下基本装不动**，需要用镜像前缀 + 指定版本的变通做法。

## 0. 它是什么、装到哪

[cua-driver](https://cua.ai/docs/cua-driver)（repo `trycua/cua`，MIT，31k★）的 Rust 实现。
装完得到：一个**本地守护进程**（Windows 命名管道 `\\.\pipe\cua-driver`）+ 一个 `cua-driver.exe` CLI。

| 项 | 路径 |
|---|---|
| 可见 bin（在 User PATH 里） | `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin` |
| 真实包目录 | `%USERPROFILE%\.cua-driver\packages\releases\<ver>-x86_64-pc-windows-msvc` |
| 计划任务 | `cua-driver-serve`（RunLevel=Highest，登录自启） |

安装器用 NTFS junction 做版本切换，**不需要管理员、不需要开发者模式**；
但注册自启计划任务那一步会弹一次 UAC。

## 1. 前置：网络

先量一下你的网络，不同源差 100 倍：

```bash
# GitHub release 直连
curl -sL -o /dev/null -w "%{http_code} %{speed_download} B/s\n" --max-time 20 \
  -r 0-3000000 https://github.com/astral-sh/uv/releases/download/0.13.6/uv-x86_64-pc-windows-msvc.zip
# 本机实测：206  18039 B/s   ← 20MB 要 20 分钟，不可用

# gh-proxy 镜像
curl -sL -o /dev/null -w "%{http_code} %{speed_download} B/s\n" --max-time 12 \
  -r 0-1000000 https://gh-proxy.com/https://github.com/astral-sh/uv/releases/download/0.13.6/uv-x86_64-pc-windows-msvc.zip
# 本机实测：206  229691 B/s  ← 34MB 约 2.5 分钟，可用

# 开了 Clash（7890）时
curl -sL -o /dev/null -w "%{http_code} %{speed_download} B/s\n" --max-time 20 \
  -x http://127.0.0.1:7890 -r 0-5000000 https://github.com/...
# 本机实测：206  1086116 B/s  ← 最快
```

> WSL 能直连 `127.0.0.1:7890`，是因为 `.wslconfig` 里 `networkingMode=mirrored`。

`api.github.com` 本身是通的（<1s），慢的只有 `github.com/.../releases/download`。

## 2. 找到要装的版本

```bash
curl -s --max-time 20 "https://api.github.com/repos/trycua/cua/releases?per_page=100" |
  python3 -c "import sys,json;print([r['tag_name'] for r in json.load(sys.stdin) if 'driver' in r['tag_name']][:8])"
# 稳定版形如 cua-driver-rs-v0.38.0；nightly-cua-driver-rs-v0.38.1-nightly.* 是每日构建
```

Windows x64 资产是 `cua-driver-rs-<ver>-windows-x86_64.zip`（约 34MB），
另有 `checksums.txt` / `SHA256SUMS` 供校验。

## 3. 官方安装（网络好时）

```powershell
irm https://cua.ai/driver/install.ps1 | iex     # 装最新稳定版
cua-driver autostart kick                        # 立即起守护进程，不用重登录
```

参数：`-Release <tag>` 指定版本、`-NoAutoStart` 不注册自启、`-RequireSignature` 强制校验 sigstore
（需要 cosign；不加也仍会校验 SHA256SUMS + 每个 exe 的 Authenticode 签名）。

## 4. 国内网络下的变通做法（本机实际用的）

`install.ps1` 里只有**两处**从 github.com 下载（zip 和 SHA256SUMS），把这两处的 URL 前
加镜像前缀即可，其余逻辑（解压、junction、PATH、自启）保持原样。

```bash
cd /tmp
curl -sL -o cua_install.ps1 https://cua.ai/driver/install.ps1
python3 - <<'PY'
import re
p='/tmp/cua_install.ps1'
s=open(p,encoding='utf-8').read()
m=re.search(r'^\$Repo\s*=\s*"[^"]*"\s*$', s, re.M)
s = s[:m.end()] + '\n$Script:GhMirror = $env:CUA_GH_MIRROR; if ($null -eq $Script:GhMirror) { $Script:GhMirror = "https://gh-proxy.com/" }' + s[m.end():]
s = s.replace('$url     = "https://github.com/$Repo/releases/download/',
              '$url     = "$Script:GhMirror" + "https://github.com/$Repo/releases/download/')
s = s.replace('$url = "https://github.com/$Repo/releases/download/',
              '$url = "$Script:GhMirror" + "https://github.com/$Repo/releases/download/')
# 写出路径 /mnt/c/Users/Public/ 为公共目录（本机实测，可用任意可写 Windows 公共路径替换）
open('/mnt/c/Users/Public/cua_install_patched.ps1','w',encoding='utf-8').write(s)
PY
```

⚠️ 注意 `$url     =`（zip 那行有多个空格）和 `$url =`（校验文件那行）是**两种缩进**，
只替换一种会漏掉 zip 下载。

然后跑（`-Release` 必填，避免它去调 API 列表）：

```bash
wps -File 'C:\Users\Public\cua_install_patched.ps1' -Release 'cua-driver-rs-v0.38.0' -AutoStart
```

成功输出里会有：`verified ... against SHA256SUMS`、`verified the Authenticode signatures`、
`junction ... -> ...`、`cua-driver serve will auto-start at every interactive logon`。

> 脚本里如果写了中文注释会炸：PowerShell 5.1 把无 BOM 的 `.ps1` 当 ANSI 读，
> 多字节字符会吞掉换行，报 `表达式或语句中包含意外的标记`。**所有 .ps1 只用 ASCII。**

## 5. 验证

```bash
cua --version          # cua-driver 0.38.0
cua health_report      # 全部 check 应为 pass
cua list_apps          # 应列出你装的应用
```

原生命令等价：

```powershell
& "$env:LOCALAPPDATA\Programs\Cua\cua-driver\bin\cua-driver.exe" status
# Cua Driver daemon is running  socket: \\.\pipe\cua-driver  pid: <n>  permission mode: standard
& ...\cua-driver.exe call check_permissions
# {"elevated":true,"integrity_level":"High","uia":true,"post_message":true}
```

`elevated:true / High` 是关键——没有 High 完整性级别，点不了提权程序的窗口。

## 6. 从 WSL 侧怎么调

`cua`（PATH 软链 `~/.local/bin/cua`；本机 wrapper `~/hongmeng2B/bin/cua`，可覆盖）是唯一入口，它做了两件必要的事：

1. 把 `cua_call.ps1` 同步到 `C:\Users\Public\` 再执行（Windows 侧要有这个脚本）；
2. 默认用 `sudo systemd-run --wait --pipe --quiet powershell.exe` 执行——
   本机普通 shell 直接 exec `/mnt/c/*.exe` 会报 `Invalid argument`（WSL interop 未接上）。

```bash
cua list_windows
cua get_window_state '{"pid":1234,"window_id":5678}'
cua run_script '{"script":"const app = await cua.getApp({pid:1234}); return await app.query({role:\"button\"});"}'
```

`cua_call.ps1` 里两个不能省的细节：

- **JSON 走 stdin**（`$json | & $exe call $Tool`）。PowerShell 把带引号的字符串传给原生 exe
  时会吃掉引号，`{"pid":1}` 变 `{pid:1}`，报 `key must be a string`。
- **不要中文**，理由同上一条文件编码坑。

## 7. 升级 / 卸载 / 排障

```bash
# 升级：重跑安装器（指定新 tag），junction 会切到新版本，旧版本留在 releases/ 里可回滚
wps -File 'C:\Users\Public\cua_install_patched.ps1' -Release 'cua-driver-rs-v0.38.0'

# 关遥测（默认开，只收匿名 usage，不含参数和画面）
# $WINUSER = 你的 Windows 用户名（先 export WINUSER=<名>；本机示例为 欧阳）
wps -Exe "C:/Users/$WINUSER/AppData/Local/Programs/Cua/cua-driver/bin/cua-driver.exe" telemetry disable

# 守护进程
wps -Exe '...\cua-driver.exe' status
wps -Exe '...\cua-driver.exe' autostart kick       # 立即起
wps -Exe '...\cua-driver.exe' autostart disable    # 取消自启
```

| 症状 | 原因 | 处理 |
|---|---|---|
| `Cua Driver daemon is not running` | 计划任务没跑 / 没人登录桌面 | `autostart kick`；计划任务是 `LogonType=Interactive`，**必须有已登录会话** |
| 调用返回 `foreign_process_termination_denied` | 标准权限模式只能杀自己启动的进程 | 换 `run_script` 里的 `cua.call('launch_app')`，或用 `wps -Command 'Stop-Process ...'` |
| 坐标点击报 `screenshot_context_missing: window_never_read` | 还没读过这个窗口 | 同一个 `run_script` 里先 `app.getState()` 再 `app.click([x,y])` |
| `element_token ... stale` | 期间又有新快照 | 别跨调用传 token；用 `run_script` 一次做完 |
| 界面点不动、后台点击无声失败 | 目标是 Qt/自绘/GTK，PostMessage 被丢 | 先 `background`（默认），拿到 `background_unavailable` 再换 `delivery_mode:"foreground"` |
