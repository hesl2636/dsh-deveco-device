---
name: validate
description: "OpenHarmony 验证：编译/烧录/XTS/崩溃诊断。需编译验证、烧录启动验证、XTS 兼容性测试，或诊断 HardFault/CFSR/PendSV/mcause/mepc/mtval/卡死/无输出时使用。"
---

# OpenHarmony 验证

本 Skill 是路由层——判断走哪条验证方向、从哪个阶段介入、读哪个 reference。具体步骤/参数/诊断在 `references/` 按条件加载。

## 两种验证方向

- **芯片适配主回路**：compile → flash →（判定失败才）debug-agent
- **XTS 验证回路**：config → init → compile → verify（compile/verify 复用主回路能力）

## 执行流程

1. **Initial Checks**：确定 system_level / flash_method / 设备状态，不满足则终止报告

   | 检查项 | 判断方式（优先级递降） | 通过标准 |
   |--------|-------------------------|---------|
   | 适配就绪 | `oh_set(op="env")` | product 非空（缺失 → 终止报告） |
   | system_level | `oh_set(op="env")` → PROJECT.md → `question` | L0→加载 `-l0.md`；L1/L2 检查文件存在，缺失→终止 |
   | 适配方案档位 | PROJECT.md `solution_tier` → 缺失回退 `ram_size` | `32k` → 分镜像（`xts/xts-l0-32k.md`）；`64k` → 单镜像（`xts/xts-l0-64k.md`）。物理 RAM 更大但选低档时按低档。 |
    | flash_method | PROJECT.md → `question` | `jlink` / 厂家工具（jlink interface 按 arch：cortex-m→SWD，riscv32→JTAG；故障寄存器读法按 arch 见 `references/debug/l0/crash.md` §3） |
   | 设备已连接 | `oh_l0_logs(source="diag")`（仅 flash/debug 环节需要） | 返回 JLink/USB/串口信息非空 |

2. **选方向 + 介入点**：按用户目标选主回路或 XTS（目标不清 → `question`），按当前进度确定从哪个阶段切入

   | 方向 | 介入点 | 读取 reference |
   |------|--------|---------------|
   | 主回路 · compile | 编译验证 | compile/compile.md + compile-\<level\>.md |
   | 主回路 · flash | 烧录启动验证 | flash/flash-\<level\>.md |
   | 主回路 · debug | 设备不正常时诊断 | 镜像已烧录 | 交 `debug-agent`（入口 `references/debug/debug-<level>.md`；交接见 `handoff.md`） |
   | XTS 回路 | XTS 全流程（config→init→compile→verify） | xts/xts-\<level\>.md |

3. **加载并执行 reference**：按路由表读对应 `<stage>.md` + `<stage>-<level>.md`，按其执行步骤表操作
4. **通过则推进**下一阶段；**失败则交接 `debug-agent`**（分类表见 flash/xts 的「判定失败 → 交接」节；
   交接物与回归规则见 `references/debug/handoff.md`）→ 按其返回回归当前阶段；**3 轮未收敛停止报告**

## 核心规则

1. **动手前先读对应 reference** 的执行步骤表，按步骤/参数执行。
2. **烧录不可逆**：烧录前必须 `question` 问用户；`needs_confirmation` 时问是否就绪，确认后 `confirmed=true`；诊断修复后每次重烧都要重新 `question`。
3. **失败就地修**：所有错误由当前环节 read+edit 修复，不交上游。
4. **占位符替换实际值**：`<product>` / `<board>` / `<vendor>` / `<chip>`，真源优先级：`oh_set(op=env)` → PROJECT.md → `question`。
5. **XTS 档位路由**：`solution_tier` 优先于物理 RAM；reference 里的 RAM 分档只作为缺省回退。

> 根因不自明的报错/崩溃 → 案例检索：`bash cases/scripts/search.sh --chip <chip> --sig "<核心行>"`

## 文件约定

- `<stage>.md`：跨层级通用；`<stage>-<level>.md`：层级特化
- `<level>` = `system_level` 小写（当前仅 `l0`），先由 Initial Checks 定层级再拼实际文件名
- references/ 按阶段分目录：compile/ flash/ xts/ debug/
- templates/ 代码片段模板；scripts/ 诊断脚本；assets/jlink/ JLink 脚本模板；
  assets/debug/ 板级调测模块模板（崩溃现场 / 检查点 / 保活）；contracts/ 契约
