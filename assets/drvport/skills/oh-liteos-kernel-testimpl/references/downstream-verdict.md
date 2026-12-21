# 下游判定约定（downstream-verdict，本技能不执行）

本文件只作为交接约定：烧写、串口、实板执行与 PASS/FAIL 判定由 SK-24 调用的执行能力完成。本技能只保证「用例已实现、已入链、可被点名执行」。

## 1. 判定前提

1. 固件与 `results.json` 的 `change_id`、`config.h` 哈希对应。
2. 启动日志确认 `LOS_KERNEL_TEST` 等门控与 `cases[].gating` 一致。
3. 用例名即 filter 名；过滤器未命中不执行、也不计 success（`src/iCunit.c:110-125`）。

## 2. 12 步判定链

1. 采集启动到 `--- Test End ---`；记录 boot-id、固件 SHA-256。
2. 统计 `icc` 输出：计划数 vs `results.json` 的 planned，差异必须能由门控解释。
3. 逐用例看 `[Passed]` / `[Failed]`（前缀两空格，`src/iCunit.c:309/321`）。
4. 读尾部汇总 `failed count:%d, success count:%d`。
5. 读 `[Crash-Skip] count:%d`，非 0 要定位崩溃用例。
6. 读 `[ResLeak] total resource leak count: %u`，非 0 归属到用例或实现。
7. 对每个失败用例取完整输出（含断言期望/实际）。
8. 检查 `[Filter]`/`[Skip]`/`[Resume]` 是否 `not found`（`src/icunit_filter.c:68/120/166`）；未命中说明名字或门控错。
9. 用例超时：先看是否卡在同步点，再看实现是否死锁；不直接判 FAIL 实现。
10. 崩溃/复位：核对新 boot-id、同固件、独立时间窗；关中断/调度卡死不能只靠被测 Tick 监督。
11. 归因：用例缺陷（期望错/清理漏）→ 回到本技能补丁；实现缺陷 → 移交；环境 → 单列。
12. 汇总：逐 test-id 落 `PASS/FAIL/SKIP/TIMEOUT/UNVERIFIED`，`coverage_state` 与 `gate_state` 分开写；模块 PASS 不宣称全系统通过。

## 3. 结果与证据

- 结果枚举只有 `PASS/FAIL/SKIP/TIMEOUT/UNVERIFIED`（SK-24 step 12）。
- `PASS` 需：本轮实板证据 + 有效断言 + 清理完成 + 日志可定位。
- `SKIP` 必须带原因（配置/范围/前置），且与本技能 `gap` 一一对应；`gap` 不得被写成 `SKIP(out-of-scope)` 掩盖。
- 证据：原始日志、`results.json`、固件 SHA-256、`config.h` 哈希、boot-id。
- 崩溃/挂死保留现场再恢复；恢复失败阻塞后继。

## 4. 关键日志位置

| 内容 | 位置 |
|---|---|
| `[Passed]` / `[Failed]` 前缀 | `src/iCunit.c:309/321` |
| 过滤未命中 | `src/icunit_filter.c:68/120/166` |
| 过滤后不计 success | `src/iCunit.c:110-125` |
| 汇总/崩溃跳过/资源泄漏 | `src/osTest.c` 尾部 |

## 5. 不能当证据的现象

- 只看到套件开始打印，没看到尾部汇总。
- 计划数对不上但不解释门控差。
- 过滤器名字拼错导致的「全绿」（用例根本没执行）。
- 用例卡死被当成超时通过。
- 用上一次 run 的日志冒充本轮（boot-id/固件哈希不符）。
