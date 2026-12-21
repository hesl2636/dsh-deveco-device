#!/usr/bin/env python3
"""解析 RAM dump 中的 RTT 缓冲区，提取日志文本。
用法: python3 parse_rtt.py [ram.bin路径] [RAM_BASE(hex)]
示例: python3 parse_rtt.py /mnt/c/Temp/ram.bin 0x20000000
"""
import struct, sys
RAM_BASE = int(sys.argv[2], 16) if len(sys.argv) > 2 else 0x20000000
ram = open(sys.argv[1] if len(sys.argv) > 1 else "/mnt/c/Temp/ram.bin", "rb").read()
offset = ram.find(b"SEGGER RTT")
if offset == -1:
    print("未找到 RTT 控制块", file=sys.stderr); sys.exit(1)
up_off = offset + 24  # aUp[0]: sName, pBuffer, SizeOfBuffer, WrOff, RdOff, Flags
if up_off + 24 > len(ram):
    sys.exit(f"RTT 控制块被截断：aUp[0] 需读至 {up_off + 24}B，dump 仅 {len(ram)}B——重新采集完整 RAM")
sName, pBuffer, SizeOfBuffer, WrOff, RdOff, Flags = struct.unpack_from("<6I", ram, up_off)
buf_off = pBuffer - RAM_BASE
# 负偏移静默按尾部负索引取数（比崩溃更危险），必须 fail-closed
if buf_off < 0 or buf_off >= len(ram):
    sys.exit(f"pBuffer=0x{pBuffer:08X} 超出 dump 范围（RAM_BASE=0x{RAM_BASE:08X}, dump={len(ram)}B）——核对 RAM_BASE 参数与采集范围")
size = min(SizeOfBuffer, len(ram) - buf_off)
if SizeOfBuffer > size:
    print(f"警告: SizeOfBuffer={SizeOfBuffer} 超出 dump 尾部，按 {size}B 截断解析", file=sys.stderr)
# WrOff/RdOff 来自目标机 RAM 内容，越界即环数据不可信，宁失败不给错日志
if not (0 <= RdOff <= size and 0 <= WrOff <= size):
    sys.exit(f"RTT 下标越界：wr={WrOff} rd={RdOff} size={size}——环内存已被覆盖或 RAM_BASE 不符")
full_buf = ram[buf_off:buf_off + size]
if WrOff == RdOff:
    # bytes 无 .any()（numpy 误植）；空缓冲（或 SizeOfBuffer=0）时 full_buf 本身即空串，语义一致
    data = full_buf
elif WrOff > RdOff:
    data = full_buf[RdOff:WrOff]
else:
    data = full_buf[RdOff:] + full_buf[:WrOff]
text = data.decode("utf-8", errors="replace")
cut = text.find("\x00")
if cut > 0: text = text[:cut]
print(text)
print(f"\n--- RTT Stats ---", file=sys.stderr)
print(f"pBuffer=0x{pBuffer:08X} size={SizeOfBuffer} wr={WrOff} rd={RdOff} bytes={len(data)}", file=sys.stderr)
