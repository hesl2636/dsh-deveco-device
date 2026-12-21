# {chip} 适配进度清单

> **数据源声明（本文件是 ledger 台账的输出视图）**：进度与卡点的一手记录在 `conductor/runs/<run_id>/`（ledger.md 累积台账 + ledger/<node_id>-<task>.md 单节点详情 + checkpoints）。本文件由 `scripts/gen-lib.sh <chip> checklist` 从台账聚合生成（无 run 存量时可手工首建，标注"过渡态"），**勿手工编辑**——重新生成即覆盖。
> 数据映射：时间线 ← 各 run ledger 的节点完成序列与 milestone（M? 推导自 completion_check 产物）；卡点 ← ledger 中 fail/rework/捕获案例记录 + 晋升后的 issues/；阶段勾选 ← graph 节点状态。

## 环境搭建

- [ ] 工具链安装（L0=arm-none-eabi-gcc；L2=交叉工具链 + hdc）
- [ ] 烧录调试工具（JLink / fastboot）
- [ ] OpenHarmony 源码拉取
- [ ] SDK 获取

## 工程创建

- [ ] device/board/{vendor}/{chip}/ 目录结构
- [ ] 产品与编译配置（config.json / config.gni）
- [ ] 板级编译规则（BUILD.gn）

## 内核移植

<!-- 条目按 level 取材：L0=链接脚本/启动汇编/中断向量表/target_config.h/board.c；L2=defconfig/dts/内核驱动。由台账聚合生成，不预设 -->

## 驱动适配

- [ ] SDK 集成（BUILD.gn + 胶水层）
- [ ] 基础驱动（时钟/GPIO/UART，按任务范围）
- [ ] 日志通道建立（RTT / hilog）

## 编译烧录

- [ ] 首次编译通过
- [ ] 烧录验证
- [ ] 日志通道可见

## XTS

- [ ] 最小集运行
- [ ] 目标集运行
- [ ] 结果基线记录（platforms frontmatter xts_baseline）

## 时间线（← ledger 节点完成序列，一行一事）

- <日期>：bring-up 完成（M2）
- <日期>：XTS 最小集 N/N PASS（M4）

## 卡点索引（← ledger fail/rework 记录 + issues，按阶段）

| 阶段 | 卡点 | 详情 |
|---|---|---|
| <阶段> | <一句话症状> | <issues/<phase>-<name>.md 或 ledger 节点文件> |
