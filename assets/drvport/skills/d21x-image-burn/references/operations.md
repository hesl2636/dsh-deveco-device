# d21x-image-burn 操作事实（REF）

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

让 AiBurn 换镜像：**默认走 ini，不走界面**（2026-11-11 修订）。

界面历史列表只收录「烧过一次的镜像」，新编出来的镜像名根本不在里面，双击路径必然失败；
`cua` 点文件夹按钮打开文件对话框还会遇到窗口 id 变化、焦点丢失。这条路上限很低。

ini 路径三步，幂等，任何镜像名都能用（`$WINUSER` 按实测用户名替换；路径为本机实测布局，可覆盖）：

```bash
# 1 改 image_path（镜像需已在 C:/Users/Public/ 下；ini 路径为本机实测布局，可覆盖）
INI="/mnt/c/Users/$WINUSER/AppData/Local/VirtualStore/Program Files/AiBurn/AiBurn.ini"
sed -i "s#^image_path=.*#image_path=C:/Users/Public/<镜像名>#" "$INI"
# 2 用桌面快捷方式重启（直接 exec exe 会出现 UI 资源未加载）
wps -File 'C:\Users\Public\restart_aiburn.ps1'
# 3 AiBurn 启动即解析，日志出现 Parse the image header from ... <镜像名>；此时点「开始」即可
```

`d211-flash-auto.sh` 默认 `--reload-mode ini` 已经封装了这三步（含 ini 备份、重启脚本自动拷到
`C:\Users\Public`、重启后重新定位日志文件）；只有明确要复用界面已加载状态时才用
`--reload-mode uia` 或 `--skip-reload`。

改 ini 后必须重启 AiBurn：它只在启动时读一次 ini，进程活着时会继续拿旧镜像烧（2026-10-29 踩过）。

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
| 烧到 **Meta 2 `image.info`** 之后立刻 `Get storage meida list failed`（BROM 态照样失败） | **bootloader defconfig 没开这颗 NAND 的厂商驱动**。`d21x_d211-nxt-gb_db_bootloader_defconfig` 默认只开 XTX/ZBIT，本板是 GD5F1GM7UE → updater 认不出介质 | 加 `CONFIG_SPI_NAND_GIGADEVICE=y` 重编 bootloader，**用 `nm` 验符号**后再烧（见下方自检） |
| 「开始」按钮变灰、点不动 | 上一次 FAIL 后软件不复位状态 | 杀进程，从桌面快捷方式重启 AiBurn |
| 界面全英文原始标签（`ART_BT`、`USB_DEVICE`） | 启动方式不对，资源没加载 | 从 `C:\Users\$WINUSER\Desktop\AiBurn.lnk` 启动，别直接调 exe |
| `Invalid argument` / `command not found` 调 Windows 程序 | WSL interop 没接上 | 一律走 `wps` / `cua`（§1） |
| 烧写中设备消失、`No device is connected` | 用 `upgcmd image` 时 `updater.ddr` 跑完设备重枚举，CLI 重连 10 次后放弃 | **别用 `upgcmd image` 从 BROM 烧**，只有 GUI 能跨 BROM→U-Boot |
| `Boot stage: Bootloader` `Stage: 1`，`continue` 无效、adb 也没有 | 设备停在升级态没退出（`gotobl` 或中断的烧写造成） | GUI 重烧一次；或按 §6 PA.0 排查后物理复位 |
| `upgcmd -l` 报 `No usbupg device is found`，设备管理器里却有 `Artinchip Device` | USB 层挂了（上次超时的后遗症） | 物理 RESET（K1）；PnP disable/enable 不一定能救 |
| 烧写成功但 adb 不枚举 | 板子进了升级态而非启动 | 同上；或 `upgcmd -l` 看阶段 |

## §4.1 烧前自检：bootloader 认不认这颗 NAND（10 秒，省一整轮）

updater 来自 bootloader 构建产物，它认不出 NAND 时，前面 Meta 0/1/2 全过，到查介质列表才炸。
烧之前先验符号，比烧完再看报错快得多：

