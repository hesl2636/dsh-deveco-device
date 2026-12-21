---
name: "d21x-driver-port"
description: "把 RT-Thread 风格驱动整类迁到 LiteOS-M（rtt2los 路线）并上板验通：查并打开 defconfig 开关与 SConscript 门控、用阶梯法（一次只加一个/翻倍）定位「一开就不启动」、判 PASS 还是归属到环境受限。 用户说「迁移驱动」「把某某驱动在 LiteOS 上跑通」「驱动编译不过」「9 类驱动」「全开镜像起不来」 「开关开了没生效」时使用。不重写驱动到 OSAL（本路线不改 `bsp/artinchip/drv` 源码）、 不编镜像（走 d21x-image-build）、不烧录（走 d21x-image-burn）、不定性无输出（走 d21x-boot-diagnose）。"
placeholder: false
---

# d21x-driver-port（SK-30）— D21x 驱动迁移（RT-Thread → LiteOS-M，路线 X）

## 用途

让一整类驱动在 LiteOS-M 上「编得进、起得来、跑得出判据」。本 skill 只管**开关怎么开**和**开了之后
板上发生什么**；镜像产出、烧录、无输出诊断、用例批跑各有专管。

迁移的准确含义：**不改 `bsp/artinchip/drv/*` 源码**。保留 RT-Thread 风格驱动，把 RT-Thread 设备框架
原样编译在 `kernel/liteos_m/adapter/rtt2los/` 兼容层上。驱动能否用只取决于三件事：

1. defconfig 里 `AIC_*` 开关开全没有（含父开关与依赖子开关）；
2. 用例目录 `SConscript` 的 `GetDepend(...)` 满足没有（**用例看 SConscript，不看 Kconfig**）；
3. 该驱动在这块板上有没有硬件。

rtt2los 对驱动面是完备的（preflight 实测 201 个 `rt_*` 符号零缺口），**不要先怀疑兼容层**。

## 输入 / 输出

- 输入：A2T 树 `code/mh1000_code/luban/luban-lite`；产品配置
  `target/configs/d21x_d211db-v3-nand_rt-thread_liteos_defconfig`（**不改本体**）；
  目标驱动清单与它们的 Kconfig / SConscript。
- 输出：

  | 产物 | 位置 |
  |---|---|
  | 变体配置 | `target/configs/<...>_liteos_<sN>_defconfig`（用 `d21x-image-build` 的 `mk-variant.py` 派生） |
  | 编译证据 | `output/<prj>_<sN>/bsp/artinchip/drv/<x>/*.o`、`strings d21x.elf` 里的用例命令 |
  | 板上结论 | 每类驱动一行：PASS（带判据串）/ 环境受限 / 本板 N/A / 已知限制 |
  | 回写 | `references/known-limits.md`（新坑）+ 目标文档进度表 |

- 退出码：无（本 skill 是人机协作流程）；每阶判活以「板上有 `aic />` 且 `test_clock` 有回显」为准。

## 步骤

1. **查开关**（顺序固定，见 `references/kconfig-traps.md` §1）：父开关 → 驱动开关 → 用例门控。
   写 Kconfig 里不存在的符号会被静默丢弃，现象是「编过了但开关没生效」。

2. **派生变体配置，不改产品 defconfig**：

   ```bash
   cd <A2T>/luban/luban-lite/target/configs
   base=d21x_d211db-v3-nand_rt-thread_liteos_defconfig
   out=${base%_defconfig}_s6_defconfig
   cp "$base" "$out"
   sed -i "1s|.*|CONFIG_PRJ_DEFCONFIG_FILENAME=\"$out\"|" "$out"   # 第一行必须等于自己文件名
   printf 'CONFIG_AIC_USING_<X>=y\nCONFIG_AIC_<X>_TEST=y\n' >> "$out"
   ```

   第一行不改的话，每次 scons 都会 re-apply 产品配置、把新开关全部重置（现象：构建「成功」但开关没生效）。
   装了 `d21x-image-build` 时可以直接用它的 `mk-variant.py`（会去重、覆盖同名行）。构建、取产物、
   命名与 `upgcmd -i` 预检全部交 `d21x-image-build`。

