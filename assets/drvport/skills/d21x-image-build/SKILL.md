---
name: "d21x-image-build"
description: "交叉编译 ArtInChip D21x 的整机固件镜像并交付一张「能烧、路径对、名字对」的 .img： 解压工具链、先编 bootloader、两阶段（OpenHarmony GN + SCons）或只编产品、派生变体 defconfig、 按 defconfig 后缀找产物目录、镜像命名与 upgcmd 预检。 用户说「编译固件」「出个镜像」「重新编一版」「编不过」「变体配置没生效」「产物在哪」 「只改产品代码怎么快编」时使用。不烧录（走 d21x-image-burn）、不判断驱动板上是否可用 （走 d21x-driver-port）、不编原厂 Luban Linux 固件。"
placeholder: false
---

# d21x-image-build（SK-31）— 产出可烧的整机镜像

## 用途

把源码变成**一张能烧的镜像**，并把「它是什么配置、叫什么名字、放在哪」一起交代清楚。
编译本身可重跑、无副作用，所以本 skill 只管到「镜像 + 预检证据」为止；板子上发生的事不归它。

按错产物目录取图是这层最常见的错：变体配置的产物落在 `output/<prj>_<后缀>/`，不在 `output/<prj>/`，
拿错就等于烧了上一次的镜像，现象是「镜像能起但没有新命令」。

## 输入 / 输出

- 输入：SDK 树（`code/luban/luban-lite` 产品线 / `code/mh1000_code/luban/luban-lite` LiteOS 线）、
  产品 defconfig 名、可选的变体后缀与 `CONFIG_*=y` 列表。
- 输出：

  | 产物 | 位置 |
  |---|---|
  | 整机镜像 | `output/<prj>/images/<...>_v1.0.0.img`（约 30 MB） |
  | ELF（查符号用） | `output/<prj>/images/d21x.elf` |
  | 归档镜像 | `tmp/img/<类>-<标识>_<MM-DD_HHMM>.img` |
  | 预检证据 | `upgcmd -i` 的 platform/product/media 三行 + 产物体积 + `strings d21x.elf` 命中 |

- 退出码：0 产物齐全且预检通过；1 构建失败或产物缺失；2 参数错。

## 步骤

1. **环境三件，缺一件就白等**：

   ```bash
   cd <SDK 根>/luban/luban-lite
   # 1) 工具链：解出的目录名可能不带 -trim，用真实目录建 bin 软链
   mkdir -p toolchain && tar -xzf tools/toolchain/Xuantie-900-*-trim.tar.gz -C toolchain/
   ln -sfn "$(basename "$(ls -d toolchain/Xuantie-900-* | head -1)")/bin" toolchain/bin
   toolchain/bin/riscv64-unknown-elf-gcc --version    # 应打 Xuantie-900 ... 10.2.0
   # 2) Python 分工不能混：OH 的 GN 用 py38，luban 的 SCons 用 py27 + scons==3.1.2
   #    py27/py38 按序发现（先命中先用，探测不到才补装）：
   #    ① pyenv：pyenv versions / pyenv prefix 2.7（在则取其 bin 目录）
   #    ② micromamba：$HOME/.micromamba/envs/py27/bin（备选来源，本机实测可用）
   #    ③ 系统兜底：command -v python2 || command -v python2.7（which 探测）
   #    任一来源命中即用；micromamba 不是唯一口径，别假设它一定在
   export PY27="$(command -v pyenv >/dev/null 2>&1 && pyenv prefix 2.7 2>/dev/null)/bin"
   [ -x "$PY27/python2" ] || PY27="$HOME/.micromamba/envs/py27/bin"
   [ -x "$PY27/python2" ] || PY27="$(dirname "$(command -v python2 || command -v python2.7)")"
   export PY38="$(command -v pyenv >/dev/null 2>&1 && pyenv prefix 3.8 2>/dev/null)/bin"
   [ -x "$PY38/python3" ] || PY38="$HOME/.micromamba/envs/py38/bin"
   [ -x "$PY38/python3" ] || PY38="$(dirname "$(command -v python3)")"
   export PATH="$PWD/toolchain/bin:$PY27:$PY38:$PATH"
   export PYTHONPATH="$PWD/kernel/rt-thread/tools${PYTHONPATH:+:$PYTHONPATH}"
   ```

