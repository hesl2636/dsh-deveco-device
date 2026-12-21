# 编译验证（L0）

> `compile.md` 的 L0 层级特化。
> **工具链前缀不硬编码**：`<toolchain>` 取 PROJECT.md 的 `toolchain`（cortex-m → `arm-none-eabi-`；rv32* → `riscv32-unknown-elf-` / `riscv-wch-elf-`）。符号集按 arch 分列表。

## 执行步骤

1. **gn_gen 轻量验证**：修改 debug.config / config.gni 的 Kconfig 字段后，不触发全量编译，仅验证 config.h 生成

   ```bash
   grep "LOSCFG_ARCH_ARM_VER" out/<product>/<product>/config.h    # cortex-m 专属（riscv32 跳过）
   grep "LOSCFG_SOC_COMPANY" out/<product>/<product>/config.h     # 两架构通用
   ```

   - 值不匹配预期 → read debug.config 检查 LOSCFG_ 前缀 → edit 补前缀 → 重新 gn gen

2. **产物验证 checklist**：编译后按以下逐项检查

   ```bash
   PRODUCT="<product>"
   VENDOR="<vendor>"
   TC="<toolchain 前缀>"          # 如 arm-none-eabi- / riscv32-unknown-elf-
   IMG="out/${PRODUCT}/${PRODUCT}/OHOS_Image"

   # 1. 产物存在
   ls -la "$IMG.bin" || echo "✗ OHOS_Image.bin 不存在"

   # 1b. 烧录输入就绪（flash_method=厂家工具 且 非零基址芯片；零基址芯片跳过本项）
   #     .hex 不是构建产物；转换与地址校验见 ../flash/flash-l0.md 步骤 1
   head -1 "${IMG}_elf.hex" 2>/dev/null | grep -q "^:02000004" \
       && echo "✓ ${IMG}_elf.hex 首行为 type04 线性地址记录" \
       || echo "✗ 缺 ${IMG}_elf.hex 或首行非 type04——按 ../flash/flash-l0.md 步骤 1 从本轮 ELF 重转"

   # 2. size 合理（text < Flash 50%）
   "${TC}size" "$IMG"

   # 3. zinitcall 段非空（初始化注册函数已链接）——两架构一致
   "${TC}nm" "$IMG" | grep -q "zinitcall" || echo "✗ zinitcall 段为空"
   ```

   **4. 关键符号存在且已定义——按 arch 取列**：

   cortex-m：
   ```bash
   "${TC}nm" "$IMG" | grep -q "T Reset_Handler"     || echo "✗ Reset_Handler 未定义"
   "${TC}nm" "$IMG" | grep -q "T OHOS_SystemInit"   || echo "✗ OHOS_SystemInit 未定义"
   "${TC}nm" "$IMG" | grep -q "T _sidata\|A _sidata" || echo "✗ _sidata 未定义"
   "${TC}nm" "$IMG" | grep -qE "[BA] __heap_start"  || echo "✗ __heap_start 未定义"
   "${TC}nm" "$IMG" | grep -qE "[BA] __heap_end"    || echo "✗ __heap_end 未定义"
   "${TC}nm" "$IMG" | grep -q "B _estack"            || echo "✗ _estack 未定义"
   # 4b. 堆栈不重叠（从 ELF 符号表读实值，不依赖 .ld 里写了什么；两种布局任一成立即不重叠：
   #     heap 在栈上方 → __heap_start ≥ _estack；heap 在栈下方 → __heap_end ≤ 栈底）
   HEAP_START=$("${TC}nm" "$IMG" | grep " __heap_start$" | awk '{print "0x"$1}' | head -1)
   HEAP_END=$("${TC}nm"   "$IMG" | grep " __heap_end$"   | awk '{print "0x"$1}' | head -1)
   STACK_BASE=$("${TC}nm" "$IMG" | grep " _stack_base$\| _sstack$" | awk '{print "0x"$1}' | head -1)
   STACK_TOP=$("${TC}nm"  "$IMG" | grep " _estack$"      | awk '{print "0x"$1}' | head -1)
   if [ -z "$HEAP_START" ] || [ -z "$HEAP_END" ] || [ -z "$STACK_TOP" ]; then
       echo "✗ 堆/栈界符号缺失（heap_start=$HEAP_START heap_end=$HEAP_END estack=$STACK_TOP）"
   elif [ "$((HEAP_START))" -ge "$((STACK_TOP))" ] \
        || { [ -n "$STACK_BASE" ] && [ "$((HEAP_END))" -le "$((STACK_BASE))" ]; }; then
       echo "✓ heap[$HEAP_START,$HEAP_END) 与栈不重叠"
   else
       echo "✗ heap[$HEAP_START,$HEAP_END) 与栈重叠（sstack=$STACK_BASE estack=$STACK_TOP）——运行期随机 HardFault"
   fi
   # 4c. heap 实值 ≥ 下限（下限 = SA 表 linker_script.sdk_heap_config.oh_required_size：
   #     余量档判"够不够"，定值档判"写没写对"。值从符号表算，别用 size 的 bss 反推——bss 含 NOLOAD 的 heap/stack）
   FLOOR=$(sed -n 's/.*oh_required_size: *\([^ #]*\).*/\1/p' ".conductor/contracts/sdk_analysis_<chip>.yml" | head -1)
   HEAP_BYTES=$(( HEAP_END - HEAP_START ))
   if [ -z "$FLOOR" ]; then echo "⚠ SA YAML 无 oh_required_size，跳过下限比对（回 sdk_analysis heap 表补）"
   elif [ "$HEAP_BYTES" -ge "$((FLOOR))" ]; then echo "✓ heap=${HEAP_BYTES}B ≥ 下限 ${FLOOR}B"
   else echo "✗ heap=${HEAP_BYTES}B < 下限 ${FLOOR}B（静态段吃太多 / 定值写小）"; fi
   ```

   riscv32（rv32*）：
   ```bash
   "${TC}nm" "$IMG" | grep -q "T _start"             || echo "✗ _start 未定义"
   "${TC}nm" "$IMG" | grep -q "T OHOS_SystemInit"    || echo "✗ OHOS_SystemInit 未定义"
   "${TC}nm" "$IMG" | grep -q "__data_load_start"    || echo "✗ __data_load_start 未定义（拷贝源）"
   "${TC}nm" "$IMG" | grep -q "__heap_size"          || echo "✗ __heap_size 未定义（size 语义堆界）"
   "${TC}nm" "$IMG" | grep -q "__start_and_irq_stack_top" || echo "✗ __start_and_irq_stack_top 未定义（初始栈）"
   "${TC}nm" "$IMG" | grep -q "T HalTrapVector"      || echo "✗ HalTrapVector 未定义（单 trap 入口）"
   # 4c. heap 实值 ≥ 下限（rv32 的 __heap_size 是 size 语义绝对值，本身就是字节数）
   FLOOR=$(sed -n 's/.*oh_required_size: *\([^ #]*\).*/\1/p' ".conductor/contracts/sdk_analysis_<chip>.yml" | head -1)
   HEAP_SIZE=$("${TC}nm" "$IMG" | grep " __heap_size$" | awk '{print "0x"$1}' | head -1)
   if [ -z "$FLOOR" ]; then echo "⚠ SA YAML 无 oh_required_size，跳过下限比对"
   elif [ -z "$HEAP_SIZE" ]; then echo "✗ __heap_size 符号缺失，无法比对下限"
   elif [ "$((HEAP_SIZE))" -ge "$((FLOOR))" ]; then echo "✓ heap=${HEAP_SIZE}B ≥ 下限 ${FLOOR}B"
   else echo "✗ heap=${HEAP_SIZE}B < 下限 ${FLOOR}B（静态段吃太多 / 定值写小）"; fi
   ```

   **5. 异常处理指向 LiteOS-M——按 arch 取列**：
   ```bash
   # cortex-m
   "${TC}objdump" -t "$IMG" | grep -q "HalExcHardFault" || echo "✗ HardFault 未指向 HalExcHardFault"
   # riscv32：trap 入口在内核 arch（.interrupt.HalTrapVector.text 段）
   "${TC}objdump" -t "$IMG" | grep -q "HalTrapVector"   || echo "✗ mtvec 目标 HalTrapVector 未链接"
   ```

   > 以下命令沿用上方定义的 `PRODUCT` / `VENDOR` 变量。

   **Kconfig 产物校验**（cortex-m 专属——riscv32 无 LOSCFG_ARCH_ARM_VER，SOC_COMPANY 检查仍适用）：
   ```bash
   ARCH_VER=$(grep "LOSCFG_ARCH_ARM_VER" out/${PRODUCT}/${PRODUCT}/config.h | sed 's/.*"//;s/".*//')
   SOC_COMPANY=$(grep "LOSCFG_SOC_COMPANY" out/${PRODUCT}/${PRODUCT}/config.h | sed 's/.*"//;s/".*//')
   [ "$SOC_COMPANY" = "$VENDOR" ] || echo "✗ SOC_COMPANY=$SOC_COMPANY 不匹配目标厂商$VENDOR，检查 debug.config 的 LOSCFG_ 前缀"

   "${TC}nm" out/${PRODUCT}/${PRODUCT}/libs/libmusl-c.a 2>/dev/null | grep -q "T memcpy" || \
       echo "✗ libmusl-c.a 缺少 memcpy，检查 LOSCFG_ARCH_ARM_VER 是否为正确值"
   ```

   **向量表 Thumb bit 校验**（cortex-m 专属）：
   ```bash
   python3 -c "
   import struct
   with open('out/${PRODUCT}/${PRODUCT}/OHOS_Image.bin','rb') as f: d=f.read(64)
   for i in range(1,16):
       val=struct.unpack_from('<I',d,i*4)[0]
       if val and not (val&1):
           print(f'✗ 向量表[{i}] = 0x{val:08X} 缺少 Thumb bit (bit0=0)')
   " || echo "⚠️ 无法执行向量表检查"
   ```

   **trap 入口校验**（riscv32 替代向量表——无向量表，改查 mtvec 目标与段对齐）：
   ```bash
   "${TC}objdump" -h "$IMG" | grep "interrupt.HalTrapVector.text" || echo "✗ .interrupt.HalTrapVector.text 段缺失"
   "${TC}nm" "$IMG" | grep " _start$" || echo "✗ 入口符号 _start 缺失"
   ```

