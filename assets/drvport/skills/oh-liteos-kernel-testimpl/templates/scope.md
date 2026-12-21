# 范围与冻结面（scope）

## 1. 冻结面

| 项 | 值 | 证据 |
|---|---|---|
| change-id | | |
| 内核树路径 | | |
| HEAD | | `git rev-parse HEAD` |
| 基线提交 | | `git rev-parse <base>` |
| diff 文件数 | | `git diff --name-status <base>..HEAD` |
| 迁移产物 / 本轮补丁 | | run evidence、artifacts、未跟踪文件或外置补丁 |
| 产品配置 | | `debug.config` 路径 + `config.h` 路径 |
| 目标板 | | |
| 工具链 | | `arm-none-eabi-gcc --version` |
| 自构建命令 | | 命令行原文 |

## 2. 授权

| 受控项 | 是否允许改 | 授权来源 | 改了什么 |
|---|---|---|---|
| `testsuites/src/osTest.c` | | | |
| `testsuites/include/osTest.h` | | | |
| `testsuites/BUILD.gn` / `Kconfig` | | | |
| 产品 `debug.config` / `Kconfig` | | | |

未授权项被改动 = 交付无效。

## 3. planned 来源

| 适配点/族 | planned | 来源（baseline / case-count / symbol-count） | 守卫展开说明 |
|---|---|---|---|
| | | | |

## 4. 范围外

| 项 | 原因 | 谁负责 |
|---|---|---|
| | | |
