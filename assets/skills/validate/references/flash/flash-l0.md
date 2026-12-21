# 烧录验证（L0）

> 顺序：镜像制备/烧录 → 采集（含日志异常排查）→ 启动判定 → 失败交接。

## 前置条件

工具会自动处理宿主差异（WSL/Windows 路径、JLink 安装路径、串口枚举、RTT 地址解析）。
只有 JLink 烧录和 RTT 采集需要手工给器件名：

```bash
python3 assets/skills/validate/scripts/detect_jlink.py <chip>
```

> 器件名（如 HC32L190 → `HC32L19x`）与 RAM/Flash 参数写入 flash_config.json；`<chip>` 缺省读
> ohos_config.json，查不到或多匹配时 `question`。步骤 3 的 halt 脚本要用变量时：
> `eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)`。

> **SA 输入**：`.conductor/contracts/sdk_analysis_<chip>.yml` —— `flash`（`origin`/`length`/`reason`）。

## 步骤 1 · 镜像制备与烧录

按 `flash_method` 选路径（PROJECT.md，缺失则 `question`）。**烧录前先确认烧的是什么格式、包怎么组成**：

- **格式**：SDK 烧录说明与打包脚本的产物后缀（`.bin` / `.hex` / 厂商包如 `*.1220.bin`），以及 `oh_jlink_flash` 的 `flashType`（`hex`/`bin`）；
- **组成**：是否含 bootloader 与分区、是否有头/地址/校验字段（hex 自带地址；BK 1220 包带 phy→logic 地址与分区；海思包带文件头）；
  有独立 bootloader 的芯片**统一打整包**（含 bootloader + 分区，从整包首地址烧录）；
- **依据**：`sdk_index.modules.misc.files` 里的打包脚本/烧录说明、SDK 的 `package`/`image`/`download` 目标或烧录 README、SA `flash.reason`；确认结果记入 ledger（或本轮 notes）。

判断不出 → `question`（包格式、打包命令、地址/校验语义），禁止猜测，确认后继续。

### 1.1 镜像制备（按产物格式）

| 格式 | 制备 | 验收 |
|---|---|---|
| `OHOS_Image.bin` 直烧（零基址、无 bootloader） | 直接烧 | 写入地址 = `flash.origin` |
| `.hex`（非零基址 / JLink） | 每轮从本轮 ELF 重转（objcopy 秒级、可重复，输出名带 `_elf`，不覆盖既有文件）：<br>`arm-none-eabi-objcopy -O ihex out/<product>/<product>/OHOS_Image out/<product>/<product>/OHOS_Image_elf.hex` | `head -1 out/<product>/<product>/OHOS_Image_elf.hex` 首行 `:02000004`（type 0x04 线性地址）；`tail -2 out/<product>/<product>/OHOS_Image_elf.hex` 末两行 type 0x05 + EOF |
| 厂商包（BK 1220、海思等） | 用 SDK 打包器；地址参数由 `flash.origin` + 打包器头偏移推导，**不照抄工具默认值** | 回读包内 app 逻辑地址 == `flash.origin`（BK 例：`start_addr=0x11000` ↔ logic `0x10000`） |
| 无法判定 / 无文档 | `question`：包格式、打包命令、写入地址、校验方式 | 用户确认的参数记入 ledger / 本轮 notes 复用 |

> 非常规包格式**禁止猜地址**；同一芯片的参数问一次、记入 ledger / 本轮 notes，下一轮直接复用。
> `flash_config.json` 只承载烧录器字段（`tool`/`tool_args`/`port`/`success_pattern` 等，见 `templates/flash/l0_flash_config_json.tpl`）；
> 包格式、`start_addr`、校验方式记入 ledger / 本轮 notes。

### 1.2 核对产物与烧录参数

第 1–4 项面向整包/有独立 bootloader 的产物；直烧芯片执行第 5–6 项，第 7 项按触发条件执行。