```bash
TC=<SDK>/luban/luban-lite/toolchain/bin/riscv64-unknown-elf
$TC-nm output/<bootloader 产物>/images/d21x.elf | grep -i gd5f   # 本板 GD5F1GM7UE，必须有输出
```

- 有输出 → updater 带 GigaDevice 驱动，可以烧。
- 空 → defconfig 缺 `CONFIG_SPI_NAND_GIGADEVICE=y`，重编 bootloader。别指望「多开几个厂商总没错」，
  它是**按 defconfig 实际项编译**的，缺哪个就没有哪个。

同理可查其它厂商：`xtx` / `winbond`(w25n) / `micron`(mt29) / `zb`(ZBIT)。换板或换批次片子时先跑这一条。

## §4.2 镜像的分区段数要和板上原厂固件对得上

烧之前用 `upgcmd -i <img>` 看两份东西：`Meta count` 和 `Part name` 列表。

- 本板（D211DB-V3）原厂固件是 **9 个 Meta / 6 段**：`spl` `env` `env_r` `os` `rodata` `data`
  （加 updater、info 两个元数据段）。
- 用同芯片近亲板（如 `d215-demo88-nand`）的配置编出来的镜像，可能只有 4 段
  （`spl` `env` `env_r` `os`），烧到本板上表现为
  `Get storage meida list failed` 或 `Failed to get storage geometry`，且**设备端串口会打印
  `Media: RAM(0)`（只剩 RAM，没有 spi-nand）**。

判据顺序：

```bash
wps -Exe '<AiBurn>\upgcmd.exe' -i <镜像>     # 看 Meta count 与 Part name
```

段数对不上 → 先修镜像的板级配置，别去改擦除开关、别去加 `CONFIG_SPI_NAND_*`。
2026-11-11 实测：4 段镜像连续烧挂 3 次，换成 6 段后一次 `Burn online successfully!`。

## §4.3.1 进升级态的四条路，按稳定性排序

| 顺序 | 做法 | 前提 | 实测稳定性 |
|---|---|---|---|
| 0 | **USB 供电开关模块断电重上** | 模块串在 PC 与板子 USB 之间；AiBurn 勾「强制升级」 | **最稳且最彻底**（2026-11-16 实测）：断电重上 → bootloader FORCE 窗口 → 设备稳定停在 `Boot stage: Bootloader` ≥22 秒 → 点开始 → `Burn online successfully!` → 再断电重上即启动新固件 |
| 1 | **`serial send aicupg`**（镜像自带 shell 时） | 当前固件 console 与 shell 活着 | **最稳**，2026-11-12 后期全部阶梯都用它，零按键 |
| 2 | 人工按 K2+K1 | 有人在现场 | 稳，但占人 |
| 3 | bootloader `FORCE_UPGRADE` + `serial send reset` | 镜像带 FORCE 且能发 reset | 可用；脚本化后不稳定 |
| 4 | 脚本自动轮询设备 + 自动点开始 | — | **不稳定**（时序竞争、USB 重枚举、`aicupg` 依赖 console） |

结论：**只要固件还能跑 shell，就用第 1 条**，不需要按键也不需要 FORCE。
第 4 条不要作为主路径。

### 供电开关模块：参数与控制帧（2026-11-16 实测）

用的就是群里那块「串口指令供电开关模块」（CH340，Windows 侧枚举为 `USB-SERIAL CH340 (COMx)`）。

| 项 | 值 |
|---|---|
| 串口参数 | **9600 8N1**（115200 无响应） |
| 查状态 | `A0 0F 02 B1` → 回 `A0 0F 00 AF`（回帧不完全可读，**以板子是否上电为准**） |
| 通道 1 关（断电） | `A0 01 00 A1` |
| 通道 1 开（上电） | `A0 01 01 A2` |

最小可用 PowerShell（WSL 侧通过 `wps -File` 调用）：

