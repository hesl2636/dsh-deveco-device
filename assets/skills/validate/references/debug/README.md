# 调测参考（debug）

> 文档地图：调测分析从 `debug-<level>.md` 开始；类文件是分析的展开；`handoff.md` 给主流程用。

## L0 文档

| 文档 | 作用 |
|---|---|
| `debug-l0.md` | L0 调测分析手册：前置挂载、**分类（§2）→ 分析五步（§3）**、设备与命令、内核状态、本层限制 |
| `l0/crash.md` | 崩溃的判断树、分支处理与按 arch 路由 |
| `l0/crash-arm.md` | 崩溃深挖 · ARM（CFSR/HFSR 分支树、INVSTATE、M0/M4F） |
| `l0/crash-riscv.md` | 崩溃深挖 · RISC-V（mcause 编码、逐寄存器指纹表） |
| `l0/not-finished.md` | 流程未完成的判断树与分支处理 |
| `l0/lost-after-finish.md` | 完成后失联的判断树与分支处理 |
| `l0/result-mismatch.md` | 结果不符的判断树与分支处理 |
| `l0/pitfalls.md` | 跨类踩坑速查（运行时陷阱指纹；不算类文件） |
| `drafts.md` | 案例检索与结案草稿（跨层） |
| `handoff.md` | 主流程 ↔ debug-agent 的交接协议；调测分析不读 |

## 路由表

| system_level | 分析手册 | 类文件 |
|---|---|---|
| L0 | `debug-l0.md` | `l0/` |
| L1 / L2 | 未落地（等首个实测芯片） | — |

## 目录

```
debug/
├── README.md
├── debug-l0.md            # L0 调测分析手册（层卡）
├── l0/
│   ├── crash.md
│   ├── crash-arm.md       # 崩溃深挖 · ARM
│   ├── crash-riscv.md     # 崩溃深挖 · RISC-V
│   ├── not-finished.md
│   ├── lost-after-finish.md
│   ├── result-mismatch.md
│   └── pitfalls.md        # 跨类踩坑速查
├── drafts.md              # 案例检索与结案草稿
└── handoff.md             # 交接协议（主流程用）
```

## 板级实现

崩溃打印、检查点、保活任务的板级模板在 `../../assets/debug/`（挂载说明见其 README），
本目录只写判据与流程；挂载步骤见 `debug-l0.md` §1。

## 维护规则

- **顺序不可换**：层卡先分类（§2）再分析（§3）；类文件只在定类后读，未定类不得开始改代码/试配置；
- 类文件首行的「本类判据」就是该类定义；跨层同名类必须逐字一致；
- 类文件骨架固定七节：`1 证据清单 → 2 判断树 → 3 分支处理 → 4 深挖（类特有）→ 5 假设与证伪 → 6 反例 → 7 结案条件`；
  新增类照此骨架写，`4 深挖` 可缺、其余不可缺；
- `4 深挖` 超过约 40 行时**按 arch 拆子文件**（`<class>-<arch>.md`，如 `crash-arm.md` / `crash-riscv.md`），
  类文件只留路由表；`pitfalls.md` 是跨类速查，不计入七段骨架；
- 分类表只在层卡 §2，只做“观测 → 类”的映射，不复述判据；
- `handoff.md` 只写协议，不写调测步骤与信号格式；
- 容量预算：`handoff.md` ≤100 行、层卡 ≤260 行、类文件 ≤200 行、arch 深挖子文件 ≤150 行；
- 新增一层：加 `debug-<level>.md` + `<level>/` 四个类文件，`handoff.md` 不动。