1. **找 SDK 参照镜像**：SDK 里的 demo/预编译镜像——用它确认产物格式、头/分区结构、地址怎么算；
2. **对比参照**：最终镜像与原厂镜像同格式、同分区/头结构；地址差异（app 偏移、打包器头偏移如 BK 的 `+0x1000`）必须能从分区表或打包脚本解释；
3. **地址对齐**：`flash.origin` == 链接脚本 MEMORY FLASH ORIGIN；有分区表时 == 分区表 app offset；打包器带头偏移时 `start_addr = origin + 偏移`（BK：`0x11000` ↔ logic `0x10000`）；
4. **产物回读**：最终镜像中 app 的落地地址 == `origin`；
5. **尺寸上限**：产物（单镜像或整包）字节数 ≤ `flash.length`（`stat -c%s <image>` 对比 SA 的 `flash.length`）；超出时回查裁剪/分区/链接脚本；
6. **同芯片案例对照（主动，`cases/<chip>/adaptation/linker_script.md` 存在时）**：镜像尺寸、段布局与该文件「值依据（只读）」段对比——
   偏差明显又没有已知裁剪改动，怀疑版本漂移，回 `../compile/compile-l0.md` 步骤 3 定位；
   烧录命令与镜像格式按 `cases/<chip>/platforms/<chip>.md` 的 `flash_method` 行执行。
7. **案例检索（有问题或不确定时触发）**：
   `bash cases/scripts/search.sh --chip <chip> --sig "<报错核心行>"`。
   `--sig` 按**字面匹配**（`grep -iF`）：多个关键词分多次检索（如先 `--sig "start_addr"` 再 `--sig "partition"`），
   或从报错行里挑一个核心词。命中后读取案例，然后继续分析。

### 1.3 烧录

#### 路径 A：JLink（flash_method=jlink）

**单镜像（app 直烧）**：

```
oh_jlink_flash(image="out/<product>/<product>/OHOS_Image.bin",
               device="<jlink_device>", interface="SWD", speed=4000,
               flashType="bin", address=<FLASH ORIGIN>)
```

**整包（含 bootloader + 分区）**：

```
oh_jlink_flash(image="<整包路径>",
               device="<jlink_device>", interface="SWD", speed=4000,
               flashType="bin", address=<整包首地址>)
```

- **单镜像 `address` = `flash.origin`**；**整包 `address` = 整包首地址**（取打包产物/烧录说明，含 bootloader 起点）。
  BK 例：app logic `0x10000`（= `flash.origin`），`start_addr` `0x11000`（= origin + 头偏移，包内 app 段物理地址）；整包从首地址起烧。
- 非零基址必须传 `address`，零基址可省略；传 `.hex` 时用 `flashType="hex"`、不用 `address`
- `<jlink_device>` 由前置条件自动检测，缺失则 `question`
- `interface` 按 arch：cortex-m 用 `"SWD"`，riscv32 用 `"JTAG"`
- FLASH ORIGIN 取 `flash.origin`（没有就取链接脚本）

#### 路径 B：厂家工具（flash_method=其他）

1. `flash_config.json`：在 worktree 根目录查找，存在则校验字段，不存在才用
   `templates/flash/l0_flash_config_json.tpl` 新建（取值不确定时 `question`）
2. `oh_flash_device(image="<固件>")`：零基址传 `.bin`，非零基址传 `_elf.hex`，必须显式传 `image`
3. **厂商整包**：`oh_flash_device` 把 `image=` 经 `{FW}` 传给厂家工具；`.bin` 输入先转成地址 0 起的 hex（`objcopy -I binary -O ihex`），
   且不带地址参数；`tool_args` 除占位符外原样透传。整包路径写进 `tool_args` 的工程/镜像参数，或直接命令行跑厂家工具；
   有 JLink 时用 `oh_jlink_flash(image="<整包>", flashType="bin", address=<整包首地址>)` 按地址直烧。

