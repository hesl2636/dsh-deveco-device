# d21x-flash 操作事实（REF）

本文件是 `../SKILL.md` 的证据与背景库：板卡事实、环境坑、界面坐标、失败签名、CLI 边界、回滚路径。
全部结论来自 2026-10-28 ~ 2026-11-06 在本仓和 D211DB-DEMO-V3-0 上的实测。

## §1 环境：WSL 到 Windows 的两个壳

| 壳 | 位置 | 用途 |
|---|---|---|
| `wps` | `wps`（PATH 软链 `~/.local/bin/wps`；本机 wrapper `~/hongmeng2B/bin/wps`，可覆盖） | 跑 PowerShell / 任意 Windows exe；内部走 `sudo systemd-run --wait --pipe` |
| `cua` | `cua`（PATH 软链 `~/.local/bin/cua`；本机 wrapper `~/hongmeng2B/bin/cua`，可覆盖） | 驱动 cua-driver，按窗口坐标点击、截图复核 |

- 本机普通 shell 直接 exec `/mnt/c/*.exe` 会报 `Invalid argument`（WSL interop 在会话命名空间没接上），
  连 `powershell.exe` 都不在 PATH 里。`d211-flash-auto.sh` 启动时自检原生 interop，不可用就自动改用 `wps`
  （`D211_PS_WRAP` 可显式指定）。
- AiBurn 是 Qt 自绘界面，UIA 树只暴露最小化/关闭两个按钮，所以「开始」只能按窗口坐标点；
  `aiburn-uia.ps1` 用真实鼠标双击 + 运行时取 `BoundingRectangle`，窗口移动也不怕。
- 2026-10-28 起本项目只用 cua-driver，不再用 Windows-MCP（已卸载）。cua-driver 安装见
  `cua-driver-install.md`。

## §2 镜像三要素、ini 与重启 AiBurn

烧前必须核对 `upgcmd -i` 的 `platform` / `product` / `media type`：

```bash
wps -Exe 'C:\Program Files\AiBurn\upgcmd.exe' -i "C:/Users/Public/aicburn/<镜像名>"
```

实测取值：老 demo88 系列镜像 `platform : d211`、`product : demo88_nand_page_2k_block_128k`；
D211DB V3 系列 `platform : d21x`、`product : d211db_v3_nand_page_2k_block_128k`。
所以预检只认 `platform` 前缀 `d21`，别写死 `d21x`。

让 AiBurn 换镜像的两条路：

- 主路（脚本用）：界面历史列表里双击同名条目，AiBurn 重新解析，日志出现新的
  `Parse the image header from ... <镜像名>`。
- 备路：改 ini 再重启 AiBurn（历史列表里没有该镜像名时用）：

```bash
export WINUSER=<你的 Windows 用户名>
# 路径为本机实测布局（VirtualStore），可用实际安装布局覆盖
INI="/mnt/c/Users/$WINUSER/AppData/Local/VirtualStore/Program Files/AiBurn/AiBurn.ini"
sed -i "s#^image_path=.*#image_path=C:/Users/Public/aicburn/<镜像名>#" "$INI"
wps -File 'C:\Users\Public\restart_aiburn.ps1'      # 需要先把 scripts/restart_aiburn.ps1 拷到 C:\Users\Public\
```

改 ini 后如果 AiBurn 正加载着旧镜像，烧的就是旧固件（2026-10-29 已踩一次）。

## §3 AiBurn 窗口坐标表

窗口固定 `822x552 @ (549,225)`，客户端坐标 = 屏幕坐标 − 窗口左上角。元素树里 AiBurn 自己的控件没有可点元素。

| 目标 | 窗口内坐标 | 说明 |
|---|---|---|
| **开始** | `(756, 512)` | 右下大按钮；失败后变灰需重启软件 |
| 全片擦除 | `(285, 418)` | 复选框，勾上后右侧出现「并烧录」开关 |
| 烧写成功后重启设备 | `(196, 418)` | 默认已勾 |
| 强制升级 | `(78, 418)` | **与「烧写成功后重启设备」互斥**，只能选一个 |
| 历史镜像 / 选镜像 | `(636, 499)` / `(671, 499)` | 历史弹 `HISTORY_TITLE` 面板，右上角 × 在窗口内 `(805, 75)` 附近 |

