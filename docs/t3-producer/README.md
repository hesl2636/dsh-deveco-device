# T3 mini-native 变体生产者样例（`docs/t3-producer/`）

本目录是 `docs/T3-MINI-NATIVE.md` 的可复现附件：在**隔离副本**里派生独立
`mini_native` defconfig、加入 T3 启动链读回探针并构建独立镜像。**不烧录、不发串口
命令**；真实启动链证据必须由获授权的真板启动和串口采集产生。

| 文件 | 作用 |
| --- | --- |
| `dsh_t3_chain.c` | 变体专属探针：启动打印 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`；`dsh_t3_chain_qspi` / `dsh_t3_chain_spinand` 实际经 native API 读回，成功才打印 `DSH_CHAIN <driver> mini-native <bytes>` |
| `dsh_t3_variant.h.in` | 生成头模板；`@VARIANT_ID@`、`@BOOT_VERSION@` 由 `prepare-variant.sh` 注入，编进变体 ELF 并被启动标记打印 |
| `prepare-variant.sh` | 在隔离项目副本中生成构建戳、探针头、`..._mini_native_defconfig`（`mk-variant.py`，产品 defconfig 零修改） |
| `build-variant.sh` | 用自有产物目录构建变体（`scons --apply-def=...` + `scons -j16`），构建前后核对主镜像/ELF/map/产品 defconfig 哈希未变 |

## 使用

```bash
# 只能在隔离副本（例如 /root/work/d21x-t3，由 clean-test 复制而来）执行
bash docs/t3-producer/prepare-variant.sh /root/work/d21x-t3
# 先按 docs/T3-MINI-NATIVE.md §5.3 给该副本的 SConstruct 应用 TEMPFILE 补丁
bash docs/t3-producer/build-variant.sh /root/work/d21x-t3
```

## 构建期必须知道的坑

- `scons -j16` 链接 `d21x.elf` 时报 `sh: Argument list too long`（E2BIG）。
  D21x 全量镜像链接参数超过 Linux 单个 `sh -c` 参数上限；上游 `SConstruct` 只在
  `win32` 分支用 `TEMPFILE`。Linux 上也改用 `TEMPFILE`（见主文档 §5.3）后链接成功。
- 产物在 `output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/`，
  与主构建 `output/..._native/` 分离；主镜像/ELF/map 及产品 defconfig 前后哈希不变。
- 本次实测（2026-12-24，`/root/work/d21x-t3`）：变体 image/ELF/map 哈希与主构建全部
  不同；变体 ELF 含 `__fsym_dsh_t3_chain_qspi`、`__fsym_dsh_t3_chain_spinand`、
  `variant_id`、`boot_version`、`DSH_MINI_NATIVE_BOOT` 及两条 `DSH_CHAIN` 格式串。
  详见 `docs/T3-MINI-NATIVE.md` §6 与 `/root/work/d21x-t3/logs/t3-mini-native/build-summary.json`。
- 板级启动、串口采集、真实读回字节数全部 **PENDING-HW**；本目录不会生成真实证据。
  离线模拟记录必须标 `simulated: true`，`validateMiniNative` 默认拒绝它进入 T3 PASS。