### 烧录失败

`oh_flash_device` 返回的错误码：

| error | 原因 | 处置 |
|-------|------|------|
| `config_not_found` | flash_config.json 不存在 | 按路径 B 第 1 步创建或修正配置后重调 |
| `needs_confirmation` | 需要用户让设备进 boot | `question` 问用户，确认后传 `confirmed=true` |
| `flash_failed` | 重试后仍失败 | 检查串口占用、是否进 boot、WSL 故障；复核 `flash_config.json` |
| `timeout` | 120s 超时 | 检查设备连接、工具是否停在交互模式 |

> JLink 反复失败看 `jlink-manual.md` §1。报 `The app data file is invalid` 或 `RESULT:0`，
> 说明 hex 不是从本轮 ELF 转出来的，按 1.1 重转。

## 步骤 2 · 日志采集与异常排查

日志问题只有两种：**读不到**（0 行）和**读出来是乱码**。先按下表判断，再看对应小节；
两种情况都排除后，才进入"日志内容对不对"的判定（步骤 3、4）。

### 采集命令

按 `log_source`（PROJECT.md）选 `source`，`resetBefore=true` 从启动阶段开始采：

| log_source | 工具调用 |
|------------|---------|
| rtt | `oh_l0_logs(source="rtt", resetBefore=true, duration=10000, lines=500)` |
| serial | `oh_l0_logs(source="serial", resetBefore=true, duration=10000, lines=500)` |

- `port` 留空自动检测；连接、权限、RTT 地址问题用 `oh_l0_logs(source="diag")`
- XTS 采集改用 `follow=true` + `stopOn="All the test suites finished!"`
- 先判断日志本身是否正常，不要凭 0 行直接猜芯片或固件

### 日志异常判断

| 现象 | 类型 | 查看 |
|------|------|------|
| 0 行 / 工具报错（no_output、vsock、no_port、permission） | 读不到 | 硬件连接 |
| 全是乱码，没有一个可读字符 | 乱码 | 串口：波特率、电平；RTT：地址、器件名 |
| 部分乱码、行被截断 | 丢行 | 串口：流控、端口占用；RTT：缓冲区偏小 |
| 只有旧内容、没有新行 | 没有新日志 | RTT：读取位置、采集前未复位 |
| 能读，只是内容不符合预期 | 日志本身正常 | 步骤 3 / 步骤 4 |

### 硬件连接（读不到）

> WSL 下串口是 Windows 的 `COM<n>`；Linux 才是本机设备节点。

```bash
# 判断宿主
uname -r | grep -qi microsoft && echo "宿主=WSL" || echo "宿主=Linux"
# WSL：枚举 Windows 侧串口，得到 设备名 -> COM<n>
reg.exe query "HKLM\HARDWARE\DEVICEMAP\SERIALCOMM"
# Linux：枚举本机
ls -l /dev/serial/by-id/ 2>/dev/null || ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null
```

| 现象 | 处置 |
|------|------|
| WSL 下 `reg.exe` / `powershell.exe` 无法执行（interop 不可用） | 在 Windows 侧 `wsl --shutdown` 后重开终端；检查 `/etc/wsl.conf` 里的 `[interop] enabled = false` |
| 端口列表为空 | 设备未插、未上电或驱动未装；接好后再枚举 |
| 只有 WSL 侧 `/dev/tty*` 有设备 | 选错了宿主侧：烧录和串口日志都在 Windows 侧，不需要 `usbipd attach` |
| JLink 能连上，串口没有输出 | 检查接线（TX/RX/GND）、供电、BOOT/复位脚电平 |

> 端口列表要带**设备名 → `COM<n>` 的对应关系**并记入 notes，供 `flash_config.json` 的 `port` 取值，不要猜。

### 串口通道（乱码或截断）