点完用 `zoom` 复核，别拿整屏截图猜：

```bash
cua --raw run_script '{"script":"const app = await cua.getApp({pid:PID, windowId:WID});\nawait app.getState();\nawait app.zoom([150,380,560,470]);\nreturn \"z\";"}'
# 图落在 /mnt/c/Users/Public/cua_shot.png（公共目录，本机实测，可覆盖）
```

## §4 失败签名对照表（全部实测踩过）

| 现象 | 根因 | 处理 |
|---|---|---|
| `Failed to get block size 0`，卡在 **Meta 3 `target.spl`** | bootloader/updater 没编进这颗 NAND 的驱动（只开了 XTX/ZBIT） | 给 `d21x_d211-nxt-gb_db_bootloader_defconfig` 与 `..._rt-thread_defconfig` 都加 `CONFIG_SPI_NAND_GIGADEVICE=y`，重编 bootloader + 全量固件 |
| `Failed to get block size 0`，卡在 **Meta 6 `target.os`** | NAND 里是原厂 Luban 分区表（无 os/rodata/data），或设备不在 BROM | 见 §5 |
| `lspart 0` 报 `Partition name should be next of size` | 旧分区表格式不认 | 同 §5 |
| `lsmedia` 报 `no available storage media devices` | 设备里跑的是不认 GD5F1GM7UE 的旧 updater | 换含 GD 驱动的镜像 |
| 「开始」按钮变灰、点不动 | 上一次 FAIL 后软件不复位状态 | 杀进程，从桌面快捷方式重启 AiBurn |
| 界面全英文原始标签（`ART_BT`、`USB_DEVICE`） | 启动方式不对，资源没加载 | 从 `C:\Users\$WINUSER\Desktop\AiBurn.lnk` 启动，别直接调 exe |
| `Invalid argument` / `command not found` 调 Windows 程序 | WSL interop 没接上 | 一律走 `wps` / `cua`（§1） |
| 烧写中设备消失、`No device is connected` | 用 `upgcmd image` 时 `updater.ddr` 跑完设备重枚举，CLI 重连 10 次后放弃 | **别用 `upgcmd image` 从 BROM 烧**，只有 GUI 能跨 BROM→U-Boot |
| `Boot stage: Bootloader` `Stage: 1`，`continue` 无效、adb 也没有 | 设备停在升级态没退出（`gotobl` 或中断的烧写造成） | GUI 重烧一次；或按 §6 PA.0 排查后物理复位 |
| `upgcmd -l` 报 `No usbupg device is found`，设备管理器里却有 `Artinchip Device` | USB 层挂了（上次超时的后遗症） | 物理 RESET（K1）；PnP disable/enable 不一定能救 |
| 烧写成功但 adb 不枚举 | 板子进了升级态而非启动 | 同上；或 `upgcmd -l` 看阶段 |

## §5 分区表冲突：`block size 0` 的真正原因

| 镜像 | 分区 |
|---|---|
| 原厂 / Luban Linux | `spl` `uboot` `userid` `bbt` `env` `env_r` `falcon` `logo` `kernel` `recovery` `ubiroot` `ubisystem` |
| 我们的 RT-Thread + OH | `spl` `env` `env_r` **`os` `os_r` `rodata` `rodata_r` `data`** |

updater 按分区名向设备查块大小，查不到返回 0。NAND 里生效的是原厂那张表，没有 `os` 分区 →
前面 `updater.*` / `target.spl` / `target.env` 全过，只在 9MB 主体那段挂。

两种解法：

