# 打包镜像时没有bootloader，单独app无法启动
---
signature:
  - "OHOS_Image.bin 烧录不启动"
  - "flash 0x0 0e 00 00 ea"
  - "BK7238 ROM bootloader app bin"
  - "beken_packager all_2M.1220.bin"
chip: bk7238
phase: flash
levels: [L0]
task: validate_flash
arch: [arm9]
sdk_family: [beken-beken378]
layer: flash
verified_on: bk7238
---

# BK7238 不能直接烧裸 app bin：必须 bootloader+app 打包

## 症状

烧录 OHOS_Image.bin（裸 app，头部 0e 00 00 ea = B boot_reset）后设备不启动，35s 串口采集仅 1-3 字节 0x00（复位噪声），无 B1/K1/S1/T1 日志。

## 根因

BK7238 ROM bootloader 期望 flash @0x0 是 bootloader（头部 ac 00 00 ea = B bootloader 入口）。
OHOS_Image.bin 是裸 app（头部 0e 00 00 ea），ROM 不识别 @0x0 的 app，不加载。
SDK 原始烧录镜像 all_2M.1220.bin / .rbl 都是 bootloader+app 打包格式，OH 构建默认只输出裸 bin。

## 修复（可直接执行）

1. 用 SDK tools/beken_packager/ 打包：
   bootloader_bk7238_uart1_v1.0.15.bin（@0x0，size=65280）
   + out/bk7238/bk7238/OHOS_Image.bin（@0x11000，size=1156K）
   → all_2M.1220.bin。
2. 工具：tools/beken_packager/beken_packager（Linux ELF）或 beken_packager_wrapper（Python）；参数按 SDK 原始打包脚本/wrapper --help。
3. 把 all_2M.1220.bin 复制到 out/bk7238/bk7238/ 并按 SDK 烧录流程烧录。

## 验证

~~~bash
xxd -l 4 out/bk7238/bk7238/all_2M.1220.bin
# 应为 ac 00 00 ea（bootloader）
xxd -s 0x11000 -l 4 out/bk7238/bk7238/all_2M.1220.bin
# 应为 0e 00 00 ea（app）
~~~

## 预防

BK7238（及 Beken beken378 系列）烧录必须用 beken_packager 打包 bootloader+app（all_<size>.1220.bin），不能直接烧裸 app bin；OH 构建默认输出裸 bin，需额外打包步骤。

## 关联

- 后续：打包后仍可能因 app 链接基址不对不启动（见 flash-app-link-base-10000）。
