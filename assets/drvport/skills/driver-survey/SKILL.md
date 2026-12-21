---
name: "driver-survey"
description: "摸底待迁移驱动范围，输出驱动清单（单元、层、启用状态、规模、预编译库）、绑定的硬件或芯片（寄存器基址、IRQ、时钟/复位、compatible、Kconfig 器件选项、板级引脚与总线取值、芯片/IP 版本条件）、驱动之间的依赖关系（include、跨单元调用、Kconfig depends/select），并按\"源码不保留源 OS 定义\"原则给每个驱动标迁移动作（直接复用、改写源码、预编译库进适配层）。当用户要求列出要迁移哪些驱动、驱动绑定什么硬件、驱动间依赖、评估驱动迁移范围或工作量时使用。不扫描 OS API 本身（交 osapi-scan）、不迁移驱动代码、不做板测。"
placeholder: false
---

# driver-survey（SK-19）

## 用途

对产品源码树按"驱动单元"产出可 diff 的驱动摸底：哪些驱动在目标配置下启用、各自绑定哪些 SoC IP 或外设芯片与板级资源、单元之间如何依赖，以及每个单元的迁移动作——reuse（与 OS 无关，直接复用）、rewrite（源码引用源 OS，按 KB-01 原则改为 OSAL/LiteOS，不保留源 OS 定义）、adapter（以预编译库交付且库依赖源 OS 真实符号，只能由适配层提供）。执行本 skill 私有脚本 driver_survey.py（SC-03），复用 osapi-scan（SK-17）产物，归类 atomic（docs/naming.md（RE-02）§3）。不扫描 OS API、不改驱动与构建配置、不判断驱动功能是否正确。

## 输入 / 输出

- 输入：
  - 源码树根目录 `<ROOT>`；驱动单元根目录及深度（`DIR[:DEPTH]`，见步骤 1）。
  - 目标配置的完整 .config（含默认值，由构建系统展开 defconfig 得到；只给 defconfig 会漏掉默认 y 的项）。bootloader 与应用分开配置的产品各需一份。
  - osapi-scan 产物 `<OUT>/osapi-scan.json`（带 `--os-impl` 扫描；缺省时不标迁移动作）。
- 输出：
  - `<OUT>/driver-survey.json`（schema driver-survey/v1）：summary（含 migration_enabled）、groups（同名单元跨层聚合，如 drv/i2c + hal/i2c）、units（configs.gating_clauses、enabled、migration、files/loc、libs、hw、init_funcs、shell_cmds、osapi.total/by_category/lib_undef、deps_out/deps_in）、edges（include/call/kconfig 计数与代表符号）。
  - `<OUT>/driver-survey.md`：迁移动作说明 + 驱动清单表 + mermaid 依赖图（按权重前 80 条边）。

## 步骤

私有脚本位于本 SKILL.md 所在目录的 scripts/ 子目录；下文 <skill-dir> = 本 SKILL.md 所在目录。

1. 确定驱动单元根（按产品目录形态选，同一产品可多个）
   - SoC 驱动按"IP × 层"组织（luban-lite）：`--unit-root bsp/artinchip/drv --unit-root bsp/artinchip/drv_bare --unit-root bsp/artinchip/hal`；外设按"类/芯片"组织：`--unit-root bsp/peripheral:2`。
   - Linux/Kbuild 与 Zephyr 形态：`--unit-root drivers:2`；ESP-IDF：`--unit-root components:1`。
   - 规则：DEPTH 为最大深度；目录直接含源文件或 .a/.so，或其子目录全是 inc/src/include/lib/port 等布局目录时，在该层成为一个单元。
   - `ls <ROOT>/<DIR>` 不存在 → **停止并升级**。
2. 生成完整 .config
   - Kconfig 产品：应用目标 defconfig 后复制 `.config` 到 /tmp，再恢复工作区原 `.config`（luban-lite：`scons --apply-def=<defconfig>`，需 `PYTHONPATH=kernel/rt-thread/tools`）。
   - 无法生成 → 不带 `--config` 执行，enabled 全为 null，交付报告注明"未判定启用状态"。
3. 执行摸底
   ```
   python3 <skill-dir>/scripts/driver_survey.py --root <ROOT> --unit-root <DIR[:DEPTH]> [--unit-root ...] \
     --config /tmp/<target>.config --osapi-json <OUT>/osapi-scan.json [--source-os <源OS>] \
     -o <OUT>/driver-survey.json --md <OUT>/driver-survey.md
   ```
   - 退出码 0 → 继续；2（路径错误）或 4（未发现单元）→ 回步骤 1 修正单元根，仍失败 → **停止并升级**。
4. 结果自检
   - summary.units >0；带 --config 时 enabled 为 null 的单元逐个列出，比例 >20% → 检查构建脚本形态是否受支持（SConscript、Kbuild Makefile、CMakeLists），不受支持 → **停止并升级**。
   - 抽查 3 个已知启用的驱动（存储、显示、触摸）：enabled=true，gating_clauses 与 .config 一致，hw 中寄存器基址/IRQ 或 Kconfig 器件选项、board_values/class_values 中引脚与总线取值与板级资料一致；不一致 → **停止并升级**。
   - 被依赖最多的单元（edges 按 to 计数前 5）应为公共基础模块（时钟、GPIO、DMA、打印）；出现业务无关单元 → 查看该边 symbols，属同名函数误连时在报告标注。
5. 判读与交付报告
   - 迁移范围 = enabled=true 的单元，按 migration 分组给数量：rewrite 单元按 osapi.by_category 估改写量，调用点改写方式按 osapi-map（SK-18）报告；reuse 单元原样复用。
   - HAL 层出现 rewrite 单元 → 单列引用点：改写与宪法红线"HAL 零修改"（AGENTS.md 红线引用）冲突，是否改、如何改 **停止并升级**，由人工裁决。
   - adapter 单元（含 rewrite+adapter）单列 lib_undef：这些符号必须出现在 osapi-map 的 adapter_keep 中；libs 非空但 lib_undef 为空的单元（库只用同前缀自有符号或与 OS 无关）记为可直接复用的库。
   - 依赖关系：给出启用单元之间的依赖边，以及启用单元依赖未启用单元的边（配置缺口）。
   - bootloader 与应用分配置的产品，两份 .config 各跑一次，报告分别给出。

## 验收

- 退出码 0；driver-survey.json（schema driver-survey/v1）与 driver-survey.md 生成，同一输入重跑 diff 为空。
- 驱动清单：每个单元含 enabled、migration、files/loc、libs、configs.gating_clauses。
- 绑定的硬件或芯片：每个启用单元的 hw 至少一项非空；全空的启用单元在报告列出并说明。
- 驱动之间的依赖关系：edges 非空，md 含 mermaid 图。
- D213 基准（luban-lite，demo128-nand_rt-thread_oh 配置）：129 个单元（87 组），启用 45 个（drv 21 / hal 19 / 外设 5），其中 rewrite 32（drv 21、外设 5、hal 6）、reuse 13（均为 hal）；hal 的 6 个 rewrite 单元（i2c、mtop、psadc、qspi、uart、wri）各只有 1–4 处头文件或日志引用；gt911 绑定 i2c3、RST=PA.8、INT=PA.9；realtek 绑定 sdio、PD.1 供电，库内 rt_md5_* 等为 Realtek 自有符号，不判 adapter；依赖边 236 条；耗时 ≤1 分钟（实测约 20 秒）。
- 回归：evals/driver-survey/case-01-d213-survey.md。
