# 交接协议（主流程 ↔ debug-agent）

> 主流程只报告“失败了、证据是什么”；**分类在 debug-agent 内完成**（入口见 `debug-<level>.md`）。
> 本文件只写交接物、调用、返回与回归，不写调测步骤与信号格式。

## 1. 交接物（内联 JSON，不落文件）

```json
{
  "handoff": "debug-agent/1",
  "run_id": "<run>", "node_id": "VF|XV", "phase": "boot|xts",
  "reason": "fault|no_ok|no_alive|count_mismatch|assert|reset_loop", "round": 1,
  "context": {"chip": "", "arch": "", "product": "", "flash_method": "",
              "log_source": "", "device_id": "", "project": "PROJECT.md",
              "jlink": {"mode": "swd|jtag", "device": "", "speed": 4000}},
  "images": {"elf": "", "map": ""},
  "logs": ["<logPath1>", "<logPath2>"],
  "signals": {"ok": {"seen": true, "line": 0}, "alive": {"seen": false, "count": 0}, "fault": {"seen": false, "line": 0}},
  "expected": {"ok": "<本层完成标志>", "suites": 0, "total": 0, "finished": true},
  "scene_excerpt": {"pc": "", "cause": "", "heap_free": 0},
  "last_changes": ["最近一轮改了什么（1~3 行）"],
  "history": ["r1: 改了什么，结果如何"],
  "session_dir": ".conductor/runs/<run>/debug/<session>",
  "constraints": {"write_scope": "<层卡给出>", "budget": "≤3 轮 / ≤2h",
                  "allow_reflash": true, "burn_budget": 3, "system_change_approved": false},
  "docs": ["assets/skills/validate/references/debug/debug-<level>.md"]
}
```

- **不带类名**：主流程不做分类；`reason` 只说明失败原因（fault / 没到完成标志 / 没有心跳 / 计数或断言不符 / 复位循环）；
- `session_dir` 是 `changes.json` 的落盘目录，debug-agent 转交 debug-fixer 时必须原样带上；
- 轮次口径：`budget` 的 3 轮是 debug 轮次；conductor 节点级 `max_retry`（默认 2）另计，不重复扣；
- `constraints` 是**预授权**：子会话无法向用户提问，重烧（`allow_reflash`+`burn_budget`）与 `system_change` 由交接方先问清；
- 只传路径、行号和事实；整份日志、整段对话、skill 全文都不传（子 agent 自己读）；
- 设备标识必填（器件名/序列号常与芯片名不同，不能推断）；
- `history` 每轮追加一行，是唯一跨轮记忆；
- `expected` 的具体取值由层卡实例化（如 L0 的完成标志、套件数）。

## 2. 调用

```
subagent(role="oh-role-debug-agent", description="<node>-<phase>-r<round>", prompt=<本文 §1 的 JSON>)
```

一次只交一个失败现场；多故障按轮次串行，不并发多个 debug-agent。

## 3. 返回

```json
{
  "class": "崩溃|流程未完成|完成后失联|结果不符",
  "hypothesis": {"h": "一句话因果", "expect": "若成立必然看到", "falsify": "一次否掉它的最小探针"},
  "root_cause": {"statement": "", "file": "", "line": 0},
  "evidence": ["日志行号 / 寄存器值 / 文件行"],
  "falsification": {"probe": "", "before": "", "after": ""},
  "fix_class": "root|workaround|system",
  "changes_json": ".conductor/runs/<run>/debug/<session>/changes.json",
  "draft_path": ".conductor/cases/<chip>/.drafts/<phase>/<...>.md",
  "confidence": "high|medium|low"
}
```

- **字段顺序即分析顺序**：`class` 第一个产出 → `hypothesis`（三件套：因果/预期/反证）→ `evidence` → `falsification`；
  `class` 为空 = 还没分类，不允许进入修改环节；
- `class` 是 debug-agent 分类后的结论，不是主流程给的；`fix_class` 与 fixer 的 `kind` 对应：
  `root→fix`、`workaround→config`（必须登记 debt）、`system→system`；
- 证据不足时返回 `confidence: low`，在 `evidence` 里写“还缺什么”，不给猜测结论；
- `changes_json` 是唯一改动记录，失败不回滚、往前修；它的字段与上面返回一致
  （`class` / `hypothesis` / `root_cause` / `evidence` / `falsification` / `edits_applied` / `kept` / `verification`），
  `edits_applied` 每次修改一条、`kept` 只记经复验通过的，`verification` 记复验用的日志路径与计数。

## 4. 回归与门禁

1. 主流程读 `changes_json` 的 `kept` 条目，回归当前阶段：重编译 → 重烧 → 重采集 → 重判；
2. 通过 → 归档；未通过 → 重新交接（每轮**新起** debug-agent 会话，靠 `history` 续上下文；`round+1`）；
3. **3 轮未收敛 → 停止**，报告根因候选、已排除项和 `changes_json` 路径；
4. 门禁：不改断言/测试体、写域内修改、workaround 登记 `debt{trigger,risk,repro,owner,expiry}`；收敛时 debug-agent 已交
   `code-reviewer` 检视 `kept` 条目（把 `kept` 展开成文件清单+修改意图，报告落 `<session_dir>/review.md`），主流程确认结论即可。
