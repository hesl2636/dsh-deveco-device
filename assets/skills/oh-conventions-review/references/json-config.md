# JSON 配置文件规范

源文档：[OpenHarmony部件设计和开发指南](https://gitcode.com/openharmony/docs/blob/master/zh-cn/design/OpenHarmony部件设计和开发指南.md)

> 本规范适用于 OpenHarmony 工程中的 JSON 配置文件检视：`bundle.json`（部件描述）、`config.json`（产品配置）、`ohos.build`（部件间接口声明）。

## 目录
1. [bundle.json 部件描述](#bundlejson-部件描述)
2. [config.json 产品配置](#configjson-产品配置)
3. [ohos.build 部件接口](#ohosbuild-部件接口)
4. [部件命名](#部件命名)
5. [部件依赖](#部件依赖)

## bundle.json 部件描述

### 规则 1.1：必填字段

每个部件根目录须有 `bundle.json`，必填字段：

| 字段 | 说明 | 示例 |
|------|------|------|
| `name` | 部件名 | `"my_component"` |
| `description` | 部件描述 | 简述功能 |
| `version` | 版本 | `"3.1"` |
| `component` | 部件类型 | `"static_library"`/`"shared_library"`/`"executable"` |
| `build` | 编译入口 | `{"sub_component": [...]}` |

```json
{
  "name": "my_component",
  "description": "My component",
  "version": "3.1",
  "component": {
    "type": "shared_library",
    "build": {
      "sub_component": [
        "//path/to/module:my_module"
      ]
    }
  }
}
```

### 规则 1.2：build.sub_component 为编译入口

`build.sub_component` 列表是部件编译入口，指向各模块的 GN target。

### 规则 1.3：feature 段声明特性

部件特性在 `component.feature` 中声明，可为布尔/数值/字符串。

```json
{
  "component": {
    "features": ["enable_feature_a"]
  }
}
```

### 规则 1.4：inner_kits 声明部件间接口

对外暴露的接口在 `component.inner_kits` 中声明，含头文件路径和 GN target。

```json
{
  "component": {
    "inner_kits": [
      {
        "header": {
          "header_base": "include/",
          "header_files": ["my_header.h"]
        },
        "name": "//path:my_module"
      }
    ]
  }
}
```

## config.json 产品配置

### 规则 2.1：必填字段

产品配置文件 `vendor/<company>/<product>/config.json` 必填字段：

| 字段 | 说明 | 示例 |
|------|------|------|
| `product_name` | 产品名 | `"my_product"` |
| `device_company` | 设备厂商 | `"my_company"` |
| `target_cpu` | CPU 架构 | `"arm"`/`"arm64"` |
| `subsystems` | 子系统列表 | 见下 |

```json
{
  "product_name": "my_product",
  "device_company": "my_company",
  "target_cpu": "arm64",
  "subsystems": [
    {
      "subsystem": "my_subsystem",
      "components": [
        {
          "component": "my_component",
          "features": []
        }
      ]
    }
  ]
}
```

### 规则 2.2：子系统列表非空

`subsystems` 列表不能为空。最小系统部件集必须配置。

### 规则 2.3：部件依赖完整

配置的部件及其依赖部件须一起配置。构建框架在构建时会检查依赖部件是否被配置。

### 规则 2.4：features 覆盖默认值

产品配置中的 `features` 值可改写部件 `bundle.json` 中声明的默认值。

## ohos.build 部件接口

### 规则 3.1：inner_kits 格式

`ohos.build` 中的 `inner_kits` 声明部件间接口：

```json
{
  "subsystem": "my_subsystem",
  "parts": {
    "my_part": {
      "inner_kits": [
        {
          "header": {
            "header_base": "头文件所属目录",
            "header_files": ["头文件名"]
          },
          "name": "module的gn target"
        }
      ]
    }
  }
}
```

### 规则 3.2：external_deps 匹配 inner_kits

`BUILD.gn` 中 `external_deps` 引用的模块必须在源部件的 `inner_kits` 中声明。

## 部件命名

### 规则 4.1：英文命名

- 部件英文名：名词形式，小写加下划线（如 `unix_like`），全局唯一，≤63 字符
- 部件中文名：名词形式，≤16 中文字符，不建议中英文混合
- 部件仓名：`<子系统>_<部件>`（如 `filemanagement_storage_service`），≤100 字符
- 第三方部件名保持原始命名，仓名前加 `third_party` 前缀

### 规则 4.2：仓与部件对应

部件和仓原则上一一对应。特殊情况下多部件共享一仓，但部件目录必须独立。

## 部件依赖

### 规则 5.1：禁止反向/循环依赖

禁止部件间反向依赖、循环依赖。下层部件禁止依赖上层部件。

### 规则 5.2：最小系统部件必选

最小系统部件集中的部件为必选部件，禁止依赖最小系统以外的可选部件。

### 规则 5.3：通用部件禁止依赖硬件

禁止系统通用部件依赖特定的芯片、开发板或产品形态。驱动和内核相关的部件例外。

### 规则 5.4：接口稳定性

部件提供的应用接口应保持稳定和版本兼容性。废弃接口须按计划有节奏回收。

## 检视要点

1. `bundle.json` 是否有必填字段（name/description/version/component/build）。
2. `build.sub_component` 是否为编译入口列表。
3. `inner_kits` 是否正确声明了对外接口。
4. `config.json` 是否有必填字段（product_name/device_company/target_cpu/subsystems）。
5. `subsystems` 列表是否非空，最小系统部件是否配置。
6. 配置的部件及其依赖是否完整。
7. `ohos.build` 的 `inner_kits` 格式是否正确。
8. `external_deps` 引用的模块是否在 `inner_kits` 中声明。
9. 部件名是否小写加下划线，≤63 字符。
10. 部件仓名是否 `<子系统>_<部件>` 格式。
11. 是否存在反向/循环依赖。
12. 通用部件是否依赖了特定硬件（禁止）。
