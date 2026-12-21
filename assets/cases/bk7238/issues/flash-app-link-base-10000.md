# bootloader结束跳转app地址错误，导致反复重启
---
signature:
  - "go os_addr(0x10000) 无输出"
  - "app link 0x11000 silent"
  - "ARM ANOMALY SWI 0x33A0"
  - "bootloader 64KB link"
  - "link 0x0 packager relocate"
chip: bk7238
phase: flash
levels: [L0]
task: validate_flash
arch: [arm9]
sdk_family: [beken-beken378]
layer: linker
verified_on: bk7238
---

# BK7238 app 必须链接到 flash 0x10000：0x11000 静默、0x0 地址错位

## 症状

打包烧录后 bootloader 打印 go os_addr(0x10000)，随后无 app 输出或反复 [ARM ANOMALY]（SWI）重启；把 app 链接到 0x11000 时 bootloader 完全静默不跳转。

## 根因

BK7238 bootloader 要求 app 链接到 flash 64KB 位置（logic 0x10000）；分区表 phy=0x11000、logic=0x10000。
链接 0x11000 时 bootloader 校验失败，不跳转（静默）；链接 0x0 时打包器把 <0x10000 的向量字面量 +0x10000 重定位，校验通过但代码绝对地址错位，异常落到 bootloader 向量。
打包器只对 <0x10000 的向量字面量做 +0x10000 重定位，链接 0x10000 时不会二次重定位。

## 修复（可直接执行）

1. device/soc/beken/bk7238/sdk/build/bk7238_ohos.lds 的 flash MEMORY ORIGIN 从 0x0 改为 0x10000。
2. 打包仍用 start_addr 0x11000（物理分区不变）。
3. 不要手工重定位向量表；确认打包器只插入/重定位前 32 字节。
4. clean 编译并重新生成 all_2M.1220.bin。

## 验证

~~~bash
arm-none-eabi-nm out/bk7238/bk7238/OHOS_Image | grep -w _vector_start
# 应为 0x00010000
grep -n "ORIGIN" device/soc/beken/bk7238/sdk/build/bk7238_ohos.lds | head
# flash 应为 ORIGIN = 0x10000
# 上板日志应为 go os_addr(0x10000) 后出现 U1/K1/D1/S1/T1/T2 与 hiview init success
~~~

## 预防

L0 适配启动前先确认 bootloader 对 app 链接基址的硬性要求（查 bootloader 字符串/分区表 phy-logic 映射），不要假设链接地址=烧录地址；Beken 系列尤其注意 64KB 链接要求。

## 关联

- 合并来源：flash/15183824（CRC 假说经回写修正为链接基址）与 flash/10170288（链接 0x10000 的最终方案）。
- 前置：flash-bootloader-app-package（先打包再谈链接基址）。
- 泛化：_generic/oh/build.md 的镜像基址与链接 ORIGIN 一致性规范。
