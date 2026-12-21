# OpenHarmony 构建与镜像规范（L0）

```yaml
---
applies_when: {levels: [L0]}          # 使用 OH 轻量系统构建（hb/gn/ninja）的所有芯片
levels: [L0]
source:
  - "OpenHarmony 轻量系统构建指南（docs/zh-cn/device-dev/liteos）— hb 工具、开发环境、编译指导"
  - "OpenHarmony 轻量系统 porting 无线芯片 — vendor/device 目录结构规范"
  - "GNU Binutils 文档 — objcopy ihex 格式（type 00/01/02/04/05 记录）"
  - "GN Quick Start / ninja 手册 — 构建规则与增量机制"
verified_on: [nrf52832, fm33lg0, cst92f42]
---
```

## 规范主体

### 三层目录契约（hb 定位产品的依据）

| 层 | 路径 | 承载 |
|---|---|---|
| vendor | `vendor/<vendor>/<chip>/` | `config.json`（产品定义）、`hals/`（芯片 HAL 实现） |
| board | `device/board/<vendor>/<chip>/liteos_m/` | 板级：BUILD.gn/config.gni/链接脚本/board.c/startup |
| soc | `device/soc/<vendor>/<chip>/liteos_m/` | 内核配置：target_config.h、内核适配 BUILD.gn（无独立 soc 的 SDK 并入 board 层） |

- `config.json` 产品名 = 编译目标名（`hb set` 选择；`out/<product>/` 产物根）
- 子系统/组件目录布局：vendor 的 BUILD.gn **不写 deps**（由 config.json 组件表驱动），board 的 BUILD.gn 用 `bsp_config` 等目标挂接内核

### config.json 结构（产品定义 schema）

```jsonc
{
  "product_name": "<chip>", "version": "3.0", "type": "mini",
  "ohos_version": "OpenHarmony 5.0",
  "subsystems": [
    { "subsystem": "<名>",
      "components": [
        { "component": "<组件名>",
          "features": ["<key> = <value>", ...],   // 组件参数化入口
          "dirs": ["//vendor/...:目标"],            // 组件实现入口
          "target": "//vendor/...:lib" } ] }
  ]
}
```

- **features** 是官方组件调优入口（hilog_lite 缓冲/hiview 栈/samgr 任务池/init workspace 等——组件文档列全量键）
- **force_link_libs**（test 或初始化类组件 feature）：强制链接静态库——XTS 测试模块、LiteParamService 等不主动被依赖的库靠它进镜像
- init_lite_param_const_flash_only（init 组件 feature）：设 true 跳过 InitParamService()/LoadPersistParams()，参数走编译期常量。**非必须**——L0 无文件系统时不开也不会崩溃（`CheckAndCreateDir` 在 `__LITEOS_M__` 下为空函数，`LoadPersistParam` 对无挂载点的 `open()` 返回 -1 后安全退出，cst92f42 实证不开即跑通）；开启可跳过启动期不必要的文件操作减少开销。**XTS 参数测试阶段须关闭**，改用 `init_feature_begetctl_liteos=true` + sys_param HAL（`hal_sys_param.c` + `vendor.para`）集成完整参数链（见 xts-l0.md §7）

### hb 命令族（执行环境）

| 命令 | 作用 |
|---|---|
| `hb set` | 选择 product（写 hb.ini 到 .ohos_config） |
| `hb build [param]` | 编译；`--gn-args build_xts=true` 走 XTS 产物；`-f` 强制全量 |
| `hb clean` | 清 out/<product>/ |
| `hb env` | 环境自检（工具链/python/路径） |

- 工具链定位：ohos-linux toolchains 目录（arm-none-eabi-gcc）由构建系统注入，board 只声明使用
- 产物路径约定：`out/<product>/<product>/OHOS_Image[.bin/.elf/.map]`（中间件在 libs/obj/）

### 编译管线（gn → ninja）