3. **阶梯法：绝不上来全开**。「编译通过」不等于能上板——实测 35 驱动全开的镜像编得过，但卡在
   `Run APP` 后一行输出都没有。一阶一阶加，每阶上板判活：

   | 阶 | 加什么 | 实测结果 |
   |---|---|---|
   | base | 产品配置 | 起 |
   | s1 | +hrtimer | 起，`test_hrtimer` PASS（2 s 误差 14 µs） |
   | s2 | +epwm | 起 |
   | s3 | +can、i2c | 起 |
   | s4 | +gpai、psadc、i2s、ce | **卡 `Run APP`** |
   | s4a | s3 + gpai + psadc | **卡 `Run APP`** ← 元凶锁定 |
   | s4b | s3 + i2s + ce + hwcrypto | 起 |
   | s5 | 全开 33 驱动（除 GPAI） | 起，6 类用例 PASS |
   | s5b | s5a + GPAI2（轮询） | 起，`test_gpai` PASS |

   哪阶起不来就在那阶里再拆半。判活三条缺一不可：串口出 `aic />`、能发命令、有回显。

4. **定位「一开就不启动」先看引脚，别先二分驱动**：`pinmux.c` 里同一引脚可能被多个 `#ifdef` 段写，
   后写覆盖先写。已知 PA.0/PA.1 被 GPAI0/1 与 PSADC0/1 抢（就是 console 那两脚）。详见
   `references/kconfig-traps.md` §4 与 `references/known-limits.md` §1。

5. **判 PASS 用判据串**，不用「没报错」。判据表与批跑方式见 `d21x-case-run`；本 skill 只负责把
   门控开对，然后把结果按四类归位：

   | 归类 | 依据 |
   |---|---|
   | PASS | 日志出现该用例的成功标志（例 `test_ce all` → `AES-ECB-enc Test Success!`） |
   | 环境受限 | 缺对端/跳线/卡/喇叭，命令本身存在 |
   | 本板 N/A | 板卡无该硬件，或用例写死别家板卡通道 |
   | 已知限制 | 驱动能编但启不来，原因已定位（写进 `references/known-limits.md`） |

6. **回写**：新坑进 `references/known-limits.md`；某类驱动状态变化改目标文档进度表；
   引脚级防呆优先加 `#error`（编译期拦住比文档提醒可靠）。

## 验收

- 该类每个驱动的 `.o` 在 `output/<prj>_<sN>/bsp/artinchip/drv/<x>/` 存在，镜像生成成功。
- 每阶都取到「能起」的判据（`aic />` + 命令有回显）；起不来的阶写清元凶与拆分过程。
- 每个有硬件的驱动有一行结论：PASS 带判据串，其余说明归属（环境受限 / N/A / 已知限制）。
- 变体配置第一行指向自己，`.config` 里目标开关为 `=y`；产物取自 `output/<prj>_<sN>/`。
- 新坑已回写 `references/known-limits.md` 或 `references/kconfig-traps.md`。
- 回归：`evals/d21x-driver-port/evals.json`。

## USB Host / U 盘（已跑通，纯 Kconfig 适配，2026-11-10）

本工程的 USB 栈是 **cherryusb**（`packages/third-party/cherryusb/`）；产品配置默认只开 device 模式。
host 类源码齐全但默认关闭。**不要**去开 `RT_USING_USB_HOST`（RT-Thread 那套 usbhost），
否则会撞 `cherryusb/core/usbd_core.h:63: redefinition of 'struct usb_descriptor'`。

```kconfig
CONFIG_AIC_USING_USB1=y                    # USB1 控制器 = J21(USB1-HOST)；USB0 留作 device(烧录)
CONFIG_AIC_USING_USB1_HOST=y
CONFIG_LPKG_CHERRYUSB_HOST=y
CONFIG_LPKG_CHERRYUSB_HOST_SELECT=y
CONFIG_LPKG_CHERRYUSB_HOST_EHCI=y
CONFIG_LPKG_CHERRYUSB_HOST_MSC=y
CONFIG_LPKG_CHERRYUSB_HOST_MSC_TEMPLATE=y  # 自动挂载到 /udisk
```

实测（PASS）：

```
[I/USB] Loading msc class driver (interfaces :0)
[I/USB] Register MSC Class:/dev/sda
[I/DFS] usbh_enum: mount fs[elm] device[udisk] to /udisk ok.
fs write /udisk/hello.txt 1024   → 123 KB/s
ls /udisk                        → hello.txt 1024
fs read  /udisk/hello.txt        → 928 KB/s
```

坑：U 盘必须插 **J21**（J7 是 USB0-HOST，而 USB0 现在是 device 模式）；`df` 报
`dfs_statfs failed` 属正常（elm 不实现 statfs），用 `ls` + `fs write/read` 判。