```powershell
param([string]$Port="COM6",[string]$Hex="A00101A2",[int]$Baud=9600)   # 例：COM6 为本机供电继电器口
$sp = New-Object System.IO.Ports.SerialPort $Port,$Baud,'None',8,'One'
$sp.Open()
$b = [byte[]]($Hex -split '(?<=\G..)(?=.)' | % { [Convert]::ToByte($_,16) })
$sp.Write($b,0,$b.Length); Start-Sleep -Milliseconds 600; $sp.Close()
```

验证过的完整零按键循环（4 步）：

```bash
wps -File relay.ps1 -Port COM6 -Hex A00100A1   # 断电（例：COM6 为本机供电继电器口）
sleep 2
wps -File relay.ps1 -Port COM6 -Hex A00101A2   # 上电（例：COM6 为本机供电继电器口）
upgcmd -l        # 2 秒内出现 Boot stage: Bootloader，勾了「强制升级」会一直停住
# ·点「开始」→ Burn online successfully
# 再断电重上一次 → 新固件启动（实测 [rtt2los] PASS (0 failure)）
```

关键点：**AiBurn 必须勾「强制升级」**，否则 bootloader 的 FORCE 窗口只开 ~4 秒就继续启动。

### `aicupg` 到底做了什么（机制）

它不是「发一个魔数让 BROM 睁眼」，而是**写一个掉电不丢的升级标志再复位**：

```c
/* bsp/artinchip/drv/wri/drv_wri.c */
static void cmd_aicupg(int argc, char **argv)
{
    aic_set_reboot_reason(REBOOT_REASON_UPGRADE);   /* ① 写 WRI（RTC 备份域） */
#ifdef AIC_USING_WDT
    cmd_reboot(0, NULL);                            /* ② 复位 */
#endif
}
MSH_CMD_EXPORT_ALIAS(cmd_aicupg, aicupg, Reboot to the upgrade mode);
```

完整链路：

```
serial send aicupg → 固件 shell(finsh) 执行 → 写 REBOOT_REASON_UPGRADE
  → 复位 → 启动时 drv_wri_init() 读回该原因 → bootloader 不进 OS，进 USB 升级循环
  → upgcmd -l 看到 Boot stage: Bootloader → 点「开始」
```

### 三条前提，缺一条就不通

| # | 前提 | 检查 |
|---|---|---|
| 1 | 固件有 shell（`RT_USING_FINSH`） | 串口出现 `aic />` / `tinySPL #` 提示符 |
| 2 | 固件编了 `aicupg`（依赖 **`AIC_USING_WDT`**） | shell 里 `help` 能看到 `aicupg` |
| 3 | 串口通道独占可用 | `bin/serial status` 的 `open=1` |

第 2 条最容易踩：`cmd_reboot()` 被 `#ifdef AIC_USING_WDT` 包住，
**WDT 没生效时 `aicupg` 只写标志、不重启**，于是板子继续跑系统，
主机侧表现就是「命令发出去了，但设备一直不出现」。

2026-11-12 实测两段对照：

| 阶段 | WDT 状态 | 结果 |
|---|---|---|
| 早期 | WDT 未真正工作 | `TX SENT: aicupg RX EMPTY`，30 s 超时 |
| s0 之后 | `CONFIG_AIC_USING_WDT=y` 且 WDT 时钟已开 | 板子自己进升级态，s1→s8 全程零按键 |

## §4.4 成功烧录的参数组合（实测归纳，优先照抄）

统计 2026-11-11~12 的 30 多次尝试，先排除三个被误当成原因的变量：

| 变量 | 成功样本 | 失败样本 | 结论 |
|---|---|---|---|
| `Set upg work mode`（全片擦除是否生效） | 0 | 0 | **不是变量**，勾了也没生效 |
| `updater.spl` 尺寸（造镜像的 bootloader 来源） | 338192 | 338192 / 338448 / 352016 | **不是变量**：同一尺寸两边都有 |
| 镜像 `product`（demo88 vs d211db_v3） | 两者都成功过 | 两者都失败过 | **不是变量** |

