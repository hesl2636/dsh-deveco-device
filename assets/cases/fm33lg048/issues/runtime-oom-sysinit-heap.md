# 32K RAM OHOS_SystemInit OOM——skill §5.2 小内存裁剪 GKI 未执行 + 栈/buffer/shared 未按 RAM 档区分

```yaml
---
signature:
  - "[ERR][SystemInit][OsMemAlloc] No suitable free block, require free node size: 0x100C"
  - "[ERR][SystemInit][OsMemAlloc] No suitable free block, require free node size: 0x80C"
  - "free size     0x18"
chip: fm33lg048
phase: runtime
levels: [L0]
task: generate_kernel_init
arch: [cortex-m]
sdk_family: [fm-fl]
layer: memory
verified_on: fm33lg048
---
```

## 症状
```
SE OHOS_SystemInit enter
hilog will init.
hievent init success.
[ERR][SystemInit][OsMemAlloc] No suitable free block, require free node size: 0x100C
pool addr=0x20001840  pool size=0x63C0  used size=0x5FF0  free size=0x18  max free node size=0x18
[ERR][SystemInit][OsMemAlloc] No suitable free block, require free node size: 0x80C
SE OHOS_SystemInit done
```
heap free 24B，两次 OsMemAlloc 失败（4108B + 2060B）。系统继续到 done（非致命）但 OOM。设备 Thread mode 运行（CFSR=0 无 HardFault）。

## 根因
1. **skill §5.2 小内存裁剪表（hiview_lite_stack_size=2048 / shared_task_size=1024）GKI 未执行**——§5.2 标题"本任务只校验"误导 + 判据只提三组 feature 遗漏小内存裁剪，GKI 用了 BUILD.gn/config.gni 默认值（4096/2048）
2. **HiviewService(SINGLE_TASK) TaskPool = 1×hiview_lite_stack_size+12 = 1×4096+12 = 4108B** > heap free 24B
3. **SystemInitTask 栈 0x1000(4KB) 运行时占 heap + shared_task_size 2048 加剧 32K RAM heap 紧张**——skill 配置以 64K RAM 为基准，OOM 边界 RAM≈33KB

## 修复（4 修改，控制变量法验证最小组合）

### 与 skill 配置的差异

| # | 文件 | 参数 | skill 指导值 | GKI 实际值（未按 skill） | 修改值 | 修改原因 |
|---|------|------|------------|----------------------|-------|---------|
| 1 | config.json | hiview_lite_stack_size | 2048（§5.2） | **未设**（BUILD.gn 默认 4096） | 2048 | 按 skill §5.2 值设；TaskPool 4108B→2060B |
| 2 | main.c | SystemInitTask uwStackSize | ≥4096（step 1） | 0x1000（按 skill） | 0x800(2048) | M0 无 FPU 栈浅，2048 够；省 ~1.5KB 运行时 heap |
| 3 | SEGGER_RTT_Conf.h | BUFFER_SIZE_UP | 512（32K 档 step 4） | 2048（GKI 自作主张） | 1024 | skill 512 太小日志丢失（499/512满）；1024 够 + .bss 省 1KB 增 pool |
| 4 | config.json | shared_task_size | 1024（§5.2） | **未设**（config.gni 默认 2048） | 512 | 32K RAM samgr 调用链不深 512 够；省 512B |

### 控制变量法验证（1mod/2mod/3mod 全 OOM，4mod ✅）

| 修改组合 | free | TaskPool(2060B) | 结果 |
|---------|------|----------------|------|
| 仅 #1（hiview 2048） | 24B | ❌ | OOM |
| #1+#2（+栈 0x800） | 1560B | ❌ 差 500B | OOM |
| #1+#2+#3（+RTT 1024） | 524B | ❌ 非线性 used+1.2KB | OOM |
| #1+#2+#4（+shared 512, RTT 2048） | 1036B | ❌ | OOM |
| **#1+#2+#3+#4** | **>2060B** | **✅** | **成功** |

### 具体修改

```diff
# 1. vendor/fmsh/fm33lg048/config.json
- { "component": "hiview_lite", "features": [] }
+ { "component": "hiview_lite", "features": ["hiview_lite_stack_size = 2048"] }
- { "component": "samgr_lite", "features": [] }
+ { "component": "samgr_lite", "features": ["config_ohos_systemabilitymgr_samgr_lite_shared_task_size = 512"] }

# 2. device/board/fmsh/fm33lg048/liteos_m/src/main.c
- param.uwStackSize = 0x1000;
+ param.uwStackSize = 0x800;

# 3. device/board/fmsh/fm33lg048/liteos_m/src/rtt/SEGGER_RTT_Conf.h
- #define BUFFER_SIZE_UP  (2048)
+ #define BUFFER_SIZE_UP  (1024)
```

## 验证
```bash
# 编译（必须 rm -rf out + ccache -C，hb clean 不彻底）
rm -rf out/fm33lg048/fm33lg048 && ccache -C
# 修复后 RTT 日志无 OsMemAlloc 失败：
grep "OsMemAlloc" out/logs/rtt_boot_*.log  # 无 "No suitable free block"
# 日志含完整启动序列 + 保活心跳：
grep "SE OHOS_SystemInit done" out/logs/rtt_boot_*.log  # 命中
grep "DG1" out/logs/rtt_boot_*.log  # 命中
```

## 预防
32K RAM 芯片（RAM < 33KB）GKI 必须设：hiview_lite_stack_size=2048 + shared_task_size=512 + RTT buffer=1024 + SystemInitTask 栈=2048（M0 无 FPU）。修改 header/feature 后必须 rm -rf out + ccache -C（ccache 缓存导致 los_task.o/samgr.o 不重编译，改动不生效）。

## 关联
- **OOM 边界**：skill 配置（栈≥4096 + shared 1024 + RTT 512 + init 5120）free = RAM - ~30.5KB，OOM 边界 RAM≈33KB。skill 对 **48K+ RAM 充分支撑**（free >> 2060B），对 32K 不支撑。
- **skill 覆盖检查**：skill §5.2 **有小内存裁剪表**（hiview 2048/shared 1024）但 GKI 未执行（标题"只校验"误导 + 判据遗漏）。skill **未按 RAM 档区分** SystemInitTask 栈（≥4096 对 M0 32K 过大）+ RTT 32K 档 512（太小日志丢失）+ shared_task_size（1024 对 32K 偏大）。本案例是 skill 补集——**32K RAM 专属配置 + skill §5.2 表述缺陷的执行遗漏**。
- **泛化**：根因是 32K RAM heap 预算紧张 + skill 以 64K RAM 为基准。任何 RAM < 33KB 的 Cortex-M0 芯片可能复现（M0 无 FPU 栈浅可减小 SystemInitTask 栈）。verified_on 待其他 32K M0 芯片验证后追加。
