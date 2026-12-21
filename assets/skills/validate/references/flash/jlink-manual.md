# JLink 手动操作指南

> 当 `oh_jlink_flash` / `oh_l0_logs` 工具反复失败时，按本指南手动执行。L0 专属（Cortex-M SWD 通信），以下路径基于 WSL 环境。

> `<speed>` 为 SWD 时钟频率 kHz，默认 4000，按芯片信号质量调整。

## 1. 手动烧录

从 `assets/jlink/flash.jlink` 模板实例化（替换 `{{jlink_device}}` / `{{speed}}` / `{{firmware_name}}` / `{{flash_base}}`），然后执行：

```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
FW_NAME=$(basename out/<product>/<product>/OHOS_Image.bin)
cp out/<product>/<product>/OHOS_Image.bin "/mnt/c/Temp/$FW_NAME"
sed -e "s/{{jlink_device}}/$JLINK_DEVICE/" -e "s/{{speed}}/${SPEED:-4000}/" -e "s/{{firmware_name}}/$FW_NAME/" -e "s/{{flash_base}}/${BASE:-0x0}/" assets/skills/validate/assets/jlink/flash.jlink > /mnt/c/Temp/flash.jlink
"$JLINK_PATH" -CommandFile $(wslpath -w /mnt/c/Temp/flash.jlink) -NoGUI 1 2>&1
```

- 成功标志：`Flash download complete` / `O.K.` / `Script processing completed`
- 失败标志：`ERROR:` / `FAILED` / `Could not connect` / `Timeout`
- 手动烧录仍失败 → §3 故障排查

## 2. 手动读取 RTT 日志

### 方法 A：JLinkRTTLogger（实时采集）

```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
RTT_LOGGER="${JLINK_PATH%JLink.exe}JLinkRTTLogger.exe"
echo -n > /mnt/c/Temp/rtt_out.log
"$RTT_LOGGER" -Device "$JLINK_DEVICE" -If SWD -Speed ${SPEED:-4000} -RTTChannel 0 "C:\\Temp\\rtt_out.log" &
RTT_PID=$!
sleep ${COLLECT_SEC:-15}          # 先采集，再停（顺序反了会得 0 字节）
kill $RTT_PID 2>/dev/null; wait $RTT_PID 2>/dev/null
cat /mnt/c/Temp/rtt_out.log
```

> 已知问题：RTTLogger 偶尔选到 channel 1（size=0）导致 0 bytes，改用方法 B。

### 方法 B：RAM Dump + Python 解析（推荐）

**复位设备**（从头采集启动日志）：
```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
cat > /mnt/c/Temp/reset.jlink << EOF
device $JLINK_DEVICE
si SWD
speed ${SPEED:-4000}
connect
r
g
exit
EOF
"$JLINK_PATH" -CommandFile $(wslpath -w /mnt/c/Temp/reset.jlink) -NoGUI 1 2>&1
sleep ${WAIT_SEC:-30}   # 等待启动/XTS 跑完（XTS 按测试时长放大）
```

**Dump RAM**（`RAM_BASE`/`RAM_SIZE` 取链接脚本的 RAM ORIGIN/LENGTH）：
```bash
eval $(python3 assets/skills/validate/scripts/detect_jlink.py --read)
cat > /mnt/c/Temp/dump.jlink << EOF
device $JLINK_DEVICE
si SWD
speed ${SPEED:-4000}
connect
h
savebin C:\\Temp\\ram.bin ${RAM_BASE:-0x20000000} ${RAM_SIZE:-0x10000}
exit
EOF
"$JLINK_PATH" -CommandFile $(wslpath -w /mnt/c/Temp/dump.jlink) -NoGUI 1 2>&1
ls -la /mnt/c/Temp/ram.bin
```

**解析 RTT 缓冲区**：
```bash
mkdir -p out/logs
python3 assets/skills/validate/scripts/parse_rtt.py /mnt/c/Temp/ram.bin ${RAM_BASE:-0x20000000} | tee out/logs/rtt_manual_$(date +%s).log
```

#### RTT 控制块结构

| 偏移 | 字段 | 大小 | 说明 |
|------|------|------|------|
| 0x00 | acID[16] | 16 | `"SEGGER RTT\0..."` |
| 0x10 | MaxNumUpBuffers | 4 | 上行通道数 |
| 0x14 | MaxNumDownBuffers | 4 | 下行通道数 |
| 0x18 | aUp[0].sName | 4 | 通道名称指针 |
| 0x1C | aUp[0].pBuffer | 4 | 缓冲区地址 |
| 0x20 | aUp[0].SizeOfBuffer | 4 | 缓冲区大小 |
| 0x24 | aUp[0].WrOff | 4 | 写偏移 |
| 0x28 | aUp[0].RdOff | 4 | 读偏移 |
| 0x2C | aUp[0].Flags | 4 | 模式标志 |

每个 aUp 结构 24 字节，aUp[n] 在 CB + 24 + n*24。

> 手动读 RTT 仍失败 → §3 故障排查

## 3. 故障排查（§1/§2 手动操作均失败时）

| 症状 | 原因 | 修复 |
|------|------|------|
| `Could not connect` | JLink 未连接 / 驱动未装 | 检查 USB，确认设备管理器有 JLink |
| RTT Logger 0 bytes | 选到 channel 1（size=0） | 改用方法 B |
| RAM dump 找不到 RTT 控制块 | 固件未初始化 RTT | 确认 `SEGGER_RTT_ConfigUpBuffer` 在 printf 之前调用 |
| RAM dump 文件未生成 | savebin 路径不存在 | 确认 `C:\Temp\` 目录存在（`mkdir -p /mnt/c/Temp`） |
| 烧录后无日志 | 设备未复位 / 固件崩溃 | 手动 reset 脚本（r + g）再 dump |
| `vsock` 错误 | WSL Interop 偶发故障 | 优先用合并脚本减少 interop 调用（WSL interop 根因与处置见 `flash-l0.md` §串口/宿主差异）；仍耗尽时等 30s 后重试 |
| 日志截断 | RTT 缓冲区满（NO_BLOCK_SKIP） | 增大 `BUFFER_SIZE_UP`，或缩短间隔多次 dump |