- **全片擦除（已验证，2026-10-28 22:36）**：勾「全片擦除」，右侧开关保持「并烧录 ON」，一次烧完；
  9 段全过，包括之前必挂的 `target.os`(9MB) / `rodata`(18MB) / `data`(4MB)。
  开关语义（从二进制字符串反推）：`ERASE_FLASH`=全片擦除、`ERASE_BURN`=并烧录、`ERASE_NOT_BURN`=只擦不烧；
  **别切到「只擦不烧」**。
- 先烧一次 Luban 换掉原厂表，再烧 RT-Thread 镜像（10-28 实证在同一张表之上 9 个组件全过，无需全片擦除）。
- 分两次烧（未实测）：第一趟只勾 `spl`/`env`/`env_r`，烧完重启让新 env 里的表生效，第二趟再勾 `os`/`rodata`/`data`。

## §6 串口：接线、互斥、PA.0

- UART0 = J1 pin5（板 TX，PA.0）、pin4（板 RX，PA.1）、pin1/pin2 GND，**J1 上没有 VCC**，
  绝不能接适配器红线 5V（10-28 误接过，实测 PA.0 未损伤）。
- **PA.0 是启动升级模式检测脚**：上电/复位时被拉低就进升级模式、不启动系统。所以接在 pin5 的适配器
  接收端若带下拉，表现就是复位后不进系统、串口一条日志都没有。排查：拔掉 pin5 白线 → 按 K1 → 看是否正常启动。
- 串口是排他的。本机实测用 serialhub 单占（`bin/serial start COM5`，日志 `C:\Users\Public\uartlog\live.log`，
  网页 `http://localhost:8765/`、`http://localhost:7681/`）。hub 在跑时**不要**再调 `msh_cmd.ps1` / `uartlog.ps1`。
  `d211-flash-auto.sh` 会读到 `uartlog/status.txt` 的 `open=1` 后自动 `bin/serial stop` 腾口。
- 适配器实证：Prolific PL2303 + 驱动 3.9.6.0 回环自测 4 种配置全 0 字节（新驱动拒绝克隆芯片）。
  这类先换 CH340/CP2102 或把驱动回滚 3.3.x。串口不通不影响烧录与 adb。
- `pin read` 读的是 `GEN_IN_STAT`，引脚配成输出后恒报 off，不能当电平证据。

## §7 烧后验证：按固件类型分流

| 固件 | 预期枚举 | 验证 |
|---|---|---|
| Luban Linux（原厂同族） | adb gadget，`VID_18D1` | `adb devices` → `d211_demo88_nand  device`；`adb shell "uname -a"` |
| RT-Thread + OH（本项目） | **无 adb**，走 CherryUSB MSC（U 盘），产品名 `NIU/D211` | 串口 msh 提示符 `aic />`；设备管理器多出可移动磁盘 |
| 任意 | 已退出升级态 | `upgcmd -l` 报 `No usbupg device is found` |

RT-Thread 固件 USB 配置核对：

```bash
grep -iE "CHERRYUSB|USB0|ADB" <SDK>/luban/luban-lite/target/configs/d21x_d211-nxt-gb_db_rt-thread_defconfig
# CONFIG_LPKG_CHERRYUSB_DEVICE_MSC_SINGLE=y → U 盘模式，不是 adb，别等 adb
```

## §8 板卡与依赖

| 项 | 值 |
|---|---|
| 目标板 | D211DB-DEMO-V3-0（ArtInChip D21x，RISC-V C906 + RT-Thread）或同系列 D213ECV |
| 烧录口 | 底边左 USB0-DEVICE（小 Type-C） |
| 复位 / U-Boot 键 | RESET = K1，U-Boot = K2 |
| NAND | GD5F1GM7UE，128MB，page 2k / block 128k / oob 64 |
| DDR | DDR2 64MB @504MHz |
| 板级 defconfig | `d21x_d211-nxt-gb_db_rt-thread_defconfig` + `..._bootloader_defconfig` |
| 必需软件 | AiBurn v2.1.1（`C:\Program Files\AiBurn`）；cua-driver（仅半自动/坐标操作需要） |

## §9 `upgcmd` 能干什么、不能干什么

