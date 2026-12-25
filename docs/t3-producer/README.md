# T3 mini-native 变体生产者样例（`docs/t3-producer/`）

本目录是 `docs/T3-MINI-NATIVE.md` 的可复现附件：在**隔离副本**里派生独立
`mini_native` defconfig、加入 T3 启动链读回探针并构建独立镜像；再提供当前轮的
产物暂存、真实串口采集、记录与离线构建级自检脚本。**不烧录、不写主 run 状态**；
真实启动链证据必须由获授权的真板启动和串口采集产生。

| 文件 | 作用 |
| --- | --- |
| `dsh_t3_chain.c` | 变体专属探针：启动打印 `DSH_MINI_NATIVE_BOOT <variant_id> <boot_version>`；`dsh_t3_chain_qspi` / `dsh_t3_chain_spinand` 实际经 native API 读回，成功才打印 `DSH_CHAIN <driver> mini-native <bytes>` |
| `dsh_t3_variant.h.in` | 生成头模板；`@VARIANT_ID@`、`@BOOT_VERSION@` 由 `prepare-variant.sh` 注入，编进变体 ELF 并被启动标记打印 |
| `prepare-variant.sh` | 在隔离项目副本中生成构建戳、探针头、重新派生 `..._mini_native_defconfig`（`mk-variant.py --force`，产品 defconfig 零修改） |
| `build-variant.sh` | 用自有产物目录构建变体（`scons --apply-def=...` + `scons -j16`），构建前后核对主镜像/ELF/map/产品 defconfig/.config 哈希未变 |
| `stage-artifacts.mjs` | 对真实变体产物计算 sha256/大小/符号/内嵌标记，校验主产物未变，给 SDK 源码算指纹并与 clean-test 当前树对比；写 `logs/t3-mini-native/build-summary.json`、`artifacts/t3-mini-native/manifest.json` 与 `evidence/` 小证据副本 |
| `t3-capture.mjs` | 真板采集助手：`arm` 记录 reset 前 `live.log` 偏移（inode+size）；`capture` 等变体启动标记+提示符，发 `version` 并核对变体构建戳，再逐款发 `dsh_t3_chain_<driver>`，把 **同一次串口会话的连续原始切片** 写成 `boot.log` 与 `captures/<driver>.log`（含标记在前、读回在后），产出 `capture-result.json`；自动取/放 bench 锁、独占串口队列 |
| `build-validation.mjs` | 构建级自检：用**真实**变体产物 + **模拟**启动/捕获文本（`simulated:true`）验证 `recordVariant`/`validateMiniNative` 全链路；默认 closeout 必拒 simulated；绝不作为真板证据 |
| `hardware-evidence/hardware-{spi,spinor}.txt` | 说明 spi/spinor 在本 NAND-only 板上无硬件/未配置的可回查证据（供 driver-port `blocked_drivers` 引用，closeout 才能合法 SKIP） |
| `build-summary.json` / `build-validation.json` | 当前轮（2026-12-24 晚）最新一次构建与构建级自检的结果副本 |

## 使用（在 WSL 的隔离副本上）

```bash
REPO=/mnt/c/Users/wuheng/Desktop/private/workspace/antigravity/dsh-deveco-device
ROOT=/root/work/d21x-t3-r2        # 由 clean-test 复制而来；脚本拒绝 *d21x-clean-test*
ART=$ROOT/artifacts/t3-mini-native

# 1) 派生 + 构建（在隔离副本里）
bash "$REPO/docs/t3-producer/prepare-variant.sh" "$ROOT"
bash "$REPO/docs/t3-producer/build-variant.sh" "$ROOT"

# 2) 暂存产物 + manifest + 源码指纹（不写 Q）
node "$REPO/docs/t3-producer/stage-artifacts.mjs" --root "$ROOT" --main-root /root/work/d21x-clean-test

# 3) 离线构建级自检（模拟日志，simulated=true）
node "$REPO/docs/t3-producer/build-validation.mjs" --root "$ROOT" --main-root /root/work/d21x-clean-test

# 4) 真板：lead 烧录变体并恢复 serialhub、板子到 shell 后，capture --reboot 经 serialhub 发 reboot 抓完整
#    重启输出（标记+提示符）→ version 核对构建戳 → 逐款读回；备选：外部复位前 arm、复位后 capture
node "$REPO/docs/t3-producer/t3-capture.mjs" capture --reboot --artifact-dir "$ART" --project-root /root/work/d21x-clean-test

# 5) 重新 stage 把 capture-result 的 bytes/line/sha256 写进 manifest；然后由 lead 在活动 run 里记录：
node "$REPO/docs/t3-producer/stage-artifacts.mjs" --root "$ROOT" --main-root /root/work/d21x-clean-test
cd /root/work/d21x-clean-test
node "<Q>/main.mjs" --mini-native "$ART"
```

## 构建期必须知道的坑

- 变体必须在**当前** clean-test SDK 的副本里构建；主 SDK 源码（H-06、T1 callback、
  consumer 迁移等）每次冻结后要重新同步并重建（新 build stamp），否则
  `validateMiniNative` 会因 `variant.main_build` 与当前 build 不符 / 源码指纹漂移而拒绝。
- `scons -j16` 链接 `d21x.elf` 需要 Linux 上的 `TEMPFILE`。当前 clean-test 的
  `SConstruct` 已有统一 `TEMPFILE` 块（约 101 行）；若复制自旧树需按
  `docs/T3-MINI-NATIVE.md` §5.3 打补丁，否则 `sh: Argument list too long`（E2BIG）。
- 产物在 `output/d21x_d211db-v3-nand_rt-thread_liteos_native_mini_native/images/`，
  与主构建 `output/..._native/` 分离；主镜像/ELF/map、产品 defconfig 与主 `.config`
  前后哈希必须不变（`build-variant.sh` 逐项 `sha256sum -c`）。
- 变体镜像只比主镜像大几 KB（仅多探针）；两者分区表相同（QSPI0 NAND）。
- 板级启动、串口采集、真实读回字节数全部 **PENDING-HW**；本目录不会生成真实证据。
  离线模拟记录必须标 `simulated: true`，`validateMiniNative` 默认拒绝它进入 T3 PASS。
