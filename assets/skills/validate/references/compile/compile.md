# 编译验证

> 按 `system_level` 加载层级特化文件，获取产物 checklist、层级特有错误细则与重建规则。

## 执行步骤

1. **GN 语法预检**：`oh_verify(level=L1, target="//device/soc/<vendor>")` + `oh_verify(level=L1, target="//device/board/<vendor>/<board>")`
   - 通过标准：`metadata.passed === true`（false → read+edit 重验）
   - GN 原生查询（build 目录存在时优先用，gn 在 `prebuilts/build-tools/linux-x86/bin/`，不存在时用 grep+read 替代）：

     | 场景 | 命令 |
     |------|------|
     | 查 target 实际编译了哪些文件 | `gn desc <out> <target> sources` |
     | 查实际 cflags/defines/libs | `gn desc <out> <target> cflags` / `defines` / `libs` |
     | 查 target 依赖 | `gn desc <out> <target> deps` |
     | 查哪些 target 编译了某文件 | `gn refs <out> <file>` |
     | 列可选 target | `gn ls <out> "//device/board/*"` |

2. **编译**：`oh_set(op="set", product="<product>@<vendor>", os_level="<mini\|small\|standard>")` → `oh_compile(mode=full, product="<product>")`
   - 通过标准：`metadata.exitCode === 0`
   - 跳过判据：`out/<product>/<product>/OHOS_Image` 存在且新于全部改动、且本轮 `build_xts` 取值与上次编译一致 → 可跳到步骤 3
   - `system_level` → `os_level`：L0=mini、L1=small、L2=standard

3. **产物检查**：按 `compile-<level>.md` 步骤 2 逐项执行
   - 通过标准：逐项通过

4. **失败处理**：`log_parser(type="compile", logPath="out/oh_compile.log")` → 查错误分类 → 修复 → 重试，循环直至成功
   - 层级特有修法见 `compile-<level>.md` 步骤 4

   | 错误特征 | 修法 |
   |---------|------|
   | `ERROR at .../BUILD.gn` | 修 GN 语法 |
   | `Unable to load "..."` | 删不存在的 import |
   | `language assembler-with-cpp not recognized` | 拆分 GN 列表项 |
   | `cannot find -l<lib>` | 修库路径/链接配置 |
   | `multiple definition of <symbol>` | read 代码判断删哪处定义 |
   | `error: <msg>` in .c/.h | read 定位 + edit 修源码 |
