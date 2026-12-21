# musl memcmp Lunaligned_cmp 不跟踪字节计数 → 读过缓冲区 → FindSubTrie 对相同 key 返回 NULL → ParameterFuncTestSuite 10 FAIL

```yaml
---
signature:
  - "ParameterFuncTestSuite 10 FAIL"
  - "testGetParameter001 FAIL Expected 10 Was 24"
  - "FindSubTrie 返回 NULL"
  - "memcmp 相同字符串返回非零"
  - "Lunaligned_cmp L4_byte_diff 共享标签"
  - "不跟踪 r2 字节计数"
  - "读过缓冲区边界"
  - "trie Level 1 子段 key 找不到"
  - "node key sys len 3 搜索 sys 不匹配"
  - "无点 key PASS 有点 key FAIL"
chip: bk7259
phase: runtime
levels: [L0]
task: xts_verify
arch: [cortex-m]
sdk_family: [beken-armino]
layer: kernel
verified_on: bk7259
---
```

## 症状
XTS ParameterFuncTestSuite 不再崩溃（LOSCFG_ARCH_UNALIGNED_EXC=y 已修复 vldmia 崩溃），但有 10 个测试 FAIL（非崩溃）：

```
testGetParameter001:FAIL: Expected 10 Was 24        ← GetParameter 返回 def 值
testGetParameter005:FAIL: Expected 10 Was -14700101 ← def=NULL 返回 NOT_FOUND
testGetParameter007:FAIL: Expected 17 Was 24
testGetParameter020:FAIL: Expected 10 Was 24
testFindParameter001:FAIL: Expected TRUE Was FALSE
testGetParameterCommitId001:FAIL: Expected TRUE Was FALSE
testGetParameterName001:FAIL: Expected TRUE Was FALSE
testGetParameterValue001:FAIL: Expected TRUE Was FALSE
testGetIntParameter001:FAIL: Expected 42 Was -1
testGetUintParameter001:FAIL: Expected TRUE Was FALSE
```

**关键规律**：
- **无点 key PASS**（`keywithonlylowercase`、`202006060602`、`key_for_blank_value`）——FindTrieNode 找到节点 ✓
- **有点 key FAIL**（`rw.sys.version_606`、`rw.sys.version.version` 等）——SetParameter 成功但 GetParameter 时 FindTrieNode 返回 NULL ✗
- **AddParam 每次创建重复节点**：di 不断递增（152→2348→2536→...），证明 FindTrieNode 找不到已有节点 → AddTrieNode 以为不存在 → 创建副本

## 根因
musl `memcmp_armv8m.S` 中 `Lunaligned_cmp` 与 `L4_byte_diff` 共享同一段字节比较循环代码，但该循环不跟踪字节计数 `r2`：`L4_byte_diff` 从块比较差异路径跳转（必有差异，循环终止），`Lunaligned_cmp` 在地址非对齐时跳转（两缓冲区可能完全相同，循环读过缓冲区边界直到发现差异）。`memcmp("sys", "sys", 3)` 比较 trie Level 1 子段 key 时，第 4 字节 node key 是 `'\0'`（null terminator）而搜索 key 是 `'.'`（点分隔符）→ 返回非零值 → FindSubTrie 返回 NULL。

## 修复（可直接执行）
`third_party/musl/porting/liteos_m/kernel/src/string/arch/arm/memcmp_armv8m.S`：将 `Lunaligned_cmp` 从 `L4_byte_diff` 分离，给它独立的带 `r2` 字节计数跟踪的循环：

```asm
# 修复后：
Lunaligned_cmp:
    cmp     r2, #0              @ 字节计数为 0？
    beq     Lreturn_0           @ 是 → 返回 0（相等）
    ldrb    r5, [r0], #1
    ldrb    r6, [r1], #1
    subs    r2, r2, #1          @ 字节计数减 1
    subs    r5, r5, r6
    beq     Lunaligned_cmp      @ 相等且还有字节 → 继续
    mov     r0, r5
    b       Lreturn             @ 不相等 → 返回差值

L4_byte_diff:                   @ 保持不变（只在已知有差异时调用）
    ldrb    r5, [r0], #1
    ldrb    r6, [r1], #1
    subs    r5, r5, r6
    beq     L4_byte_diff
    mov     r0, r5
    b       Lreturn
```

重新编译 + 烧录。