| 检查 | 判据 |
|------|------|
| 波特率 | 采集口与固件 `BoardInit` 一致（默认 115200）；全是乱码先查它 |
| pinmux | 日志 UART TX 的复用功能与引脚号要和板级 `board.h` 一致；不一致会没有输出或全是乱码 |
| 电平与接线 | 3.3V/5V 电平匹配、共地、TX/RX 没有接反 |
| 流控 | 固件没开流控而采集端开了 RTS/CTS → 阻塞或丢字符 |
| 端口占用 | 串口被别的终端或工具占用 → 关掉后重试 |

### RTT 通道（乱码、截断或没有新日志）

| 检查 | 判据 |
|------|------|
| 器件名 | `device` 传 JLink 器件名（常与芯片名不同）；传错连不上 |
| RTT 初始化 | `SEGGER_RTT_ConfigUpBuffer` 要在第一次输出之前调用 |
| RAM 地址 | `rttAddress` 留空时从 ELF 的 `_SEGGER_RTT` 自动解析；手填错会没有输出或全是乱码 |
| 缓冲区大小 | `BUFFER_SIZE_UP` 的每个定义点一起改；偏小会截断 |
| 读取位置 | 不复位时从当前 RdOff 继续读；重连后看到旧内容 → 先复位再采 |
| 采集方式 | `rttMethod=auto`（优先 logger，失败改用 ramdump）；logger 要求 RTT 控制块在 RAM 中 |

### 出口

- 能读到日志（含少量截断）→ 进入步骤 3。
- 仍 0 行，有 JLink → halt 读 IPSR / mcause：
  - IPSR≠0（ARM）或 mcause≠0（RISC-V）：已经崩溃，但没有崩溃打印。崩在 `main` 之前时日志功能还没初始化，
    现象与"没有日志"相同；按步骤 4 交接，不要当通道问题修。
  - IPSR=0 且 PC 停在 idle 或正常循环：系统在运行，是通道问题，看上面「硬件连接」和「串口/RTT 通道」。
- 仍 0 行，没有 JLink 或 halt 读不到 → `question` 问用户：能否接 JLink？这块板之前是否正常出过日志？
  是否可以用基线镜像对照？不要反复重烧同一个镜像，也不要把 0 行一律当通道问题。

## 步骤 3 · 启动判定

### 启动特征清单

| 标记 | 阶段 | 典型日志 |
|------|------|---------|
| B1 | BoardInit | `Board init done.`（走 rtt 时也证明 RTT 已初始化） |
| K1 | LOS_KernelInit | `Kernel init done.` |
| S1 | sys_init | —（服务、任务注册） |
| T1 | LOS_Start / SystemInitTask | `Entering scheduler`（PendSV、SysTick 跳转正确） |
| T2 | OHOS_SystemInit | `SystemInit done` 或 SAMGR 服务初始化、hilog 日志 |

- **通过标准**：日志出现 T1，且 halt 双确认通过、无异常、设备不复位（等 10s 稳定；回归后观察 30s 以上）
- **保活确认**：通过后再起一次 60s 采集（不 reset、不设 stopOn），日志有 `ALIVE` 才算通过；
  有启动 OK 却没有 `ALIVE` → 按步骤 4 交接。`ALIVE` 的来源见 `kernel_init.md` 步骤 8
- 没到 T1、或到之前停住 → 按步骤 4 交接，不要在这里就地修改

### JLink halt 双确认（flash_method=jlink 时必做）

```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
SPEED="${SPEED:-4000}"
sed -e "s/{{jlink_device}}/$JLINK_DEVICE/" -e "s/{{speed}}/$SPEED/" \
    assets/skills/validate/assets/jlink/halt_check.jlink > /mnt/c/Temp/halt_check.jlink
JLINK_WIN=$(wslpath -w "$JLINK_PATH")
powershell.exe -Command "& '$JLINK_WIN' '$(wslpath -w /mnt/c/Temp/halt_check.jlink)' -NoGUI 1" 2>&1
```

