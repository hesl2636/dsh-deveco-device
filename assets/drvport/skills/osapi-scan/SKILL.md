---
name: "osapi-scan"
description: "扫描源码树与预编译库中的源 OS API 引用点（源码按正则含头文件 include 引用，.a/.so/.o 按 nm 符号表，含链接 map 指出的树外工具链库与实际编译的源文件），输出 osapi-scan/v1 结构化 JSON。当用户要求摸底 RT-Thread/FreeRTOS/uC/OS-II/CMSIS-RTOS2/POSIX 等 OS 的 API、结构体、宏、头文件使用情况，评估把源 OS 替换为 LiteOS 的改写量，或查找预编译库对 OS 符号的依赖时使用。不做 API 映射与改写判定（交 osapi-map）、不改源码、不做驱动清单（交 driver-survey）。"
placeholder: false
---

# osapi-scan（SK-17）

## 用途

为"把源 OS 替换为 LiteOS、源码中不保留源 OS 定义"的迁移产出引用点初版 JSON：源码中对源 OS 的调用、类型、常量、宏与头文件 include 逐条定位到文件行列；预编译库（kit 库、三方库、工具链 libstdc++/libgcc）逐库列出依赖（未定义）与自带（已定义）的 OS 符号；给出链接 map 时标记源文件是否参与本产品编译。执行本 skill 私有脚本 osapi_scan.py（SC-01），归类 atomic（docs/naming.md（RE-02）§3）。不做映射与改写判定（交 osapi-map（SK-18））、不改源码与构建配置、不判定驱动范围（交 driver-survey（SK-19））。

## 输入 / 输出

- 输入：
  - 源码树根目录 `<ROOT>`；源 OS 名（内置 profile：rtthread、freertos、cmsis-rtos2、posix、ucos-ii、liteos）。
  - 源 OS 实现与适配层目录（如 `kernel/rt-thread`、`kernel/liteos_m`），用于把 OS 自身代码排除出使用统计，并作为"真实 OS 符号"的判定依据。
  - 源产品一次成功构建的 GNU ld map（如 `output/<defconfig>/images/<name>.map`）：提供实际链接的库（含树外工具链库）与实际编译的源文件。
  - 宿主机 `nm`（GNU binutils，可读任意架构 ELF）与 python3 ≥3.8。
- 输出：
  - `<OUT>/osapi-scan.json`（schema osapi-scan/v1）：`stats`（含 built_sources）、`categories`、`apis`、`modules`、`binaries`（每库 linked、undef_apis、def_apis）、`hits`（file/line/col/api/category/kind/text；kind 含 call/type/const/ref/include/def/decl/macro/bin-undef/bin-def；源文件带 in_build，OS 目录带 in_os_impl）、`skipped`。
  - 扫描摘要一行（stderr）。

## 步骤

私有脚本位于本 SKILL.md 所在目录的 scripts/ 子目录；下文 <skill-dir> = 本 SKILL.md 所在目录。

1. 前置检查
   - `python3 --version` 主版本 3、次版本 ≥8；`command -v nm` 有输出；`test -d <ROOT>` 为真；任一不满足 → **停止并升级**。
2. 确定 profile
   - 源 OS 属内置 profile → 直接使用；同时加 `--os liteos`（捕获预编译库对 LiteOS 符号的直接依赖，KB-01 规则 M20）与 `--os posix`（产品或 C++ 运行库使用 pthread_* 时）。
   - 源 OS 不在内置列表 → `python3 <skill-dir>/scripts/osapi_scan.py --dump-profile rtthread > /tmp/<os>.json`，改写 symbol_regex、quick、headers、categories 后以 `--profile-file /tmp/<os>.json --os <os>` 使用；改不出能命中样例 API 的正则 → **停止并升级**。
3. 确定排除与链接 map
   - `--os-impl <目录>`：源 OS 实现与适配层目录各给一次；缺此参数时下游无法区分"同前缀的产品自有符号"。
   - 宿主工具目录（Windows DLL、Python 包，如 `tools`）以 `--exclude` 排除；默认已排除 .git/output/out/dist/toolchain/prebuilts。
   - `ls <map>` 存在 → 加 `--link-map <map>`；不存在 → 先构建源配置一次取 map；无法构建 → 继续，交付报告注明"树外库与编译范围未覆盖"。
   - Makefile 工程（非 SCons/gn）：map 中的相对路径按 make 工作目录（map 所在目录或其上一级）解析，平铺 obj 目录（`obj/foo.o`）按唯一文件名对回源文件，均由脚本自动处理；`--link-map` 给绝对路径。
   - 树内有软链别名（如 `sdk/adapter -> ../../adapter`）时同一库只计一次（脚本按 realpath 去重），不必额外 `--exclude`。
