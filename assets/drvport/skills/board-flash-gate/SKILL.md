---
name: "board-flash-gate"
description: "开发开始前的烧录链路门禁：探测单板能否烧写、能否在无人按键的情况下完成「复位→进升级态→烧录→收日志」整环，先打通再动手写代码。当用户说「先确认板子能烧」「能不能不按按钮烧」「开工前先验证烧录」「板子连不上就别干了」或在任何嵌入式迁移/驱动开发任务启动时使用。不做镜像编译、不做驱动迁移、不做启动失败诊断。"
placeholder: false
---

# board-flash-gate（SK-37）— 开发前的烧录门禁

## 用途

在写第一行代码之前，确认这条链能跑通：**复位 → 进升级态 → 烧录 → 收日志**。
先打通它，再开始开发；否则开发过程中的每次验证都会卡在人手上。
只做门禁探测与结论；编译走 `d21x-image-build`，烧录动作走 `d21x-image-burn`，
上板无输出走 `d21x-boot-diagnose`。

## 输入 / 输出

- 输入：单板型号、烧录工具（如 AiBurn + `cua`）、串口通道、可选的供电开关模块。
- 输出：`logs/flash-gate-<日期>.md`，内容是下方「能力矩阵」填满后的结果 + 一个结论等级：

| 等级 | 含义 | 是否允许开工 |
|---|---|---|
| **A 全自动** | 复位、进升级态、烧录、收日志全部无需按键 | 直接开工 |
| **B 半自动** | 烧录与收日志自动，复位或进升级态需一次按键 | 与用户确认后开工 |
| **C 必须人工** | 每轮都要按键 | 停手，先补链路或约定人工窗口 |

## 步骤

1. **确认三件基础设施**，缺一件就地修：

   | 项 | 检查 | 修法 |
   |---|---|---|
   | 串口通道 | `bin/serial status` 的 `open=1` 且字节在涨 | 起 hub；`wps -File` 不能收 WSL 路径；`hub.pid` 缺失时从 `status.txt` 回填 |
   | 烧录工具 | `upgcmd -l` 能列出设备；AiBurn 界面可点 | 见 `d21x-image-burn` |
   | 基准镜像 | 手上有一张**烧过且能出 banner**的镜像 | 先编一版最小镜像 |

2. **逐条探测进升级态的能力**，每条给「可用 / 不可用 + 证据」：

   | 方式 | 探测方法 | 层级 |
   |---|---|---|
   | 按键（K1/K2） | 让用户按一次，`upgcmd -l` 是否出现 `Boot stage: Boot ROM` | BROM（最底层） |
   | 固件命令 `aicupg` | 固件 shell 发 `aicupg`，设备是否自动进升级态 | 应用层，**依赖 WDT 生效** |
   | bootloader `FORCE_UPGRADE` | 镜像里有 `AIBURNFORCE` 字符串；上电后 `upgcmd -l` 是否出现 `Boot stage: Bootloader` | bootloader 层 |
   | 供电开关模块 | 发断/上电帧后串口字节是否变化 | 主机侧 |

3. **探测复位能力**（决定崩溃后能否自恢复）：

   | 方式 | 检查 |
   |---|---|
   | 看门狗 | 固件开 WDT 且卡死后 10 秒内出现 `Reset action: Watchdog-Reset` |
   | 供电模块断电重上 | 见第 2 步 |
   | 人工按键 | 兜底 |

4. **联调一次完整环**（这是门禁的核心，不跑不算过）：

   ```
   复位（任选可用手段）→ 设备进升级态 → 点/自动开始 → Burn online successfully
   → 收日志（banner 或 startup 行）→ 若固件崩溃 → 自愈复位 → 能再来一轮
   ```

   两轮连续成功才算链路稳定。

5. **写结论**：填能力矩阵，给出 A/B/C 等级与依据；C 级不许开工。

### 已验证的零按键组合（D21x + AiBurn，2026-11-16 实测）

```
断电重上（供电模块 A0 帧） + bootloader FORCE_UPGRADE + AiBurn 勾「强制升级」
  → 2 秒内 Boot stage: Bootloader，稳定停留 ≥22 秒
  → 点开始 → Burn online successfully
  → 再断电重上 → 新固件启动（[rtt2los] PASS (0 failure)）
```

三个必须同时成立的前提：

1. 镜像的 bootloader 编了 `CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y`（`strings -a <img> | grep -c AIBURNFORCE` ≥ 1）。
2. **AiBurn 勾「强制升级」**；不勾时 FORCE 窗口只有约 4 秒就继续启动。
3. 供电模块串在 PC 与板子 USB 之间；参数 **9600 8N1**，帧 `A0 01 00 A1` 断电 / `A0 01 01 A2` 上电。

固件侧再加两条让链路自持：

- **WDT 必开**（含 D21x 的坑：要先 `hal_clk_enable(CLK_WDT)` 再 assert/deassert 复位线，否则狗不计数）。
- 固件保留 shell，可发 `aicupg`（它写 `REBOOT_REASON_UPGRADE` 后复位）。

### 什么时候仍必须人工按键

按键走的是 **BROM**（芯片固化代码，只在上电瞬间采样 PA0），比 bootloader 更底层。以下情况只能按：

- bootloader 分区被写坏（FORCE 检查代码本身没了）
- 需要芯片级操作：烧 eFuse、JTAG unlock、全片擦除
- 板子完全无响应且供电模块无法重新上电

想彻底消除：再给 PA0↔GND 接一路继电器（等价人工按住 K2），
或改 `ddr_init.json` 的 `upgmode_pin_cfg_reg` 到空闲 GPIO 再由继电器控制。

## 验收

- `logs/flash-gate-<日期>.md` 存在，能力矩阵每一项都有「可用/不可用 + 证据」。
- 结论等级已给出（A/B/C）；B 级已获用户确认，C 级未开工。
- 完整环连续两轮成功，证据含 `Burn online successfully` 与串口日志路径。
- 已知必须人工的场景已列清，并与用户约定好补硬件或人工窗口。
- 回归：`evals/board-flash-gate/evals.json`。
