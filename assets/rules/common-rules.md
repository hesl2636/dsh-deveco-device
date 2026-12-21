# 通用规则

> 所有系统层级必须遵守。Conductor 架构级复检依据此文件。
> 静态策略（写入白名单 / 受保护目录 / 三层目录规范 / 违反处理）+ 动态积累（`/feedback` 命中 rules/ 时输出修改建议，不直接写入，规则变更需另行评审）。

## 写入白名单

适配工作**只允许在以下目录中创建或修改文件**：

| 允许写入的目录 | 用途 |
|---|---|
| `device/soc/<vendor>/` | SoC 层：SDK 胶水层、驱动配置、Kconfig |
| `device/board/<vendor>/` | 板级层：链接脚本、启动汇编、板级源码、config.gni |
| `vendor/<vendor>/` | 产品层：config.json、kernel_configs、BUILD.gn |
| `out/` | 编译产物（仅由工具生成，不由 agent 手写） |

> 底座目录（`kernel/liteos_m`、`third_party/musl/porting/liteos_m`）**不在**默认写入白名单内——它们的改动属「受控底座改动」（见下），不适用本表。

## 受控底座改动

> OpenHarmony 底座（内核与 C 库 porting）默认禁止修改，仅在特定节点、特定路径下**有条件放行**。
> **权威真源 = `conductor_dispatch.ts` 的 `SCOPE_GUARD_ALLOW` / `SCOPE_GUARD_TASKS` / `SCOPE_GUARD_KNOWN_DIRS` / `SCOPE_GUARD_EXPECTED_UNTRACKED`**（白名单、触发任务、守护面目录、各面 untracked 取值均硬编码在代码中，防部署层 JSON 就地放宽或缩小守护面）；[`base-code-guard.json`](base-code-guard.json) 仅声明可调参数，其 `areas[].dir` 必须与 `SCOPE_GUARD_KNOWN_DIRS` 完全一致、`untracked` 必须与 `SCOPE_GUARD_EXPECTED_UNTRACKED` 完全一致，否则运行时整体回退内置兜底。运行时 complete 门禁按 node.task 命中守护面、fail-closed 拦截；节点契约（`*.contract.yml` 的 `changed_files_within`，untracked=true）做二次校验。两侧均不按代码后缀过滤（.gn/.gni/.ld/.cmake 等非代码底座改动同样拦截）。

| 底座目录 | 放行节点 | 放行改动（白名单） | 依据 |
|---|---|---|---|
| `kernel/liteos_m` | `import_kernel` | `arch/arm/<variant>/gcc/` 整目录（模板复制：porting 四件套 + los_arch_atomic.h/los_arch_interrupt.h/los_arch_timer.h/los_interrupt.c/los_mpu.c/los_timer.c/BUILD.gn）+ `arch/arm/BUILD.gn`（挂接变体）+ `arch/arm/Kconfig`（ARCH_ARM_V6M/ARCH_CORTEX_M0 等）+ `arch/BUILD.gn`（m0 加入 gate 名单） | `import_kernel.md` 步骤 1 |
| `third_party/musl/porting/liteos_m` | `generate_kernel_init` | `kernel/BUILD.gn`（armv6-m 排除守卫）+ `kernel/src/string/{memcpy,memcmp,memset}.c`（`__ARM_ARCH_6M__` 守卫，M0 非对齐访问 HardFault） | `kernel_init.md` §5.1 |
| `test/xts` | `xts_verify` | 全部 `**/BUILD.gn`（用例注册文件，新用例须挂接进镜像）+ `tools/lite/hctest/src/hctest_service.c`（TaskConfig 栈档位）；用例体/断言/框架逻辑禁改 | `cases/_generic/oh/xts.md` |

> 额外放行点（负向白名单）：`base/hiviewdfx/hiview_lite/KAL/liteos_m/BUILD.gn`
> —— 仅该文件可改（hiview_lite 的 LiteOS-M 适配用）；其余 `base/` 路径仍禁止。

- 白名单外任何底座改动 → conductor 拒绝 complete（fail-closed）。
- 确属合法新底座/XTS 改动：走规则评审更新 `conductor_dispatch.ts` 的 `SCOPE_GUARD_ALLOW`，**勿就地放宽**。

## 受保护目录

**禁止修改以下目录**：

| 受保护目录 | 说明 |
|---|---|
| `test/`（含全部 XTS 目录） | XTS 测试框架源码——`test/xts/`、`test/xts/acts/`、`test/xts/tools/`、`test/xts/lite/` 等所有 XTS 相关子目录：**测试逻辑、用例体、断言禁止修改**；**配置类代码允许修改**（XTS 文档认可的裁剪手段，见 `cases/_generic/oh/xts.md`）：如`hctest_service.c` 的 TaskConfig 栈档位（0x1800→0x800~0xC00）。|

## 违反处理

agent 必须 STOP 并报告"受保护目录冲突"，将问题写入交接协议 `notes` 字段交回主 Agent 或用户决策。**禁止擅自修改受保护目录中的文件来"快速修复"编译/运行问题。** Conductor 复检阶段会逐文件检查目录合规，违反即 fail + 回滚 + 台账告警。

## 三层目录规范

```
device/soc/<vendor>/<chip>/         # SoC 层
device/board/<vendor>/<board>/      # 板级层
vendor/<vendor>/<product>/          # 产品层
```

三层绑定（config.json）：`vendor_adapter_dir` → SoC 路径，`product_adapter_dir` → vendor 路径，`device_company`+`board` → board 路径。

## 积累规则（案例晋升）

> 从案例频繁复发晋升的通用规则。`/feedback` 对 rules/ 只输出建议；确认后由独立的规则评审/编辑流程维护本节。

（暂无内容。执行中遇到的问题晋升后自动追加。）