4. 执行扫描
   ```
   python3 <skill-dir>/scripts/osapi_scan.py --root <ROOT> --os <源OS> [--os posix] --os liteos \
     --os-impl <源OS实现目录> [--os-impl <适配层目录>] [--exclude tools] [--link-map <map>] -o <OUT>/osapi-scan.json
   ```
   - 退出码 0 → 继续；2（参数/路径/缺 nm）、3（profile 非法）、4（无源文件）→ 按 stderr 修正后重跑，仍失败 → **停止并升级**。
5. 结果自检
   - `python3 -c "import json;d=json.load(open('<OUT>/osapi-scan.json'));print(d['stats'],d['binaries'].get('linked_from_map'))"`：hits>0；给了 map 时 linked_from_map>0 且 built_sources>0。
   - 抽查 3 个高频 API（如 rt_sem_take）：kind 计数含 call，定义位置落在 OS 实现目录；抽查 1 个源 OS 头文件（如 rtthread.h）有 include 记录。
   - `skipped` 中 nm-error 条目：非 ELF 宿主文件忽略；固件库失败 → **停止并升级**。
   - 带目录的 include（如 `#include "common/task.h"`）只在目录名含该 OS 名时计入（posix 另接受 `sys/`）；源 OS 头文件名与产品头同名时以此排除误报。
   - built_sources 明显少于实际编译文件数（Makefile 工程曾为 0）→ map 路径未对回，检查 `--link-map` 与 `--root` 是否同一棵树，仍不符 → **停止并升级**。
6. 迁移后复扫（改写完成时执行，作为 osapi-map 改写完成判据）
   - 用目标 OS 构建的 map 重跑步骤 4：`--link-map <目标构建 map>`，`--os-impl` 追加目标 OS 移植层与适配层目录（适配层为预编译库保留源 OS 符号，属预期）。
   - 在编源码（`in_build` 且非 `in_os_impl`）的源 OS 命中须为 0；被 `#if 源OS` 门控的死代码也会被计入（脚本不展开预处理），删除后再复扫。
7. 交付报告
   - 产物路径、stats 与耗时；二进制三张清单：依赖目标 OS 符号的库、带源 OS 前缀定义的库（是否真冲突由 osapi-map 按 OS 实现判定）、依赖 pthread 的库（含工具链库）。
   - 下一步：改写判定交 osapi-map（SK-18），驱动粒度汇总交 driver-survey（SK-19，可用 `--osapi-json` 复用本产物）。

## 验收

- 退出码 0；osapi-scan.json 的 schema 为 osapi-scan/v1，hits>0，task/semaphore/mutex/queue 各至少 1 个 API 有 call 记录（产品未使用的类别在报告注明），源 OS 头文件 include 有记录。
- d21x 全树（luban-lite，14269 源文件 + 122 个二进制）单次扫描 ≤10 分钟；基准实测约 14 秒（16 核 WSL2）。
- 给出 link map 时 linked_from_map>0、built_sources>0，工具链 libstdc++.a/libgcc.a 出现在 binaries.files。
- 复现已知事实：D213 场景下 kit/lib 的 libabilityms.a、libmap_lite.a 列出 LOS_* 未定义符号，libstdc++.a、libgcc.a 列出 pthread_* 未定义符号。
- 同一输入重跑，除 stats.elapsed_s/generated_at 外产物 diff 为空。
- Makefile 工程基准（MH2457，FreeRTOS 产品，Makefile_ohos map）：built_sources ≥350（实测 357）、linked_from_map ≥50（实测 58），`kit/libs` 与其软链别名不重复计数（abi_risk 7 个库而非 13 个）；LiteOS 构建 map 复扫 382 个在编源文件，FreeRTOS 命中 0。
- 回归：evals/osapi-scan/case-01-d21x-scan.md；evals/osapi-scan/case-02-makefile-project.md。