真正决定成败的是下面四件事同时成立：

### 必选的界面参数

| 项 | 取值 | 说明 |
|---|---|---|
| 连接方式 | **USB** | 串口方式未验证过，别拿它试错 |
| 镜像加载途径 | **改 `AiBurn.ini` 的 `image_path` → 重启 AiBurn** | 不要用历史列表（新镜像名必然不在里面） |
| 按分区烧写 | **不勾**（全量） | |
| 烧写成功后重启设备 | **勾** | |
| 全片擦除 | **不勾** | 勾了要配右側「并烧录」ON，且 work mode 仍显示 0，等于没生效 |
| 强制升级 | **不勾** | 与「重启设备」互斥；只有在没法进 BROM 时才用 |

### 四个必要条件（缺一就失败）

1. **AiBurn 是刚重启的进程**。成功那几次都是「重启 AiBurn → 解析新镜像 → **第一次**点开始」。
   同一个进程里失败过一次之后继续点几乎必失败（实测某次连失 7 轮）。
   失败后的正确复位是：杀进程 → 重启 AiBurn → 让设备重新进 BROM → 再点一次。
2. **镜像日志里出现本次 `Parse the image header from ... <镜像名>`**，且 `Board type` / `Meta count` 对得上。
3. **设备处于 `Boot stage: Boot ROM (D21xB)`**，界面显示「设备已连接」（见 §4.3）。
4. **一次失败后必须重置两侧状态**：设备重新进 BROM + 杀掉并重启 AiBurn。
   在原状态上连点「开始」只会重复同一个错误（实测某次连失 7 轮）。

### 判断成败的唯一凭据

```bash
# 日志口径 <AIBURN_DIR>/log/（下例为本机实测回落路径，可覆盖）
grep -aE "Parse the image header|Part name|work mode|Meta [0-9]|Burn online" \
  "/mnt/c/Users/<用户>/AppData/Local/VirtualStore/Program Files/AiBurn/log/AiBurn_log_*.log" | tail -20  # 本机实测回落路径，可覆盖
```

`Burn online successfully!` + `Reboot the device` 才算成功；`Failed to get storage geometry` /
`Failed to get block size` / `No device is connected` 都是失败。

## §4.3 点「开始」之前必须确认设备在 BROM

```bash
wps -Exe '<AiBurn>\upgcmd.exe' -l        # 要看到 Boot stage: Boot ROM (D21xB)
```

不是 `Boot ROM` 就别点「开始」。设备若正在跑系统固件（尤其是我们自己烧进去的 LiteOS 镜像，
它不提供 aicupg 升级服务），烧录会走到 Meta 2 之后报：

```
Firmware Component: image.info ... Media: RAM(0)      ← 只剩 RAM，没有 spi-nand
[E] AICUPG_processWrite()115 transfer len:0 != nbytes len:68
Failed to get storage geometry
```

这不是分区表问题、不是 NAND 驱动问题，是**根本没在升级态**。
2026-11-11 实测：同一张镜像，BROM 态下 9 段全过并 `Burn online successfully!`；
在跑着 LiteOS 的状态点开始，必然卡在 Meta 2。

进 BROM 的两条路见 `d21x-boot-diagnose` §4；抢了 console 引脚的镜像只能用按键。

## §4.5 失败场景速查（全部实测踩过，按现象找处置）

