# AP/CP 打包 + copy table 置空：NS offset 地址 CP Secure 不认

```yaml
---
signature:
  - "copy_table_start == copy_table_end"
  - "zero_table 空"
  - "CP 启动代码遍历 copy table 失败"
  - "NS offset 0x04000000"
  - "CP Secure 模式不认 NS 地址"
  - "AP 手动拷贝 .data"
  - "all-app.bin 打包"
  - "OHOS_Image padding 0xFF"
  - "dd 偏移 0x1EB000"
  - "primary_ap_app 分区"
chip: bk7259
phase: flash
levels: [L0]
task: validate_flash
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: linker
verified_on: bk7259
---
```

## 症状

AP/CP 双核芯片打包烧录后，CP 启动代码遍历 copy table 时访问失败——copy table 条目的 flash 地址含 NS offset（0x04000000），CP 运行在 Secure 世界不认 Non-Secure 地址，导致 .data 拷贝异常或卡死。

## 根因

BK7259 是 AP（Cortex-M55，Non-Secure 世界）+ CP（Cortex-M52，Secure 世界）双核芯片：

- **AP 的 flash 地址含 NS offset**：AP 运行在 Non-Secure 世界，flash 地址为 `0x04xxxxxx`（NS offset = 0x04000000）。例如 `__data_flash_begin = 0x04225D84`
- **CP 运行在 Secure 世界**：CP 的地址空间不含 NS offset，CP 启动代码遍历 copy table 时，条目地址 `0x04xxxxxx` 在 CP 看来是非法地址
- **Armino SDK 启动代码共用**：CP 启动代码（`_soc_start`）遍历 copy/zero table 做 .data 拷贝和 .bss 清零——如果 copy table 不为空，CP 会尝试用 NS 地址拷贝 → 失败

## 修复（可直接执行）

### 1. 链接脚本：copy/zero table 置空

`device/board/bekencorp/bk7259/liteos_m/linker/bk7259_ap_bsp.ld`：

```ld
.copy.table :
{
    . = ALIGN(4);
    __copy_table_start__ = .;
    /* OH 适配：copy table 条目地址含 NS offset(0x04...)，CP secure 模式不认
     * 让 copy table 空（start==end），CP 跳过复制，AP startup 自己处理 .data */
    __copy_table_end__ = .;
} > FLASH
.zero.table :
{
    . = ALIGN(4);
    __zero_table_start__ = .;
    /* 同上：zero table 空，AP startup 自己处理 .bss */
    __zero_table_end__ = .;
} > FLASH
```

### 2. AP entry_main 手动拷贝 .data / 清零 .bss

`device/board/bekencorp/bk7259/liteos_m/src/main.c`：

```c
void entry_main(void)
{
    extern uint32_t __data_flash_begin[];  /* 0x04225D84（含 NS offset，AP 可访问） */
    extern uint32_t __data_start__[];      /* 0x2C182000（RAM VMA） */
    extern uint32_t __data_end__[];        /* 0x2C182F88 */
    extern uint32_t _bss_start[];
    extern uint32_t _bss_end[];
    uint32_t *src = __data_flash_begin;
    uint32_t *dst = __data_start__;
    /* 手动拷贝 .data（AP 在 NS 世界可访问 0x04xxxxxx 地址） */
    while (dst < __data_end__) { *dst++ = *src++; }
    /* 手动清零 .bss */
    for (dst = _bss_start; dst < _bss_end; ) { *dst++ = 0; }

    BoardInit();
    LOS_KernelInit();
    /* ... */
}
```

### 3. AP/CP 打包流程