2. **bootloader 必须先编，且要能认出板上的 NAND**（主镜像依赖 `bootloader.bin`，新树里没有）：
   本树编 bootloader 的前置坑——scons 会消费 OH 阶段灌进 `openharmony-adaptor/kit/lib`
   的 product prebuilt（`build_lite` 的 cp_prebuilt：OH 阶段产物 → kit/lib）；干净树/新树
   没跑过两阶段构建时 kit/lib 是 commit 内旧代次或空，bootloader 构建会撞厂商 Kconfig
   断裂（表象：没动过的配置报缺依赖、Kconfig 相对路径引用报错）。处置：先跑一次两阶段
   构建（或至少 GN 阶段）补齐 prebuilt，再回来编 bootloader；先跑
   `node .drvport/platforms/d21x/tools/kit-lib-doctor.mjs --kit-lib <kit/lib> --against <git 根>`
   判代次（stale/healthy），不要直接去改 Kconfig。

   ```bash
   # 编完先验符号：本板 NAND 是 GD5F1GM7UE，ELF 里必须有 gd5f
   toolchain/bin/riscv64-unknown-elf-nm output/*bootloader*/images/d21x.elf | grep -i gd5f
   ```

   空输出说明 defconfig 没开 `CONFIG_SPI_NAND_GIGADEVICE`，烧的时候会在
   `Get storage meida list failed` 或 `Failed to get block size 0` 上炸。

   ```bash
   scons --apply-def=d21x_d211-nxt-gb_db_bootloader_defconfig && scons -j16
   ```

   **开发阶段必须打开强制升级**，否则每次烧录都要人手卡时序按 K2+K1：

   ```bash
   # 在 bootloader defconfig 里加这一行（默认 n）
   echo 'CONFIG_AICUPG_FORCE_UPGRADE_SUPPORT=y' >> target/configs/<板>_baremetal_bootloader_defconfig
   ```

   原理：BROM 只在**上电那一瞬间**采样 PA0，过了就进不去了；打开这个开关后，
   **bootloader 每次启动都先问一句「USB 那头上有人要烧吗」，有就停在升级循环里等。**
   于是任何一次复位（崩溃 → 看门狗、断电重上）都会落进可烧状态，包括 console 被 pinmux
   抢哑、`aicupg` 发不进去的镜像。代价是每次启动多等几秒 USB 超时。

   量产前关掉。验证是否编进去：

   ```bash
   grep -c AICUPG_FORCE_UPGRADE_SUPPORT=y target/configs/<板>_baremetal_bootloader_defconfig   # 1
   ```

   `--apply-def=` 后**不能有空格**，且必须带 `_defconfig` 后缀。
   这条是 B2T 产品线（`code/luban/luban-lite`）的 defconfig；LiteOS 线（`code/mh1000_code/...`）
   用树内 `build_d211db_v3_nand.sh`，它自带 bootloader 阶段。两条线的 defconfig 名不能互换。
   产物里的 `bootloader.bin` 是打包改名后的文件（在 `images/`），bootloader 自己的产物在
   `output/..._bootloader/images/d21x.bin`。

3. **选构建范围**：

   | 改了什么 | 命令 | 耗时量级 |
   |---|---|---|
   | 首次 / 动了 OpenHarmony | `./build_lite/build.sh ./openharmony ./luban/luban-lite artinchip_d21x` | 首次含约 14 GB 预编译工具链下载 |
   | 只动产品代码（luban / adaptor / app） | `./build_lite/artinchip_d21x/build_product.sh ./luban/luban-lite` | 3–5 分钟 |
   | LiteOS 线（D211DB-V3） | `./build_d211db_v3_nand.sh -j16`（树内脚本） | 1 分钟左右 |

4. **要变体（加开关、做阶梯）就用脚本派生**，别手改产品 defconfig：

   ```bash
   <skill-dir>/scripts/mk-variant.py \
       --base d21x_d211db-v3-nand_rt-thread_liteos_defconfig --suffix s6 \
       CONFIG_AIC_USING_EPWM0=y CONFIG_AIC_PWM_TEST=y
   scons --apply-def=d21x_d211db-v3-nand_rt-thread_liteos_s6_defconfig && scons -j16
   ```

   **开关名一律先查再写**，别按目录名猜：EPWM 的驱动开关是 `AIC_USING_EPWM0`，用例门控在
   `test-multipwm/SConscript` 里叫 `AIC_PWM_TEST`；写成 `CONFIG_AIC_EPWM_TEST` 这种不存在的符号
   会被 kconfig 静默丢弃，现象就是「编过了但开关没生效」。

   脚本会重写第一行 `CONFIG_PRJ_DEFCONFIG_FILENAME`——这一行必须等于自己的文件名，
   否则每次 scons 都 re-apply 产品配置，新开关全被重置（现象：构建「成功」但开关不生效）。

5. **取产物按 defconfig 后缀找目录**，别用记忆里的路径：

   ```bash
   ls -la output/<prj>/images/*.img        # <prj> 带后缀时就是 output/<prj>_s6/
   ```

   判据：`.img` > 20 MB、同目录有 `d21x.elf`；mtime 是刚才那次构建。

6. **归档 + 预检**（改名不改内容，别在构建目录里烧）：

   ```bash
   cp output/<prj>/images/<...>.img tmp/img/rtos-<标识>_$(date +%m-%d_%H%M).img
   wps -Exe '<AiBurn>\upgcmd.exe' -i 'C:/Users/Public/<归档名>.img'    # 核 platform/product/media
   ```

   `platform` 不是目标芯片系列直接拒绝；改名后若 AiBurn 正加载旧名，同步改 `AiBurn.ini` 的 `image_path`。

