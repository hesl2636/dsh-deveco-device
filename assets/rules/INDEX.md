# Rules 索引

> 规则索引。列出规则文件及其段落标题，供 code-agent L2 改文件前定向加载；feedback 命令对 rules/ 只输出修改建议，不直接写入。

## 导航

- [common-rules.md](#common-rulesmd) — 所有系统层级必须遵守。Conductor 架构级复检依据此文件。（6 个段落）
- [base-code-guard.json](#base-code-guardjson) — 作用域守卫守护面配置（底座 kernel/liteos_m、third_party/musl porting + XTS test/xts，共 4 面）。白名单（allow）与触发任务（tasks）硬编码在 conductor_dispatch.ts 的 SCOPE_GUARD_ALLOW / SCOPE_GUARD_TASKS；json 只声明 dir/untracked。权威见 common-rules.md「受控底座改动」。

## common-rules.md
- 写入白名单
- 受控底座改动
- 受保护目录
- 违反处理
- 三层目录规范
- 积累规则（案例晋升）

## base-code-guard.json
- areas — 守护面（4 面）：`dir`（守护目录）/ `untracked`（是否扫未跟踪项，acts/kernel/musl 设 false，hctest 设 true）；`tasks`（触发节点）与 `allow`（白名单）硬编码在 conductor_dispatch.ts 的 SCOPE_GUARD_TASKS / SCOPE_GUARD_ALLOW
- 与 contract YAML 的 `changed_files_within` 断言同源：contract 做节点级二次校验，json 做 complete 门禁兜底