## 验证
```bash
# 确认 Lunaligned_cmp 和 L4_byte_diff 已分离
grep -A8 "Lunaligned_cmp:" third_party/musl/porting/liteos_m/kernel/src/string/arch/arm/memcmp_armv8m.S
# 确认 memcmp 符号仍在镜像
arm-none-eabi-nm out/bk7259/bk7259/OHOS_Image | grep -w memcmp
```
烧录后 ParameterFuncTestSuite：`42 Tests 0 Failures 0 Ignored OK`。全部 22 个测试套件 `All the test suites finished!`。

## 预防
1. **汇编优化函数中共享标签是高危模式**：`Lunaligned_cmp:` 和 `L4_byte_diff:` 共享同一段代码，但两者的前置条件不同（前者无已知差异，后者有已知差异），共享导致逻辑错误
2. **字节比较循环必须跟踪计数 `r2`**：除非调用方保证缓冲区内必有差异（如 L4_byte_diff 从块比较差异路径跳转），否则必须检查 `r2 == 0` 终止条件
3. **"相同字符串 memcmp 返回非零"是缓冲区越界读的典型症状**：优先检查汇编实现的循环终止条件
4. **无点 key PASS / 有点 key FAIL 的分裂模式**：trie 子段遍历中，无点 key 的 remainingKey 在字符串起始（对齐），有点 key 的 remainingKey 在 dot+1 偏移（非对齐）→ 对齐检查分流到不同代码路径
5. **调试技巧**：PARAM_LOGI 在 liteos_m param 模块不输出（INIT_NO_LOG defined for param_client_lite），用直接 printf 追踪 trie 遍历（FindTrieNode_/FindSubTrie 的 node key/len/memcmp result/BST left/right offset）
6. **-fno-builtin 已设置时 memcmp 不会被编译器 builtin 替换**：可以排除 builtin 优化理论，聚焦汇编实现本身

## 备用方案：C override 整个 memcmp（BK7259 实际采用）

上述汇编修复方案精准修复 `Lunaligned_cmp` 的字节计数 bug。如果不需要保留 MVE 优化性能，可用更简单的方式——在 `sdk_stubs.c` 中用 C 版逐字节比较 override 整个 `memcmp`：

```c
// device/soc/bekencorp/BK7259/liteos_m/kernel_adapt/sdk_stubs.c
/* Override memcmp: GCC 编译的 libmusl memcmp_armv8m 用 MVE 指令（vldmia/vsub.i8）
 * 优化比较，这些指令要求 4 字节对齐。但 param 系统的 flash 字符串地址非对齐
 * （如 0x4201817 % 4 = 3），导致 CFSR bit 24 (MVE 对齐 fault) → HardFault。
 * 字节逐比较版本不用 MVE/FP，任意对齐都安全。 */
int memcmp(const void *s1, const void *s2, size_t n)
{
    const unsigned char *p1 = (const unsigned char *)s1;
    const unsigned char *p2 = (const unsigned char *)s2;
    while (n--) {
        if (*p1 != *p2) return (int)*p1 - (int)*p2;
        p1++;
        p2++;
    }
    return 0;
}
```

musl `memcmp_armv8m.S` **不需要修改**（git diff 为空），通过 sdk_stubs.c 的 C override 覆盖链接器的汇编版本。

### 适用场景
- 不需要 MVE 优化性能的 L0 轻量系统
- 想彻底规避 musl 汇编 memcmp 的对齐问题（vldmia 要求 4 字节对齐，flash 字符串未对齐）
- 快速 bring-up 阶段需要简化调试

### 优缺点
| 维度 | 汇编修复（主方案） | C override（备用方案） |
|---|---|---|
| 修复粒度 | 精准修复 Lunaligned_cmp | 绕过整个汇编版 |
| 性能 | 保留 MVE 优化 | 失去 MVE 优化（逐字节） |
| 复杂度 | 需修改 third_party/musl 汇编 | 简单，只改 sdk_stubs.c |
| 可维护性 | 汇编修改难维护 | C 代码清晰易懂 |

### 验证（BK7259 实证）
使用 C override 后，ActsParameterTest 全部 83 tests PASS（DeviceInfoTestSuite 41 + ParameterFuncTestSuite 42），trie 遍历中 `memcmp("sys", "sys", 3)` 正确返回 0。

## 关联
- 前置：LOSCFG_ARCH_UNALIGNED_EXC 两阶段演进：VF 设 n → XTS memcmp vldmia 崩溃 → 解耦方案 =y+OhClearCcrTraps，设 y 后才暴露此 Lunaligned_cmp 字节计数 bug
- 前置：workspace 可扩展后才走到 trie 遍历
- 备用方案实证：BK7259 适配使用 C override 方式（sdk_stubs.c），ActsParameterTest 83/83 PASS