7. **失败定位**（只列最常撞的四条，全表在 `docs/d213_build_guide.md` §7）：

   | 现象 | 原因 | 修法 |
   |---|---|---|
   | `riscv64-unknown-elf-gcc: not found` | `toolchain/bin` 软链没建或指错目录 | 按第 1 步重建软链 |
   | `scons: /usr/bin/env: 'python': No such file` | py27 环境没进 PATH | 把 `envs/py27/bin` 放到 PATH 前面 |
   | `AttributeError: 'deque' object ...` / `CPPDEFINES` 报错 | 宿主 scons ≥ 4.4 把 CPPDEFINES 改成 deque | 用 **scons 4.3.0**（venv 或 pip 固定版本），别用系统新版 |
   | `ModuleNotFoundError: menuconfig` 或配置项诡异丢失 | 宿主装了同名 `menuconfig` 模块，抢在 SDK 的 tools 前面 | `export PYTHONPATH=$PWD/kernel/rt-thread/tools` |
   | 编过了但启动一行输出没有 | 链接脚本没 `KEEP(.sysinitcall)`，被 `--gc-sections` 丢光 | 链接脚本补 `KEEP`，并核对 `.interrupt.text` 等段 |
   | 链接报 `print_stack` / `backtrace_call_stack` 未定义 | `rtconfig.py` 硬编码 `BACKTRACE = True`，汇编按老符号名调用 | 关 `BACKTRACE` 或补齐符号，不要只改汇编 |
   | 构建成功但开关没生效 | 变体第一行 `PRJ_DEFCONFIG_FILENAME` 不是自己 | 用 `mk-variant.py` 重派生 |
   | `undefined reference to rt_hwcrypto_*` 之类 | 父开关开了、依赖子开关没开 | 按报错的符号回查 `Kconfig` 的 `select` |
   | 产物里没有 `test_<x>` | 用例目录的 `SConscript` 门控没满足（不是 Kconfig） | 按 `GetDepend(...)` 开依赖 |

## 每版能烧的镜像必须保住三条命脉

自研内核/兼容层阶段，最容易犯的错是：**新镜像把手上的观测与恢复通道一起弄丢**。
一旦丢了，你看不见它在干什么，也发不出复位命令，只能靠人手拔插。

| 命脉 | 要求 | 丢了会怎样 |
|---|---|---|
| **console** | 最早阶段就能打印（`PRINTK`/直写 UART0），不依赖驱动框架、不依赖 shell | 现象与「板子死了」完全一样，无法区分 |
| **shell 或至少一个可执行命令** | 能发 `reset` / `reboot` | 失去软件复位能力，只能物理按键 |
| **bootloader 的 FORCE_UPGRADE** | 每次启动先探测 USB | 失去免按键进升级态的能力 |
| **看门狗（开发期必开）** | 开机早早启动、超时 5–10 秒、正常路径持续喂狗 | 板子卡死就永久静默，只能人工断电/按键，反复调试变成人肉劳动 |

2026-11-12 实测代价：s0 镜像（带 rtt2los）烧进去后 `Run APP` 之后再无输出，
而该镜像既没有 console 也没有 shell，于是「看不到 + 复位不了」同时成立，
只能靠人拔插 USB；期间把「USB 未枚举」误判成「板子断电」多花了一轮。

检查方法（每版烧录前）：`strings -a <img> | grep -c <你的 banner 关键字>` 至少 1；
烧后第一件事就是看有没有 banner，没有 banner 的镜像一律视为「不可用于验证」。

看门狗那条是 2026-11-12 补的：连续两次烧进「静默且不带看门狗」的镜像后，板子既不出字也不复位，
只能人拔插 USB；加了看门狗之后同样的情况会 10 秒自愈，可无人反复试。

## 接手别人已经搭好的环境时

**先看现场，再决定要不要动手。** 重复搭环境是最贵的浪费：一次 clone 6.4 GB 加解压工具链，
在公司网络上就是一小时起步，而这段时间什么结论都没有。

进场先跑这三条，能用就一个字节都别重下：

```bash
ls <工作目录>/work 2>/dev/null            # 已经有代码就没有 clone 的理由
cat <工作目录>/ENV-READY.md 2>/dev/null    # 上游给的现成路径与版本
git -C <SDK 根> rev-parse --short HEAD     # commit 对不对，对就继续
toolchain/bin/riscv64-unknown-elf-gcc --version   # 工具链在就不解压
```

判断标准：**能编出镜像就别重搭**。只有「编不出来且补不动」才算环境坏了。
重装工具链、换 scons 版本、重新 clone 都属于最后手段，动手前先说清现有环境哪里不满足。

## 验收

- `output/<prj>/images/` 下 `.img` 存在且 > 20 MB，`d21x.elf` 存在，mtime 属于本次构建。
- `upgcmd -i` 的 platform/product/media 三行与目标板一致，并把这三行贴进交付说明。
- 归档名符合 `<类>-<标识>_<MM-DD_HHMM>.img`（`rtos`/`linux`，无改动用 `base`），不用 `current`/`new`/裸 `d21x.img`。
- 变体：`.config` 里每个目标开关都是 `=y`（不是被 re-apply 重置），且第一行指向自己的文件名。
- 需要某个用例时：`toolchain/bin/riscv64-unknown-elf-strings d21x.elf | grep -x test_<x>` 有输出。
- 回归：`evals/d21x-image-build/evals.json`。
