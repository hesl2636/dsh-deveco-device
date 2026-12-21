# XTS 内存预算（64K RAM）

> 64K RAM 芯片的 XTS 内存优化推导与实测基线。通用优化项和公式见 `xts-l0.md` §内存预算。

## 优化清单（64K RAM 实测值）

| 优化项 | 默认值 | 优化值 | 节省 | 说明 |
|--------|--------|--------|------|------|
| hctest 栈 | 0x1800 (6K) | 0x800 (2K) | 4K heap 碎片缓解 | `hctest_service.c`（步骤 2） |
| 文件描述符 | 64 | 16 | ~10K bss | `config.gni` board_cflags |
| RTT 缓冲 | 1K | 4K | -3K（可选，仅 RTT 日志设备） | `SEGGER_RTT.c` + `SEGGER_RTT_Conf.h`；UART 跳过省 4K bss |
| hiview 栈 | 4096 | 2048 | -2K | L0 XTS 统一 2048（1024 溢出踩堆） |
| hilog 静态缓存 | 1024 | 512 | 0.5K | hilog_lite `log_static_cache_size` |
| hilog 文件缓冲 | 1024 | 256 | 0.75K | hilog_lite `hiview_hilog_file_buf_size` |
| param workspace | 10240 (10K) | 4096 (4K，const+dynamic 同开) | 6K heap | init_lite_memory_size（集成参数子系统时）；4096 下仅 const / 同开均可用（同开 256 起懒加载、~+1KB flash）；RAM 充裕仅 const、紧张同开；dynamic 单开不可用 |

## RAM 布局规划

**基线系统（无 XTS）**：
```
0x20000000 +------------------+
           | .data            |  ~0.5K (已初始化全局变量)
           +------------------+
           | .bss             |  ~5.6K (未初始化全局变量，含 RTT 4K buffer)
           +------------------+
           | heap             |  40K (定值 _FIXED_HEAP_SIZE)
           +------------------+
           | stack (MSP)      |  4K (0x1000, 主栈)
0x20010000 +------------------+
           总计: ~50.1K / 64K（剩余 RAM ~14K）
```

**XTS 系统（含测试模块）**：
```
0x20000000 +------------------+
           | .data            |  ~2.8K (XTS 库增加 ~2.3K 初始化数据)
           +------------------+
           | .bss             |  ~11.3K (XTS 库增加 ~5.7K 未初始化数据，含 RTT 4K)
           +------------------+
           | heap             |  40K (同上，定值不变)
           +------------------+
           | stack (MSP)      |  4K (0x1000, 主栈)
0x20010000 +------------------+
           总计: ~58.1K / 64K（剩余 RAM ~6K）
```

> heap 是**定值**（`sdk_heap_config.oh_required_size` = `0xA000`），**两阶段共用、本阶段不改**：XTS 测试库额外引入
> ~8K 的 `.data+.bss`，由 RAM 里预留的那十几 K 吸收（14K→6K），堆大小不随阶段变——这就是 ≥64K 档"留余量"的用处。

**关键约束**: `.data` + `.bss` + RTT + heap + stack ≤ 64K

## heap 核对（值不在本阶段算）

heap 定值 40K，这里只核账（`.data/.bss` 按实测代入）：

```
基线: .data(~0.5K)  + .bss(~5.6K, 含 RTT 4K)  + heap(40K) + stack(4K) ≈ 50.1K ≤ 64K（剩余 ~14K）
XTS:  .data(~2.8K)  + .bss(~11.3K, 含 RTT 4K) + heap(40K) + stack(4K) ≈ 58.1K ≤ 64K（剩余 ~6K）
```

> 实际 heap 大小由链接脚本的 `__heap_start`/`__heap_end` 符号决定（`LOSCFG_SYS_EXTERNAL_HEAP=1` 时内核用外部 heap 符号，不读 `OS_SYS_MEM_SIZE`——该宏仅在 LiteOS-A 中使用）。本档 heap 是定值（`_FIXED_HEAP_SIZE`），32K 及以下才是余量；最终都通过 `__heap_start`/`__heap_end` 导出给内核。

## 运行时内存探针基线

在 `main.c` 的 SystemInitTask 内（T2 打印后）加临时探针，采集 XTS 前的堆/栈基线：

> `assets/skills/validate/templates/xts/l0_xts_runtime.tpl` 段 2 → 替换占位符 → edit main.c（临时探针，验证后移除）

**健康基线**（64K RAM）：heap 40K 时 waterLine ≤ ~29K（余 ≥ 11K）、SystemInitTask 4K 栈 peakUsed ≤ ~2K（ovf=0）。若 waterLine 接近 40K 或 ovf≠0，按上方优化清单压缩。

## 周边组件内存裁剪

`config.json` 各组件 features（与 LiteParamService 无关，不管是否集成参数子系统都需要）。模板段 2 见 `xts-l0.md` 步骤 1.2。

> 🚨 **hiview_lite 栈：组件默认 4096（占 RAM），L0 跑 XTS 显式设 2048**——1024 溢出踩 heap → samgr 消息损坏 → TaskEntry 分发崩溃（dump 含 'stack overflow' 警告）；2048 为验证值。