| # | 现象 | 真因 | 处置 |
|---|---|---|---|
| 1 | 同一轮反复点「开始」，每次都 `Failed to get storage geometry` | AiBurn 进程状态没复位；设备也没重新进 BROM | 杀 AiBurn → 重启 → 设备重进 BROM → **只点一次** |
| 2 | `Media: RAM(0)`（设备端串口），主机侧 geometry 失败 | 设备不在升级态，跑的是系统固件，updater 看不到 NAND | 先确认 `upgcmd -l` 显示 `Boot stage: Boot ROM (D21xB)` |
| 3 | `Boot stage: Bootloader` / `Stage: 1`，CLI `CBW send error` | 上一次烧录中断，设备停在 bootloader 升级循环里 | 重新进 BROM（按键，或断电重上 + FORCE_UPGRADE） |
| 4 | `RELOAD FAIL: no history item matches` | 用界面历史列表加载新镜像名 | 改 ini 的 `image_path` + 重启 AiBurn |
| 5 | 勾了「全片擦除」，期望擦干净 | 日志里 `Set upg work mode` 仍是 0，**根本没生效** | 不要依赖它；要擦除用 `upgcmd flasherase`（需在 BROM）或 AiBurn「数据擦写」页 |
| 6 | `No device is connected`（CLI） | `upgcmd image` 在 BROM→updater 切换后重新枚举，CLI 放弃重连 | **CLI 不能烧**，只用 `upgcmd -l / -i` 做查询与预检 |
| 7 | `serial send aicupg` 无反应 | 镜像已把 PA0/PA1 复用给别的外设（典型 GPAI0/1），UART0 RX 一起失效 | 只能按键或断电重上；下一版镜像别开 GPAI0/1 |
| 8 | 烧写成功但串口一个字节都没有 | serialhub 的 COM5 被 AiBurn 占用（实测），日志其实没记 | 烧完先 `serial stop` → `serial start COM5`，再复位收日志 |
| 9 | 镜像段数对不上（4 段 vs 6 段） | 用近亲板配置生成，分区布局不同 | `upgcmd -i` 对 `Meta count` / `Part name`，见 §4.2 |
| 10 | 连续几十秒没进度、进度条不动 | 设备侧 updater 在写 NAND 时卡住 | 别点「停止」；等 60s 超时后按 #1 处置 |

### 一条总原则

**烧录是「一次性」动作，不是可重试动作。** 每次尝试前必须让两侧都回到干净起点：

```
设备：Boot ROM (D21xB) + 「设备已连接」
主机：AiBurn 刚重启 + 日志里出现本次 Parse the image header
```

不满足这两条就别点「开始」——点了也只是把同一条错误日志再写一遍。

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

  **这两个开关的状态只能靠截图看。** UIA 元素树里读不到 Qt 自绘控件的勾选态（只有标签、没有 checked 属性），
  agent 无法自证「我点对了」。2026-11-11 实测：以为勾了「并烧录」，截图显示橙色高亮停在「不烧录」，
  等于只擦不烧。规则：点完 → `zoom` 截图 → 确认橙色高亮在「并烧录」一侧 → 才点开始。
- 先烧一次 Luban 换掉原厂表，再烧 RT-Thread 镜像（10-28 实证在同一张表之上 9 个组件全过，无需全片擦除）。
- 分两次烧（未实测）：第一趟只勾 `spl`/`env`/`env_r`，烧完重启让新 env 里的表生效，第二趟再勾 `os`/`rodata`/`data`。

## §6 串口：接线、互斥、PA.0

- UART0 = J1 pin5（板 TX，PA.0）、pin4（板 RX，PA.1）、pin1/pin2 GND，**J1 上没有 VCC**，
  绝不能接适配器红线 5V（10-28 误接过，实测 PA.0 未损伤）。
- **PA.0 是启动升级模式检测脚**：上电/复位时被拉低就进升级模式、不启动系统。所以接在 pin5 的适配器
  接收端若带下拉，表现就是复位后不进系统、串口一条日志都没有。排查：拔掉 pin5 白线 → 按 K1 → 看是否正常启动。
- 串口是排他的。本机实测用 serialhub 单占（`bin/serial start COM5`，日志 `C:\Users\Public\uartlog\live.log`，
  网页只看一个 `http://localhost:8765/`：看日志 + 发命令同一页；7681 那个第二端口 2026-11-10 已删）。
  hub 在跑时**不要**再调 `msh_cmd.ps1` / `uartlog.ps1`。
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
