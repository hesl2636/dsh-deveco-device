---
signature:
  - "Start to write OHOS_Image.fw.bin to 0x0"
  - "The flash config is not found, use default"
  - "ack data is b''"
  - "File input is not found"
  - "hash_ignore"
chip: bl602
phase: flash
levels: [L0]
task: validate_flash
arch: [risc-v]
sdk_family: [bouffalo-sdk]
layer: flash
verified_on: bl602
---

# BL602 烧录必须分段：应用烧 0x0 会覆盖 boot2；漏回填 hash 则烧录成功但静默不启动

## 症状

三种表现都指向"烧录没对齐镜像结构"：① 应用被写到 `0x0`（`Start to write OHOS_Image.fw.bin to 0x0` + `All programming completed successfully`），复位后串口零输出——boot2 被覆盖；② 漏后处理直接烧，同样报成功但串口零输出、无报错（`hash_ignore=0` 而 `.hash` 仍是 `0xdeadbeef` 占位）；③ 握手阶段 `Send sync` → `ack data is b''` 或 `ack` 为乱码长串 → `Handshake failed` → `ERRORCODE 0003 LOAD HELP BIN FAIL`，常被误判为端口/波特率问题，实为芯片未进 ISP。

## 根因

- 分段布局（**具体地址按 SDK 分区表推导，不要背数字**）：结构上 `0x0` 固定留给 boot2（应用不能落这里），分区表与应用各占独立区段；三者的实际地址从 SDK 的 `bsp/board/bl602dk/config/partition_cfg_*.toml` 推导——`[pt_table] address0` = 分区表地址、`[[pt_entry]] name="Boot2"` 的 `address0` = boot2 槽、`[[pt_entry]] name="FW"` 的 `address0` = 应用落地地址。举例（`partition_cfg_2M.toml`，**仅示例**）：分区表 `0xE000`、Boot2 `0x0`、FW `0x10000`；换板或换容量档（如 4M 的 toml）这些值都会变，烧录前按实际 toml 重算（镜像内则是 `.fw_header@0x22FFF000(0xB0)` + `.init@0x23000000` 首 512B 的 `__start`/`__Vectors`/`__multi_bins__` + `.rftlv` 占位到 0x23000C00 + `.text@0x23000C00`）。
- hash 必须在链接后由 SDK 的 `bflb_fw_post_proc` 回填：任何一次重链接都会让新 bin 的 hash 回到 `0xdeadbeef`，ROM 校验失败即静默拒绝启动。
- 工具形态：`--firmware <bin> --flash` 没有地址参数（偏移由默认值决定，不可控）；`--config` 用相对路径或 UNC 会报 `File input is not found` / `CONFIG FILE NOT FOUND`。

## 修复（可直接执行）

工具与参数**一律从 SDK 取**：

```bash
SDK=bouffalo_sdk-master   # SDK 根
PT="$SDK/bsp/board/bl602dk/config/partition_cfg_2M.toml"   # 分区表：地址真源

# 0) 先看分区表，确认本板的三段地址（换板/换容量档必查）
grep -nE "address0|name =" "$PT"

# 1) 链接后回填 hash（每次 oh_compile 之后都必须跑；工具非幂等，先从原始 bin 复制副本）
#    工具：SDK 的 tools/bflb_tools/bflb_fw_post_proc/ 下按宿主选（Windows .exe / Linux -ubuntu）
"$SDK/tools/bflb_tools/bflb_fw_post_proc/bflb_fw_post_proc-ubuntu" \
  --chipname=bl602 --imgfile=OHOS_Image.fw.bin \
  --brdcfgdir="$SDK/bsp/board/bl602dk/config" \
  --boot2file="$SDK/bsp/board/bl602dk/config/boot2_bl602_release_v8.1.3.bin" \
  --ptfile="$PT" \
  --dtsfile="$SDK/bsp/board/bl602dk/config/bl_factory_params_IoTKitA_40M.dts" \
  --appkeys=shared
# 参数组合以 SDK 的 cmake/bflb_flash.cmake 为准

# 2) 用 SDK 官方生成器产 ini（地址由 toml 推导，不要手写）
python3 "$SDK/tools/bflb_tools/flash_prog_cfg.py" \
  --partition-table "$PT" \
  --output flash_prog_cfg_std.ini --application OHOS_Image.fw.bin \
  --standard --boot2 boot2_bl602_release_v8.1.3.bin --partition-bin partition.bin
# 生成后核对：ini 里 [boot2]/[partition]/[FW] 的 address 必须与 toml 的 address0 一致
# （bl602dk + 2M toml 的示例值：0x0 / 0xE000 / 0x10000）

# 3) 烧录：用 SDK 自带的 bouffalo_flash_cube 烧录器（同目录按宿主选可执行文件，Windows 用 .exe）
"$SDK/tools/bflb_tools/bouffalo_flash_cube/"*BLFlashCommand* \
  --chipname bl602 --port COM9 --baudrate 2000000 \
  --config=C:\tmp\bl602\flash_prog_cfg_std.ini --flash
```

