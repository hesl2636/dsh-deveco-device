# 已实现用例清单（case-list）

| # | test_id | 族 | 模块/适配点 | 类型 | 文件 | 入口 | 门控 | 契约条目 | 状态 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | new | | | | | implemented |
| 2 | | | | reused | | | | | reused |
| 3 | | | | extended | | | | | extended |

规则：

- `test_id` = 注册名字符串 = 运行期 filter 名。
- `类型`：`new` / `reused` / `extended`，与 `results.json` 一致。
- `门控` 为编译期宏；`config.h` 中为 0 时状态写 `gated-off`，并从 planned 扣除。
- `契约条目` 写「文件:符号/行为」。

## gap

| # | 适配点/族 | 缺什么 | 为什么树内到不了 | 下游影响 |
|---|---|---|---|---|
| | | | | |

## 统计

- 用例总数：N（new a / reused b / extended c / gated-off d）
- 门控核对：`config.h` 与本表一致 / 不一致项：
