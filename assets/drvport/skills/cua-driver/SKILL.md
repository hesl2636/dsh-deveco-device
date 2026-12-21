---
name: "cua-driver"
description: "用 cua-driver（trycua/cua，31k★）在 Windows 上后台操作 GUI：独立光标、不抢你鼠标键盘、 能读 UIA 树、能按应用菜单路径定位、能录回放轨迹。适合\"我这边还要用电脑，让 agent 在旁边干活\"、 需要窗口级精确操作（按 pid/window_id）、或要验证操作结果时使用。 不用于：单纯的浏览器网页（用 Playwright）、能一条命令解决的事、要求装 GUI 客户端的产品。"
placeholder: false
---

# cua-driver（SK-22）— 后台驱动 Windows 应用

## 定位：这是本机唯一的 Windows GUI 通道

以前同时装过 Windows-MCP（`wmcp`），实测后已卸载。同一个 AiBurn 窗口，它只读到 4 个空按钮，
cua 读到 148 个元素（含 `START_BTN`、文件对话框的编辑框）；它也没有 `run_script` 这种一步跑完多步的机制。
需要命令行或串口时用 `wps`，不要再装第二套 GUI 工具。

| 需求 | 用什么 |
|---|---|
| 不抢焦点、后台点，用户同时在用键鼠 | `cua`（独立光标 + `launch_app` 用 SW_SHOWNOACTIVATE） |
| 按窗口 pid/window_id 精确定位、只读某个窗口的树 | `cua get_window_state`（支持 `since` 增量） |
| 多步流程（读→判断→点→等→验证） | `cua run_script`，一次调用跑完 JS |
| 走应用菜单（文件→打开→…） | `cua invoke_menu`，一级一级走原生菜单 |
| 录一遍人的操作再回放 | `cua start_recording` / `replay_trajectory` |
| 浏览器网页交互 | `cua browser_*`（走 CDP） |
| 纯 PowerShell / 调 Windows exe / 串口 | `wps`（不是 cua 的事） |

## 已在本机部署（2026-10-28 验证）

| 项 | 值 |
|---|---|
| 版本 | cua-driver **0.38.0**（Rust，`cua-driver-rs-v0.38.0`） |
| 安装位置 | `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`（junction → `%USERPROFILE%\.cua-driver\packages\current`） |
| 守护进程 | Windows 命名管道 `\\.\pipe\cua-driver`；计划任务 `cua-driver-serve` 登录自启（RunLevel=Highest） |
| 权限 | 实测 `elevated:true, integrity_level:High, uia:true, post_message:true` |
| 遥测 | 默认开，关掉：`cua-driver.exe telemetry disable` |
| 工具 | **63 个**，`cua --tools` 看全量 |
| 客户端 | `cua`（软链 `~/.local/bin/cua`；本机 wrapper `~/hongmeng2B/bin/cua`，可覆盖） |

安装/升级/排障的完整流程（含国内网络怎么绕 GitHub）写在本技能
**`references/cua-driver-install.md`**（自包含副本，与 `d21x-flash`/`d21x-image-burn` 技能内同源），本文只说结论：

- GitHub releases 直连只有约 18 KB/s；`gh-proxy.com` 约 230 KB/s，开 Clash（7890）能到 1 MB/s。
- 官方 `install.ps1` 从 github.com 拉 zip。慢就把两处 `$url = "https://github.com/...` 前面加镜像前缀，
  再 `-Release <tag>` 指定版本跑（本机成品：`C:\Users\Public\cua_install_patched.ps1`）。
- 所有 `.ps1` 只写 ASCII：PowerShell 5.1 把无 BOM 文件当 ANSI 读，中文注释会吞换行导致语法错误。

## 怎么用

```bash
cua --tools                                   # 63 个工具 + 参数说明
cua health_report                             # 一次跑完所有自检
cua list_apps                                 # 已装 + 运行中的 app（pid/launch_path/windows）
cua list_windows                              # 所有顶层窗口（pid + window_id + bounds）
cua get_accessibility_tree                    # 轻量桌面快照：进程 + 可见窗口
```

窗口级操作（比全屏坐标稳得多）：

```bash
cua get_window_state '{"pid":1234,"window_id":5678}'                    # 返回 Markdown 树
cua get_window_state '{"pid":1234,"window_id":5678,"tree_format":"elements"}'
cua get_window_state '{"pid":1234,"window_id":5678,"since":"s0000002a"}'  # 只要增量
cua click '{"pid":1234,"x":100,"y":200}'
cua type_text '{"pid":1234,"text":"C:\\path\\to\\img"}'
cua set_value '{"pid":1234,"element_id":"...","value":"..."}'           # 走 ValuePattern，绕开输入法
cua press_key '{"pid":1234,"key":"Return"}'
cua invoke_menu '{"pid":1234,"path":["文件","打开..."]}'                  # 原生菜单一级一级点
cua bring_to_front '{"pid":1234}'
cua launch_app '{"path":"C:\\Program Files\\AiBurn\\AiBurn.exe"}'        # 后台启动，不抢焦点
cua verify_state '{"pid":1234,"window_id":5678,"predicates":[...]}'      # 确定性断言，不靠肉眼
```

截图（会落盘到 `/mnt/c/Users/Public/cua_shot.png`——公共目录，本机实测路径，可用 cua 输出的实际路径覆盖，`cua` 自动打印路径）：

```bash
cua --raw get_desktop_state '{"max_image_dimension":1600}'
cua --raw zoom '{"pid":1234,"window_id":5678,"x":0,"y":0,"width":400,"height":200}'
```

录回放（人做一遍 → agent 复用）：

```bash
cua start_recording
# ... 人工操作 ...
cua stop_recording
cua replay_trajectory '{"directory":"..."}'
```

浏览器（走 CDP，比 UIA 啃浏览器页面稳）：

```bash
cua browser_prepare '{"...":"..."}'
cua browser_navigate '{"...":"..."}'
cua get_browser_state
```

## 三条必须知道的坑

1. **WSL 里直接 exec `/mnt/c/*.exe` 会报 `Invalid argument`**（interop 在会话命名空间没接上）。
   `cua` 脚本已经处理：自动走 `sudo systemd-run --wait --pipe --quiet powershell.exe …`，
   没有 systemd 才退回直接 exec。自己写脚本调 Windows exe 时照这个套路。
2. **守护进程不在 = 所有调用失败**。`cua status` 应显示 `Cua Driver daemon is running`；
   不在就 `cua-driver autostart kick`。它要求**已登录的交互式会话**（计划任务 LogonType=Interactive）。
3. **High 完整性级别**。它能对高权限窗口发消息，这既是能力也是风险：别在它上面跑不受控的模型循环。

## 官方 skill 包

cua-driver 自带一份 agent skill：

```bash
cua-driver.exe skills install        # 装到当前 agent 的技能目录
cua get_guide                        # 不装也能读内置指南
```

我们这份中文 skill 是与它互补的入口说明；两者冲突时以 `cua --tools` 的实际参数为准。