```bash
# OHOS_Image.bin → padding 到 AP 分区大小 → 写入 all-app.bin
OHOS_IMG="out/bk7259/bk7259/OHOS_Image.bin"
PADDED_IMG="out/bk7259/bk7259/OHOS_Image_padded.bin"
AP_PARTITION_SIZE=$((0x122000))   # 1156KB（Armino primary_ap_app 分区）

# 1. 复制 + 0xFF padding（flash 空白值）
cp "$OHOS_IMG" "$PADDED_IMG"
PAD_SIZE=$((AP_PARTITION_SIZE - $(wc -c < "$OHOS_IMG")))
dd if=/dev/zero bs=4096 count=$((PAD_SIZE / 4096)) 2>/dev/null | tr '\000' '\377' >> "$PADDED_IMG"

# 2. 写入 Armino all-app.bin 的 AP 分区偏移
cd /root/armino/bk_avdk_smp
ALL_APP="build/bk7259/app/package/all-app.bin"
AP_OFFSET=$((0x1EB000))   # AP 分区在 all-app.bin 中的偏移
dd if="$PADDED_IMG" of="$ALL_APP" bs=4096 seek=$((AP_OFFSET / 4096)) conv=notrunc

# 3. 拷贝最终镜像
cp "$ALL_APP" out/bk7259/bk7259/all-app.bin
```

## Armino 分区表（BK7259 8M Flash）

| 分区 | 大小 | 说明 |
|---|---|---|
| primary_bootloader | 64K (0x10000) | 引导加载器 |
| primary_cp_app | 1440K (0x168000) | CP 固件（Armino SDK） |
| primary_ap_app | 1156K (0x122000) | AP 固件（OHOS_Image） |
| ota | 1428K | OTA 数据 |
| usr_config | 60K | 用户配置 |
| sys_rf | 4K (0x7FE000) | 射频校准 |
| sys_net | 4K (0x7FF000) | 网络配置 |

- all-app.bin = bootloader + CP + AP 合并镜像
- AP 在 all-app.bin 中偏移 0x1EB000
- AP 分区大小 0x122000（1187840 bytes）
- OHOS_Image 实际 239KB，占用率 20.6%，剩余 0xFF 填充

## 验证

```bash
# 1. 确认 copy/zero table 置空（start==end）
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep "copy_table\|zero_table"
# __copy_table_start__ 和 __copy_table_end__ 地址应相同
# __zero_table_start__ 和 __zero_table_end__ 地址应相同

# 2. 确认 .data flash 地址含 NS offset
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep "__data_flash_begin"
# 应为 0x04xxxxxx（含 NS offset 0x04000000）

# 3. 确认 entry_main 有手动拷贝
grep "data_flash_begin\|data_start__\|data_end__\|_bss_start\|_bss_end" \
    device/board/bekencorp/bk7259/liteos_m/src/main.c

# 4. 确认打包后镜像大小
ls -la out/bk7259/bk7259/all-app.bin
# 应为 ~3.1MB（bootloader + CP + AP 合并）

# 5. 烧录验证：AP 启动输出 "B1"（BoardInit 成功 = .data/.bss 正确）
```

## 预防

1. **双核安全模式芯片（AP Non-Secure + CP Secure）**：copy/zero table 条目的 flash 地址含 NS offset，CP Secure 世界不认 → 必须置空 copy/zero table，AP startup 手动拷贝
2. **NS offset 识别**：AP flash 地址以 `0x04xxxxxx` 开头（NS offset = 0x04000000），物理地址 = flash_addr - 0x04000000
3. **打包格式**：AP/CP 合并镜像（all-app.bin）= bootloader + CP + AP，AP 在固定偏移处，OHOS_Image 需 padding 到分区大小（0xFF 填充）
4. **padding 值**：用 0xFF（flash 空白值），不用 0x00（flash 擦除态是 0xFF）
5. **dd conv=notrunc**：写入 all-app.bin 时不截断文件（保留 CP/bootloader 部分）

## 关联

- 前置：GLS 链接脚本生成（.copy.table / .zero.table 段定义）
- 前置：compile-ld-preprocess.md（链接脚本 C 预处理 + IRAM 共址问题）
- 同期：CP/AP UART 分时复用（runtime-cp-ap-uart-timeshare.md）
- 泛化：所有 AP Non-Secure + CP Secure 双核芯片（TrustZone 隔离）都会遇到 copy table NS offset 冲突