3. **同芯片在库：产物 diff 复核**（可选，cases 库存在时）

   `cases/<chip>/platforms/<chip>.md` 存在时，编译验证后追加机械 diff——最快的版本漂移定位：

   ```bash
   LOCAL_TCFG="device/board/<vendor>/<board>/liteos_m/include/target_config.h"
   LOCAL_LD="device/board/<vendor>/<board>/liteos_m/linker/<chip>.ld"
   # merge 模式链接脚本：device/soc/<vendor>/<chip>/sdk/lib/gcc/<chip>_flash.ld

   # 项 1：内核参数（GKI 产物）
   diff "$LOCAL_TCFG" cases/<chip>/configs/target_config.h
   # 项 2：链接脚本（GLS 产物）
   diff "$LOCAL_LD" cases/<chip>/configs/<chip>.ld
   ```

   - **零 diff** → 与案例库一致
   - **有 diff** → 逐处判定：路径/版本差异（不影响功能）记录即可；实测值漂移交用户决策
   - config.gni / config.json 项：待库内整文件快照补齐后加入

4. **失败处理**：查错误分类 → 修复 → 按重建规则重建 → 重试，循环直至成功
   - 通用错误分类见 `compile.md` 步骤 4，L0 特有错误见下表

   | 错误特征 | 根因 | 修法 |
   |---------|------|------|
   | `undefined reference to memcpy/printf` | musl 未编译 libc 函数 | 查 config.h LOSCFG_ARCH_ARM_VER（cortex-m），修 debug.config LOSCFG_ 前缀 |
   | `region RAM overflowed by N bytes` | RAM 不够（MCU 链接器） | 缩 `_STACK_SIZE` / 裁组件静态占用（heap 是余量，缩栈与裁静态会直接变大 heap） |
   | `undefined reference to Reset_Handler`（cortex-m） | BOARD_SOC_FEATURE 依赖链断裂 | board BUILD.gn 添加 deps = ["liteos_m:bsp_config"] |
   | `cannot find entry symbol`（cortex-m） | -e 参数带空格 | `"-e Reset_Handler"` 改 `"-eReset_Handler"`（config.gni board_ld_flags；riscv32 无 -e，入口由 .ld 的 ENTRY(_start) 承担） |
   | `#error ... HWI_WITH_ARG`（riscv32） | `LOSCFG_PLATFORM_HWI_WITH_ARG` 未置 1 | target_config.h `#define LOSCFG_PLATFORM_HWI_WITH_ARG 1` |
   | 大面积 `undefined reference to Arch*`（riscv32） | arch 模块静默不选 | 核对 board_cpu/board_arch 与 SDK arch 配置 |
   | `undefined reference to LiteParamService` | 缺 stub（liteos 组件） | board.c 加 weak stub；完整参数子系统集成属 XTS 阶段（见 `../xts/xts-l0.md` §参数子系统集成） |
   | `FAILED: obj/.../*.o` + gcc error in .S | 汇编编译失败 | read .S 定位 + edit 修汇编 |
   | 驱动 `.o` 为空 / 驱动符号 undefined | SDK 驱动配置复制厂家默认（ENABLED 全关） | 按芯片自建配置，所用驱动 `ENABLED=1` |
   | `#error "No mbedtls_ms_time available"` | mbedtls 缺 `MBEDTLS_PLATFORM_MS_TIME_ALT` | 定义宏 + 提供 `mbedtls_ms_time` 实现 |
   | `Unable to load BUILD.gn`（device_attest_lite） | 缺 `hal_token` | 从 config.json 移除 `device_attest_lite` |
   | 运行时 `INVSTATE` in memcpy/vsprintf | BUILD.gn `libs` 含 `"c"`（newlib 引入） | 移除 `"c"`，musl libc 自动链接 |
   | GN 依赖图冲突 | vendor/product BUILD.gn 有 `deps` | 改为空 group |
   | 结构体布局头文件变更后 samgr 崩溃 / 寄存器弹出填充值（0x10101010 类） | 增量编译新旧 .o 按不同布局混链（depfile 盲区） | `rm -rf out/<product>` 全量重建 |

   - 修复后按改动类型确定重建范围：

   | 改动类型 | 重建方式 | 原因 |
   |---------|---------|------|
   | 链接脚本（`.ld`） | `rm -rf out/<product>` 全量 | 链接地址/段布局变化影响所有 .o 的重定位 |
   | config.gni（board_cflags / board_ld_flags） | `rm -rf out/<product>` 全量 | 编译/链接选项变化影响所有编译单元 |
   | kernel_configs（debug.config 的 LOSCFG_ 前缀） | `rm -rf out/<product>` 全量 | Kconfig 变化可能影响条件编译分支 |
   | 结构体布局头文件（los_task.h / los_arch_context.h 等） | `rm -rf out/<product>` 全量 | depfile 盲区：增量编译新旧 .o 按不同布局混链 |
   | target_config.h 中的宏（OS_SYS_CLOCK 等） | 定向删 .o：`find out/<product> \( -name "*pmutimer*" -o -name "*los_tick*" \) -delete` | ccache 缓存：`hb clean` 不清 ccache，依赖被修改宏的 .o 可能用旧值编译 |

   > `hb clean` / `oh_compile(clean=true)` 不清 GN 缓存和 ccache，不能替代全量重建。