```bash
wps -Exe 'C:\Program Files\AiBurn\upgcmd.exe' -d 1:8 -l        # 列设备 + 启动阶段（要 Boot stage: Boot ROM）
wps -Exe 'C:\Program Files\AiBurn\upgcmd.exe' -d 1:8 lsmedia   # 列存储介质（要 updater 认芯片）
wps -Exe 'C:\Program Files\AiBurn\upgcmd.exe' -d 1:8 lspart 0  # 分区表
wps -Exe 'C:\Program Files\AiBurn\upgcmd.exe' -i <镜像>        # 镜像头三要素
```

不能用：`upgcmd image <file>`（BROM 阶段必然卡在 `updater.ddr` 重连）、`upgcmd gotobl`（USB 层直接挂死，只能物理复位）。
`continue` 仅在设备 hung 时用于判死；进了 BROM 又不想烧，用它让板子退出 USB 循环正常启动。

## §10 非 GUI 通道实测结论（2026-10-28）

| 通道 | 命令 | 结果 |
|---|---|---|
| Windows `upgcmd` | `-p image xx.img` | ❌ 发完 `image.updater.ddr` 设备重枚举，工具立刻放弃；GUI 会 `Wait to reconnect` 后成功，CLI 没这逻辑 |
| `gotobl` | `-d 1:8 gotobl` | ❌ 把设备搞挂（`libusb bulk send failed`），只能物理 RESET |
| Linux 原生 `upgcmd` | `luban-lite/tools/scripts/upgcmd`（V1.4.2） | ⚠️ 未验证；要绕过 WinUSB 只能 `usbipd-win`，`bind` 需管理员 |
| 串口烧写 | `upgcmd -u COMn -b 921600 image` | ⚠️ 未验证；要求芯片单独供电 |
| ADB 进升级模式 | `adb shell aicupg` | ✅ 板子跑着 Linux 时可用，3 秒后重启进 BROM |

结论：能发固件的只有 GUI；CLI 只做只读诊断。

## §11 回滚到原厂 Linux

板子出厂是 Luban Linux（V1.3.2 / Kernel 5.10 / QFN100 SPI NAND），官方不给预编译固件，只能自己编：
走 `luban-linux-build` skill（`d211_demo88_nand_defconfig`），产物
`d211_demo88_nand_page_2k_block_128k_v1.0.0.img`（45.6MB）。它的 13 个组件分区名全部命中原厂表，
**不需要全片擦除**，实测约 23 秒烧完并自动重启进 Linux，adb 直接可用。

命名区分：原厂 Linux 产物 `d211_*`，我们的 RT-Thread + OH 产物 `d21x_*`。

## §12 整片 dump（原厂数据抢救，只读）

设备进 BROM →「数据擦写」页选「读取数据」→ 存储设备 `SPINAND (SPI0)` 自动检测 → 地址 `0x0`、
长度 `0x8000000`（128MB，按 page 2K 对齐）→ 填保存目录 → 执行。

实测 54 KB/s（每条 `bdread` 4KB，约 70ms 一次 USB 往返），128MB 约 40 分钟；文件在结束前一直是 0 字节
（内存缓冲，最后一次性落盘）；中途杀进程不损坏 NAND，但文件会是空的。

## §13 红线

1. 用户没明确说"你来烧"时，**不要自己点「开始」**：准备到就绪，把最后一下交给用户。
2. 烧写中不要切到「制作启动卡」标签页，反之亦然。
3. 不要为了「纯 CLI」去杀正在擦写模式的 AiBurn：RAM updater 一被杀就半死（USB 能枚举、命令层不应答，
   `upgcmd` 全报 `siz(13) != len(16)`），只能物理 RESET。
4. 「强制升级」和「烧写成功后重启设备」只能勾一个。
5. 点坐标前先 `get_window_state`，点完 `zoom` 复核——点错的代价可能是点到「全片擦除」。
6. 板子进过 BROM 就一定能救：USB 烧录模式是 Boot ROM 内置的。