## 验证

**先验 ISP：握手有应答才谈烧录。** bootrom 在 ISP 模式下对 host 的 `0x55` sync 会回 `0x4F4B`（"OK"），工具日志表现为：

```
Send sync
The ack data is b'ffff4f4b'      ← 含 4F4B = 已进 ISP
Handshake succeeded
chip id is <chip id>
```

`ack data is b''`（无应答）或 `ack` 为乱码长串（采样到应用输出）都表示**未进 ISP**：重新"按住 BOOT → 上电/复位 → 松开"再试；
同一`0x55`探测也可脱离烧录工具单独做（串口打开 → 连发 0x55 → 检查是否收到 4F4B）。

**再验分段**：烧录日志中每段的落地地址必须等于分区表推导值（下例为 bl602dk + 2M toml），且每段 SHA 一致：

```
Start to write boot2...bin         to 0x0      → Verification succeeded   # = Boot2 entry address0
Start to write partition.bin       to 0xE000   → Verification succeeded   # = [pt_table] address0
Start to write OHOS_Image.fw.bin   to 0x10000  → Verification succeeded   # = FW entry address0
All programming completed successfully
```

**最后验启动**：用**该工程 console 的串口配置**打开（波特率/数据位/停止位以工程配置为准，实例为 `2000000 8N1`；**TX/RX 引脚由板级 pinmux 决定**，见板级 `board.c` 的 UART 初始化，换板/换载板都会变），应看到 `[B1] board init done` → `[KE] kernel init done` → `[S1]` → `[SE] start scheduler`

## 预防

- 判断"是否进入 ISP"看 **bootrom 握手应答**（`0x55` → `ack` 含 `4F4B` / `Handshake succeeded`）：无应答或乱码应答都说明没进去；**不要**用"应用日志是否消失"作判据（它只是伴随现象，且日志关闭/接法不同就不成立），也**不要**先怀疑波特率
- 看到"烧录成功但串口零输出"，先查两件事：FW 落地地址是否等于 toml 的 FW address0、是否对当次 bin 跑过后处理
- 换板 / 换 flash 容量档时重新核对 `bsp/board/bl602dk/config/partition_cfg_*.toml`，不要沿用上一块板的地址
- 采集启动日志前先确认串口参数与引脚：波特率/格式查工程 console 配置，TX/RX 查板级 `board.c` 的 pinmux，不要照抄其它板的值
- 改 `kernel_configs/*.config` 或 `target_config.h` 后必须 `rm -rf out/bl602dk/bl602` 全量重建（增量构建不跟踪，会烧旧镜像）

## 关联

- SDK 真源（参数与地址以它们为准）：`bsp/board/bl602dk/config/partition_cfg_*.toml`（三段地址）、`cmake/bflb_flash.cmake`（`BL_FW_POST_PROC_CONFIG`）、`tools/bflb_tools/bflb_fw_post_proc/usage.txt`、`tools/bflb_tools/flash_prog_cfg.py`（ini 生成）、`tools/bflb_tools/bouffalo_flash_cube/chips/*/eflash_loader/`
- skill 覆盖检查：`validate/references/flash/flash-l0.md` 未覆盖 BL602 的 std/direct 双布局与 `--brdcfgdir` 后处理参数