- gn 生成 ninja 文件：BUILD.gn 的 sources/cflags/include_dirs → action 规则；**BUILD.gn 内容变更 ninja 不自动重新 gn**——`sources`/`deps` 级改动须删该模块 `.a` 与 `obj/` 产物（或 `hb build -f`），调参"无效"先怀疑缓存
- `cflags_cc`/`cflags` 区分；`defines` 与 `-D` 等价（config.gni 推荐用 defines 列表）
- `static_library` 输出 `lib<name>.a`；`libs` 字段引第三方预编 .a 时**禁止 `"c"`**（见 libc 规范）
- LMA/VMA 与产物：`.map` 文件是配置核对的第一现场（段地址/符号来源/体积）

### libc 供给规范

- **musl libc 由构建系统统一供给**（OH mini 系全链接 musl），板级 BUILD.gn **禁止** `libs += ["c"]`（newlib 双 libc）与自定义覆盖 newlib 函数（memcpy/memset/strlen 等）——两套 libc 混链未定义行为（newlib `vsprintf→_svfprintf_r` 在异常上下文可触发 INVSTATE）
- `__wrap` 机制（`board_ld_flags --wrap=memcpy` 类）是 hook 官方函数的规范路径（6+ wrap 点由内核 BUILD.gn 声明）

### 镜像格式规范（objcopy ihex）

- **bin 是裸数据、无地址信息**：仅适用于"基址 0x0 + 烧录器显式指定地址"
- **hex 地址来自源文件 LMA**：`objcopy -O ihex <ELF>` 保留链接基址（type 0x04 线性地址 + 0x05 起始记录）；`objcopy -I binary -O ihex <bin>` 地址归 0 且用 type 0x02 段记录
- ihex 记录类型全表：00 数据 / 01 EOF / 02 扩展段地址（16 位）/ 04 线性地址（32 位）/ 05 起始地址
- **验收**：`head -1 <hex>` 应为 type 0x04 记录且线性地址 = FLASH 基址高 16 位
- 烧录工具普遍校验 hex 基址；FLASH 基址 ≠ 0x0 的芯片一律 ELF→hex

## 实例化（每芯片必填项）

| 变量 | 取值依据 |
|---|---|
| 三层目录路径 | vendor/board/soc 契约 × 芯片名段替换 |
| 镜像格式（bin/hex）与转换命令 | FLASH 基址（芯片手册）× 烧录器要求 |
| config.json features 集 | 组件文档键表 × 内存预算 |
| XTS 编译开关 | `--gn-args build_xts=true`（产物含测试模块） |

烧录命令与芯片实例见各芯片 `debug-checklist.md`。

## 陷阱签名（附表）

| 签名 | 指向 |
|---|---|
| 烧录器拒收镜像（"file invalid"类） | bin→hex 地址归零（镜像格式规范） |
| hex 首行 `:02000002…`（type 0x02） | 同上（bin 转 hex 标志特征） |
| 烧录"成功"但不启动 | 镜像基址与链接 ORIGIN 不一致（镜像格式规范） |
| 双 libc 混链的未定义崩溃（异常上下文 printf 二次 fault / `_svfprintf_r`） | 链接 -lc / 覆盖 newlib（libc 供给规范） |
| 修改 BUILD.gn 后行为/体积不变 | ninja 增量缓存不重 gn（编译管线） |
| 编译找不到头文件（占位符宏全空） | include_dirs 顺序错，命中 SDK templates 占位（编译管线 gn 部分） |
| hb set 无产品可选 | config.json 产品名/路径不符三层契约（目录契约） |

## 已知例外

- 部分厂商 SDK 提供独立 IDE 工程（Keil/IAR）——脱离 hb 管线的构建不在本卡，但 libc/镜像格式规范仍适用

## 验证

- `hb build` 零错 + 产物 `OHOS_Image` 三件套（bin/elf/map）齐全
- `head -1 <产物.hex>` = type 0x04 且地址 = flash_base>>16
- `nm <产物>` 中 memcpy 等来自 musl（无 newlib 符号）
- `.map` 中段地址与链接脚本 ORIGIN 一致

## 实例化偏差记录

（无。cst92f42 基址非零实例见其 issues/ 与 debug-checklist；nrf52832 include 顺序实例见其 adaptation/import_kernel）
