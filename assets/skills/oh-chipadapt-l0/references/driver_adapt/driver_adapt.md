# 驱动适配（adapt_driver）

## 定位

覆盖 `adapt_driver` 任务：在 SoC / board 层接入外设驱动。

## 怎么做

1. **驱动类型**从任务参数 `driver_type` 读取（gpio / spi / i2c / ble / wifi / display …）
2. **L0 适配方式**：直接寄存器 / 厂商 HAL（L0 无 HDF 驱动框架；L1 部分驱动框架、L2 才是 HCS 配置 + 驱动注册 + 设备树）
3. **工具**：`scaffold` 生成驱动骨架 + `edit` 实现
4. **BLE 等 RTOS 依赖驱动**：读 `.conductor/contracts/sdk_analysis_<chip>.yml` 的 `porting_decision.ble_rtos_api`（SDK 是否提供 RTOS 适配版调度函数，如 `rwip_schedule_rtos()`）
5. **平台特化**：`read cases/<chip>/platforms/<chip>.md` §驱动

## 文件位置约定

| 层 | 目录 | 放什么 |
|----|------|--------|
| SoC 层 | `device/soc/<vendor>/<chip>/sdk/` | 厂商驱动源码（import_kernel 已复制） |
| SoC 层 | `device/soc/<vendor>/<chip>/liteos_m/kernel_adapt/` | 驱动 porting（Tick/低功耗等芯片相关） |
| board 层 | `device/board/<vendor>/<board>/liteos_m/src/` | 板级驱动（引脚配置相关） |

## 怎么校验

- BUILD.gn `sources` 含新增驱动文件、include_dirs 正确
