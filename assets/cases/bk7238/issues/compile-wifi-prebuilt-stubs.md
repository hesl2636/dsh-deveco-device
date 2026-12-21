# 简化掉bk7238SDK中wifi驱动编译，芯片适配不涉及
---
signature:
  - "undefined reference to rwnx_cal_"
  - "undefined reference to ke_msg_"
  - "undefined reference to vif_info_tab"
  - "undefined reference to strlen ARM9"
  - "multiple definition of boot_reset"
  - "undefined reference to _tcmbss_start"
chip: bk7238
phase: compile
levels: [L0]
task: validate_compile
arch: [arm9]
sdk_family: [beken-beken378]
layer: linker
verified_on: bk7238
---

# WiFi SoC 排除 WiFi 编译：预编译库符号 + musl strlen + boot_reset + _tcmbss 联合链接修复

## 症状

链接报大量 undefined：rwnx_cal_*/ke_msg_*/vif_info_tab/wpa_*/wlan_*（来自 prebuilt libdriver.a/libfunc.a），同时 strlen undefined；另有 boot_reset 多重定义与 _tcmbss_start/_tcmbss_end undefined。

## 根因

BK7238 是 WiFi SoC，SDK 预编译 libdriver.a/libfunc.a 是完整 WiFi 库，整体引用 WiFi 符号；排除 WiFi 源码后这些符号无人定义。
musl strlen-armv6t2.S 在 LOSCFG_ARCH_ARM_VER='armv7-m'（QEMU 默认）下对 ARM9/ARMv5TE/ARM mode 产生空目标；libsrc_s.a 含 FreeRTOS boot_handlers，与 LiteOS boot_handlers_liteos.S 的 boot_reset 冲突。
链接脚本没有 PROVIDE(_tcmbss_start/_tcmbss_end)，ITCM BSS 空范围符号缺失。

## 修复（可直接执行）

1. device/soc/beken/bk7238/BUILD.gn 的 libs 从 9 个减到 4 个：保留 gcc/driver/os/mbedtls，移除 src_s/func/misc/lwip/ble_pub。
2. 链接加 --gc-sections，编译加 -ffunction-sections，消除 libdriver.a 不可达 WiFi 代码。
3. 新增 device/soc/beken/bk7238/sdk/beken378/driver/entry/wifi_stub.c：提供 24 个 WiFi/power-save/ATE 空 stub，并提供 strlen 的 C 实现。
4. 链接脚本 GROUP 移除 newlib libc.a/libm.a/libnosys.a（-nostdlib 下找不到）。
5. 链接脚本增加 PROVIDE(_tcmbss_start = .); PROVIDE(_tcmbss_end = .);（ITCM BSS 空范围）。

## 验证

~~~bash
arm-none-eabi-nm out/bk7238/bk7238/OHOS_Image | grep -E " U (rwnx_cal_|ke_msg_|vif_info_tab|wpa_|wlan_)"
# 应无输出
arm-none-eabi-nm out/bk7238/bk7238/OHOS_Image | grep -w strlen
# 应有 T 定义（wifi_stub.c 的 C 实现）
ls -l out/bk7238/bk7238/OHOS_Image.bin
# 应生成镜像（本 run 为 174935 字节）
~~~

## 预防

WiFi SoC（BK7238/BK7259 等）排除 WiFi 编译时：prebuilt lib 是完整 WiFi 库，用 --gc-sections 消除不可达代码，并为可达引用提供签名匹配的 stub；musl strlen 在 ARM9 需 C shim；libsrc_s.a（FreeRTOS boot）与 LiteOS boot_handlers_liteos 符号冲突，LiteOS 适配移除 libsrc_s；链接脚本补齐 _tcmbss 符号。

## 关联

- 泛化：_generic/oh/build-diag.md SYMS#3（SDK 排除模块 weak stub）与 LIBC 相关条目。