cortex-m 判读（PSP、IPSR、PC）：

| 现象 | 结论 |
|------|------|
| PSP ≠ 0、IPSR = 0、PC 在 flash 范围 | 系统正常运行 |
| PSP = 0 | 调度器没启动（卡在 main 或 LOS_KernelInit） |
| IPSR ≠ 0 | 进了异常 → 按步骤 4 交接 |
| 定位 PC | `arm-none-eabi-addr2line -e out/<product>/<product>/OHOS_Image -f -C <PC>` |

riscv32 判读（mepc、mcause、mstatus、sp；CSR 不是内存映射，用 `reg <名>` 读）：

| 现象 | 结论 |
|------|------|
| sp 在 RAM 范围、mepc 在 flash 范围 | 系统正常运行 |
| mcause 的 bit31=0 且值不为 0 | 进过异常 → 按步骤 4 交接 |
| mcause 全 0 且无响应 | 没进异常，卡在循环或关了中断 → 读内核变量 |
| mstatus 的 MIE bit3=0 | 中断已关（卡在关中断区） |
| 调度器状态 | 读 `g_taskScheduled`（没有 PSP 可查时用它） |
| 定位 PC | `<toolchain>addr2line -e out/<product>/<product>/OHOS_Image -f -C <mepc>` |

> flash 范围取芯片实际的 FLASH ORIGIN/LENGTH（链接脚本或芯片手册）

## 步骤 4 · 判定失败 → 交接 debug-agent

日志能读到、但启动判定不过或保活没有 `ALIVE` 时，带上证据交接。**分类由 debug-agent 完成**，
主流程只报失败现象和证据：

| 失败现象 | 交接时带上 |
|---|---|
| 日志有 `SCENE src=fault` | 该场景行及前后各 20 行 |
| 有 B1 没有 T1；或 T1 之后没到 OK（`hiview init success`） | 最后一条阶段行 + 行号 |
| OK 已打印，之后 60s 没有 `ALIVE` | 两段日志路径 + 保活开关状态 |
| 0 行 / 工具报错 / 连不通 | 不交接：按步骤 2 修通道 |

```
subagent(role="oh-role-debug-agent", description="flash-boot-r<round>",
     prompt=<交接 JSON>)
```

交接 JSON 的字段、返回处理、3 轮上限见 `../debug/handoff.md`。
回归 = **重编译** → 重烧 → 重采 → 重判（改完代码不重编会烧旧镜像）；`changes_json` 是唯一的改动记录，失败不回滚、往前修。

## 附录 A · 启动期常见症状

命中后按步骤 4 交接；表里只给方向，具体修法在对应的 debug 流程里。

| 日志现象 | 方向 |
|---------|------|
| `OsTickTimerInit error!` | 定义 `TICK_RESPONSE_MAX = 0x00FFFFFF` |
| `HalHwiDefaultHandler irqnum:16` | `LOSCFG_USE_SYSTEM_DEFINED_INTERRUPT=0` |
| `memory check error` | 检查 .data 的 LMA 和全局变量初始值 |
| `multiple definition` | 移除 board.c 里的 stub |
| `__stack_chk_fail` 死循环 | 在 SDK 的 BUILD.gn 里移除 `stack_protector` |
| 没有任何输出 | 先做步骤 2；仍没有 → 步骤 4 交接 |
| 简单赋值函数"卡住" | 步骤 4 交接（分类与流程由 debug-agent 做） |
| `hilog will init` 后卡住 | 步骤 4 交接 |
| Entering scheduler 后 HardFault | 步骤 4 交接 |
| LOS_Start 后没有输出 | 步骤 4 交接 |
| 上电立即死 | 先 halt 看 IPSR，再按步骤 4 交接 |

> kernel_init、linker、startup 的陷阱见 `oh-chipadapt-l0/references/kernel_porting/`（该 skill 未安装时跳过）
