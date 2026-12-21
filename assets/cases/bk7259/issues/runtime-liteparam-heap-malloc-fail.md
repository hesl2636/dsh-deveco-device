# LiteParamService 崩溃：GetSysParamMem heap malloc 失败

```yaml
---
signature:
  - "LiteParamService crash"
  - "GetSysParamMem malloc fail"
  - "OHOS_SystemInit 卡在 LiteParam"
  - "heap 不足或未初始化"
  - "SysParam 内存分配失败"
chip: bk7259
phase: runtime
levels: [L0]
task: validate_flash
arch: [cortex-m55]
sdk_family: [beken-armino]
layer: param
verified_on: bk7259
---
```

## 症状
`OHOS_SystemInit` 执行到 LiteParamService 初始化时崩溃/卡死。`GetSysParamMem()` 尝试从 heap malloc 内存失败（heap 未初始化或空间不足），导致参数服务无法启动。

## 根因
LiteParamService 的 `GetSysParamMem()` 默认从 heap malloc 分配参数存储内存。在 LiteOS-M 早期初始化阶段（LOS_KernelInit 后、LOS_Start 前），heap 可能未完全就绪或可用空间不足，malloc 返回 NULL → 空指针访问崩溃。

## 修复（可直接执行）
`device/soc/bekencorp/BK7259/liteos_m/kernel_adapt/sdk_stubs.c` 中 override `GetSysParamMem`，改用 static .bss buffer：

```c
static char g_paramMem[12288] __attribute__((aligned(32)));  /* 12KB，aligned(32) 满足 LOS_MemInit 对齐 */
static int g_paramMemUsed = 0;

void* GetSysParamMem(uint32_t spaceSize)
{
    if (g_paramMemUsed || spaceSize > sizeof(g_paramMem)) {
        return NULL;
    }
    g_paramMemUsed = 1;
    memset(g_paramMem, 0, sizeof(g_paramMem));
    return g_paramMem;
}
```

**关键细节**：
- `aligned(32)`：LOS_MemInit 要求 pool 对齐到 LOS_HEAP_ALIGN 的更大倍数（cortex-m profile heap.align）
- `g_paramMemUsed`：防止重复分配（多次调用 GetSysParamMem 只返回一次）
- `spaceSize` 参数检查：请求大小超过 buffer 容量时返回 NULL

## 验证
```bash
grep "g_paramMem\|GetSysParamMem" device/soc/bekencorp/BK7259/liteos_m/kernel_adapt/sdk_stubs.c
```
烧录后：OHOS_SystemInit 完成 LiteParamService 初始化，参数读写正常（XTS ActsParameterTest 83/83 PASS）。

## 预防
1. LiteOS-M 早期初始化阶段不要依赖 heap malloc——优先用 static .bss buffer
2. SysParam 内存需求约 12KB（12288 bytes），static 分配在 .bss 段不占 Flash
3. buffer 必须 aligned(32)（LOS_MemInit 对齐要求）
4. 如果 heap 必须用，确保 LOS_MemInit 在 SysParam 初始化前完成

## 关联
- 前置：LOS_KernelInit 初始化 heap，但 LOS_Start 前 heap 可能不完全可用
- 后续：ActsParameterTest 依赖 LiteParamService 读写参数
